import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { isLoopbackHost } from './direct-http.js';
import type { DirectModel, ProviderConfig } from './direct-model.js';
import {
  ModelCallError,
  type GenerationInput,
  type GenerationResult,
  type ModelEntry,
} from './model.js';
import { Store, redact } from './store.js';
import type { Selection } from './types.js';

export const API_SUBSCRIPTION_PROVIDER_ID = 'api-subscription';
const DEFAULT_GATEWAY_PORT = 8326;

export interface ApiSubscriptionConfig {
  enabled: boolean;
  endpoint: string;
  apiKeyEnv: string;
  timeoutMs: number;
}
export type ApiSubscriptionUpdate = ApiSubscriptionConfig & {
  apiKey?: string;
  clearApiKey?: boolean;
};
export type ApiSubscriptionKeySource = 'env' | 'saved' | 'get-it-for-free' | 'none';
export interface ApiSubscriptionStatus {
  config: ApiSubscriptionConfig;
  hasApiKey: boolean;
  keySource: ApiSubscriptionKeySource;
  gatewayEndpoint: string;
  gatewayAvailable: boolean;
  models: ModelEntry[];
  error?: string;
}

function dshHome(): string {
  const override = process.env.DSH_HOME?.trim();
  return override ? resolve(override) : join(homedir(), '.dsh');
}

function gatewayPort(): number {
  try {
    const settings = JSON.parse(
      readFileSync(join(dshHome(), 'get-it-for-free', 'settings.json'), 'utf8'),
    );
    const port = Number(settings?.forward?.port);
    if (settings?.forward?.enabled === true && Number.isInteger(port) && port > 0 && port <= 65535)
      return port;
  } catch {}
  return DEFAULT_GATEWAY_PORT;
}

export function getItForFreeGatewaySuggestion(): { endpoint: string; available: boolean } {
  const keyPath = join(dshHome(), 'openai-gateway', 'api-key');
  let available = false;
  try {
    const key = readFileSync(keyPath, 'utf8').trim();
    available = key.length > 0 && key.length <= 4096;
  } catch {}
  return { endpoint: `http://127.0.0.1:${gatewayPort()}/v1`, available };
}

function localGatewayKey(): string | undefined {
  try {
    const key = readFileSync(join(dshHome(), 'openai-gateway', 'api-key'), 'utf8').trim();
    return key && key.length <= 4096 ? key : undefined;
  } catch {
    return undefined;
  }
}

function isLocalGatewayEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
    return isLoopbackHost(url.hostname) && port === gatewayPort() && /^\/v1\/?$/.test(url.pathname);
  } catch {
    return false;
  }
}

export function validateApiSubscription(input: unknown): ApiSubscriptionUpdate {
  const p = input as Partial<ApiSubscriptionUpdate> | null;
  if (!p || typeof p !== 'object' || Array.isArray(p))
    throw new Error('API 订阅设置格式无效');
  if (typeof p.enabled !== 'boolean') throw new Error('API 订阅开关无效');
  if (typeof p.endpoint !== 'string' || p.endpoint.length > 2000) throw new Error('API 地址无效');
  let url: URL;
  try {
    url = new URL(p.endpoint.trim());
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
  const apiKeyEnv = p.apiKeyEnv ?? '';
  if (
    typeof apiKeyEnv !== 'string' ||
    apiKeyEnv.length > 128 ||
    (apiKeyEnv !== '' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv))
  )
    throw new Error('密钥环境变量名称无效');
  const timeoutMs = p.timeoutMs ?? 180000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 180000)
    throw new Error('请求超时须为1000至180000毫秒');
  if (
    p.apiKey !== undefined &&
    (typeof p.apiKey !== 'string' || !p.apiKey || p.apiKey.length > 4096 || p.apiKey.trim() !== p.apiKey)
  )
    throw new Error('API 密钥格式无效');
  if (p.clearApiKey !== undefined && typeof p.clearApiKey !== 'boolean')
    throw new Error('清除密钥选项无效');
  return {
    enabled: p.enabled,
    endpoint: url.href.replace(/\/$/, ''),
    apiKeyEnv,
    timeoutMs,
    ...(p.apiKey ? { apiKey: p.apiKey } : {}),
    ...(p.clearApiKey === true ? { clearApiKey: true } : {}),
  };
}

function errorDetail(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) return '';
  try {
    const parsed = JSON.parse(trimmed);
    const message =
      parsed?.error?.message ??
      parsed?.message ??
      (typeof parsed?.error === 'string' ? parsed.error : '');
    return redact(String(message || '').replace(/\s+/g, ' ').trim()).slice(0, 240);
  } catch {
    return redact(trimmed.replace(/\s+/g, ' ').trim()).slice(0, 240);
  }
}

function parseModels(body: string): ModelEntry[] {
  let parsed: any;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new ModelCallError('API 未返回有效的模型目录 JSON', 'INVALID_RESPONSE');
  }
  if (!Array.isArray(parsed?.data))
    throw new ModelCallError('API 模型目录缺少 data 列表', 'INVALID_RESPONSE');
  const seen = new Set<string>();
  const entries: ModelEntry[] = [];
  for (const raw of parsed.data) {
    const row = typeof raw === 'string' ? { id: raw } : raw;
    const id = typeof row?.id === 'string' ? row.id.trim() : '';
    if (!id || id.length > 240 || /[\x00-\x1f\x7f]/.test(id) || seen.has(id)) continue;
    seen.add(id);
    const rawName =
      typeof row.name === 'string'
        ? row.name
        : typeof row.display_name === 'string'
          ? row.display_name
          : typeof row.displayName === 'string'
            ? row.displayName
            : '';
    const name = rawName.trim().slice(0, 240) || id;
    const modalities = Array.isArray(row.input)
      ? row.input
      : Array.isArray(row.input_modalities)
        ? row.input_modalities
        : Array.isArray(row.inputModalities)
          ? row.inputModalities
          : Array.isArray(row.modalities)
            ? row.modalities
            : [];
    const images = modalities.includes('image') || row.vision === 'supported';
    const audio = modalities.includes('audio') || row.audio === 'supported';
    entries.push({
      provider: API_SUBSCRIPTION_PROVIDER_ID,
      model: id,
      name,
      inputModalities: [
        'text',
        ...(images ? ['image'] : []),
        ...(audio ? ['audio'] : []),
      ],
      vision: images ? 'supported' : 'unsupported',
      audio: audio ? 'supported' : 'unsupported',
    });
  }
  return entries;
}

/** OpenAI-compatible API subscription: one URL + key, models discovered from /models. */
export class ApiSubscriptionModel {
  private models: ModelEntry[] = [];
  private loaded = false;
  private revision = 0;
  constructor(
    private readonly store: Store,
    private readonly transport: Pick<DirectModel, 'completeWithProvider'>,
  ) {}

  private suggestion() {
    return getItForFreeGatewaySuggestion();
  }
  config(): ApiSubscriptionConfig {
    return (
      this.store.get<ApiSubscriptionConfig>('apiSubscriptionConfig') ?? {
        enabled: false,
        endpoint: this.suggestion().endpoint,
        apiKeyEnv: '',
        timeoutMs: 180000,
      }
    );
  }
  connectionState() {
    const config = this.config();
    return {
      enabled: config.enabled,
      hasCredential:
        Boolean(this.keyInfo(config).key) || isLoopbackHost(new URL(config.endpoint).hostname),
    };
  }
  private keyPath() {
    return join(this.store.directory, 'api-subscription-key.json');
  }
  private savedKey(): string | undefined {
    const file = this.keyPath();
    if (!existsSync(file)) return undefined;
    const value = JSON.parse(readFileSync(file, 'utf8'));
    if (!value || typeof value.key !== 'string') throw new Error('API 订阅密钥文件格式无效');
    return value.key || undefined;
  }
  private keyInfo(config: ApiSubscriptionConfig): { key?: string; source: ApiSubscriptionKeySource } {
    if (config.apiKeyEnv && process.env[config.apiKeyEnv])
      return { key: process.env[config.apiKeyEnv], source: 'env' };
    const saved = this.savedKey();
    if (saved) return { key: saved, source: 'saved' };
    if (isLocalGatewayEndpoint(config.endpoint)) {
      const key = localGatewayKey();
      if (key) return { key, source: 'get-it-for-free' };
    }
    return { source: 'none' };
  }
  save(input: unknown): ApiSubscriptionConfig {
    const { apiKey, clearApiKey, ...config } = validateApiSubscription(input);
    const old = this.savedKey();
    const next = apiKey ?? (clearApiKey ? undefined : old);
    const file = this.keyPath();
    if (next) {
      const temp = file + '.' + randomUUID() + '.tmp';
      writeFileSync(temp, JSON.stringify({ key: next }), { encoding: 'utf8', mode: 0o600 });
      renameSync(temp, file);
    } else if (existsSync(file)) unlinkSync(file);
    this.store.set('apiSubscriptionConfig', config);
    this.models = [];
    this.loaded = false;
    this.revision += 1;
    return this.config();
  }

  private async discover(): Promise<ModelEntry[]> {
    const config = this.config();
    const { key } = this.keyInfo(config);
    const target = new URL(config.endpoint + '/models');
    if (!key && !isLoopbackHost(target.hostname))
      throw new ModelCallError('请先填写 API Key，或设置对应环境变量', 'MISSING_CREDENTIAL');
    const revision = this.revision;
    const timeout = AbortSignal.timeout(Math.min(config.timeoutMs, 30000));
    let response: Response;
    try {
      response = await fetch(target, {
        method: 'GET',
        redirect: 'error',
        signal: timeout,
        headers: {
          Accept: 'application/json',
          ...(key ? { Authorization: 'Bearer ' + key } : {}),
        },
      });
    } catch (error) {
      if (timeout.aborted)
        throw new ModelCallError('读取 API 模型目录超时，请检查 API 地址与网络', 'MODEL_CONNECTION_ERROR');
      const cause = redact(
        ((error as { cause?: { message?: string } })?.cause?.message || String(error)).trim(),
      ).slice(0, 160);
      throw new ModelCallError(
        cause ? `读取 API 模型目录失败：${cause}` : '读取 API 模型目录失败',
        'MODEL_CONNECTION_ERROR',
      );
    }
    const body = await response.text();
    if (body.length > 2 * 1024 * 1024)
      throw new ModelCallError('API 模型目录超过 2 MiB', 'INVALID_RESPONSE');
    if (!response.ok) {
      const detail = errorDetail(body);
      throw new ModelCallError(
        `API 模型目录 HTTP ${response.status}${detail ? '：' + detail : ''}`,
        'MODEL_HTTP_' + response.status,
      );
    }
    const models = parseModels(body);
    if (revision !== this.revision) return this.catalog();
    this.models = models;
    this.loaded = true;
    return models;
  }

  async status(): Promise<ApiSubscriptionStatus> {
    const config = this.config();
    const keys = this.keyInfo(config);
    const gateway = this.suggestion();
    const base = {
      config,
      hasApiKey: Boolean(keys.key),
      keySource: keys.source,
      gatewayEndpoint: gateway.endpoint,
      gatewayAvailable: gateway.available,
    };
    if (!config.enabled) return { ...base, models: [] };
    try {
      const models = await this.discover();
      return { ...base, models };
    } catch (error) {
      return {
        ...base,
        models: this.models,
        error: redact(error instanceof Error ? error.message : String(error)),
      };
    }
  }
  async catalog(): Promise<ModelEntry[]> {
    if (!this.config().enabled) return [];
    if (this.loaded) return this.models;
    return this.discover();
  }
  async resolve(selection: Selection): Promise<ModelEntry> {
    const entry = (await this.catalog()).find(
      (model) =>
        model.provider === selection?.provider && model.model === selection?.model,
    );
    if (!entry)
      throw new ModelCallError(
        'API 订阅当前未提供所选模型，请刷新模型目录后重新选择',
        'UNKNOWN_MODEL',
      );
    return entry;
  }
  async visionReady(selection: Selection | null): Promise<boolean> {
    if (!selection) return false;
    try {
      return (await this.resolve(selection)).vision === 'supported';
    } catch {
      return false;
    }
  }
  async audioReady(selection: Selection | null): Promise<boolean> {
    if (!selection) return false;
    try {
      return (await this.resolve(selection)).audio === 'supported';
    } catch {
      return false;
    }
  }
  async generate(input: GenerationInput): Promise<GenerationResult> {
    input.signal.throwIfAborted();
    const config = this.config();
    if (!config.enabled) throw new ModelCallError('API 订阅连接未启用', 'UNKNOWN_MODEL');
    const model = await this.resolve(input.selection);
    const { key } = this.keyInfo(config);
    const provider: ProviderConfig = {
      id: API_SUBSCRIPTION_PROVIDER_ID,
      name: 'API 订阅',
      endpoint: config.endpoint,
      model: model.model,
      supportsImages: model.vision === 'supported',
      supportsAudio: model.audio === 'supported',
      apiKeyEnv: '',
      timeoutMs: config.timeoutMs,
    };
    return (await this.transport.completeWithProvider(provider, key, input)).result;
  }
  dispose() {
    this.revision += 1;
    this.models = [];
    this.loaded = false;
  }
}
