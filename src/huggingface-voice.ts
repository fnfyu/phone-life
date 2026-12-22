import { createHash } from 'node:crypto';
import { extname, isAbsolute } from 'node:path';
import { lstatSync, readFileSync } from 'node:fs';
import type { VoiceAssetProvider, VoiceFailureStatus, VoiceMode } from './voice-studio.js';

export const HUGGINGFACE_VOICE_SPACE = 'Plachta/Seed-VC';
const SPACE_URL = 'https://plachta-seed-vc.hf.space';
const API_PREFIX = '/gradio_api';
const audioExtensions = new Set(['.wav', '.flac', '.mp3', '.m4a', '.ogg', '.opus']);
const MAX_AUDIO_BYTES = 16 * 1024 * 1024;

type RemoteFile = { data: Buffer; filename: string; mime: string };
type FileData = {
  path: string;
  url?: string | null;
  orig_name?: string | null;
  size?: number | null;
  mime_type?: string | null;
  meta?: { _type?: string };
};
export interface HuggingFaceVoiceMetadata {
  engine: 'seed-vc';
  mode: 'singing';
  localOnly: false;
  remoteInput: true;
  provider: 'huggingface';
  space: typeof HUGGINGFACE_VOICE_SPACE;
  sampleRate: 44100;
  durationSeconds: number | null;
  elapsedSeconds: number;
  diffusionSteps: number;
  sourceId: string;
  referenceId: string;
}
export type HuggingFaceVoiceResult =
  | { status: VoiceFailureStatus; message: string }
  | { status: 'converted'; assetId: string; metadata: HuggingFaceVoiceMetadata };
export interface HuggingFaceVoiceOptions {
  assets: VoiceAssetProvider;
  token?: string;
  timeoutMs?: number;
  pollIntervalMs?: number;
  fetch?: typeof globalThis.fetch;
}

const isAbort = (error: unknown) =>
  (error instanceof DOMException && error.name === 'AbortError') ||
  (error instanceof Error && error.name === 'AbortError');
export class HuggingFaceVoiceStudio {
  private readonly fetcher: typeof globalThis.fetch;
  private readonly timeoutMs: number;
  private readonly pollIntervalMs: number;
  constructor(private readonly options: HuggingFaceVoiceOptions) {
    this.fetcher = options.fetch ?? globalThis.fetch;
    this.timeoutMs = Math.max(10_000, Math.min(15 * 60_000, options.timeoutMs ?? 10 * 60_000));
    this.pollIntervalMs = Math.max(0, Math.min(10_000, options.pollIntervalMs ?? 1_000));
  }

  async convert(
    sourceId: string,
    referenceId: string | undefined,
    mode: VoiceMode,
    options: { signal?: AbortSignal } = {},
  ): Promise<HuggingFaceVoiceResult> {
    if (options.signal?.aborted) return { status: 'cancelled', message: '云端音色转换已取消。' };
    if (!referenceId) return { status: 'needs-reference', message: '请先提供有权使用的参考音频。' };
    if (mode !== 'singing')
      return {
        status: 'unavailable',
        message: '当前 Hugging Face Seed-VC 云端接口用于歌声音色转换；普通语音请切回本地模式。',
      };
    if (!validId(sourceId) || !validId(referenceId))
      return { status: 'invalid-input', message: '音频素材 ID 无效。' };
    const started = Date.now();
    try {
      const source = this.readAudio(sourceId);
      const reference = this.readAudio(referenceId);
      const sourcePath = await this.upload(source, options.signal);
      const referencePath = await this.upload(reference, options.signal);
      const prediction = await this.start(
        source,
        reference,
        sourcePath,
        referencePath,
        options.signal,
      );
      const output = await this.waitForOutput(prediction.url, options.signal);
      const outputUrl = this.outputUrl(output);
      const response = await this.fetcher(outputUrl, {
        headers: this.headers(),
        signal: options.signal,
      });
      if (!response.ok) throw new Error(`云端输出下载失败（HTTP ${response.status}）。`);
      const data = Buffer.from(await response.arrayBuffer());
      if (!data.length || data.length > MAX_AUDIO_BYTES)
        throw new Error('云端输出为空或超过16 MiB素材上限。');
      const asset = this.options.assets.add({
        title: 'Hugging Face Seed-VC 歌声音色转换',
        filename: 'converted.wav',
        data,
        kind: 'audio',
        tags: ['seed-vc', 'singing', 'huggingface', 'cloud'],
        origin: `huggingface:${HUGGINGFACE_VOICE_SPACE};source=${sourceId};reference=${referenceId}`,
        shareable: false,
      });
      return {
        status: 'converted',
        assetId: asset.id,
        metadata: {
          engine: 'seed-vc',
          mode: 'singing',
          localOnly: false,
          remoteInput: true,
          provider: 'huggingface',
          space: HUGGINGFACE_VOICE_SPACE,
          sampleRate: 44100,
          durationSeconds: wavDuration(data),
          elapsedSeconds: (Date.now() - started) / 1000,
          diffusionSteps: 30,
          sourceId,
          referenceId,
        },
      };
    } catch (error) {
      if (isAbort(error) || options.signal?.aborted)
        return { status: 'cancelled', message: '云端音色转换已取消。' };
      const message = String(error instanceof Error ? error.message : error)
        .replaceAll(this.options.token ?? '', '[token]')
        .slice(0, 300);
      return { status: 'failed', message: `Hugging Face Seed-VC 云端转换失败：${message}` };
    }
  }

  private readAudio(id: string): RemoteFile {
    const { asset, path } = this.options.assets.path(id);
    const extension = extname(path).toLowerCase();
    if (
      asset.kind !== 'audio' ||
      !asset.mime.startsWith('audio/') ||
      !isAbsolute(path) ||
      !audioExtensions.has(extension)
    )
      throw new Error('源音频或参考音频不是受支持的个人音频素材。');
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1 || stat.size > MAX_AUDIO_BYTES)
      throw new Error('音频素材文件不可信或超过16 MiB。');
    const data = readFileSync(path);
    if (
      data.length !== asset.bytes ||
      createHash('sha256').update(data).digest('hex') !== asset.sha256
    )
      throw new Error('音频素材已变化，请重新导入。');
    return { data, filename: `voice${extension}`, mime: asset.mime };
  }

  private headers(): Record<string, string> {
    return this.options.token ? { Authorization: `Bearer ${this.options.token}` } : {};
  }

  private async upload(file: RemoteFile, signal?: AbortSignal): Promise<FileData> {
    const form = new FormData();
    form.append(
      'files',
      new Blob([file.data as unknown as BlobPart], { type: file.mime }),
      file.filename,
    );
    const response = await this.fetcher(`${SPACE_URL}${API_PREFIX}/upload`, {
      method: 'POST',
      headers: this.headers(),
      body: form,
      signal,
    });
    const value = await this.json(response);
    const item = Array.isArray(value) ? value[0] : value;
    if (typeof item === 'string')
      return { path: item, orig_name: file.filename, size: file.data.length, mime_type: file.mime };
    if (!item || typeof item.path !== 'string')
      throw new Error('Hugging Face 文件上传没有返回远端文件路径。');
    return item as FileData;
  }

  private async start(
    source: RemoteFile,
    reference: RemoteFile,
    sourcePath: FileData,
    referencePath: FileData,
    signal?: AbortSignal,
  ): Promise<{ url: string }> {
    const data = await this.json(
      await this.fetcher(`${SPACE_URL}${API_PREFIX}/call/predict_1`, {
        method: 'POST',
        headers: { ...this.headers(), 'Content-Type': 'application/json' },
        signal,
        body: JSON.stringify({
          data: [
            this.fileInput(source, sourcePath),
            this.fileInput(reference, referencePath),
            30,
            1.0,
            0.7,
            true,
            true,
            0,
          ],
        }),
      }),
    );
    if (!data || typeof data.event_id !== 'string')
      throw new Error('Hugging Face 没有返回转换任务 ID。');
    return { url: `${SPACE_URL}${API_PREFIX}/call/predict_1/${encodeURIComponent(data.event_id)}` };
  }

  private fileInput(file: RemoteFile, value: FileData) {
    return {
      path: value.path,
      url: value.url ?? null,
      size: value.size ?? file.data.length,
      orig_name: value.orig_name ?? file.filename,
      mime_type: value.mime_type ?? file.mime,
      meta: { _type: 'gradio.FileData' },
    };
  }

  private async waitForOutput(url: string, signal?: AbortSignal): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('云端任务超时。')), this.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    try {
      const response = await this.fetcher(url, { headers: this.headers(), signal: combined });
      if (!response.ok) throw new Error(`Hugging Face 任务读取失败（HTTP ${response.status}）。`);
      if (!response.body) throw new Error('Hugging Face 没有返回任务事件流。');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let event = '';
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        buffer += decoder.decode(next.value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (line.startsWith('event:')) {
            event = line.slice(6).trim();
            continue;
          }
          if (!line.startsWith('data:')) continue;
          const raw = line.slice(5).trim();
          if (!raw) continue;
          let value: unknown;
          try {
            value = JSON.parse(raw);
          } catch {
            continue;
          }
          if (event === 'complete') return value;
          if (event === 'error')
            throw new Error(typeof value === 'string' ? value : JSON.stringify(value));
        }
      }
      throw new Error('Hugging Face 任务事件流提前结束。');
    } finally {
      clearTimeout(timer);
    }
  }

  private outputUrl(value: unknown): string {
    const rows = Array.isArray(value) ? value : [value];
    const file =
      rows.find(
        (item) =>
          item &&
          typeof item === 'object' &&
          ((item as FileData).orig_name?.toLowerCase().endsWith('.wav') ||
            (item as FileData).mime_type?.toLowerCase() === 'audio/wav'),
      ) ??
      rows.find(
        (item) =>
          item && typeof item === 'object' && (item as FileData).mime_type?.startsWith('audio/'),
      ) ??
      rows[rows.length - 1];
    if (typeof file === 'string' && /^https:\/\//i.test(file)) return file;
    if (!file || typeof file !== 'object') throw new Error('Hugging Face 没有返回音频文件。');
    const data = file as FileData;
    if (typeof data.url === 'string' && /^https:\/\//i.test(data.url)) return data.url;
    if (typeof data.path === 'string' && data.path)
      return `${SPACE_URL}${API_PREFIX}/file=${data.path}`;
    throw new Error('Hugging Face 音频回执路径无效。');
  }

  private async json(response: Response): Promise<any> {
    const text = await response.text();
    let value: any;
    try {
      value = JSON.parse(text);
    } catch {
      value = null;
    }
    if (!response.ok)
      throw new Error(
        `Hugging Face API 返回 HTTP ${response.status}${value?.detail ? `：${String(value.detail).slice(0, 200)}` : ''}。`,
      );
    return value;
  }
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
}
function wavDuration(data: Buffer): number | null {
  if (
    data.length < 44 ||
    data.toString('ascii', 0, 4) !== 'RIFF' ||
    data.toString('ascii', 8, 12) !== 'WAVE'
  )
    return null;
  const channels = data.readUInt16LE(22),
    sampleRate = data.readUInt32LE(24),
    bits = data.readUInt16LE(34);
  const marker = data.indexOf(Buffer.from('data'), 36, 'ascii');
  if (!channels || !sampleRate || !bits || marker < 0 || marker + 8 > data.length) return null;
  const bytes = Math.min(data.readUInt32LE(marker + 4), data.length - marker - 8);
  const seconds = bytes / ((sampleRate * channels * bits) / 8);
  return Number.isFinite(seconds) ? seconds : null;
}
