import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { crc32, deflateSync } from 'node:zlib';
import { executionTrace, traceStage } from './execution-trace.js';
import { isQuotaExhaustedText } from './model-errors.js';
import {
  JSON_DECISION_SYSTEM,
  ModelCallError,
  generationAudioClips,
  generationImages,
  type GenerationInput,
  type GenerationResult,
  type ModelEntry,
} from './model.js';
import { Store, redact } from './store.js';
import type { Selection } from './types.js';
import { validateScreenshot } from './vision-model.js';

export const AGY_PROVIDER_ID = 'antigravity-agy';

export interface AgySubscriptionConfig {
  enabled: boolean;
  executablePath: string;
}

export interface AgySubscriptionStatus {
  config: AgySubscriptionConfig;
  signedIn: boolean;
  modelCount: number;
  version: string | null;
  detectedPath: string;
  error?: string;
}

export interface AgyTestResult {
  ok: true;
  model: string;
  latencyMs: number;
  replyPreview: string;
  supportsImagesTested: boolean;
  inputTokens: number;
  outputTokens: number;
  usageKnown: boolean;
}

export function detectAgyExecutable(): string {
  const candidates =
    process.platform === 'win32'
      ? [
          process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe') : '',
          join(homedir(), 'AppData', 'Local', 'agy', 'bin', 'agy.exe'),
        ]
      : [
          join(homedir(), '.local', 'bin', 'agy'),
          '/usr/local/bin/agy',
          '/opt/homebrew/bin/agy',
        ];
  return candidates.find((p) => p && existsSync(p)) ?? '';
}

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
    chunk('IDAT', deflateSync(Buffer.from([0, 0, 255, 0]))),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

const SYNTHETIC_TEST_PNG = createSyntheticTestPng();

/** Bridges the local official Antigravity CLI (`agy acp --stdio`) as a tool-free single-turn model provider. */
export class AgySubscriptionModel {
  private child?: ChildProcessWithoutNullStreams;
  private ready?: Promise<void>;
  private next = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private events = new EventEmitter();
  private models: ModelEntry[] = [];
  private imageSupported = true;
  private audioSupported = false;
  private serverVersion: string | null = null;
  private prewarmed?: { modelId: string; createdAt: number; promise: Promise<string> };

  constructor(private readonly store: Store) {}

  config(): AgySubscriptionConfig {
    return this.store.get<AgySubscriptionConfig>('agySubscriptionConfig') ?? {
      enabled: false,
      executablePath: '',
    };
  }

  save(value: unknown): AgySubscriptionConfig {
    const c = value as AgySubscriptionConfig;
    const path = typeof c?.executablePath === 'string' ? c.executablePath.trim() : '';
    if (
      !c ||
      typeof c.enabled !== 'boolean' ||
      typeof c.executablePath !== 'string' ||
      (c.enabled &&
        (!isAbsolute(path) ||
          !existsSync(path) ||
          !/^agy(?:\.(?:exe|cmd|bat))?$/i.test(path.split(/[\\/]/).at(-1)!)))
    )
      throw new Error('请选择官方 agy 可执行文件的绝对路径');
    this.dispose();
    this.store.set('agySubscriptionConfig', { enabled: c.enabled, executablePath: path });
    return this.config();
  }

  private workspaceDir(): string {
    const cwd = join(this.store.directory, 'agy-workspace');
    mkdirSync(cwd, { recursive: true });
    return cwd;
  }

  private send(value: Record<string, unknown>) {
    this.child!.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n');
  }

  private request(method: string, params: unknown = {}, timeoutMs = 45_000): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = ++this.next;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`agy 接口响应超时（${method}）`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.send({ id, method, params });
    });
  }

  private async connect() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      const c = this.config();
      if (!c.enabled) throw new Error('Antigravity (agy) 订阅连接未启用');
      if (!existsSync(c.executablePath))
        throw new Error('agy 程序路径已失效，请在设置中重新选择 agy 可执行文件');
      const env = { ...process.env };
      delete env.GEMINI_API_KEY;
      delete env.GOOGLE_API_KEY;
      const cwd = this.workspaceDir();
      const needsCmd = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(c.executablePath);
      const child = needsCmd
        ? spawn(
            process.env.ComSpec || 'cmd.exe',
            [
              '/d',
              '/s',
              '/c',
              `"${c.executablePath}" acp --stdio --include-default-customizations=false`,
            ],
            { cwd, stdio: 'pipe', windowsHide: true, windowsVerbatimArguments: true, env },
          )
        : spawn(
            c.executablePath,
            ['acp', '--stdio', '--include-default-customizations=false'],
            { cwd, stdio: 'pipe', windowsHide: true, env },
          );
      this.child = child;
      let stderr = '';
      const fail = (error: Error) => {
        if (this.child !== child) return;
        this.child = undefined;
        this.ready = undefined;
        this.prewarmed = undefined;
        for (const p of this.pending.values()) p.reject(error);
        this.pending.clear();
        this.events.emit('failure', error);
      };
      child.on('error', (error) => fail(new Error('agy 服务无法启动：' + redact(error.message))));
      child.on('close', (code, signal) =>
        fail(
          new Error(
            `agy 服务已退出（${signal ? '信号 ' + signal : '退出码 ' + code}）${stderr.trim() ? '：' + redact(stderr.trim()) : ''}`,
          ),
        ),
      );
      child.stdin.on('error', (error) =>
        fail(new Error('agy 服务连接中断：' + redact(error.message))),
      );
      child.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk.toString()).slice(-4096);
      });
      createInterface({ input: child.stdout }).on('line', (line) => {
        let m: any;
        try {
          m = JSON.parse(line);
        } catch {
          return;
        }
        if (m.id !== undefined && m.method) {
          this.send({
            id: m.id,
            error: { code: -32601, message: 'Phone Life does not expose tools or approvals' },
          });
          return;
        }
        if (m.id !== undefined) {
          const p = this.pending.get(m.id);
          if (!p) return;
          this.pending.delete(m.id);
          m.error
            ? p.reject(new Error('agy 请求失败：' + String(m.error.message ?? JSON.stringify(m.error))))
            : p.resolve(m.result);
        } else {
          this.events.emit('notification', m);
        }
      });
      const init = await this.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'phone-life', version: '0.8.0' },
      });
      this.imageSupported = init?.agentCapabilities?.promptCapabilities?.image !== false;
      this.audioSupported = init?.agentCapabilities?.promptCapabilities?.audio === true;
      this.serverVersion =
        typeof init?.agentInfo?.version === 'string' ? init.agentInfo.version : null;
    })();
    try {
      await this.ready;
    } catch (e) {
      this.dispose();
      throw e;
    }
  }

  private mapModels(available: unknown): ModelEntry[] {
    if (!Array.isArray(available)) return [];
    const seen = new Set<string>();
    const entries: ModelEntry[] = [];
    for (const item of available) {
      const modelId = typeof (item as any)?.modelId === 'string' ? (item as any).modelId.trim() : '';
      if (!modelId || seen.has(modelId)) continue;
      seen.add(modelId);
      const displayName =
        typeof (item as any)?.name === 'string' && (item as any).name.trim()
          ? (item as any).name.trim()
          : modelId;
      entries.push({
        provider: AGY_PROVIDER_ID,
        model: modelId,
        name: displayName,
        inputModalities: [
          'text',
          ...(this.imageSupported ? ['image'] : []),
          ...(this.audioSupported ? ['audio'] : []),
        ],
        vision: this.imageSupported ? 'supported' : 'unsupported',
        audio: this.audioSupported ? 'supported' : 'unsupported',
      });
    }
    return entries;
  }

  private async discoverModels(): Promise<ModelEntry[]> {
    await this.connect();
    const cwd = this.workspaceDir();
    const session = await this.request('session/new', { cwd, mcpServers: [] });
    const sessionId = session?.sessionId;
    try {
      const entries = this.mapModels(session?.models?.availableModels);
      this.models = entries;
      return entries;
    } finally {
      if (typeof sessionId === 'string' && sessionId) {
        void this.request('session/close', { sessionId }).catch(() => {});
      }
    }
  }

  async status(): Promise<AgySubscriptionStatus> {
    const config = this.config();
    const detectedPath = detectAgyExecutable();
    if (!config.enabled) {
      return { config, signedIn: false, modelCount: 0, version: null, detectedPath };
    }
    const entries = await this.discoverModels();
    return {
      config,
      signedIn: entries.length > 0,
      modelCount: entries.length,
      version: this.serverVersion,
      detectedPath,
    };
  }

  async catalog(): Promise<ModelEntry[]> {
    if (!this.config().enabled) return [];
    if (this.models.length) return this.models;
    return this.discoverModels();
  }

  async resolve(s: Selection): Promise<ModelEntry> {
    const list = this.models.length ? this.models : await this.catalog();
    const entry = list.find((m) => m.provider === s.provider && m.model === s.model);
    if (!entry)
      throw new ModelCallError(
        '当前 Antigravity (agy) 账户未提供所选模型，请在设置中刷新并重新选择',
        'UNKNOWN_MODEL',
      );
    return entry;
  }

  async visionReady(s: Selection | null): Promise<boolean> {
    if (!s) return false;
    try {
      return (await this.resolve(s)).vision === 'supported';
    } catch {
      return false;
    }
  }

  async audioReady(s: Selection | null): Promise<boolean> {
    if (!s) return false;
    try {
      return (await this.resolve(s)).audio === 'supported';
    } catch {
      return false;
    }
  }

  private closePrewarmed() {
    const existing = this.prewarmed;
    this.prewarmed = undefined;
    if (!existing || !this.child) return;
    void existing.promise
      .then((id) => {
        if (id && this.child) void this.request('session/close', { sessionId: id }).catch(() => {});
      })
      .catch(() => {});
  }

  private schedulePrewarm(modelId: string) {
    if (!this.child || this.prewarmed) return;
    const cwd = this.workspaceDir();
    const entry = {
      modelId,
      createdAt: Date.now(),
      promise: (async () => {
        const session = await this.request('session/new', { cwd, mcpServers: [] });
        const id = session?.sessionId;
        if (typeof id !== 'string' || !id) throw new Error('empty prewarmed session');
        if (!this.models.length && session?.models?.availableModels) {
          this.models = this.mapModels(session.models.availableModels);
        }
        await this.request('session/set_model', { sessionId: id, modelId });
        return id;
      })(),
    };
    entry.promise.catch(() => {
      if (this.prewarmed === entry) this.prewarmed = undefined;
    });
    this.prewarmed = entry;
  }

  private async acquireSession(modelId: string): Promise<{ sessionId: string; prewarmed: boolean }> {
    const cached = this.prewarmed;
    if (cached && cached.modelId === modelId && Date.now() - cached.createdAt < 120_000) {
      this.prewarmed = undefined;
      try {
        const id = await cached.promise;
        if (id && this.child) return { sessionId: id, prewarmed: true };
      } catch {
        // Fall back to fresh session creation below.
      }
    } else if (cached) {
      this.closePrewarmed();
    }
    const session = await this.request('session/new', {
      cwd: this.workspaceDir(),
      mcpServers: [],
    });
    const id = session?.sessionId;
    if (!id) throw new ModelCallError('agy 未返回有效会话 ID', 'INVALID_RESPONSE');
    if (!this.models.length && session?.models?.availableModels) {
      this.models = this.mapModels(session.models.availableModels);
    }
    await this.request('session/set_model', { sessionId: id, modelId });
    return { sessionId: id, prewarmed: false };
  }

  async generate(input: GenerationInput): Promise<GenerationResult> {
    const overallStarted = performance.now();
    const context = executionTrace.getStore();
    const timing: Record<string, unknown> = {
      provider: AGY_PROVIDER_ID,
      model: input.selection.model,
      promptChars: input.prompt.length,
      promptBytes: Buffer.byteLength(input.prompt, 'utf8'),
    };
    const record = () => {
      const emit = () =>
        traceStage('model-timing', { ...timing, totalMs: performance.now() - overallStarted });
      if (context) executionTrace.run(context, emit);
      else emit();
    };

    let sessionId: string | undefined;
    try {
      input.signal.throwIfAborted();
      if (
        !Number.isInteger(input.maxOutputTokens) ||
        input.maxOutputTokens < 1 ||
        input.maxOutputTokens > 32768
      )
        throw new ModelCallError('输出 token 上限无效', 'INVALID_OUTPUT_LIMIT');

      const connectStarted = performance.now();
      await this.connect();
      timing.connectMs = performance.now() - connectStarted;

      const resolveStarted = performance.now();
      const model = await this.resolve(input.selection);
      timing.resolveMs = performance.now() - resolveStarted;

      const images = generationImages(input);
      if (images.length && model.vision !== 'supported')
        throw new ModelCallError('所选 Antigravity 模型不支持图片', 'VISION_UNSUPPORTED');
      const audioClips = model.audio === 'supported' ? generationAudioClips(input) : [];

      const instructionHeader = input.jsonOnly
        ? JSON_DECISION_SYSTEM +
          '\n禁止调用任何工具、禁止访问文件系统或执行命令，只依据本次消息与附图直接返回单个完整 JSON 对象。'
        : '你是 Phone Life 的单轮模型接口。禁止调用任何工具、访问文件或执行命令，只返回所请求的正文。';

      const promptBlocks: Array<Record<string, unknown>> = [
        {
          type: 'text',
          text:
            instructionHeader +
            '\n\n' +
            input.prompt +
            `\n本次回答最多 ${input.maxOutputTokens} tokens。`,
        },
      ];
      for (const image of images) {
        promptBlocks.push(
          { type: 'text', text: image.label },
          {
            type: 'image',
            mimeType: 'image/png',
            data: validateScreenshot(image.png),
          },
        );
      }
      for (const clip of audioClips) {
        promptBlocks.push(
          { type: 'text', text: clip.label },
          {
            type: 'audio',
            mimeType: 'audio/wav',
            data: clip.wavBase64,
          },
        );
      }
      timing.imageCount = images.length;
      timing.audioClipCount = audioClips.length;

      const sessionStarted = performance.now();
      const acquired = await this.acquireSession(input.selection.model);
      timing.sessionNewMs = performance.now() - sessionStarted;
      timing.sessionPrewarmed = acquired.prewarmed;
      sessionId = acquired.sessionId;
      input.signal.throwIfAborted();
      // Prewarm one clean empty session for the next turn while this turn streams.
      this.schedulePrewarm(input.selection.model);

      const chunks: string[] = [];
      let sawToolCall = false;
      const turnStarted = performance.now();
      let firstOutput: number | undefined;

      const onNotification = (m: any) => {
        if (m?.method !== 'session/update' || m?.params?.sessionId !== sessionId) return;
        const update = m.params.update;
        if (!update || typeof update !== 'object') return;
        if (update.sessionUpdate === 'tool_call') {
          sawToolCall = true;
          return;
        }
        if (
          update.sessionUpdate === 'agent_message_chunk' &&
          update.content?.type === 'text' &&
          typeof update.content.text === 'string'
        ) {
          firstOutput ??= performance.now();
          chunks.push(update.content.text);
        }
      };

      const onAbort = () => {
        if (sessionId) this.send({ method: 'session/cancel', params: { sessionId } });
      };

      this.events.on('notification', onNotification);
      input.signal.addEventListener('abort', onAbort, { once: true });
      let response: any;
      try {
        response = await this.request(
          'session/prompt',
          { sessionId, prompt: promptBlocks },
          180_000,
        );
      } finally {
        this.events.off('notification', onNotification);
        input.signal.removeEventListener('abort', onAbort);
      }

      const rawUsage = response?.usage;
      const known =
        Number.isFinite(rawUsage?.inputTokens) &&
        rawUsage.inputTokens >= 0 &&
        Number.isFinite(rawUsage?.outputTokens) &&
        rawUsage.outputTokens >= 0;
      const result: GenerationResult = {
        text: chunks.join(''),
        inputTokens: known ? rawUsage.inputTokens : 0,
        outputTokens: known ? rawUsage.outputTokens : 0,
        ...(Number.isFinite(rawUsage?.cachedReadTokens)
          ? { cachedInputTokens: rawUsage.cachedReadTokens }
          : {}),
        ...(Number.isFinite(rawUsage?.cachedWriteTokens)
          ? { cacheWriteInputTokens: rawUsage.cachedWriteTokens }
          : {}),
        ...(Number.isFinite(rawUsage?.thoughtTokens)
          ? { reasoningOutputTokens: rawUsage.thoughtTokens }
          : {}),
        usageKnown: known,
      };
      timing.turnTotalMs = performance.now() - turnStarted;
      timing.firstOutputMs = firstOutput === undefined ? null : firstOutput - turnStarted;
      timing.inputTokens = known ? result.inputTokens : null;
      timing.outputTokens = known ? result.outputTokens : null;

      if (input.signal.aborted || response?.stopReason === 'cancelled') {
        throw new ModelCallError('Antigravity 订阅请求已取消', 'ABORTED', result);
      }
      if (sawToolCall) {
        throw new ModelCallError('模型尝试调用原生工具，未执行手机动作', 'MODEL_RESPONSE_FORMAT', {
          ...result,
          text: '',
        });
      }
      if (response?.stopReason === 'max_tokens') {
        throw new ModelCallError('模型输出被 token 上限截断', 'OUTPUT_TRUNCATED', result);
      }
      if (!result.text.trim()) {
        throw new ModelCallError('模型返回空文本', 'EMPTY_RESPONSE', result);
      }
      const trimmedText = result.text.trim();
      const zeroUsage = { text: '', inputTokens: 0, outputTokens: 0, usageKnown: true };
      if (
        /^⚠?\s*Individual quota reached\b/i.test(trimmedText) ||
        /Please upgrade your subscription to increase your limits/i.test(trimmedText) ||
        isQuotaExhaustedText(trimmedText)
      ) {
        throw new ModelCallError(
          `Antigravity 当前模型（${input.selection.model}）额度已达上限，请切换其他模型或等待额度重置：${redact(trimmedText)}`,
          'QUOTA_EXCEEDED',
          zeroUsage,
        );
      }
      if (
        /User location is not supported for the API use/i.test(trimmedText) ||
        /^⚠\s*FAILED_PRECONDITION\b.*location/i.test(trimmedText)
      ) {
        throw new ModelCallError(
          `Antigravity 接口拒绝当前地区请求，请检查本机代理或出口节点地区：${redact(trimmedText)}`,
          'LOCATION_UNSUPPORTED',
          zeroUsage,
        );
      }
      const upstreamStatus =
        /^⚠\s*(FAILED_PRECONDITION|PERMISSION_DENIED|UNAUTHENTICATED|RESOURCE_EXHAUSTED|UNAVAILABLE|INTERNAL|INVALID_ARGUMENT|DEADLINE_EXCEEDED|NOT_FOUND|ABORTED|UNKNOWN)\s*(?:\(code\s*\d+\))?\s*:/i.exec(
          trimmedText,
        );
      if (upstreamStatus) {
        const statusName = upstreamStatus[1].toUpperCase();
        throw new ModelCallError(
          `Antigravity 接口返回上游错误（${statusName}）：${redact(trimmedText)}`,
          statusName === 'RESOURCE_EXHAUSTED' ? 'QUOTA_EXCEEDED' : 'UPSTREAM_ERROR',
          zeroUsage,
        );
      }
      timing.status = 'completed';
      return result;
    } catch (error) {
      if (input.signal.aborted && !(error instanceof ModelCallError)) {
        throw new ModelCallError('Antigravity 订阅请求已取消', 'ABORTED');
      }
      if (!(error instanceof ModelCallError)) {
        const detail = redact(error instanceof Error ? error.message : String(error));
        if (isQuotaExhaustedText(detail))
          throw new ModelCallError(
            `Antigravity 当前模型（${input.selection.model}）额度不足或已达上限：${detail}`,
            'QUOTA_EXCEEDED',
          );
      }
      throw error;
    } finally {
      if (sessionId && this.child) {
        void this.request('session/close', { sessionId }).catch(() => {});
      }
      record();
    }
  }

  async testConnection(preferredModel: string | undefined, signal: AbortSignal): Promise<AgyTestResult> {
    signal.throwIfAborted();
    const list = await this.catalog();
    if (!list.length)
      throw new Error('未从 Antigravity (agy) 获取到可用模型，请确认已登录 Google 账号');
    const chosen =
      (preferredModel ? list.find((m) => m.model === preferredModel) : undefined) ??
      list.find((m) => /flash/i.test(m.model)) ??
      list[0];
    const started = performance.now();
    const result = await this.generate({
      selection: { provider: AGY_PROVIDER_ID, model: chosen.model },
      prompt: '这是一次连接与视觉测试，请仅回复 OK。',
      ...(chosen.vision === 'supported' ? { screenshot: SYNTHETIC_TEST_PNG } : {}),
      maxOutputTokens: 256,
      signal,
      jsonOnly: false,
    });
    return {
      ok: true,
      model: chosen.model,
      latencyMs: Math.round(performance.now() - started),
      replyPreview: redact(result.text.replace(/\s+/g, ' ').trim()).slice(0, 80),
      supportsImagesTested: chosen.vision === 'supported',
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      usageKnown: result.usageKnown,
    };
  }

  dispose() {
    this.prewarmed = undefined;
    const child = this.child;
    this.child = undefined;
    this.ready = undefined;
    this.models = [];
    for (const p of this.pending.values()) p.reject(new Error('agy 服务已关闭'));
    this.pending.clear();
    if (child) {
      try {
        child.stdin.end();
      } catch {}
      try {
        child.kill();
      } catch {}
    }
  }
}
