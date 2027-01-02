import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { Store, redact } from './store.js';
import { isLoopbackHost, postJson } from './direct-http.js';
import { isQuotaErrorCode, isQuotaExhaustedText } from './model-errors.js';
import { stripLeadingThinkBlocks } from './model-response.js';
import {
  FACTS_DELIMITER,
  ModelCallError,
  generationAudioClips,
  generationImages,
  JSON_DECISION_SYSTEM,
  splitStableFactsForCache,
  type GenerationInput,
  type GenerationResult,
  type ModelEntry,
} from './model.js';
import { validateScreenshotDataUrl } from './vision-model.js';
import type { Selection } from './types.js';

export interface ProviderConfig {
  id: string;
  name: string;
  endpoint: string;
  model: string;
  supportsImages: boolean;
  supportsAudio?: boolean;
  apiKeyEnv: string;
  timeoutMs: number;
  proxyUrl?: string;
}
export type ProviderUpdate = ProviderConfig & { apiKey?: string; clearApiKey?: boolean };
export interface ProviderTestResult {
  ok: true;
  model: string;
  latencyMs: number;
  replyPreview: string;
  supportsImagesTested: boolean;
  proxyUsed: boolean;
  inputTokens: number;
  outputTokens: number;
  usageKnown: boolean;
}
const text = (v: unknown, limit: number): v is string =>
  typeof v === 'string' && v.length <= limit && !/[\x00-\x1f\x7f]/.test(v);

function createSyntheticTestPng(): string {
  const chunk = (name: string, data: Buffer) => {
    const size = Buffer.alloc(4);
    const type = Buffer.from(name);
    const crc = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(Buffer.concat([type, data])));
    return Buffer.concat([size, type, data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from([0, 64, 160, 255]))),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

const SYNTHETIC_TEST_PNG = createSyntheticTestPng();

function buildChatMessages(
  input: GenerationInput,
  images: ReturnType<typeof generationImages>,
  audioClips: ReturnType<typeof generationAudioClips> = [],
) {
  const splitAt = input.jsonOnly ? input.prompt.indexOf(FACTS_DELIMITER) : -1;
  const baseSystemText =
    splitAt > 0
      ? JSON_DECISION_SYSTEM + '\n\n' + input.prompt.slice(0, splitAt)
      : input.jsonOnly
        ? JSON_DECISION_SYSTEM
        : '';
  const systemText = input.lowReasoning
    ? baseSystemText
      ? baseSystemText + '\n本请求为快速判定，请极简直接输出最终 JSON，不做长篇思考与推导。'
      : '本请求为轻量查证，请直接输出最终结果，不做长篇思考与推导。'
    : baseSystemText;
  const rawUserText = splitAt > 0 ? input.prompt.slice(splitAt + 1) : input.prompt;
  const historyMessages =
    !input.lowReasoning && Array.isArray(input.conversationHistory)
      ? input.conversationHistory
          .filter(
            (m) =>
              m &&
              (m.role === 'user' || m.role === 'assistant') &&
              typeof m.content === 'string' &&
              m.content.trim().length > 0,
          )
          .map((m) => ({ role: m.role, content: m.content }))
      : [];
  const cacheSplit = splitAt > 0 ? splitStableFactsForCache(rawUserText) : null;
  const effectiveSystemText = cacheSplit ? systemText + cacheSplit.stableBlock : systemText;
  const userText = cacheSplit ? cacheSplit.volatileUserText : rawUserText;
  const content: any[] = [{ type: 'text', text: userText }];
  for (const image of images)
    content.push(
      { type: 'text', text: image.label },
      {
        type: 'image_url',
        image_url: { url: validateScreenshotDataUrl(image.png) },
      },
    );
  for (const clip of audioClips)
    content.push(
      { type: 'text', text: clip.label },
      {
        type: 'input_audio',
        input_audio: { data: clip.wavBase64, format: 'wav' },
      },
    );
  return [
    ...(effectiveSystemText ? [{ role: 'system', content: effectiveSystemText }] : []),
    ...historyMessages,
    { role: 'user', content: images.length || audioClips.length ? content : userText },
  ];
}

interface ParsedErrorPayload {
  detail: string;
  quota: boolean;
}

function extractErrorPayload(parsed: unknown, forceError = false): ParsedErrorPayload | null {
  if (!parsed || typeof parsed !== 'object') return null;
  const item = Array.isArray(parsed) ? parsed[0] : parsed;
  const failure = item && typeof item === 'object' ? (item as any).error : undefined;
  const hasErrorField = failure !== undefined && failure !== null && failure !== false;
  const isTypedError = !Array.isArray(parsed) && (parsed as any).type === 'error';
  if (!hasErrorField && !isTypedError && !forceError) return null;
  const nested = failure && typeof failure === 'object' ? failure : {};
  const candidate =
    (typeof nested.message === 'string' ? nested.message : undefined) ??
    (typeof (item as any)?.message === 'string' ? (item as any).message : undefined) ??
    (typeof failure === 'string' ? failure : undefined) ??
    (typeof nested.code === 'string' ? nested.code : undefined) ??
    (typeof nested.type === 'string' ? nested.type : '');
  const detail = typeof candidate === 'string' ? candidate : '';
  const quota =
    [nested.code, nested.type, (item as any)?.code, (item as any)?.type].some(isQuotaErrorCode) ||
    [nested.code, nested.type].some(
      (value) =>
        typeof value === 'string' &&
        /insufficient_quota|quota_exhausted|billing_hard_limit|payment_required/i.test(value),
    );
  const clean = redact(detail.replace(/\s+/g, ' ').trim()).slice(0, 240);
  return { detail: clean, quota: quota || isQuotaExhaustedText(detail) };
}

/**
 * Incrementally extract a completed top-level `"action":{...}` object from a partial
 * streamed JSON decision so callers can pre-prepare or log early action readiness.
 */
export function extractCompletedActionJson(partial: string): unknown | null {
  const keyIdx = partial.indexOf('"action"');
  if (keyIdx < 0) return null;
  let i = keyIdx + 8;
  while (i < partial.length && /\s/.test(partial[i])) i++;
  if (partial[i] !== ':') return null;
  i++;
  while (i < partial.length && /\s/.test(partial[i])) i++;
  if (partial[i] !== '{') return null;
  const start = i;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (; i < partial.length; i++) {
    const ch = partial[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(partial.slice(start, i + 1));
          return parsed && typeof parsed === 'object' && typeof (parsed as any).kind === 'string'
            ? parsed
            : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function parseSseChatBody(body: string): {
  content: string;
  finishReason: string | undefined;
  toolCalls: unknown[];
  functionCall: unknown;
  usage: any;
  sawDone: boolean;
  error: ParsedErrorPayload | null;
} | null {
  const lines = body.split(/\r?\n/);
  const parts: string[] = [];
  const toolCalls: unknown[] = [];
  let functionCall: unknown;
  let finishReason: string | undefined;
  let usage: any;
  let sawEvent = false;
  let sawDone = false;
  let currentEvent = '';
  let error: ParsedErrorPayload | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      currentEvent = '';
      continue;
    }
    if (line.startsWith('event:')) {
      currentEvent = line.slice(6).trim().toLowerCase();
      continue;
    }
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data) {
      sawEvent = true;
      continue;
    }
    if (data === '[DONE]') {
      sawEvent = true;
      sawDone = true;
      continue;
    }
    try {
      const evt = JSON.parse(data);
      sawEvent = true;
      if (!error) error = extractErrorPayload(evt, currentEvent === 'error');
      if (evt.usage) usage = evt.usage;
      const choice = evt.choices?.[0];
      if (!choice) continue;
      if (typeof choice.finish_reason === 'string' && choice.finish_reason)
        finishReason = choice.finish_reason;
      const delta = choice.delta ?? choice.message;
      if (typeof delta?.content === 'string') parts.push(delta.content);
      if (Array.isArray(delta?.tool_calls) && delta.tool_calls.length)
        toolCalls.push(...delta.tool_calls);
      if (delta?.function_call) functionCall = delta.function_call;
    } catch {
      if (currentEvent === 'error' && !error) {
        sawEvent = true;
        error = parseHttpError(data);
      }
      continue;
    }
  }
  if (!sawEvent) return null;
  return { content: parts.join(''), finishReason, toolCalls, functionCall, usage, sawDone, error };
}

function parseHttpError(body: string): ParsedErrorPayload {
  const trimmed = body.trim();
  if (!trimmed) return { detail: '', quota: false };
  try {
    const parsed = JSON.parse(trimmed);
    const extracted = extractErrorPayload(parsed, true);
    if (extracted) return extracted;
  } catch {
    // 非 JSON 响应体回退为脱敏纯文本
  }
  const clean = redact(trimmed.replace(/\s+/g, ' ').trim()).slice(0, 240);
  return { detail: clean, quota: isQuotaExhaustedText(trimmed) };
}

export function validateProviders(input: unknown): ProviderUpdate[] {
  if (!Array.isArray(input) || input.length > 20) throw new Error('模型连接必须是最多20项的列表');
  const ids = new Set<string>();
  return input.map((p) => {
    if (!p || !text(p.id, 80) || !/^[a-zA-Z0-9_-]+$/.test(p.id) || ids.has(p.id))
      throw new Error('连接 ID 无效或重复');
    ids.add(p.id);
    if (
      !text(p.name, 120) ||
      !p.name.trim() ||
      !text(p.model, 240) ||
      !p.model.trim() ||
      typeof p.supportsImages !== 'boolean'
    )
      throw new Error('连接名称、模型 ID 或图像能力无效');
    if (!text(p.endpoint, 2000)) throw new Error('API 地址无效');
    let url: URL;
    try {
      url = new URL(p.endpoint);
    } catch {
      throw new Error('API 地址无效');
    }
    const loopback = isLoopbackHost(url.hostname);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback))
    )
      throw new Error('API 地址须为 HTTPS 或本机 HTTP，不可带密钥、查询或片段');
    let proxyUrl = '';
    if (p.proxyUrl !== undefined) {
      if (!text(p.proxyUrl, 500)) throw new Error('代理地址无效');
      const trimmedProxy = p.proxyUrl.trim();
      if (trimmedProxy) {
        let parsedProxy: URL;
        try {
          parsedProxy = new URL(trimmedProxy);
        } catch {
          throw new Error('代理地址无效');
        }
        if (
          parsedProxy.username ||
          parsedProxy.password ||
          parsedProxy.search ||
          parsedProxy.hash ||
          !['http:', 'https:'].includes(parsedProxy.protocol)
        )
          throw new Error('代理地址须为 HTTP 或 HTTPS，且不可包含账号密码、查询或片段');
        proxyUrl = parsedProxy.href.replace(/\/$/, '');
      }
    }
    if (
      !text(p.apiKeyEnv, 128) ||
      (p.apiKeyEnv !== '' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(p.apiKeyEnv))
    )
      throw new Error('密钥环境变量名称无效');
    if (!Number.isInteger(p.timeoutMs) || p.timeoutMs < 1000 || p.timeoutMs > 600000)
      throw new Error('请求超时须为1000至600000毫秒');
    if (
      (p.apiKey !== undefined && (!text(p.apiKey, 4096) || p.apiKey.trim() !== p.apiKey)) ||
      (p.clearApiKey !== undefined && typeof p.clearApiKey !== 'boolean')
    )
      throw new Error('API 密钥格式无效');
    return {
      id: p.id,
      name: p.name.trim(),
      endpoint: url.href.replace(/\/$/, ''),
      model: p.model.trim(),
      supportsImages: p.supportsImages,
      ...(typeof p.supportsAudio === 'boolean' ? { supportsAudio: p.supportsAudio } : {}),
      apiKeyEnv: p.apiKeyEnv,
      timeoutMs: p.timeoutMs,
      ...(proxyUrl ? { proxyUrl } : {}),
      ...(p.apiKey ? { apiKey: p.apiKey } : {}),
      ...(p.clearApiKey === true ? { clearApiKey: true } : {}),
    };
  });
}

/** Credentials stay on the local server and are never included in public RPCs. */
export class ProviderSettings {
  constructor(private readonly store: Store) {}
  configs(): ProviderConfig[] {
    return this.store.get<ProviderConfig[]>('modelProviders') ?? [];
  }
  private keys(): Record<string, string> {
    const file = join(this.store.directory, 'provider-keys.json');
    if (!existsSync(file)) return Object.create(null) as Record<string, string>;
    const value = JSON.parse(readFileSync(file, 'utf8'));
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.values(value).some((k) => typeof k !== 'string')
    )
      throw new Error('本机模型密钥文件格式无效');
    return Object.assign(Object.create(null), value) as Record<string, string>;
  }
  credential(p: ProviderConfig): string | undefined {
    return (p.apiKeyEnv ? process.env[p.apiKeyEnv] : undefined) || this.keys()[p.id];
  }
  credentialForDraft(p: ProviderUpdate): string | undefined {
    if (p.apiKey) return p.apiKey;
    if (p.apiKeyEnv && process.env[p.apiKeyEnv]) return process.env[p.apiKeyEnv];
    return p.clearApiKey ? undefined : this.keys()[p.id];
  }
  publicConfig() {
    return this.configs().map((p) => ({ ...p, hasApiKey: !!this.credential(p) }));
  }
  save(input: unknown) {
    const validated = validateProviders(input),
      old = this.keys(),
      keys: Record<string, string> = Object.create(null);
    for (const p of validated) {
      const value = p.apiKey ?? (p.clearApiKey ? undefined : old[p.id]);
      if (value) keys[p.id] = value;
    }
    const file = join(this.store.directory, 'provider-keys.json'),
      temp = file + '.' + randomUUID() + '.tmp';
    writeFileSync(temp, JSON.stringify(keys), { encoding: 'utf8', mode: 0o600 });
    renameSync(temp, file);
    this.store.set(
      'modelProviders',
      validated.map(({ apiKey, clearApiKey, ...p }) => p),
    );
    return this.publicConfig();
  }
}

/** Direct OpenAI-compatible Chat Completions transport; no harness or agent SDK. */
export class DirectModel {
  private readonly temperatureUnsupported = new Set<string>();
  constructor(private readonly settings: ProviderSettings) {}
  async catalog(): Promise<ModelEntry[]> {
    return this.settings
      .configs()
      .map((p) => {
        const audio = p.supportsAudio === true;
        return {
          provider: p.id,
          model: p.model,
          name: p.name,
          inputModalities: [
            'text',
            ...(p.supportsImages ? ['image'] : []),
            ...(audio ? ['audio'] : []),
          ],
          vision: p.supportsImages ? 'supported' : 'unsupported',
          audio: audio ? 'supported' : 'unsupported',
        };
      });
  }
  async resolve(selection: Selection): Promise<ProviderConfig> {
    const p = this.settings
      .configs()
      .find((p) => p.id === selection?.provider && p.model === selection?.model);
    if (!p)
      throw new ModelCallError('所选模型未配置，请到设置添加模型连接并重新选择', 'UNKNOWN_MODEL');
    return p;
  }
  async visionReady(selection: Selection | null) {
    if (!selection) return false;
    try {
      return (await this.resolve(selection)).supportsImages;
    } catch {
      return false;
    }
  }
  async audioReady(selection: Selection | null) {
    if (!selection) return false;
    try {
      return (await this.resolve(selection)).supportsAudio === true;
    } catch {
      return false;
    }
  }
  async generate(input: GenerationInput): Promise<GenerationResult> {
    input.signal.throwIfAborted();
    if (
      !Number.isInteger(input.maxOutputTokens) ||
      input.maxOutputTokens < 1 ||
      input.maxOutputTokens > 32768
    )
      throw new ModelCallError('输出 token 上限无效', 'INVALID_OUTPUT_LIMIT');
    const p = await this.resolve(input.selection);
    const { result } = await this.completeWithProvider(p, this.settings.credential(p), input);
    return result;
  }
  async testConnection(draft: unknown, signal: AbortSignal): Promise<ProviderTestResult> {
    signal.throwIfAborted();
    const [validated] = validateProviders([draft]);
    const key = this.settings.credentialForDraft(validated);
    const started = performance.now();
    const { result, proxyUsed } = await this.completeWithProvider(validated, key, {
      selection: { provider: validated.id, model: validated.model },
      prompt: '这是一次连接测试，请仅回复 OK。',
      ...(validated.supportsImages ? { screenshot: SYNTHETIC_TEST_PNG } : {}),
      maxOutputTokens: 256,
      signal,
      jsonOnly: false,
    });
    return {
      ok: true,
      model: validated.model,
      latencyMs: Math.round(performance.now() - started),
      replyPreview: redact(result.text.replace(/\s+/g, ' ').trim()).slice(0, 80),
      supportsImagesTested: validated.supportsImages,
      proxyUsed,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      usageKnown: result.usageKnown,
    };
  }
  async completeWithProvider(
    p: ProviderConfig,
    key: string | undefined,
    input: GenerationInput,
  ): Promise<{ result: GenerationResult; proxyUsed: boolean }> {
    const images = generationImages(input);
    if (images.length && !p.supportsImages)
      throw new ModelCallError('此连接未声明支持图片，未发送截图', 'VISION_UNSUPPORTED');
    const audioClips = p.supportsAudio ? generationAudioClips(input) : [];
    const messages = buildChatMessages(input, images, audioClips);
    const targetUrl = new URL(p.endpoint + '/chat/completions');
    if (!key && !isLoopbackHost(targetUrl.hostname))
      throw new ModelCallError(
        '请在模型连接中填写 API 密钥，或设置对应环境变量',
        'MISSING_CREDENTIAL',
      );
    const effectiveTimeoutMs =
      typeof input.timeoutMs === 'number' && Number.isFinite(input.timeoutMs)
        ? Math.min(p.timeoutMs, Math.max(5000, Math.round(input.timeoutMs)))
        : p.timeoutMs;
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(effectiveTimeoutMs)]);
    const wantStream = input.stream === true;
    const startedAt = performance.now();
    let firstTokenMs: number | undefined;
    let earlyActionMs: number | undefined;
    let sseRemainder = '';
    let streamedContent = '';
    const onChunk = wantStream
      ? (chunk: string) => {
          sseRemainder += chunk;
          let nl: number;
          while ((nl = sseRemainder.indexOf('\n')) >= 0) {
            const line = sseRemainder.slice(0, nl).trim();
            sseRemainder = sseRemainder.slice(nl + 1);
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (!data || data === '[DONE]') continue;
            try {
              const evt = JSON.parse(data);
              const piece = evt?.choices?.[0]?.delta?.content;
              if (typeof piece === 'string' && piece.length > 0) {
                if (firstTokenMs === undefined) {
                  firstTokenMs = Math.round(performance.now() - startedAt);
                }
                if (earlyActionMs === undefined && input.jsonOnly) {
                  streamedContent += piece;
                  if (streamedContent.includes('"action"')) {
                    const early = extractCompletedActionJson(streamedContent);
                    if (early) {
                      earlyActionMs = Math.round(performance.now() - startedAt);
                      try {
                        input.onEarlyAction?.(early, earlyActionMs);
                      } catch {}
                    }
                  }
                }
              }
            } catch {}
          }
        }
      : undefined;
    const tempKey = `${p.endpoint}::${p.model}`;
    const canSendTemp =
      typeof input.temperature === 'number' &&
      Number.isFinite(input.temperature) &&
      !this.temperatureUnsupported.has(tempKey);
    const sendChat = (includeTemp: boolean) =>
      postJson(
        targetUrl,
        {
          'Content-Type': 'application/json',
          ...(wantStream ? { Accept: 'text/event-stream, application/json' } : {}),
          ...(key ? { Authorization: 'Bearer ' + key } : {}),
        },
        JSON.stringify({
          model: p.model,
          stream: wantStream,
          ...(wantStream ? { stream_options: { include_usage: true } } : {}),
          ...(includeTemp ? { temperature: input.temperature } : {}),
          max_tokens: input.maxOutputTokens,
          messages,
        }),
        signal,
        p.proxyUrl,
        onChunk,
      );
    let response: {
      status: number;
      body: string;
      proxyUsed: boolean;
      contentType?: string;
      firstChunkMs?: number;
    };
    try {
      response = await sendChat(canSendTemp);
      if (
        canSendTemp &&
        response.status === 400 &&
        /temperature/i.test(parseHttpError(response.body).detail)
      ) {
        this.temperatureUnsupported.add(tempKey);
        firstTokenMs = undefined;
        earlyActionMs = undefined;
        sseRemainder = '';
        streamedContent = '';
        response = await sendChat(false);
      }
    } catch (error) {
      input.signal.throwIfAborted();
      if ((error as { code?: string })?.code === 'RESPONSE_TOO_LARGE')
        throw new ModelCallError('模型响应超过2 MiB', 'INVALID_RESPONSE');
      if (signal.aborted) throw new ModelCallError('模型请求超时', 'MODEL_CONNECTION_ERROR');
      const cause =
        error instanceof Error
          ? redact(
              ((error.cause as { message?: string } | undefined)?.message || error.message).trim(),
            ).slice(0, 160)
          : '';
      throw new ModelCallError(
        cause
          ? `无法连接模型 API（${cause}），请检查地址、代理与网络`
          : '无法连接模型 API，请检查地址、代理与网络',
        'MODEL_CONNECTION_ERROR',
      );
    }
    if (response.status < 200 || response.status >= 300) {
      const { detail, quota } = parseHttpError(response.body);
      if (response.status === 402 || quota)
        throw new ModelCallError(
          `模型 API 额度不足或已达上限（HTTP ${response.status}）${detail ? '：' + detail : ''}`,
          'QUOTA_EXCEEDED',
        );
      throw new ModelCallError(
        detail ? `模型 API HTTP ${response.status}：${detail}` : '模型 API HTTP ' + response.status,
        'MODEL_HTTP_' + response.status,
      );
    }
    if (!response.body) throw new ModelCallError('模型返回空响应', 'INVALID_RESPONSE');
    const isSse =
      (response.contentType && /text\/event-stream/i.test(response.contentType)) ||
      (wantStream && response.body.trimStart().startsWith('data:'));
    let usage: any;
    let contentText = '';
    let finishReason: string | undefined;
    let toolCalls: unknown[] = [];
    let functionCall: unknown;
    let sawDone = false;
    let responseError: ParsedErrorPayload | null = null;
    if (isSse) {
      const sse = parseSseChatBody(response.body);
      if (!sse) throw new ModelCallError('模型流式响应格式无效', 'INVALID_RESPONSE');
      contentText = sse.content;
      finishReason = sse.finishReason;
      toolCalls = sse.toolCalls;
      functionCall = sse.functionCall;
      usage = sse.usage;
      sawDone = sse.sawDone;
      responseError = sse.error;
    } else {
      let json: any;
      try {
        json = JSON.parse(response.body);
      } catch {
        throw new ModelCallError('模型未返回有效 JSON 响应', 'INVALID_RESPONSE');
      }
      responseError = extractErrorPayload(json);
      usage = json.usage;
      const choice = json.choices?.[0];
      const message = choice?.message;
      contentText = typeof message?.content === 'string' ? message.content : '';
      finishReason = choice?.finish_reason;
      toolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
      functionCall = message?.function_call;
    }
    const known =
      Number.isFinite(usage?.prompt_tokens) &&
      usage.prompt_tokens >= 0 &&
      Number.isFinite(usage?.completion_tokens) &&
      usage.completion_tokens >= 0;
    const cachedInputTokens =
      usage?.prompt_tokens_details?.cached_tokens ?? usage?.cached_tokens;
    const cacheWriteInputTokens =
      usage?.prompt_tokens_details?.cache_write_tokens ?? usage?.cache_write_tokens;
    const reasoningOutputTokens =
      usage?.completion_tokens_details?.reasoning_tokens ?? usage?.reasoning_tokens;
    const result: GenerationResult = {
      text: stripLeadingThinkBlocks(contentText),
      inputTokens: known ? usage.prompt_tokens : 0,
      outputTokens: known ? usage.completion_tokens : 0,
      usageKnown: known,
      ...(known && Number.isFinite(cachedInputTokens) && cachedInputTokens >= 0
        ? { cachedInputTokens }
        : {}),
      ...(known && Number.isFinite(cacheWriteInputTokens) && cacheWriteInputTokens >= 0
        ? { cacheWriteInputTokens }
        : {}),
      ...(known && Number.isFinite(reasoningOutputTokens) && reasoningOutputTokens >= 0
        ? { reasoningOutputTokens }
        : {}),
      ...(wantStream && firstTokenMs !== undefined
        ? { firstTokenMs }
        : wantStream && response.firstChunkMs !== undefined
          ? { firstTokenMs: Math.round(response.firstChunkMs) }
          : {}),
      ...(earlyActionMs !== undefined ? { earlyActionMs } : {}),
    };
    if (responseError) {
      if (responseError.quota)
        throw new ModelCallError(
          `模型 API 额度不足或已达上限${responseError.detail ? '：' + responseError.detail : ''}`,
          'QUOTA_EXCEEDED',
          result,
        );
      throw new ModelCallError(
        responseError.detail ? `模型 API 返回错误：${responseError.detail}` : '模型 API 返回错误',
        isSse ? 'MODEL_STREAM_ERROR' : 'MODEL_RESPONSE_ERROR',
        result,
      );
    }
    if (
      toolCalls.length ||
      functionCall ||
      (finishReason && ['tool_calls', 'function_call'].includes(finishReason))
    )
      throw new ModelCallError('模型返回原生工具调用，未执行手机动作', 'MODEL_RESPONSE_FORMAT', {
        ...result,
        text: '',
      });
    if (finishReason === 'length')
      throw new ModelCallError('模型输出被 token 上限截断', 'OUTPUT_TRUNCATED', result);
    if (finishReason !== 'stop' && finishReason !== 'end_turn') {
      const normalizedReason =
        typeof finishReason === 'string'
          ? redact(finishReason.replace(/\s+/g, ' ').trim()).slice(0, 64)
          : '';
      const message = normalizedReason
        ? normalizedReason === 'content_filter'
          ? '模型输出被安全策略拦截（finish_reason=content_filter）'
          : `模型未正常完成（finish_reason=${normalizedReason}）`
        : isSse
          ? sawDone
            ? '模型流已结束但未返回完成原因（缺少 finish_reason）'
            : '模型流提前中断，未收到完成信号'
          : '模型响应缺少完成原因（缺少 finish_reason）';
      throw new ModelCallError(message, 'INCOMPLETE_RESPONSE', result);
    }
    if (!result.text.trim()) throw new ModelCallError('模型返回空文本', 'EMPTY_RESPONSE', result);
    return { result, proxyUsed: response.proxyUsed };
  }
}
