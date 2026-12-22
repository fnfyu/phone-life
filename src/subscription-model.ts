import { auditModelInput } from './model-input-audit.js';
import { executionTrace, traceStage } from './execution-trace.js';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';
import { mkdirSync, existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { Store, redact } from './store.js';
import { isQuotaExhaustedText } from './model-errors.js';
import {
  ModelCallError,
  generationImages,
  JSON_DECISION_SYSTEM,
  type GenerationInput,
  type GenerationResult,
  type ModelEntry,
} from './model.js';
import { validateScreenshot } from './vision-model.js';
import type { Selection } from './types.js';

export interface SubscriptionConfig {
  enabled: boolean;
  executablePath: string;
}

function codexErrorKind(error: any): string {
  const info =
    error?.codexErrorInfo ??
    error?.rpcError?.data?.codexErrorInfo ??
    error?.rpcError?.codexErrorInfo;
  if (typeof info === 'string') return info;
  if (info && typeof info === 'object') {
    const keys = Object.keys(info);
    if (keys.length === 1) return keys[0];
  }
  return '';
}

export function classifyCodexModelError(error: unknown, usage: GenerationResult): ModelCallError {
  if (error instanceof ModelCallError) return error;
  const value = (error ?? {}) as any;
  const kind = codexErrorKind(value);
  const message = typeof value.message === 'string' ? value.message : String(error ?? '');
  const extra =
    typeof value.additionalDetails === 'string'
      ? value.additionalDetails
      : typeof value.rpcError?.data?.additionalDetails === 'string'
        ? value.rpcError.data.additionalDetails
        : '';
  const raw = [message, extra].filter(Boolean).join('；');
  const quota =
    ['usageLimitExceeded', 'rateLimitExceeded'].includes(kind) ||
    isQuotaExhaustedText(raw) ||
    isQuotaExhaustedText(kind);
  const detail = redact(raw.trim()).slice(0, 600);
  return new ModelCallError(
    quota
      ? `ChatGPT 订阅额度不足或已达上限：${detail}`
      : '订阅模型未完成：' + detail,
    quota ? 'QUOTA_EXCEEDED' : 'SUBSCRIPTION_REQUEST_FAILED',
    { ...usage, text: '' },
  );
}
export class SubscriptionModel {
  private child?: ChildProcessWithoutNullStreams;
  private ready?: Promise<void>;
  private next = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private events = new EventEmitter();
  private models: ModelEntry[] = [];
  private disabledMcp: Record<string, { enabled: false }> = {};
  constructor(private readonly store: Store) {}
  config(): SubscriptionConfig {
    return this.store.get('subscriptionConfig') ?? { enabled: false, executablePath: '' };
  }
  save(value: unknown) {
    const c = value as SubscriptionConfig;
    if (
      !c ||
      typeof c.enabled !== 'boolean' ||
      typeof c.executablePath !== 'string' ||
      (c.enabled &&
        (!isAbsolute(c.executablePath) ||
          !existsSync(c.executablePath) ||
          !/^codex(?:\.exe)?$/i.test(c.executablePath.split(/[\\/]/).at(-1)!)))
    )
      throw new Error('请选择官方 Codex 可执行文件的绝对路径');
    this.dispose();
    this.store.set('subscriptionConfig', { enabled: c.enabled, executablePath: c.executablePath });
    return this.config();
  }
  private send(value: unknown) {
    this.child!.stdin.write(JSON.stringify(value) + '\n');
  }
  private request(method: string, params: unknown = {}): Promise<any> {
    return new Promise((resolve, reject) => {
      const id = ++this.next;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Codex 接口响应超时'));
      }, 30000);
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
      if (!c.enabled) throw new Error('ChatGPT 订阅连接未启用');
      if (!existsSync(c.executablePath))
        throw new Error('Codex 程序路径已失效，请在设置中重新选择 Codex 可执行文件');
      const env = { ...process.env };
      delete env.OPENAI_API_KEY;
      delete env.CODEX_API_KEY;
      const child = spawn(
        c.executablePath,
        [
          'app-server',
          '--stdio',
          '-c',
          'forced_login_method="chatgpt"',
          '-c',
          'model_provider="openai"',
        ],
        { stdio: 'pipe', windowsHide: true, env },
      );
      this.child = child;
      let stderr = '';
      const fail = (error: Error) => {
        if (this.child !== child) return;
        this.child = undefined;
        this.ready = undefined;
        for (const p of this.pending.values()) p.reject(error);
        this.pending.clear();
        this.events.emit('failure', error);
      };
      child.on('error', (error) => fail(new Error('Codex 服务无法启动：' + redact(error.message))));
      child.on('close', (code, signal) =>
        fail(
          new Error(
            `Codex 服务已退出（${signal ? '信号 ' + signal : '退出码 ' + code}）${stderr.trim() ? '：' + redact(stderr.trim()) : ''}`,
          ),
        ),
      );
      child.stdin.on('error', (error) =>
        fail(new Error('Codex 服务连接中断：' + redact(error.message))),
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
          if (m.error) {
            const error = Object.assign(
              new Error('Codex 请求失败：' + String(m.error.message)),
              { rpcError: m.error },
            );
            p.reject(error);
          } else p.resolve(m.result);
        } else this.events.emit('notification', m);
      });
      await this.request('initialize', {
        clientInfo: { name: 'phone_life', title: 'Phone Life', version: '0.8.0' },
        capabilities: { experimentalApi: true },
      });
      this.send({ method: 'initialized', params: {} });
      const settings = await this.request('config/read', { includeLayers: false });
      this.disabledMcp = Object.fromEntries(
        Object.keys(settings.config?.mcp_servers ?? {}).map((name) => [name, { enabled: false }]),
      );
    })();
    try {
      await this.ready;
    } catch (e) {
      this.dispose();
      throw e;
    }
  }
  async status() {
    await this.connect();
    const result = await this.request('account/read', { refreshToken: false });
    return {
      config: this.config(),
      signedIn: result.account?.type === 'chatgpt',
      plan: result.account?.planType ?? null,
    };
  }
  async login() {
    await this.connect();
    const result = await this.request('account/login/start', { type: 'chatgpt' });
    return { authUrl: result.authUrl };
  }
  async catalog(): Promise<ModelEntry[]> {
    if (!this.config().enabled) return [];
    if (!(await this.status()).signedIn) return [];
    const rows: any[] = [];
    let cursor: string | null = null;
    do {
      const page = await this.request('model/list', { includeHidden: false, limit: 100, cursor });
      rows.push(...page.data);
      cursor = page.nextCursor ?? null;
    } while (cursor);
    this.models = rows.map((m) => ({
      provider: 'openai-codex',
      model: m.model,
      name: m.displayName,
      inputModalities: m.inputModalities ?? ['text', 'image'],
      vision: (m.inputModalities ?? ['text', 'image']).includes('image')
        ? 'supported'
        : 'unsupported',
    }));
    return this.models;
  }
  async resolve(s: Selection) {
    const entry = (this.models.length ? this.models : await this.catalog()).find(
      (m) => m.provider === s.provider && m.model === s.model,
    );
    if (!entry)
      throw new ModelCallError(
        '当前 ChatGPT 账户未提供所选模型，请在设置中重新选择',
        'UNKNOWN_MODEL',
      );
    return entry;
  }
  async visionReady(s: Selection | null) {
    return s ? (await this.resolve(s)).vision === 'supported' : false;
  }
  async generate(input: GenerationInput): Promise<GenerationResult> {
    const overallStarted = performance.now(),
      context = executionTrace.getStore(),
      timing: Record<string, unknown> = {
        provider: 'openai-codex',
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
        throw new ModelCallError('所选订阅模型不支持图片', 'VISION_UNSUPPORTED');
      const content: any[] = [
        {
          type: 'text',
          text: input.prompt + `\n本次回答最多 ${input.maxOutputTokens} tokens。`,
          text_elements: [],
        },
      ];
      for (const image of images)
        content.push(
          { type: 'text', text: image.label, text_elements: [] },
          {
            type: 'image',
            url: 'data:image/png;base64,' + validateScreenshot(image.png),
            ...(image.source === 'current-phone-screen' || image.originalDetail
              ? { detail: 'original' }
              : {}),
          },
        );
      timing.imageCount = images.length;
      timing.inputTextBytes = content
        .filter((c) => c.type === 'text')
        .reduce((sum, c) => sum + Buffer.byteLength(c.text, 'utf8'), 0);
      const threadStarted = performance.now();
      const cwd = join(this.store.directory, 'model-workspace');
      mkdirSync(cwd, { recursive: true });
      const threadRequest = {
        model: input.selection.model,
        modelProvider: 'openai',
        cwd,
        approvalPolicy: 'never',
        sandbox: 'read-only',
        ephemeral: true,
        environments: [],
        selectedCapabilityRoots: [],
        dynamicTools: [],
        baseInstructions:
          '你是 Phone Life 的单轮模型接口。只根据用户提供的资料回答。所有手机动作只作为 JSON 数据返回给应用，禁止使用任何工具、访问文件、执行命令或委派其他代理。',
        developerInstructions: input.jsonOnly
          ? JSON_DECISION_SYSTEM
          : '只返回所请求的正文，不使用工具。',
        config: {
          'skills.include_instructions': false,
          'features.skill_search': false,
          'features.plugins': false,
          mcp_servers: this.disabledMcp,
          notify: [],
          project_doc_max_bytes: 0,
          web_search: 'disabled',
          'features.shell_tool': false,
          'features.unified_exec': false,
          'features.apps': false,
          'features.hooks': false,
          'features.multi_agent': false,
          'features.view_image': false,
          'features.code_mode_host': false,
        },
      };
      const turnRequest = {
        input: content,
        effort: 'low',
        ...(input.outputSchema ? { outputSchema: input.outputSchema } : {}),
      };
      auditModelInput(this.store, input, { threadStart: threadRequest, turnStart: turnRequest });
      const started = await this.request('thread/start', threadRequest);
      timing.threadStartMs = performance.now() - threadStarted;
      const threadId = started.thread.id;
      let usage: GenerationResult = {
        text: '',
        inputTokens: 0,
        outputTokens: 0,
        usageKnown: false,
      };
      const messages = new Map<string, { text: string; phase: string }>();
      return await new Promise<GenerationResult>((resolve, reject) => {
        const turnStarted = performance.now();
        let firstOutput: number | undefined,
          firstAnswer: number | undefined,
          firstReasoning: number | undefined;
        timing.status = 'pending';
        const interrupt = () => {
          void this.request('turn/interrupt', { threadId, turnId }).catch(() => {});
        };
        let turnId: string | undefined;
        const cleanup = () => {
          clearTimeout(timer);
          this.events.off('notification', onEvent);
          this.events.off('failure', onFailure);
          input.signal.removeEventListener('abort', onAbort);
          void this.request('thread/unsubscribe', { threadId }).catch(() => {});
        };
        const finishTiming = (status: string) => {
          timing.status = status;
          timing.turnTotalMs = performance.now() - turnStarted;
          timing.firstOutputMs = firstOutput === undefined ? null : firstOutput - turnStarted;
          timing.generationAfterFirstOutputMs =
            firstOutput === undefined ? null : performance.now() - firstOutput;
          timing.firstAnswerMs = firstAnswer === undefined ? null : firstAnswer - turnStarted;
          timing.firstReasoningMs =
            firstReasoning === undefined ? null : firstReasoning - turnStarted;
          timing.cachedInputTokens = usage.cachedInputTokens ?? null;
          timing.cacheWriteInputTokens = usage.cacheWriteInputTokens ?? null;
          timing.reasoningOutputTokens = usage.reasoningOutputTokens ?? null;
          timing.inputTokens = usage.usageKnown ? usage.inputTokens : null;
          timing.outputTokens = usage.usageKnown ? usage.outputTokens : null;
        };
        const fail = (e: Error) => {
          finishTiming('failed');
          cleanup();
          reject(e);
        };
        const onFailure = (e: Error) => fail(e);
        const onAbort = () => {
          interrupt();
          fail(new ModelCallError('订阅请求已取消', 'ABORTED', usage));
        };
        const onEvent = (m: any) => {
          const p = m.params;
          if (p?.threadId !== threadId) return;
          if (
            firstAnswer === undefined &&
            (m.method === 'item/agentMessage/delta' ||
              (m.method === 'item/completed' && p.item?.type === 'agentMessage'))
          )
            firstAnswer = performance.now();
          if (
            firstReasoning === undefined &&
            ['item/reasoning/textDelta', 'item/reasoning/summaryTextDelta'].includes(m.method)
          )
            firstReasoning = performance.now();
          if (
            firstOutput === undefined &&
            ([
              'item/agentMessage/delta',
              'item/reasoning/textDelta',
              'item/reasoning/summaryTextDelta',
            ].includes(m.method) ||
              (m.method === 'item/completed' && p.item?.type === 'agentMessage'))
          )
            firstOutput = performance.now();
          if (m.method === 'thread/tokenUsage/updated') {
            const u = p.tokenUsage?.last;
            if (u && Number.isFinite(u.inputTokens) && Number.isFinite(u.outputTokens))
              usage = {
                ...usage,
                inputTokens: u.inputTokens,
                outputTokens: u.outputTokens,
                usageKnown: true,
                ...Object.fromEntries(
                  ['cachedInputTokens', 'cacheWriteInputTokens', 'reasoningOutputTokens']
                    .filter((k) => Number.isFinite(u[k]) && u[k] >= 0)
                    .map((k) => [k, u[k]]),
                ),
              };
          }
          if (m.method === 'item/completed' && p.item?.type === 'agentMessage')
            messages.set(p.item.id, { text: p.item.text, phase: p.item.phase });
          if (
            m.method === 'item/started' &&
            [
              'commandExecution',
              'fileChange',
              'mcpToolCall',
              'dynamicToolCall',
              'webSearch',
              'collabAgentToolCall',
            ].includes(p.item?.type)
          ) {
            interrupt();
            fail(
              new ModelCallError(
                '订阅模型尝试使用原生工具，未交付手机动作',
                'MODEL_RESPONSE_FORMAT',
                usage,
              ),
            );
            return;
          }
          if (m.method === 'turn/completed') {
            const rows = [...messages.values()],
              final = rows.findLast((r) => r.phase === 'final_answer') ?? rows.at(-1);
            usage = { ...usage, text: final?.text ?? '' };
            if (p.turn.status !== 'completed') {
              fail(
                classifyCodexModelError(p.turn.error ?? { message: p.turn.status }, usage),
              );
              return;
            }
            if (!usage.text.trim()) {
              fail(new ModelCallError('订阅模型返回空文本', 'EMPTY_RESPONSE', usage));
              return;
            }
            if (usage.usageKnown && usage.outputTokens > input.maxOutputTokens) {
              fail(new ModelCallError('订阅回复超过输出预算', 'OUTPUT_TRUNCATED', usage));
              return;
            }
            finishTiming('completed');
            cleanup();
            resolve(usage);
          }
        };
        const timer = setTimeout(() => {
          interrupt();
          fail(new ModelCallError('订阅模型请求超时', 'MODEL_TIMEOUT', usage));
        }, 180000);
        this.events.on('notification', onEvent);
        this.events.on('failure', onFailure);
        input.signal.addEventListener('abort', onAbort, { once: true });
        if (input.signal.aborted) {
          onAbort();
          return;
        }
        void this.request('turn/start', { threadId, ...turnRequest })
          .then((r) => {
            timing.turnStartAckMs = performance.now() - turnStarted;
            turnId = r.turn.id;
            if (input.signal.aborted) interrupt();
          })
          .catch((error) => fail(classifyCodexModelError(error, usage)));
      });
    } finally {
      record();
    }
  }
  dispose() {
    const child = this.child;
    this.child = undefined;
    this.ready = undefined;
    this.models = [];
    for (const p of this.pending.values()) p.reject(new Error('订阅连接已关闭'));
    this.pending.clear();
    this.events.emit('failure', new Error('订阅连接已关闭'));
    if (child) {
      child.stdin.end();
      child.kill();
    }
  }
}
