import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { extname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AssetLibrary } from './assets.js';
import type { Store } from './store.js';
import type { Config } from './types.js';

const PACKAGE_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const COVER_AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.flac', '.ogg', '.opus', '.aac']);

const SPEECH_KEY_ID = '__character_voice_speech__';
const SINGING_KEY_ID = '__character_voice_singing__';
const LEGACY_KEY_ID = '__character_voice__';
const CACHE_STORE_KEY = 'characterVoiceCacheV1';
const LAST_ERRORS_STORE_KEY = 'characterVoiceLastErrorsV1';
const MAX_AUDIO_BYTES = 16 * 1024 * 1024;
const AUTO_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;

export type CharacterVoiceScope = 'speech' | 'singing';

export const VALID_EMOTIONS = [
  'happy',
  'sad',
  'angry',
  'fearful',
  'disgusted',
  'surprised',
  'calm',
] as const;
export type CharacterEmotion = (typeof VALID_EMOTIONS)[number];

export type CharacterVoiceErrorKind =
  | 'quota_exhausted'
  | 'rate_limited'
  | 'auth_failed'
  | 'content_blocked'
  | 'not_found'
  | 'busy'
  | 'out_of_memory'
  | 'upstream_error'
  | 'unavailable';

export interface SingRequest {
  title: string;
  lyrics?: string;
  style?: string;
  songQuery?: string;
  sourceAssetId?: string;
  pitchShift?: number;
  keepAccompaniment?: boolean;
}

export interface CharacterAudio {
  data: Buffer;
  filename: string;
  durationMs: number | null;
  model: string;
  provider: string;
}

export interface CharacterVoiceCacheEntry {
  key: string;
  kind: 'speech' | 'song';
  assetId: string;
  title: string;
  textPreview: string;
  style?: string;
  provider: string;
  model: string;
  voiceId?: string;
  emotion?: string;
  durationMs: number | null;
  createdAt: string;
  lastUsedAt: string;
  hitCount: number;
}

interface CharacterVoiceCacheState {
  entries: CharacterVoiceCacheEntry[];
  lastCleanupAt: string | null;
  totalHits?: number;
}

export interface CharacterVoiceErrorRecord {
  kind: CharacterVoiceErrorKind;
  capability: CharacterVoiceScope;
  provider: string;
  upstreamCode: string | number | null;
  upstreamStatus: number | null;
  message: string;
  userExplanationHint: string;
  at: string;
}

interface CharacterVoiceErrorsState {
  speech: CharacterVoiceErrorRecord | null;
  singing: CharacterVoiceErrorRecord | null;
}

export type CharacterVoiceGenerationResult =
  | {
      ok: true;
      status: 'generated' | 'cached';
      cached: boolean;
      capability: CharacterVoiceScope;
      provider: string;
      assetId: string;
      title: string;
      durationMs: number | null;
      model: string;
      shareable: true;
      hint: string;
    }
  | {
      ok: false;
      status: CharacterVoiceErrorKind;
      capability: CharacterVoiceScope;
      provider: string;
      upstreamCode: string | number | null;
      upstreamStatus: number | null;
      message: string;
      userExplanationHint: string;
    };

export class UpstreamVoiceError extends Error {
  constructor(
    readonly kind: CharacterVoiceErrorKind,
    message: string,
    readonly upstreamCode: string | number | null = null,
    readonly upstreamStatus: number | null = null,
  ) {
    super(message);
    this.name = 'UpstreamVoiceError';
  }
}

function readLocalKeys(directory: string): Record<string, string> {
  const file = join(directory, 'provider-keys.json');
  if (!existsSync(file)) return Object.create(null) as Record<string, string>;
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value))
      return Object.create(null) as Record<string, string>;
    const out: Record<string, string> = Object.create(null);
    for (const [k, v] of Object.entries(value)) if (typeof v === 'string') out[k] = v;
    return out;
  } catch {
    return Object.create(null) as Record<string, string>;
  }
}

function keySlot(scope: CharacterVoiceScope): string {
  return scope === 'speech' ? SPEECH_KEY_ID : SINGING_KEY_ID;
}

export function saveCharacterVoiceKey(
  directory: string,
  scope: CharacterVoiceScope,
  apiKey: string | null,
): boolean {
  const keys = readLocalKeys(directory);
  const trimmed = typeof apiKey === 'string' ? apiKey.trim() : '';
  const slot = keySlot(scope);
  if (trimmed) {
    if (trimmed.length > 512 || /[\u0000-\u001f]/.test(trimmed))
      throw new Error('声音服务 API Key 格式无效');
    keys[slot] = trimmed;
  } else {
    delete keys[slot];
  }
  const file = join(directory, 'provider-keys.json');
  const temp = file + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, JSON.stringify(keys), { encoding: 'utf8', mode: 0o600 });
  renameSync(temp, file);
  return !!trimmed;
}

export function characterVoiceKeySource(
  c: Pick<Config, 'characterVoice'>,
  scope: CharacterVoiceScope,
  directory?: string,
): 'env' | 'saved' | 'none' {
  const envName =
    scope === 'speech' ? c.characterVoice.speechApiKeyEnv : c.characterVoice.singingApiKeyEnv;
  const envVal = process.env[envName];
  if (typeof envVal === 'string' && envVal.trim()) return 'env';
  if (directory) {
    const local = readLocalKeys(directory);
    const saved = local[keySlot(scope)] ?? local[LEGACY_KEY_ID];
    if (typeof saved === 'string' && saved.trim()) return 'saved';
  }
  return 'none';
}

export function characterVoiceKey(
  c: Pick<Config, 'characterVoice'>,
  scope: CharacterVoiceScope,
  directory?: string,
): string | undefined {
  const envName =
    scope === 'speech' ? c.characterVoice.speechApiKeyEnv : c.characterVoice.singingApiKeyEnv;
  const envVal = process.env[envName];
  if (typeof envVal === 'string' && envVal.trim()) return envVal.trim();
  if (directory) {
    const local = readLocalKeys(directory);
    const saved = local[keySlot(scope)] ?? local[LEGACY_KEY_ID];
    if (typeof saved === 'string' && saved.trim()) return saved.trim();
  }
  return undefined;
}

export function classifyUpstreamVoiceError(
  httpStatus: number | null,
  upstreamCode: string | number | null,
  rawMessage: string,
): CharacterVoiceErrorKind {
  const msg = rawMessage || '';
  const codeStr = upstreamCode === null || upstreamCode === undefined ? '' : String(upstreamCode);
  if (
    httpStatus === 402 ||
    upstreamCode === 402 ||
    upstreamCode === 1008 ||
    upstreamCode === 2038 ||
    /^(?:Arrearage|QuotaExhausted|AllocationQuota\.FreeTierOnly|InsufficientBalance)$/i.test(
      codeStr,
    ) ||
    /arrearage|insufficient|balance|quota|credit|out of funds|payment required|余额不足|欠费|额度不足|额度不够|积分不足|配额|用尽|exhausted|recharge|充值/i.test(
      msg,
    )
  )
    return 'quota_exhausted';
  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    upstreamCode === 401 ||
    upstreamCode === 403 ||
    upstreamCode === 1004 ||
    upstreamCode === 2049 ||
    /^(?:InvalidApiKey|Unauthorized|AccessDenied)$/i.test(codeStr) ||
    /invalid.?api.?key|unauthorized|authentication|forbidden|鉴权|密钥无效|api.?key/i.test(msg)
  )
    return 'auth_failed';
  if (
    httpStatus === 429 ||
    upstreamCode === 429 ||
    upstreamCode === 1002 ||
    upstreamCode === 2056 ||
    /^Throttling/i.test(codeStr) ||
    /rate.?limit|throttl|too many requests|频繁|限流|并发/i.test(msg)
  )
    return 'rate_limited';
  if (
    upstreamCode === 1026 ||
    upstreamCode === 1027 ||
    /^(?:DataInspectionFailed|SENSITIVE_WORD_ERROR)$/i.test(codeStr) ||
    /sensitive|content.?filter|policy|data.?inspection|违规|敏感|审核未通过/i.test(msg)
  )
    return 'content_blocked';
  return 'upstream_error';
}

function explanationHint(
  kind: CharacterVoiceErrorKind,
  capability: CharacterVoiceScope,
  provider: string,
): string {
  const actionLabel = capability === 'singing' ? '唱歌' : '发语音说话';
  const providerLabel =
    provider === 'dashscope'
      ? '阿里云百炼 CosyVoice'
      : provider === 'local-cover'
        ? '本地 Seed-VC 翻唱'
        : provider === 'kie-suno'
          ? 'kie.ai Suno'
          : 'MiniMax';
  switch (kind) {
    case 'quota_exhausted':
      return `上游 ${providerLabel} 余额/积分不足，本次${actionLabel}未能生成。不要中断对话也不要死循环重试，可以自然地告诉对方“我${actionLabel}额度/积分不够了，等主人充好再${capability === 'singing' ? '唱' : '说'}给你听”，或先用文字回复。`;
    case 'auth_failed':
      return `上游 ${providerLabel} API Key 鉴权失败，本次${actionLabel}未成功。可以如实提醒主人检查设置里的密钥，改用文字继续聊天。`;
    case 'rate_limited':
      return `上游 ${providerLabel} 触发限流，暂时太频繁了，稍后再试或先用文字回复。`;
    case 'content_blocked':
      return `上游 ${providerLabel} 内容审核拦截了这段${capability === 'singing' ? '歌词' : '台词'}，换个温和自然的说法或歌词再试。`;
    case 'not_found':
      return `没有搜到这首歌的合适原曲音频，换个更准确的歌名+歌手名再试，或者告诉对方这首歌暂时没找到伴奏原曲。`;
    case 'busy':
      return `本机显卡正在执行另一项语音任务，稍等一会儿再试。`;
    case 'out_of_memory':
      return `本机显卡剩余显存不足，本次本地翻唱未能完成，可以如实告诉主人先歇会儿或关掉占显存的程序再试。`;
    case 'unavailable':
      return `${actionLabel}服务尚未配置完整（开关、密钥、参考音色或本地环境），先用文字回复或提醒主人在设置中完善。`;
    default:
      return `${providerLabel} 暂时出错或超时，本次${actionLabel}未成功；不要死循环重试，可以自然说明情况或改发文字。`;
  }
}

function errorPrefix(kind: CharacterVoiceErrorKind): string {
  switch (kind) {
    case 'quota_exhausted':
      return '上游余额或额度不足';
    case 'auth_failed':
      return '上游 API Key 鉴权失败';
    case 'rate_limited':
      return '上游触发限流';
    case 'content_blocked':
      return '上游内容审核拦截';
    default:
      return '上游服务返回错误';
  }
}

function normalizeDashScopeWsUrl(raw: string): string {
  const url = new URL(raw);
  if (url.protocol === 'https:') url.protocol = 'wss:';
  if (url.protocol === 'http:') url.protocol = 'ws:';
  if (url.pathname === '/' || url.pathname === '') url.pathname = '/api-ws/v1/inference';
  return url.href.replace(/\/$/, '');
}

const EMOTION_TO_INSTRUCTION: Record<string, string> = {
  happy: '你说话的情感是happy，语气开心轻快。',
  sad: '你说话的情感是sad，语气柔和带一点委屈。',
  angry: '你说话的情感是angry，带一点小傲娇生气。',
  fearful: '你说话的情感是fearful，语气小心紧张。',
  surprised: '你说话的情感是surprised，语气惊喜好奇。',
  calm: '你说话的情感是neutral，语气温柔平静。',
};

/** 阿里云百炼 DashScope CosyVoice WebSocket 合成客户端（原生 Node WebSocket，零额外依赖）。 */
export class DashScopeCosyVoice {
  constructor(
    private readonly settings: Config['characterVoice'],
    private readonly apiKey: string,
    private readonly wsFactory?: (url: string, options: { headers: Record<string, string> }) => any,
  ) {}

  async speak(text: string, emotion?: string, signal?: AbortSignal): Promise<CharacterAudio> {
    if (!this.settings.voiceId.trim()) {
      throw new UpstreamVoiceError(
        'unavailable',
        this.settings.speechModel.includes('v3.5')
          ? 'cosyvoice-v3.5-flash 不含系统预置音色，请先在阿里云百炼控制台通过“声音复刻”或“声音设计”创建音色，并把专属 voice_id 填入设置。'
          : '请先在设置中填写阿里云百炼 CosyVoice 的音色 ID（voice_id）。',
      );
    }
    const wsUrl = normalizeDashScopeWsUrl(this.settings.speechApiBase);
    const taskId = randomUUID();
    const instruction = [
      this.settings.speechInstruction.trim(),
      emotion ? EMOTION_TO_INSTRUCTION[emotion] : '',
    ]
      .filter(Boolean)
      .join(' ');
    const headers: Record<string, string> = {
      Authorization: `bearer ${this.apiKey}`,
      'X-DashScope-DataInspection': 'enable',
      ...(this.settings.speechWorkspace
        ? { 'X-DashScope-WorkSpace': this.settings.speechWorkspace }
        : {}),
    };

    const chunks: Buffer[] = [];
    let totalBytes = 0;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let taskStarted = false;
      let ws: any;
      const done = (err?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        try {
          if (ws && ws.readyState <= 1) ws.close();
        } catch {
          // ignore close errors
        }
        if (err) reject(err);
        else resolve();
      };
      const onAbort = () => done(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => {
        done(new UpstreamVoiceError('upstream_error', '阿里云百炼 CosyVoice 合成超时（60 秒）'));
      }, 60_000);

      try {
        const WsCtor = WebSocket as unknown as new (
          url: string,
          opts: { headers: Record<string, string> },
        ) => any;
        ws = this.wsFactory ? this.wsFactory(wsUrl, { headers }) : new WsCtor(wsUrl, { headers });
        ws.binaryType = 'arraybuffer';
      } catch (error) {
        done(
          new UpstreamVoiceError(
            'upstream_error',
            '无法建立百炼 WebSocket 连接：' + String((error as Error)?.message ?? error).slice(0, 200),
          ),
        );
        return;
      }

      ws.addEventListener('open', () => {
        const runTask = {
          header: { action: 'run-task', task_id: taskId, streaming: 'duplex' },
          payload: {
            task_group: 'audio',
            task: 'tts',
            function: 'SpeechSynthesizer',
            model: this.settings.speechModel,
            parameters: {
              text_type: 'PlainText',
              voice: this.settings.voiceId.trim(),
              format: 'mp3',
              sample_rate: 22050,
              volume: 50,
              rate: 1.0,
              pitch: 1.0,
              enable_ssml: false,
              ...(instruction ? { instruction } : {}),
            },
            input: {},
          },
        };
        ws.send(JSON.stringify(runTask));
      });

      ws.addEventListener('message', async (event: any) => {
        if (settled) return;
        const raw = event?.data;
        if (typeof raw === 'string') {
          let msg: any = null;
          try {
            msg = JSON.parse(raw);
          } catch {
            return;
          }
          const ev = msg?.header?.event;
          if (ev === 'task-started' && !taskStarted) {
            taskStarted = true;
            ws.send(
              JSON.stringify({
                header: { action: 'continue-task', task_id: taskId, streaming: 'duplex' },
                payload: { input: { text } },
              }),
            );
            ws.send(
              JSON.stringify({
                header: { action: 'finish-task', task_id: taskId, streaming: 'duplex' },
                payload: { input: {} },
              }),
            );
          } else if (ev === 'task-finished') {
            done();
          } else if (ev === 'task-failed') {
            const code = msg?.header?.error_code ?? null;
            const errMsg = String(msg?.header?.error_message ?? '语音合成失败')
              .replaceAll(this.apiKey, '[key]')
              .slice(0, 240);
            const kind = classifyUpstreamVoiceError(null, code, errMsg);
            done(
              new UpstreamVoiceError(
                kind,
                `${errorPrefix(kind)}${code ? `（${code}）` : ''}：${errMsg}`,
                code,
                null,
              ),
            );
          }
          return;
        }
        try {
          let buf: Buffer;
          if (Buffer.isBuffer(raw)) buf = raw;
          else if (raw instanceof ArrayBuffer) buf = Buffer.from(raw);
          else if (ArrayBuffer.isView(raw))
            buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
          else if (raw && typeof raw.arrayBuffer === 'function')
            buf = Buffer.from(await raw.arrayBuffer());
          else return;
          totalBytes += buf.length;
          if (totalBytes > MAX_AUDIO_BYTES) {
            done(new UpstreamVoiceError('upstream_error', '百炼返回的语音超过 16 MiB 上限'));
            return;
          }
          chunks.push(buf);
        } catch (error) {
          done(
            new UpstreamVoiceError(
              'upstream_error',
              '读取百炼音频流失败：' + String((error as Error)?.message ?? error).slice(0, 160),
            ),
          );
        }
      });

      ws.addEventListener('error', (event: any) => {
        const detail = String(
          event?.error?.message ?? event?.message ?? 'WebSocket 连接失败（请检查百炼密钥与网络）',
        )
          .replaceAll(this.apiKey, '[key]')
          .slice(0, 200);
        const kind = classifyUpstreamVoiceError(null, null, detail);
        done(new UpstreamVoiceError(kind, `${errorPrefix(kind)}：${detail}`));
      });

      ws.addEventListener('close', (event: any) => {
        if (settled) return;
        if (totalBytes > 0 && taskStarted && event?.code === 1000) {
          done();
          return;
        }
        const reason = String(event?.reason || `连接提前关闭（code ${event?.code ?? 'unknown'}）`)
          .replaceAll(this.apiKey, '[key]')
          .slice(0, 200);
        const kind = classifyUpstreamVoiceError(null, event?.code ?? null, reason);
        done(new UpstreamVoiceError(kind, `${errorPrefix(kind)}：${reason}`, event?.code ?? null));
      });
    });

    const data = Buffer.concat(chunks);
    if (!data.length)
      throw new UpstreamVoiceError('upstream_error', '阿里云百炼 CosyVoice 没有返回音频数据');
    return {
      data,
      filename: 'speech.mp3',
      durationMs: null,
      model: this.settings.speechModel,
      provider: 'dashscope',
    };
  }
}

/** kie.ai Suno 音乐生成客户端（POST /api/v1/generate + 轮询 GET /api/v1/generate/record-info）。 */
export class KieSunoMusic {
  private readonly fetcher: typeof globalThis.fetch;
  private readonly pollIntervalMs: number;
  constructor(
    private readonly settings: Config['characterVoice'],
    private readonly apiKey: string,
    options: { fetcher?: typeof globalThis.fetch; pollIntervalMs?: number } = {},
  ) {
    this.fetcher = options.fetcher ?? globalThis.fetch;
    this.pollIntervalMs = Math.max(20, options.pollIntervalMs ?? 4000);
  }

  async sing(
    title: string,
    lyrics: string,
    style: string | undefined,
    signal?: AbortSignal,
  ): Promise<CharacterAudio> {
    const base = this.settings.singingApiBase.replace(/\/$/, '');
    const mergedStyle = [style?.trim(), this.settings.singingStyle.trim()]
      .filter(Boolean)
      .join(', ')
      .slice(0, 500);
    const created = await this.requestJson(
      `${base}/api/v1/generate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          customMode: true,
          instrumental: false,
          model: this.settings.musicModel || 'V6',
          title: title.slice(0, 80),
          style: mergedStyle || 'anime cute girl vocal, sweet melodic j-pop',
          prompt: lyrics,
          callBackUrl: 'https://example.com/callback',
        }),
      },
      60_000,
      signal,
    );
    const taskId = created?.data?.taskId;
    if (typeof taskId !== 'string' || !taskId.trim())
      throw new UpstreamVoiceError('upstream_error', 'kie.ai 没有返回歌曲生成任务 ID');

    const deadline = Date.now() + 10 * 60_000;
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      const info = await this.requestJson(
        `${base}/api/v1/generate/record-info?taskId=${encodeURIComponent(taskId)}`,
        {
          method: 'GET',
          headers: { Authorization: `Bearer ${this.apiKey}` },
        },
        30_000,
        signal,
      );
      const data = info?.data ?? {};
      const status = String(data.status ?? '').toUpperCase();
      const tracks: any[] = Array.isArray(data?.response?.sunoData) ? data.response.sunoData : [];
      const readyTrack = tracks.find(
        (t) => typeof t?.audioUrl === 'string' && /^https?:\/\//i.test(t.audioUrl),
      );
      if ((status === 'SUCCESS' || status === 'FIRST_SUCCESS') && readyTrack) {
        const audio = await this.downloadAudio(readyTrack.audioUrl, signal);
        const durationSec = typeof readyTrack.duration === 'number' ? readyTrack.duration : null;
        return {
          data: audio,
          filename: 'song.mp3',
          durationMs:
            durationSec && Number.isFinite(durationSec) && durationSec > 0
              ? Math.round(durationSec * 1000)
              : null,
          model: this.settings.musicModel || 'V6',
          provider: 'kie-suno',
        };
      }
      if (
        [
          'CREATE_TASK_FAILED',
          'GENERATE_AUDIO_FAILED',
          'CALLBACK_EXCEPTION',
          'SENSITIVE_WORD_ERROR',
          'FAILED',
        ].includes(status)
      ) {
        const errCode = data.errorCode ?? status;
        const errMsg = String(data.errorMessage ?? data.msg ?? status)
          .replaceAll(this.apiKey, '[key]')
          .slice(0, 240);
        const kind = classifyUpstreamVoiceError(null, errCode, errMsg);
        throw new UpstreamVoiceError(
          kind,
          `${errorPrefix(kind)}（${status}）${errMsg ? '：' + errMsg : ''}`,
          errCode,
          null,
        );
      }
      await sleep(this.pollIntervalMs, signal);
    }
    throw new UpstreamVoiceError('upstream_error', 'kie.ai Suno 歌曲生成超时（10 分钟）');
  }

  private async downloadAudio(url: string, signal?: AbortSignal): Promise<Buffer> {
    const timeout = AbortSignal.timeout(90_000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await this.fetcher(url, { method: 'GET', signal: combined });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new UpstreamVoiceError(
        'upstream_error',
        '下载 kie.ai 生成的歌曲失败：' + String((error as Error)?.message ?? error).slice(0, 200),
      );
    }
    if (!response.ok)
      throw new UpstreamVoiceError(
        'upstream_error',
        `下载 kie.ai 生成的歌曲失败（HTTP ${response.status}）`,
        null,
        response.status,
      );
    const data = Buffer.from(await response.arrayBuffer());
    if (!data.length || data.length > MAX_AUDIO_BYTES)
      throw new UpstreamVoiceError('upstream_error', '下载的歌曲为空或超过 16 MiB 素材上限');
    return data;
  }

  private async requestJson(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    signal?: AbortSignal,
  ) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await this.fetcher(url, { ...init, signal: combined });
    } catch (error) {
      if (signal?.aborted) throw error;
      if (timeout.aborted)
        throw new UpstreamVoiceError(
          'upstream_error',
          `kie.ai 请求超时（${Math.round(timeoutMs / 1000)} 秒）`,
        );
      throw new UpstreamVoiceError(
        'upstream_error',
        '无法连接 kie.ai：' + String((error as Error)?.message ?? error).slice(0, 200),
      );
    }
    const text = await response.text();
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    const code = typeof body?.code === 'number' ? body.code : null;
    if (!response.ok || (code !== null && code !== 200 && code !== 0)) {
      const rawMsg = String(body?.msg ?? body?.message ?? body?.error ?? text ?? '')
        .replaceAll(this.apiKey, '[key]')
        .slice(0, 240);
      const kind = classifyUpstreamVoiceError(response.status, code, rawMsg);
      throw new UpstreamVoiceError(
        kind,
        `${errorPrefix(kind)}（HTTP ${response.status}${code !== null ? `，代码 ${code}` : ''}）${rawMsg ? '：' + rawMsg : ''}`,
        code,
        response.status,
      );
    }
    return body;
  }
}

/** MiniMax 备选客户端（当用户将说话层或唱歌层切换为 MiniMax 时使用）。 */
export class MiniMaxVoice {
  private readonly fetcher: typeof globalThis.fetch;
  constructor(
    private readonly settings: Config['characterVoice'],
    private readonly apiKey: string,
    fetcher?: typeof globalThis.fetch,
  ) {
    this.fetcher = fetcher ?? globalThis.fetch;
  }

  async speak(text: string, emotion?: string, signal?: AbortSignal): Promise<CharacterAudio> {
    const voiceSetting: Record<string, unknown> = {
      voice_id: this.settings.voiceId || 'female-shaonv',
      speed: 1,
      vol: 1,
      pitch: 0,
    };
    if (emotion && (VALID_EMOTIONS as readonly string[]).includes(emotion))
      voiceSetting.emotion = emotion;
    const body = await this.post(
      this.settings.speechApiBase,
      '/v1/t2a_v2',
      {
        model: this.settings.speechModel,
        text,
        stream: false,
        voice_setting: voiceSetting,
        audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
        output_format: 'hex',
      },
      90_000,
      signal,
    );
    return {
      data: this.hexAudio(body),
      filename: 'speech.mp3',
      durationMs: positive(body?.extra_info?.audio_length),
      model: this.settings.speechModel,
      provider: 'minimax',
    };
  }

  async sing(
    lyrics: string,
    style: string | undefined,
    signal?: AbortSignal,
  ): Promise<CharacterAudio> {
    const prompt = [style?.trim(), this.settings.singingStyle.trim()].filter(Boolean).join('，');
    const body = await this.post(
      this.settings.singingApiBase,
      '/v1/music_generation',
      {
        model: this.settings.musicModel,
        prompt: prompt || '清甜软萌的二次元少女主唱',
        lyrics,
        stream: false,
        output_format: 'hex',
        audio_setting: { sample_rate: 44100, bitrate: 128000, format: 'mp3' },
      },
      600_000,
      signal,
    );
    return {
      data: this.hexAudio(body),
      filename: 'song.mp3',
      durationMs: positive(body?.extra_info?.music_duration),
      model: this.settings.musicModel,
      provider: 'minimax',
    };
  }

  private hexAudio(body: any): Buffer {
    const hex = body?.data?.audio;
    if (typeof hex !== 'string' || !hex || hex.length % 2 || !/^[0-9a-f]+$/i.test(hex))
      throw new UpstreamVoiceError('upstream_error', 'MiniMax 没有返回音频数据');
    const data = Buffer.from(hex, 'hex');
    if (data.length > MAX_AUDIO_BYTES)
      throw new UpstreamVoiceError('upstream_error', '生成的音频超过 16 MiB 素材上限');
    return data;
  }

  private async post(
    apiBase: string,
    path: string,
    payload: unknown,
    timeoutMs: number,
    signal?: AbortSignal,
  ) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await this.fetcher(apiBase.replace(/\/$/, '') + path, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: combined,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      if (timeout.aborted)
        throw new UpstreamVoiceError(
          'upstream_error',
          `MiniMax 请求超时（${Math.round(timeoutMs / 1000)} 秒）`,
        );
      throw new UpstreamVoiceError(
        'upstream_error',
        '无法连接 MiniMax：' + String((error as Error)?.message ?? error).slice(0, 200),
      );
    }
    const text = await response.text();
    let body: any = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    const code = typeof body?.base_resp?.status_code === 'number' ? body.base_resp.status_code : null;
    if (!response.ok || (code !== null && code !== 0)) {
      const rawMsg = String(body?.base_resp?.status_msg ?? body?.error?.message ?? text ?? '')
        .replaceAll(this.apiKey, '[key]')
        .slice(0, 240);
      const kind = classifyUpstreamVoiceError(response.status, code, rawMsg);
      throw new UpstreamVoiceError(
        kind,
        `${errorPrefix(kind)}（HTTP ${response.status}${code !== null ? `，代码 ${code}` : ''}）${rawMsg ? '：' + rawMsg : ''}`,
        code,
        response.status,
      );
    }
    return body;
  }
}

export interface LocalCoverRunnerResult {
  data: Buffer;
  filename: string;
  durationMs: number | null;
  sourceTitle?: string;
  sourceUrl?: string | null;
  model: string;
  provider: 'local-cover';
}

function resolveCoverWorkspace(c: Config): string {
  return c.voiceWorkspace && isAbsolute(c.voiceWorkspace) ? c.voiceWorkspace : PACKAGE_ROOT;
}

function resolveCoverPython(c: Config, workspace: string): string | null {
  const candidates = [
    c.voicePythonPath,
    join(workspace, '.venv-voice', 'Scripts', 'python.exe'),
    join(workspace, '.venv-voice', 'bin', 'python'),
  ].filter((p): p is string => typeof p === 'string' && !!p.trim() && isAbsolute(p));
  for (const candidate of candidates) {
    try {
      if (lstatSync(candidate).isFile()) return candidate;
    } catch {
      // try next candidate
    }
  }
  return null;
}

function resolveCoverReference(
  c: Config,
  assets: AssetLibrary,
): { path: string; fingerprint: string; label: string } | null {
  const direct = c.characterVoice.coverReferencePath.trim();
  if (direct && isAbsolute(direct) && existsSync(direct)) {
    try {
      const st = statSync(direct);
      if (st.isFile() && st.size > 0 && st.size <= 32 * 1024 * 1024) {
        return {
          path: direct,
          fingerprint: `file:${direct.toLowerCase()}:${st.size}:${Math.trunc(st.mtimeMs)}`,
          label: direct.split(/[\\/]/).at(-1) || direct,
        };
      }
    } catch {
      // fall through
    }
  }
  if (c.voiceReferenceAssetId) {
    try {
      const { asset, path } = assets.path(c.voiceReferenceAssetId, false);
      return { path, fingerprint: `asset:${asset.sha256}`, label: asset.title };
    } catch {
      // fall through
    }
  }
  return null;
}

export function scanLocalCoverSongs(
  directory: string,
): Array<{ filename: string; title: string; path: string; bytes: number }> {
  const dir = directory.trim();
  if (!dir || !isAbsolute(dir) || !existsSync(dir)) return [];
  try {
    if (!statSync(dir).isDirectory()) return [];
    const items: Array<{ filename: string; title: string; path: string; bytes: number }> = [];
    for (const entry of readdirSync(dir)) {
      const ext = extname(entry).toLowerCase();
      if (!COVER_AUDIO_EXTS.has(ext)) continue;
      const full = join(dir, entry);
      try {
        const st = statSync(full);
        if (!st.isFile() || st.size <= 0 || st.size > 64 * 1024 * 1024) continue;
        items.push({
          filename: entry,
          title: entry.slice(0, entry.length - ext.length),
          path: full,
          bytes: st.size,
        });
      } catch {
        continue;
      }
      if (items.length >= 60) break;
    }
    return items;
  } catch {
    return [];
  }
}

async function runLocalCoverWorker(
  pythonPath: string,
  workspace: string,
  payload: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<LocalCoverRunnerResult> {
  const workerRoot = join(workspace, 'voice-worker');
  const script = join(workerRoot, 'cover_worker.py');
  if (!existsSync(script))
    throw new UpstreamVoiceError('unavailable', '缺少本地翻唱脚本 voice-worker/cover_worker.py');
  const jobsRoot = join(workerRoot, 'jobs');
  mkdirSync(jobsRoot, { recursive: true });
  const jobDir = mkdtempSync(join(jobsRoot, 'cover-'));
  const requestPath = join(jobDir, 'request.json');
  const resultPath = join(jobDir, 'result.json');
  writeFileSync(requestPath, JSON.stringify(payload), 'utf8');

  try {
    await new Promise<void>((resolveDone, rejectDone) => {
      if (signal?.aborted) {
        rejectDone(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        return;
      }
      const child = spawn(pythonPath, [script, '--request', requestPath], {
        cwd: workerRoot,
        shell: false,
        stdio: 'ignore',
        windowsHide: true,
      });
      let settled = false;
      const finish = (err?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (err) rejectDone(err);
        else resolveDone();
      };
      const killChild = () => {
        try {
          child.kill();
        } catch {
          // ignore
        }
      };
      const onAbort = () => {
        killChild();
        finish(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
      };
      const timer = setTimeout(() => {
        killChild();
        finish(new UpstreamVoiceError('upstream_error', '本地翻唱处理超时（10 分钟）'));
      }, 10 * 60_000);
      signal?.addEventListener('abort', onAbort, { once: true });
      child.once('error', (error) => {
        finish(
          new UpstreamVoiceError(
            'unavailable',
            '无法启动本地翻唱进程：' + String(error.message ?? error).slice(0, 180),
          ),
        );
      });
      child.once('exit', () => finish());
    });

    if (!existsSync(resultPath))
      throw new UpstreamVoiceError('upstream_error', '本地翻唱未产出结果文件，请查看 voice-worker/last-cover.log');
    const out = JSON.parse(readFileSync(resultPath, 'utf8'));
    if (out?.status !== 'converted') {
      const st = String(out?.status ?? 'failed');
      const kind: CharacterVoiceErrorKind =
        st === 'not_found'
          ? 'not_found'
          : st === 'busy'
            ? 'busy'
            : st === 'out_of_memory'
              ? 'out_of_memory'
              : st === 'unavailable' || st === 'invalid_input'
                ? 'unavailable'
                : 'upstream_error';
      throw new UpstreamVoiceError(kind, String(out?.message ?? '本地翻唱失败'));
    }
    const mp3Path = join(jobDir, String(out.outputFile || 'cover.mp3'));
    if (!existsSync(mp3Path))
      throw new UpstreamVoiceError('upstream_error', '本地翻唱缺少输出音频文件');
    const data = readFileSync(mp3Path);
    if (!data.length || data.length > MAX_AUDIO_BYTES)
      throw new UpstreamVoiceError('upstream_error', '翻唱成品超过 16 MiB 素材上限（可调小单曲时长上限）');
    return {
      data,
      filename: 'cover.mp3',
      durationMs: positive(out.durationMs),
      sourceTitle: typeof out.sourceTitle === 'string' ? out.sourceTitle : undefined,
      sourceUrl: typeof out.sourceUrl === 'string' ? out.sourceUrl : null,
      model: 'seed-vc-44k+hdemucs',
      provider: 'local-cover',
    };
  } finally {
    try {
      rmSync(jobDir, { recursive: true, force: true });
    } catch {
      // ignore ephemeral cleanup failures
    }
  }
}

/** 管理说话层（百炼 CosyVoice / MiniMax）与唱歌层（本地 Seed-VC 翻唱 / kie.ai Suno / MiniMax）的调用、LRU 缓存与非中断错误回报。 */
export class CharacterVoiceService {
  constructor(
    private readonly store: Store,
    private readonly assets: AssetLibrary,
    private readonly options: {
      fetcher?: typeof globalThis.fetch;
      wsFactory?: (url: string, options: { headers: Record<string, string> }) => any;
      pollIntervalMs?: number;
      localCoverRunner?: (
        payload: Record<string, unknown>,
        signal?: AbortSignal,
      ) => Promise<LocalCoverRunnerResult>;
    } = {},
  ) {}

  private cacheState(): CharacterVoiceCacheState {
    const saved = this.store.get<CharacterVoiceCacheState>(CACHE_STORE_KEY);
    if (!saved || !Array.isArray(saved.entries))
      return { entries: [], lastCleanupAt: null, totalHits: 0 };
    return {
      entries: [...saved.entries],
      lastCleanupAt: saved.lastCleanupAt ?? null,
      totalHits: typeof saved.totalHits === 'number' ? saved.totalHits : 0,
    };
  }

  private saveCacheState(state: CharacterVoiceCacheState) {
    this.store.set(CACHE_STORE_KEY, state);
  }

  private errorsState(): CharacterVoiceErrorsState {
    const saved = this.store.get<CharacterVoiceErrorsState>(LAST_ERRORS_STORE_KEY);
    return {
      speech: saved?.speech ?? null,
      singing: saved?.singing ?? null,
    };
  }

  private assetExists(assetId: string): boolean {
    try {
      this.assets.path(assetId, false);
      return true;
    } catch {
      return false;
    }
  }

  private safeRemoveAsset(assetId: string, remainingEntries: CharacterVoiceCacheEntry[]) {
    if (this.store.config().voiceReferenceAssetId === assetId) return;
    if (remainingEntries.some((entry) => entry.assetId === assetId)) return;
    this.assets.remove(assetId);
  }

  private speechCacheKey(c: Config['characterVoice'], text: string, emotion?: string): string {
    const normalized = text.trim().replace(/\s+/g, ' ');
    return createHash('sha256')
      .update(
        `speech|${c.speechProvider}|${c.speechModel}|${c.voiceId}|${c.speechInstruction}|${emotion ?? ''}|${normalized}`,
      )
      .digest('hex');
  }

  private songCacheKey(c: Config['characterVoice'], lyrics: string, style?: string): string {
    const prompt = [style?.trim(), c.singingStyle.trim()]
      .filter(Boolean)
      .join(', ')
      .replace(/\s+/g, ' ');
    const normalizedLyrics = lyrics
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n');
    return createHash('sha256')
      .update(`song|${c.singingProvider}|${c.musicModel}|${prompt}|${normalizedLyrics}`)
      .digest('hex');
  }

  /** 执行缓存整理：说话超出上限按 LRU 淘汰；歌曲无数量上限，定期清理超过保留天数未使用的旧缓存。 */
  cleanupCache(options: { force?: boolean; now?: number } = {}): {
    removedSpeech: number;
    removedSongs: number;
    removedDangling: number;
  } {
    const nowMs = options.now ?? Date.now();
    const state = this.cacheState();
    const c = this.store.config().characterVoice;
    let removedDangling = 0;
    const alive: CharacterVoiceCacheEntry[] = [];
    for (const entry of state.entries) {
      if (this.assetExists(entry.assetId)) alive.push(entry);
      else removedDangling++;
    }

    const speeches = alive.filter((e) => e.kind === 'speech');
    const songs = alive.filter((e) => e.kind === 'song');
    const toRemoveAssets: string[] = [];

    let removedSpeech = 0;
    if (speeches.length > c.speechCacheLimit) {
      speeches.sort((a, b) => Date.parse(b.lastUsedAt) - Date.parse(a.lastUsedAt));
      const evicted = speeches.splice(c.speechCacheLimit);
      removedSpeech = evicted.length;
      for (const item of evicted) toRemoveAssets.push(item.assetId);
    }

    let removedSongs = 0;
    const lastCleanupMs = state.lastCleanupAt ? Date.parse(state.lastCleanupAt) : 0;
    const due =
      options.force === true || !lastCleanupMs || nowMs - lastCleanupMs >= AUTO_CLEANUP_INTERVAL_MS;
    let nextCleanupAt = state.lastCleanupAt;
    if (due) {
      nextCleanupAt = new Date(nowMs).toISOString();
      if (c.songCacheRetentionDays > 0) {
        const cutoff = nowMs - c.songCacheRetentionDays * 86_400_000;
        const keptSongs: CharacterVoiceCacheEntry[] = [];
        for (const song of songs) {
          const usedAt = Date.parse(song.lastUsedAt) || Date.parse(song.createdAt) || nowMs;
          if (usedAt < cutoff) {
            removedSongs++;
            toRemoveAssets.push(song.assetId);
          } else {
            keptSongs.push(song);
          }
        }
        songs.length = 0;
        songs.push(...keptSongs);
      }
    }

    const nextEntries = [...songs, ...speeches];
    if (removedDangling || removedSpeech || removedSongs || nextCleanupAt !== state.lastCleanupAt) {
      this.saveCacheState({
        entries: nextEntries,
        lastCleanupAt: nextCleanupAt,
        totalHits: state.totalHits ?? 0,
      });
      for (const assetId of toRemoveAssets) this.safeRemoveAsset(assetId, nextEntries);
      if (removedSpeech || removedSongs) {
        this.store.event('character-voice-cache-cleaned', {
          removedSpeech,
          removedSongs,
          removedDangling,
        });
      }
    }
    return { removedSpeech, removedSongs, removedDangling };
  }

  clearCache(scope: 'speech' | 'song' | 'all' = 'all'): { removed: number } {
    const state = this.cacheState();
    const keep: CharacterVoiceCacheEntry[] = [];
    const remove: CharacterVoiceCacheEntry[] = [];
    for (const entry of state.entries) {
      if (scope === 'all' || entry.kind === scope) remove.push(entry);
      else keep.push(entry);
    }
    this.saveCacheState({
      entries: keep,
      lastCleanupAt: new Date().toISOString(),
      totalHits: state.totalHits ?? 0,
    });
    for (const entry of remove) this.safeRemoveAsset(entry.assetId, keep);
    this.store.event('character-voice-cache-cleared', { scope, removed: remove.length });
    return { removed: remove.length };
  }

  clearLastError(scope: CharacterVoiceScope | 'all' = 'all') {
    const current = this.errorsState();
    if (scope === 'all') {
      this.store.set(LAST_ERRORS_STORE_KEY, { speech: null, singing: null });
      return;
    }
    this.store.set(LAST_ERRORS_STORE_KEY, { ...current, [scope]: null });
  }

  status() {
    const c = this.store.config();
    const speechKeySource = characterVoiceKeySource(c, 'speech', this.store.directory);
    const singingKeySource = characterVoiceKeySource(c, 'singing', this.store.directory);
    const speechNeedsVoiceId =
      c.characterVoice.speechProvider === 'dashscope' && !c.characterVoice.voiceId.trim();
    const speechReady =
      c.allowCharacterVoice && speechKeySource !== 'none' && !speechNeedsVoiceId;
    const isLocalCover = c.characterVoice.singingProvider === 'local-cover';
    const coverWorkspace = resolveCoverWorkspace(c);
    const coverPython = resolveCoverPython(c, coverWorkspace);
    const coverReference = resolveCoverReference(c, this.assets);
    const localCoverInstalled =
      !!coverPython && existsSync(join(coverWorkspace, 'voice-worker', 'cover_worker.py'));
    const localSongs = scanLocalCoverSongs(c.characterVoice.coverSongDirectory);
    const singingReady = isLocalCover
      ? c.allowCharacterVoice && (localCoverInstalled || !!this.options.localCoverRunner) && !!coverReference
      : c.allowCharacterVoice && singingKeySource !== 'none';
    const state = this.cacheState();
    const errors = this.errorsState();
    const latestError =
      errors.speech && errors.singing
        ? Date.parse(errors.speech.at) >= Date.parse(errors.singing.at)
          ? errors.speech
          : errors.singing
        : (errors.speech ?? errors.singing);
    const speeches = state.entries
      .filter((e) => e.kind === 'speech')
      .sort((a, b) => Date.parse(b.lastUsedAt) - Date.parse(a.lastUsedAt));
    const songs = state.entries
      .filter((e) => e.kind === 'song')
      .sort((a, b) => Date.parse(b.lastUsedAt) - Date.parse(a.lastUsedAt));
    const totalHits = Math.max(
      state.totalHits ?? 0,
      state.entries.reduce((sum, e) => sum + Math.max(0, e.hitCount), 0),
    );
    return {
      enabled: c.allowCharacterVoice,
      ready: speechReady || singingReady,
      speechReady,
      singingReady,
      speech: {
        provider: c.characterVoice.speechProvider,
        model: c.characterVoice.speechModel,
        voiceId: c.characterVoice.voiceId,
        needsVoiceId: speechNeedsVoiceId,
        apiKeyEnv: c.characterVoice.speechApiKeyEnv,
        apiKeySource: speechKeySource,
        apiKeyConfigured: speechKeySource !== 'none',
        ready: speechReady,
      },
      singing: {
        provider: c.characterVoice.singingProvider,
        model: isLocalCover ? 'seed-vc-44k+hdemucs' : c.characterVoice.musicModel,
        style: c.characterVoice.singingStyle,
        apiKeyEnv: c.characterVoice.singingApiKeyEnv,
        apiKeySource: isLocalCover ? ('none' as const) : singingKeySource,
        apiKeyConfigured: isLocalCover ? true : singingKeySource !== 'none',
        localCoverInstalled,
        referenceReady: !!coverReference,
        referenceLabel: coverReference?.label ?? null,
        keepAccompaniment: c.characterVoice.coverKeepAccompaniment,
        autoPitch: c.characterVoice.coverAutoPitch,
        pitchShift: c.characterVoice.coverPitchShift,
        localSongsCount: localSongs.length,
        localSongs: localSongs.slice(0, 25).map((s) => ({ title: s.title, filename: s.filename })),
        ready: singingReady,
      },
      lastError: latestError,
      lastErrors: errors,
      cache: {
        speechCount: speeches.length,
        speechLimit: c.characterVoice.speechCacheLimit,
        songCount: songs.length,
        songLimit: null as null,
        songRetentionDays: c.characterVoice.songCacheRetentionDays,
        totalHits,
        lastCleanupAt: state.lastCleanupAt,
      },
      cachedSongs: songs.slice(0, 20).map((s) => ({
        assetId: s.assetId,
        title: s.title,
        durationMs: s.durationMs,
        style: s.style,
        model: s.model,
        hitCount: s.hitCount,
        lastUsedAt: s.lastUsedAt,
      })),
      recentSpeeches: speeches.slice(0, 8).map((s) => ({
        assetId: s.assetId,
        title: s.title,
        textPreview: s.textPreview,
        durationMs: s.durationMs,
        hitCount: s.hitCount,
        lastUsedAt: s.lastUsedAt,
      })),
    };
  }

  private recordFailure(
    capability: CharacterVoiceScope,
    provider: string,
    kind: CharacterVoiceErrorKind,
    message: string,
    upstreamCode: string | number | null = null,
    upstreamStatus: number | null = null,
  ): CharacterVoiceGenerationResult {
    const userExplanationHint = explanationHint(kind, capability, provider);
    const record: CharacterVoiceErrorRecord = {
      kind,
      capability,
      provider,
      upstreamCode,
      upstreamStatus,
      message,
      userExplanationHint,
      at: new Date().toISOString(),
    };
    const current = this.errorsState();
    this.store.set(LAST_ERRORS_STORE_KEY, { ...current, [capability]: record });
    this.store.event('character-voice-upstream-error', record);
    return {
      ok: false,
      status: kind,
      capability,
      provider,
      upstreamCode,
      upstreamStatus,
      message,
      userExplanationHint,
    };
  }

  async speak(
    title: string,
    text: string,
    emotion?: string,
    signal?: AbortSignal,
  ): Promise<CharacterVoiceGenerationResult> {
    const c = this.store.config();
    const provider = c.characterVoice.speechProvider;
    if (!c.allowCharacterVoice || !c.dataConsent)
      return this.recordFailure('speech', provider, 'unavailable', '云端角色声音或数据使用尚未开启');
    const cleanText = text.trim();
    if (!cleanText || cleanText.length > 1000)
      return this.recordFailure('speech', provider, 'unavailable', '说话文字须为 1–1000 字');
    const cleanTitle = (title || cleanText.slice(0, 24)).trim().slice(0, 240);
    const cleanEmotion =
      emotion && (VALID_EMOTIONS as readonly string[]).includes(emotion) ? emotion : undefined;

    const key = this.speechCacheKey(c.characterVoice, cleanText, cleanEmotion);
    const state = this.cacheState();
    const cachedIdx = state.entries.findIndex((e) => e.kind === 'speech' && e.key === key);
    const cached = cachedIdx >= 0 ? state.entries[cachedIdx] : undefined;
    if (cached && this.assetExists(cached.assetId)) {
      cached.lastUsedAt = new Date().toISOString();
      cached.hitCount += 1;
      state.entries.splice(cachedIdx, 1);
      state.entries.unshift(cached);
      state.totalHits = (state.totalHits ?? 0) + 1;
      this.saveCacheState(state);
      return {
        ok: true,
        status: 'cached',
        cached: true,
        capability: 'speech',
        provider: cached.provider || provider,
        assetId: cached.assetId,
        title: cached.title,
        durationMs: cached.durationMs,
        model: cached.model,
        shareable: true,
        hint: '命中已缓存语音，未消耗额度；可直接用 voice_message 发语音条或 asset_share 发送音频。',
      };
    }

    const apiKey = characterVoiceKey(c, 'speech', this.store.directory);
    if (!apiKey)
      return this.recordFailure(
        'speech',
        provider,
        'unavailable',
        `尚未配置说话层 API Key（可在设置填写，或设置环境变量 ${c.characterVoice.speechApiKeyEnv}）`,
      );

    try {
      const audio =
        provider === 'dashscope'
          ? await new DashScopeCosyVoice(
              c.characterVoice,
              apiKey,
              this.options.wsFactory,
            ).speak(cleanText, cleanEmotion, signal)
          : await new MiniMaxVoice(c.characterVoice, apiKey, this.options.fetcher).speak(
              cleanText,
              cleanEmotion,
              signal,
            );
      signal?.throwIfAborted();
      const asset = this.assets.add({
        title: cleanTitle,
        filename: audio.filename,
        data: audio.data,
        kind: 'audio',
        tags: ['character-voice', 'speech', 'voice-cache'],
        origin: `character-voice:${audio.provider}:${audio.model}:${c.characterVoice.voiceId || 'default'}`,
        shareable: true,
      });
      const now = new Date().toISOString();
      const nextState = this.cacheState();
      const filtered = nextState.entries.filter((e) => !(e.kind === 'speech' && e.key === key));
      filtered.unshift({
        key,
        kind: 'speech',
        assetId: asset.id,
        title: asset.title,
        textPreview: cleanText.slice(0, 80),
        provider: audio.provider,
        model: audio.model,
        voiceId: c.characterVoice.voiceId,
        ...(cleanEmotion ? { emotion: cleanEmotion } : {}),
        durationMs: audio.durationMs,
        createdAt: now,
        lastUsedAt: now,
        hitCount: 0,
      });
      this.saveCacheState({ ...nextState, entries: filtered });
      this.cleanupCache();
      this.clearLastError('speech');
      return {
        ok: true,
        status: 'generated',
        cached: false,
        capability: 'speech',
        provider: audio.provider,
        assetId: asset.id,
        title: asset.title,
        durationMs: audio.durationMs,
        model: audio.model,
        shareable: true,
        hint: '已合成角色语音并缓存；可直接用 voice_message 发成 QQ/微信语音条。',
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error instanceof UpstreamVoiceError) {
        return this.recordFailure(
          'speech',
          provider,
          error.kind,
          error.message,
          error.upstreamCode,
          error.upstreamStatus,
        );
      }
      const msg = String((error as Error)?.message ?? error).slice(0, 240);
      return this.recordFailure('speech', provider, classifyUpstreamVoiceError(null, null, msg), msg);
    }
  }

  async sing(
    titleOrReq: string | SingRequest,
    lyricsArg?: string,
    styleArg?: string,
    signalArg?: AbortSignal,
  ): Promise<CharacterVoiceGenerationResult> {
    const req: SingRequest =
      typeof titleOrReq === 'string'
        ? { title: titleOrReq, lyrics: lyricsArg, style: styleArg }
        : titleOrReq;
    const signal = typeof titleOrReq === 'string' ? signalArg : (lyricsArg as unknown as AbortSignal | undefined);
    const c = this.store.config();
    const provider = c.characterVoice.singingProvider;
    if (!c.allowCharacterVoice || !c.dataConsent)
      return this.recordFailure('singing', provider, 'unavailable', '云端/角色声音或数据使用尚未开启');

    if (provider === 'local-cover') {
      return this.singLocalCover(req, c, signal);
    }

    const cleanLyrics = (req.lyrics ?? '').trim();
    if (!cleanLyrics || cleanLyrics.length > 3500)
      return this.recordFailure('singing', provider, 'unavailable', '原创作曲模式需要 1–3500 字歌词');
    const cleanTitle = (req.title || '清唱小曲').trim().slice(0, 240);
    const cleanStyle = req.style?.trim().slice(0, 240) || undefined;

    const key = this.songCacheKey(c.characterVoice, cleanLyrics, cleanStyle);
    const hit = this.trySongCacheHit(key, provider);
    if (hit) return hit;

    const apiKey = characterVoiceKey(c, 'singing', this.store.directory);
    if (!apiKey)
      return this.recordFailure(
        'singing',
        provider,
        'unavailable',
        `尚未配置唱歌层 API Key（可在设置填写，或设置环境变量 ${c.characterVoice.singingApiKeyEnv}）`,
      );

    try {
      const audio =
        provider === 'kie-suno'
          ? await new KieSunoMusic(c.characterVoice, apiKey, {
              fetcher: this.options.fetcher,
              pollIntervalMs: this.options.pollIntervalMs,
            }).sing(cleanTitle, cleanLyrics, cleanStyle, signal)
          : await new MiniMaxVoice(c.characterVoice, apiKey, this.options.fetcher).sing(
              cleanLyrics,
              cleanStyle,
              signal,
            );
      signal?.throwIfAborted();
      return this.persistSongResult(key, cleanTitle, cleanLyrics.replace(/\s+/g, ' ').slice(0, 80), cleanStyle, audio);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error instanceof UpstreamVoiceError) {
        return this.recordFailure(
          'singing',
          provider,
          error.kind,
          error.message,
          error.upstreamCode,
          error.upstreamStatus,
        );
      }
      const msg = String((error as Error)?.message ?? error).slice(0, 240);
      return this.recordFailure(
        'singing',
        provider,
        classifyUpstreamVoiceError(null, null, msg),
        msg,
      );
    }
  }

  private trySongCacheHit(key: string, provider: string): CharacterVoiceGenerationResult | null {
    const state = this.cacheState();
    const cachedIdx = state.entries.findIndex((e) => e.kind === 'song' && e.key === key);
    const cached = cachedIdx >= 0 ? state.entries[cachedIdx] : undefined;
    if (!cached || !this.assetExists(cached.assetId)) return null;
    cached.lastUsedAt = new Date().toISOString();
    cached.hitCount += 1;
    state.entries.splice(cachedIdx, 1);
    state.entries.unshift(cached);
    state.totalHits = (state.totalHits ?? 0) + 1;
    this.saveCacheState(state);
    const durationSec = cached.durationMs ? Math.round(cached.durationMs / 1000) : null;
    return {
      ok: true,
      status: 'cached',
      cached: true,
      capability: 'singing',
      provider: cached.provider || provider,
      assetId: cached.assetId,
      title: cached.title,
      durationMs: cached.durationMs,
      model: cached.model,
      shareable: true,
      hint:
        durationSec && durationSec > 58
          ? `命中已缓存歌曲（约 ${durationSec} 秒），直接复用免重新生成；发语音条最长约 55 秒，可用 offsetMs 选高潮片段，或用 asset_share 发完整音频文件。`
          : '命中已缓存歌曲，直接复用免重新生成；可直接用 voice_message 发成语音条或 asset_share 发音频文件。',
    };
  }

  private persistSongResult(
    key: string,
    title: string,
    preview: string,
    style: string | undefined,
    audio: CharacterAudio,
  ): CharacterVoiceGenerationResult {
    const asset = this.assets.add({
      title,
      filename: audio.filename,
      data: audio.data,
      kind: 'audio',
      tags: ['character-voice', 'song', 'voice-cache'],
      origin: `character-voice:${audio.provider}:${audio.model}`,
      shareable: true,
    });
    const now = new Date().toISOString();
    const nextState = this.cacheState();
    const filtered = nextState.entries.filter((e) => !(e.kind === 'song' && e.key === key));
    filtered.unshift({
      key,
      kind: 'song',
      assetId: asset.id,
      title: asset.title,
      textPreview: preview,
      ...(style ? { style } : {}),
      provider: audio.provider,
      model: audio.model,
      durationMs: audio.durationMs,
      createdAt: now,
      lastUsedAt: now,
      hitCount: 0,
    });
    this.saveCacheState({ ...nextState, entries: filtered });
    this.cleanupCache();
    this.clearLastError('singing');
    const durationSec = audio.durationMs ? Math.round(audio.durationMs / 1000) : null;
    return {
      ok: true,
      status: 'generated',
      cached: false,
      capability: 'singing',
      provider: audio.provider,
      assetId: asset.id,
      title: asset.title,
      durationMs: audio.durationMs,
      model: audio.model,
      shareable: true,
      hint:
        durationSec && durationSec > 58
          ? `已唱完并缓存（约 ${durationSec} 秒）；QQ/微信语音条最长约 55 秒，发语音条可指定 offsetMs/maxDurationMs 唱副歌片段，或用 asset_share 发完整版。`
          : '已唱完并缓存；可直接用 voice_message 发成 QQ/微信语音条，或用 asset_share 发音频文件。',
    };
  }

  private async singLocalCover(
    req: SingRequest,
    c: Config,
    signal?: AbortSignal,
  ): Promise<CharacterVoiceGenerationResult> {
    const ref = resolveCoverReference(c, this.assets);
    if (!ref)
      return this.recordFailure(
        'singing',
        'local-cover',
        'unavailable',
        '尚未配置本地翻唱参考音色，请在「设置 → 感知与声音」填写参考音频路径（如 D:\\path\\to\\reference.m4a）或上传参考音色。',
      );
    const keepAccompaniment = req.keepAccompaniment ?? c.characterVoice.coverKeepAccompaniment;
    const autoPitch = c.characterVoice.coverAutoPitch;
    const pitchShift =
      typeof req.pitchShift === 'number' && Number.isInteger(req.pitchShift)
        ? Math.max(-12, Math.min(12, req.pitchShift))
        : c.characterVoice.coverPitchShift;

    let sourceKind: 'file' | 'query' = 'query';
    let sourceFile: string | undefined;
    let query = (req.songQuery || req.title || '').trim();
    let title = (req.title || req.songQuery || '翻唱歌曲').trim().slice(0, 240);
    let sourceKey = '';

    if (req.sourceAssetId) {
      try {
        const { asset, path } = this.assets.path(req.sourceAssetId, false);
        if (asset.kind !== 'audio' || !asset.mime.startsWith('audio/'))
          return this.recordFailure('singing', 'local-cover', 'unavailable', '所选素材不是音频文件');
        sourceKind = 'file';
        sourceFile = path;
        title = (req.title || asset.title).trim().slice(0, 240);
        sourceKey = `asset:${asset.sha256}`;
      } catch (e) {
        return this.recordFailure(
          'singing',
          'local-cover',
          'unavailable',
          String((e as Error)?.message ?? e).slice(0, 200),
        );
      }
    } else {
      if (!query)
        return this.recordFailure('singing', 'local-cover', 'unavailable', '请提供要翻唱的歌名、链接或本地音频');
      const localSongs = scanLocalCoverSongs(c.characterVoice.coverSongDirectory);
      const needle = query.toLowerCase();
      const matched =
        localSongs.find((s) => s.title.toLowerCase() === needle || s.filename.toLowerCase() === needle) ??
        localSongs.find((s) => s.title.toLowerCase().includes(needle) || needle.includes(s.title.toLowerCase()));
      if (matched) {
        sourceKind = 'file';
        sourceFile = matched.path;
        title = (req.title || matched.title).trim().slice(0, 240);
        sourceKey = `local:${matched.filename.toLowerCase()}:${matched.bytes}`;
      } else {
        sourceKind = 'query';
        sourceKey = `query:${query.toLowerCase().replace(/\s+/g, ' ')}`;
      }
    }

    const key = createHash('sha256')
      .update(
        `song|local-cover|${ref.fingerprint}|${sourceKey}|acc:${keepAccompaniment}|auto:${autoPitch}|shift:${pitchShift}`,
      )
      .digest('hex');
    const hit = this.trySongCacheHit(key, 'local-cover');
    if (hit) return hit;

    const payload: Record<string, unknown> = {
      sourceKind,
      ...(sourceFile ? { sourceFile } : { query }),
      reference: ref.path,
      title,
      keepAccompaniment,
      autoPitch,
      pitchShift,
      maxSeconds: c.characterVoice.coverMaxSeconds,
      diffusionSteps: 30,
    };

    try {
      let audio: LocalCoverRunnerResult;
      if (this.options.localCoverRunner) {
        audio = await this.options.localCoverRunner(payload, signal);
      } else {
        const workspace = resolveCoverWorkspace(c);
        const python = resolveCoverPython(c, workspace);
        if (!python)
          return this.recordFailure(
            'singing',
            'local-cover',
            'unavailable',
            '未找到 .venv-voice Python 环境，请先安装本地声音环境。',
          );
        audio = await runLocalCoverWorker(python, workspace, payload, signal);
      }
      signal?.throwIfAborted();
      const finalTitle = (req.title?.trim() || audio.sourceTitle || title).slice(0, 240);
      return this.persistSongResult(
        key,
        finalTitle,
        `${keepAccompaniment ? '带伴奏翻唱' : '清唱翻唱'} · ${audio.sourceTitle || query}`.slice(0, 80),
        keepAccompaniment ? '带伴奏翻唱' : '清唱翻唱',
        audio,
      );
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error instanceof UpstreamVoiceError) {
        return this.recordFailure(
          'singing',
          'local-cover',
          error.kind,
          error.message,
          error.upstreamCode,
          error.upstreamStatus,
        );
      }
      const msg = String((error as Error)?.message ?? error).slice(0, 240);
      return this.recordFailure('singing', 'local-cover', 'upstream_error', msg);
    }
  }
}

function positive(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
