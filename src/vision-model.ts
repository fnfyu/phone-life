import { randomInt } from 'node:crypto';
import { crc32 as nativeCrc32, deflateSync, inflateSync } from 'node:zlib';
import {
  ModelCallError,
  generationImages,
  JSON_DECISION_SYSTEM,
  type GenerationResult,
} from './model.js';
import { stripLeadingThinkBlocks } from './model-response.js';

export interface VisionConfig {
  enabled: boolean;
  endpoint: string;
  model: string;
  apiKeyEnv: string;
  timeoutMs?: number;
}
export interface VisionInput {
  prompt: string;
  screenshot?: string;
  frames?: { at: string; screenshot: string }[];
  attachmentImages?: { ref: string; label: string; png: string }[];
  maxOutputTokens: number;
  signal: AbortSignal;
  jsonOnly?: boolean;
}
export interface VisionEntry {
  model: string;
  name: string;
  vision: 'supported' | 'unsupported' | 'unknown';
  inputModalities?: string[];
}
export interface ProbeResult extends GenerationResult {
  ok: boolean;
  message: string;
}

function crc32(bytes: Buffer): number {
  return nativeCrc32(bytes);
}
function pngChunk(type: string, data: Buffer): Buffer {
  const name = Buffer.from(type);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([length, name, data, crc]);
}
/** Generate a non-text visual challenge fully in memory; never send a real device screenshot. */
function challenge(): { image: string; answer: string } {
  const colors = [
    { name: 'RED', rgb: [255, 0, 0] },
    { name: 'GREEN', rgb: [0, 255, 0] },
    { name: 'BLUE', rgb: [0, 0, 255] },
    { name: 'YELLOW', rgb: [255, 255, 0] },
    { name: 'MAGENTA', rgb: [255, 0, 255] },
    { name: 'CYAN', rgb: [0, 255, 255] },
  ];
  const selected = Array.from({ length: 6 }, () => colors[randomInt(colors.length)]);
  const width = 384;
  const height = 256;
  const pixels = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const color = selected[Math.floor(y / 128) * 3 + Math.floor(x / 128)];
      const offset = y * (1 + width * 3) + 1 + x * 3;
      color.rgb.forEach((value, n) => {
        pixels[offset + n] = value;
      });
    }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(pixels)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return { image: png.toString('base64'), answer: selected.map((c) => c.name).join(',') };
}
export function validateScreenshot(value: string): string {
  const base64 = value.startsWith('data:image/png;base64,') ? value.slice(22) : value;
  if (!base64 || base64.length > 16 * 1024 * 1024 || base64.length % 4 !== 0)
    throw new ModelCallError('截屏必须是规范且不超过 12 MiB 的 PNG base64', 'INVALID_SCREENSHOT');
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.toString('base64') !== base64)
    throw new ModelCallError('截屏必须是规范 PNG base64', 'INVALID_SCREENSHOT');
  if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    throw new ModelCallError('图像不是 PNG', 'INVALID_SCREENSHOT');
  // This endpoint has no durable attachment decoder. Validate actual PNG chunks,
  // checksums and bounded scanline data rather than accepting an eight-byte header.
  try {
    let offset = 8,
      width = 0,
      height = 0,
      depth = 0,
      color = 0,
      interlace = 0,
      ended = false,
      palette = false;
    const idat: Buffer[] = [];
    while (offset < bytes.length) {
      if (bytes.length - offset < 12) throw new Error('chunk');
      const length = bytes.readUInt32BE(offset),
        end = offset + 12 + length;
      if (end > bytes.length) throw new Error('chunk');
      const name = bytes.subarray(offset + 4, offset + 8).toString('ascii'),
        data = bytes.subarray(offset + 8, offset + 8 + length);
      if (
        !/^[A-Za-z]{4}$/.test(name) ||
        crc32(bytes.subarray(offset + 4, offset + 8 + length)) !==
          bytes.readUInt32BE(offset + 8 + length)
      )
        throw new Error('crc');
      if (offset === 8 && name !== 'IHDR') throw new Error('header');
      if (name === 'IHDR') {
        if (offset !== 8 || length !== 13) throw new Error('header');
        width = data.readUInt32BE(0);
        height = data.readUInt32BE(4);
        depth = data[8];
        color = data[9];
        interlace = data[12];
        const allowed: Record<number, number[]> = {
          0: [1, 2, 4, 8, 16],
          2: [8, 16],
          3: [1, 2, 4, 8],
          4: [8, 16],
          6: [8, 16],
        };
        if (
          !width ||
          !height ||
          width * height > 40_000_000 ||
          !allowed[color]?.includes(depth) ||
          data[10] !== 0 ||
          data[11] !== 0 ||
          interlace > 1
        )
          throw new Error('format');
      } else if (name === 'PLTE') {
        if (!length || length % 3 || length > 768) throw new Error('palette');
        palette = true;
      } else if (name === 'IDAT') idat.push(data);
      else if (name === 'IEND') {
        if (length !== 0 || end !== bytes.length) throw new Error('end');
        ended = true;
      } else if (name[0] === name[0].toUpperCase()) throw new Error('critical');
      offset = end;
    }
    if (!ended || !idat.length || (color === 3 && !palette)) throw new Error('incomplete');
    const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[color];
    const passes =
      interlace === 0
        ? [[0, 0, 1, 1]]
        : [
            [0, 0, 8, 8],
            [4, 0, 8, 8],
            [0, 4, 4, 8],
            [2, 0, 4, 4],
            [0, 2, 2, 4],
            [1, 0, 2, 2],
            [0, 1, 1, 2],
          ];
    const rows = passes.map(([x, y, dx, dy]) => {
      const w = Math.max(0, Math.ceil((width - x) / dx)),
        h = Math.max(0, Math.ceil((height - y) / dy));
      return {
        size: w && h ? 1 + Math.ceil((w * channels * depth) / 8) : 0,
        count: w && h ? h : 0,
      };
    });
    const expected = rows.reduce((n, r) => n + r.size * r.count, 0);
    if (expected < 1 || expected > 128 * 1024 * 1024) throw new Error('decoded-limit');
    const decoded = inflateSync(Buffer.concat(idat), { maxOutputLength: expected + 1 });
    if (decoded.length !== expected) throw new Error('scanline-length');
    let scanline = 0;
    for (const row of rows)
      for (let i = 0; i < row.count; i++) {
        if (decoded[scanline] > 4) throw new Error('filter');
        scanline += row.size;
      }
  } catch {
    throw new ModelCallError('PNG结构、校验或有界像素数据无效', 'INVALID_SCREENSHOT');
  }
  return base64;
}

function validateJpegBytes(bytes: Buffer): void {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error('jpeg-soi');
  }
  if (bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9) {
    throw new Error('jpeg-eoi');
  }
  let offset = 2;
  let foundSof = false;
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) throw new Error('jpeg-marker');
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) break;
    const marker = bytes[offset++];
    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS (entropy-coded scan follows)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // standalone markers
    if (offset + 2 > bytes.length) throw new Error('jpeg-len');
    const segLen = bytes.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > bytes.length) throw new Error('jpeg-seg');
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (segLen < 7) throw new Error('jpeg-sof');
      const height = bytes.readUInt16BE(offset + 3);
      const width = bytes.readUInt16BE(offset + 5);
      if (!width || !height || width > 16384 || height > 16384 || width * height > 40_000_000) {
        throw new Error('jpeg-dims');
      }
      foundSof = true;
    }
    offset += segLen;
  }
  if (!foundSof) throw new Error('jpeg-no-sof');
}

/** Validate a screenshot (strict PNG or JPEG) and return a canonical data URL for multimodal APIs. */
export function validateScreenshotDataUrl(value: string): string {
  const stripped = value.startsWith('data:image/png;base64,')
    ? value.slice(22)
    : value.startsWith('data:image/jpeg;base64,')
      ? value.slice(23)
      : value;
  if (!stripped || stripped.length > 16 * 1024 * 1024 || stripped.length % 4 !== 0) {
    throw new ModelCallError('截屏必须是规范且不超过 12 MiB 的 PNG/JPEG base64', 'INVALID_SCREENSHOT');
  }
  const bytes = Buffer.from(stripped, 'base64');
  if (bytes.toString('base64') !== stripped) {
    throw new ModelCallError('截屏必须是规范 PNG/JPEG base64', 'INVALID_SCREENSHOT');
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    try {
      validateJpegBytes(bytes);
    } catch {
      throw new ModelCallError('JPEG结构或尺寸无效', 'INVALID_SCREENSHOT');
    }
    return 'data:image/jpeg;base64,' + stripped;
  }
  return 'data:image/png;base64,' + validateScreenshot(stripped);
}
export class VisionModel {
  private verifiedKey: string | undefined;
  private observedConfigKey: string | undefined;
  constructor(private readonly configGetter: () => VisionConfig | null | undefined) {}
  private config(): VisionConfig {
    const config = this.configGetter();
    if (!config?.enabled) {
      this.verifiedKey = undefined;
      this.observedConfigKey = undefined;
      throw new ModelCallError('独立视觉端点未显式启用', 'VISION_NOT_CONFIGURED');
    }
    if (!config.model?.trim() || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(config.apiKeyEnv))
      throw new ModelCallError('视觉模型或 API key 环境变量引用无效', 'INVALID_VISION_CONFIG');
    const url = new URL(config.endpoint);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1'))
    )
      throw new ModelCallError(
        '视觉端点必须使用 HTTPS（仅 127.0.0.1 可用 HTTP），不可含凭据/查询/片段',
        'INVALID_VISION_ENDPOINT',
      );
    if (
      config.timeoutMs !== undefined &&
      (!Number.isInteger(config.timeoutMs) || config.timeoutMs < 1000 || config.timeoutMs > 120000)
    )
      throw new ModelCallError('视觉超时必须为 1000–120000 毫秒', 'INVALID_VISION_CONFIG');
    const normalized = { ...config, endpoint: url.href.replace(/\/$/, '') };
    const key = this.key(normalized);
    if (this.observedConfigKey !== key) {
      this.verifiedKey = undefined;
      this.observedConfigKey = key;
    }
    return normalized;
  }
  private key(c: VisionConfig): string {
    return JSON.stringify([c.endpoint, c.model, c.apiKeyEnv]);
  }
  configured(): boolean {
    try {
      this.config();
      return true;
    } catch {
      return false;
    }
  }
  capability(): 'supported' | 'unknown' {
    try {
      return this.verifiedKey === this.key(this.config()) ? 'supported' : 'unknown';
    } catch {
      return 'unknown';
    }
  }
  private async request(
    config: VisionConfig,
    path: string,
    signal: AbortSignal,
    body?: unknown,
  ): Promise<any> {
    signal.throwIfAborted();
    const key = process.env[config.apiKeyEnv];
    if (!key?.trim())
      throw new ModelCallError('视觉端点所引用的环境变量未设置', 'MISSING_CREDENTIAL');
    const combined = AbortSignal.any([signal, AbortSignal.timeout(config.timeoutMs ?? 30000)]);
    const response = await fetch(`${config.endpoint}/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'error',
      signal: combined,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      // Never expose raw response bodies, which gateways can echo credentials into.
      await response.body?.cancel();
      throw new ModelCallError(
        `视觉端点 HTTP ${response.status}`,
        `VISION_HTTP_${response.status}`,
      );
    }
    const reader = response.body?.getReader();
    if (!reader) throw new ModelCallError('视觉端点返回空响应', 'INVALID_VISION_RESPONSE');
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        bytes += next.value.length;
        if (bytes > 2 * 1024 * 1024)
          throw new ModelCallError('视觉响应过大', 'INVALID_VISION_RESPONSE');
        chunks.push(next.value);
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  async catalog(signal: AbortSignal = new AbortController().signal): Promise<VisionEntry[]> {
    const config = this.config();
    const json = await this.request(config, 'models', signal);
    if (!Array.isArray(json.data))
      throw new ModelCallError('视觉模型目录格式无效', 'INVALID_VISION_CATALOG');
    return json.data
      .filter((m: any) => typeof m?.id === 'string')
      .map((m: any) => {
        const input =
          m.inputModalities ??
          m.input_modalities ??
          m.modalities?.input ??
          m.architecture?.input_modalities;
        const modalities: string[] | undefined =
          Array.isArray(input) && input.every((v: unknown) => typeof v === 'string')
            ? input
            : undefined;
        return {
          model: m.id,
          name: typeof m.name === 'string' ? m.name : m.id,
          inputModalities: modalities,
          vision:
            modalities === undefined
              ? 'unknown'
              : modalities.includes('image')
                ? 'supported'
                : 'unsupported',
        };
      });
  }
  private async complete(
    config: VisionConfig,
    input: VisionInput,
    isProbe = false,
  ): Promise<GenerationResult> {
    if (
      !Number.isInteger(input.maxOutputTokens) ||
      input.maxOutputTokens < 1 ||
      input.maxOutputTokens > 32768
    )
      throw new ModelCallError('视觉输出 token 上限无效', 'INVALID_OUTPUT_LIMIT');
    input.signal.throwIfAborted();
    const images = generationImages(input);
    if (!images.length)
      throw new ModelCallError('视觉请求至少需要一张真实图像', 'INVALID_SCREENSHOT');
    const content: any[] = [{ type: 'text', text: input.prompt }];
    for (const frame of images) {
      const image = validateScreenshot(frame.png);
      const block = { type: 'image_url', image_url: { url: `data:image/png;base64,${image}` } };
      // Keep the existing single-image wire position (also used by the probe).
      if (images.length === 1 && frame.source === 'current-phone-screen') {
        content.push(block);
        if (!isProbe) content.push({ type: 'text', text: frame.label });
      } else {
        content.push({ type: 'text', text: frame.label }, block);
      }
    }
    const messages: any[] = [
      ...(input.jsonOnly === true ? [{ role: 'system', content: JSON_DECISION_SYSTEM }] : []),
      { role: 'user', content },
    ];
    const json = await this.request(config, 'chat/completions', input.signal, {
      model: config.model,
      stream: false,
      tools: [],
      max_tokens: input.maxOutputTokens,
      messages,
    });
    const usage = json.usage;
    const usageKnown =
      Number.isFinite(usage?.prompt_tokens) &&
      usage.prompt_tokens >= 0 &&
      Number.isFinite(usage?.completion_tokens) &&
      usage.completion_tokens >= 0;
    const result: GenerationResult = {
      text:
        typeof json.choices?.[0]?.message?.content === 'string'
          ? stripLeadingThinkBlocks(json.choices[0].message.content)
          : '',
      inputTokens: usageKnown ? usage.prompt_tokens : 0,
      outputTokens: usageKnown ? usage.completion_tokens : 0,
      usageKnown,
    };
    const message = json.choices?.[0]?.message;
    if (
      input.jsonOnly === true &&
      ((Array.isArray(message?.tool_calls) && message.tool_calls.length > 0) ||
        message?.function_call != null ||
        ['tool_calls', 'function_call'].includes(json.choices?.[0]?.finish_reason))
    )
      throw new ModelCallError('模型返回原生工具协议而非普通JSON文本', 'MODEL_RESPONSE_FORMAT', {
        ...result,
        text: '',
      });
    if (json.choices?.[0]?.finish_reason !== 'stop')
      throw new ModelCallError('视觉请求未正常完成或已截断', 'VISION_INCOMPLETE', result);
    if (!result.text.trim())
      throw new ModelCallError('视觉模型返回空文本', 'EMPTY_RESPONSE', result);
    return result;
  }
  /** Explicit, billed one-time challenge. Never triggered by generate/catalog. */
  async probe(signal: AbortSignal): Promise<ProbeResult> {
    const config = this.config();
    this.verifiedKey = undefined;
    const test = challenge();
    const result = await this.complete(
      config,
      {
        prompt:
          'Inspect the image. It is a 3-column, 2-row grid of solid colors. Return exactly six uppercase color names, comma separated, in row-major order: top left to right, then bottom left to right. Allowed names: RED,GREEN,BLUE,YELLOW,MAGENTA,CYAN. No explanation.',
        screenshot: test.image,
        maxOutputTokens: 80,
        signal,
      },
      true,
    );
    const answer = result.text.trim().toUpperCase().replace(/\s/g, '');
    if (answer !== test.answer)
      return { ...result, ok: false, message: '实测颜色识别未通过；未启用视觉，不会发送设备截屏' };
    // Config may have changed while the billed probe was outstanding.
    if (this.key(config) !== this.key(this.config()))
      return { ...result, ok: false, message: '检测期间端点或模型配置变化，请重新检测' };
    this.verifiedKey = this.key(config);
    return {
      ...result,
      ok: true,
      message: '真实 PNG 视觉识别检测通过（运行期缓存；配置变化或重启需重新检测）',
    };
  }
  async generate(input: VisionInput): Promise<GenerationResult> {
    const config = this.config();
    if (this.verifiedKey !== this.key(config))
      throw new ModelCallError(
        '须先显式点击并通过真实 PNG 视觉检测；没有隐式检测或宿主回退',
        'VISION_PROBE_REQUIRED',
      );
    return this.complete(config, input);
  }
}
