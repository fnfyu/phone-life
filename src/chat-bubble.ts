import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import type { Observation, UiNode, VisualChatMessage } from './types.js';

export type BubbleDirection = 'incoming' | 'outgoing' | 'unknown';
export type BubbleBackground = 'white' | 'tinted';

export interface DecodedPng {
  width: number;
  height: number;
  /** Packed RGBA bytes, length = width * height * 4. */
  rgba: Uint8Array;
}

export interface BubbleGeometry {
  side: BubbleDirection;
  strength: 'strong' | 'moderate' | 'none';
  leftGap: number;
  rightGap: number;
  widthRatio: number;
}

export interface BubbleColorSample {
  background: BubbleBackground | 'unknown';
  distinctBubble: boolean;
  tintedRatio: number;
  neutralBubbleRatio: number;
}

export interface BubbleClassification {
  direction: BubbleDirection;
  background?: BubbleBackground;
  basis: 'color-and-geometry' | 'color' | 'geometry' | 'avatar' | 'unknown';
}

export interface ObservedChatMessage {
  text: string;
  direction: BubbleDirection;
  background?: BubbleBackground;
}

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_PNG_PIXELS = 16 * 1024 * 1024;
const MAX_PNG_BYTES = 24 * 1024 * 1024;

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Minimal zero-dependency 8-bit non-interlaced PNG decoder for screenshot pixel sampling.
 * Returns null cleanly on synthetic/non-PNG strings, unsupported formats, or corrupt data.
 */
export function decodePngBase64(base64: string | undefined): DecodedPng | null {
  if (typeof base64 !== 'string' || base64.length < 32) return null;
  // Fast reject non-PNG base64 payloads (PNG magic bytes always start with "iVBORw0KGgo").
  const trimmed = base64.startsWith('data:')
    ? base64.slice(base64.indexOf(',') + 1)
    : base64;
  if (!trimmed.startsWith('iVBORw0KGgo')) return null;
  let buf: Buffer;
  try {
    buf = Buffer.from(trimmed, 'base64');
  } catch {
    return null;
  }
  if (buf.length < 33 || buf.length > MAX_PNG_BYTES || !buf.subarray(0, 8).equals(PNG_SIG)) {
    return null;
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let compression = 0;
  let filterMethod = 0;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  const idatChunks: Buffer[] = [];
  let offset = 8;

  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) return null;

    if (type === 'IHDR') {
      if (length !== 13) return null;
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
      compression = buf[dataStart + 10];
      filterMethod = buf[dataStart + 11];
      interlace = buf[dataStart + 12];
      if (
        width <= 0 ||
        height <= 0 ||
        width > 16384 ||
        height > 16384 ||
        width * height > MAX_PNG_PIXELS ||
        bitDepth !== 8 ||
        compression !== 0 ||
        filterMethod !== 0 ||
        interlace !== 0
      ) {
        return null;
      }
    } else if (type === 'PLTE') {
      if (length % 3 !== 0 || length === 0) return null;
      palette = new Uint8Array(buf.subarray(dataStart, dataEnd));
    } else if (type === 'IDAT') {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (!width || !height || !idatChunks.length) return null;
  const bpp =
    colorType === 6
      ? 4
      : colorType === 2
        ? 3
        : colorType === 4
          ? 2
          : colorType === 0 || colorType === 3
            ? 1
            : 0;
  if (!bpp) return null;
  if (colorType === 3 && !palette) return null;

  const stride = width * bpp;
  const expectedRaw = (stride + 1) * height;
  let inflated: Buffer;
  try {
    inflated = inflateSync(Buffer.concat(idatChunks), { maxOutputLength: expectedRaw });
  } catch {
    return null;
  }
  if (inflated.length < expectedRaw) return null;

  const prev = new Uint8Array(stride);
  const curr = new Uint8Array(stride);
  const rgba = new Uint8Array(width * height * 4);

  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    const filter = inflated[rowStart];
    for (let x = 0; x < stride; x++) {
      const raw = inflated[rowStart + 1 + x];
      const left = x >= bpp ? curr[x - bpp] : 0;
      const up = prev[x];
      const upLeft = x >= bpp ? prev[x - bpp] : 0;
      let val: number;
      if (filter === 0) val = raw;
      else if (filter === 1) val = (raw + left) & 0xff;
      else if (filter === 2) val = (raw + up) & 0xff;
      else if (filter === 3) val = (raw + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) val = (raw + paeth(left, up, upLeft)) & 0xff;
      else return null;
      curr[x] = val;
    }

    const rowOut = y * width * 4;
    if (colorType === 6) {
      rgba.set(curr, rowOut);
    } else if (colorType === 2) {
      for (let x = 0, s = 0, d = rowOut; x < width; x++, s += 3, d += 4) {
        rgba[d] = curr[s];
        rgba[d + 1] = curr[s + 1];
        rgba[d + 2] = curr[s + 2];
        rgba[d + 3] = 255;
      }
    } else if (colorType === 0) {
      for (let x = 0, d = rowOut; x < width; x++, d += 4) {
        const g = curr[x];
        rgba[d] = g;
        rgba[d + 1] = g;
        rgba[d + 2] = g;
        rgba[d + 3] = 255;
      }
    } else if (colorType === 4) {
      for (let x = 0, s = 0, d = rowOut; x < width; x++, s += 2, d += 4) {
        const g = curr[s];
        rgba[d] = g;
        rgba[d + 1] = g;
        rgba[d + 2] = g;
        rgba[d + 3] = curr[s + 1];
      }
    } else if (colorType === 3 && palette) {
      const entries = palette.length / 3;
      for (let x = 0, d = rowOut; x < width; x++, d += 4) {
        const idx = curr[x];
        if (idx >= entries) return null;
        rgba[d] = palette[idx * 3];
        rgba[d + 1] = palette[idx * 3 + 1];
        rgba[d + 2] = palette[idx * 3 + 2];
        rgba[d + 3] = 255;
      }
    }
    prev.set(curr);
  }

  return { width, height, rgba };
}

/**
 * Classifies a chat bubble's horizontal alignment using left/right margin symmetry.
 * Correctly handles long multi-line outgoing bubbles whose left edge crosses the screen
 * center while remaining right-aligned, and keeps centered system notices as 'unknown'.
 */
export function classifyBubbleGeometry(
  bounds: readonly [number, number, number, number],
  screenWidth: number,
): BubbleGeometry {
  if (!Number.isFinite(screenWidth) || screenWidth <= 0) {
    return { side: 'unknown', strength: 'none', leftGap: 0, rightGap: 0, widthRatio: 0 };
  }
  const x1 = Math.max(0, Math.min(screenWidth, bounds[0]));
  const x2 = Math.max(0, Math.min(screenWidth, bounds[2]));
  if (x2 <= x1) {
    return { side: 'unknown', strength: 'none', leftGap: 0, rightGap: 0, widthRatio: 0 };
  }
  const leftGap = x1 / screenWidth;
  const rightGap = (screenWidth - x2) / screenWidth;
  const widthRatio = (x2 - x1) / screenWidth;
  const asym = leftGap - rightGap; // > 0 => right-aligned (outgoing), < 0 => left-aligned (incoming)

  if (asym >= 0.2 && x1 >= screenWidth * 0.25) {
    return { side: 'outgoing', strength: 'strong', leftGap, rightGap, widthRatio };
  }
  if (asym <= -0.2 && x2 <= screenWidth * 0.75) {
    return { side: 'incoming', strength: 'strong', leftGap, rightGap, widthRatio };
  }
  if (asym >= 0.04) {
    return { side: 'outgoing', strength: 'moderate', leftGap, rightGap, widthRatio };
  }
  if (asym <= -0.04) {
    return { side: 'incoming', strength: 'moderate', leftGap, rightGap, widthRatio };
  }
  return { side: 'unknown', strength: 'none', leftGap, rightGap, widthRatio };
}

/**
 * Detects an adjacent avatar ImageView on the left or right edge overlapping the bubble's
 * top vertical band. Returns 'unknown' when absent or ambiguous.
 */
export function detectAvatarSide(
  bounds: readonly [number, number, number, number],
  nodes: readonly UiNode[],
  pkg: string,
  screenWidth: number,
  screenHeight: number,
): BubbleDirection {
  if (screenWidth <= 0 || screenHeight <= 0 || !nodes.length) return 'unknown';
  let hasLeft = false;
  let hasRight = false;
  const topBandStart = bounds[1] - screenHeight * 0.035;
  const topBandEnd = Math.min(bounds[3], bounds[1] + screenHeight * 0.09);

  for (const n of nodes) {
    if (n.editable || n.text.trim()) continue;
    if (n.package && pkg && n.package !== pkg) continue;
    const [ax1, ay1, ax2, ay2] = n.bounds;
    const aw = ax2 - ax1;
    const ah = ay2 - ay1;
    if (aw <= 0 || ah <= 0) continue;
    const widthRatio = aw / screenWidth;
    const aspect = aw / ah;
    if (widthRatio < 0.05 || widthRatio > 0.18 || aspect < 0.65 || aspect > 1.5) continue;
    const verticalOverlap = ay2 >= topBandStart && ay1 <= topBandEnd;
    if (!verticalOverlap) continue;

    if (ax1 <= screenWidth * 0.14 && ax2 <= bounds[0] + screenWidth * 0.04) {
      hasLeft = true;
    } else if (ax2 >= screenWidth * 0.86 && ax1 >= bounds[2] - screenWidth * 0.04) {
      hasRight = true;
    }
  }

  if (hasLeft && !hasRight) return 'incoming';
  if (hasRight && !hasLeft) return 'outgoing';
  return 'unknown';
}

function rgbToHueBin(r: number, g: number, b: number, max: number, chroma: number): number {
  let h = 0;
  if (chroma > 0) {
    if (max === r) h = ((g - b) / chroma) % 6;
    else if (max === g) h = (b - r) / chroma + 2;
    else h = (r - g) / chroma + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return Math.floor(h / 30) % 12;
}

export class BubbleColorSampler {
  private readonly scaleX: number;
  private readonly scaleY: number;
  private readonly canvasLuma: number | null;

  constructor(
    private readonly png: DecodedPng,
    private readonly deviceWidth: number,
    private readonly deviceHeight: number,
    chatTopRatio = 0.15,
    chatBottomRatio = 0.88,
  ) {
    this.scaleX = png.width / deviceWidth;
    this.scaleY = png.height / deviceHeight;
    this.canvasLuma = this.estimateCanvasLuma(chatTopRatio, chatBottomRatio);
  }

  private estimateCanvasLuma(topRatio: number, bottomRatio: number): number | null {
    const y0 = Math.max(0, Math.floor(this.png.height * topRatio));
    const y1 = Math.min(this.png.height - 1, Math.ceil(this.png.height * bottomRatio));
    if (y1 <= y0) return null;
    // Sample left/right outer gutters and center column where chat canvas normally shows through.
    const xs = [
      Math.max(0, Math.floor(this.png.width * 0.015)),
      Math.min(this.png.width - 1, Math.floor(this.png.width * 0.985)),
      Math.floor(this.png.width * 0.5),
    ];
    const stepY = Math.max(1, Math.floor((y1 - y0) / 48));
    const lumas: number[] = [];
    for (let y = y0; y <= y1; y += stepY) {
      for (const x of xs) {
        const idx = (y * this.png.width + x) * 4;
        const r = this.png.rgba[idx];
        const g = this.png.rgba[idx + 1];
        const b = this.png.rgba[idx + 2];
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        if (chroma <= 18) {
          lumas.push((0.299 * r + 0.587 * g + 0.114 * b) / 255);
        }
      }
    }
    if (lumas.length < 6) return null;
    lumas.sort((a, b) => a - b);
    return lumas[Math.floor(lumas.length / 2)];
  }

  sample(bounds: readonly [number, number, number, number]): BubbleColorSample {
    const px1 = Math.max(0, Math.floor(bounds[0] * this.scaleX));
    const py1 = Math.max(0, Math.floor(bounds[1] * this.scaleY));
    const px2 = Math.min(this.png.width, Math.ceil(bounds[2] * this.scaleX));
    const py2 = Math.min(this.png.height, Math.ceil(bounds[3] * this.scaleY));
    const bw = px2 - px1;
    const bh = py2 - py1;
    if (bw < 3 || bh < 3) {
      return { background: 'unknown', distinctBubble: false, tintedRatio: 0, neutralBubbleRatio: 0 };
    }

    const insetX = bw >= 12 ? Math.min(3, Math.floor(bw * 0.06)) : 0;
    const insetY = bh >= 12 ? Math.min(3, Math.floor(bh * 0.08)) : 0;
    const sx1 = px1 + insetX;
    const sy1 = py1 + insetY;
    const sx2 = Math.max(sx1 + 1, px2 - insetX);
    const sy2 = Math.max(sy1 + 1, py2 - insetY);

    const cols = Math.min(18, sx2 - sx1);
    const rows = Math.min(12, sy2 - sy1);
    const stepX = Math.max(1, (sx2 - sx1) / cols);
    const stepY = Math.max(1, (sy2 - sy1) / rows);

    let total = 0;
    let tinted = 0;
    let lightWhite = 0;
    let lightDistinct = 0;
    let darkDistinct = 0;
    const hueBins = new Uint16Array(12);
    const canvasLuma = this.canvasLuma;
    const darkTheme = canvasLuma !== null && canvasLuma <= 0.14;
    const lightGrayCanvas = canvasLuma !== null && canvasLuma >= 0.72 && canvasLuma <= 0.96;

    for (let fy = sy1; fy < sy2; fy += stepY) {
      const y = Math.min(this.png.height - 1, Math.floor(fy));
      for (let fx = sx1; fx < sx2; fx += stepX) {
        const x = Math.min(this.png.width - 1, Math.floor(fx));
        const idx = (y * this.png.width + x) * 4;
        const r = this.png.rgba[idx];
        const g = this.png.rgba[idx + 1];
        const b = this.png.rgba[idx + 2];
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const chroma = max - min;
        const val = max / 255;
        const sat = max > 0 ? chroma / max : 0;
        const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        total++;

        if (chroma >= 26 && sat >= 0.22 && val >= 0.25) {
          tinted++;
          hueBins[rgbToHueBin(r, g, b, max, chroma)]++;
        } else if (chroma <= 18) {
          if (val >= 0.94) lightWhite++;
          if (lightGrayCanvas && luma >= canvasLuma + 0.04) lightDistinct++;
          if (darkTheme && val >= 0.13 && val <= 0.38 && luma >= canvasLuma + 0.045) darkDistinct++;
        }
      }
    }

    if (!total) {
      return { background: 'unknown', distinctBubble: false, tintedRatio: 0, neutralBubbleRatio: 0 };
    }

    const tintedRatio = tinted / total;
    // Verify tinted pixels share a dominant hue band (adjacent 30° bins) to avoid photos/stickers.
    let bestHuePair = 0;
    for (let i = 0; i < 12; i++) {
      const pair = hueBins[i] + hueBins[(i + 1) % 12];
      if (pair > bestHuePair) bestHuePair = pair;
    }
    const hueCoherent = tinted > 0 && bestHuePair / tinted >= 0.7;

    if (tintedRatio >= 0.42 && hueCoherent) {
      return {
        background: 'tinted',
        distinctBubble: true,
        tintedRatio,
        neutralBubbleRatio: 0,
      };
    }

    const whiteRatio = lightWhite / total;
    const lightDistinctRatio = lightDistinct / total;
    const darkDistinctRatio = darkDistinct / total;
    const neutralBubbleRatio = Math.max(whiteRatio, lightDistinctRatio, darkDistinctRatio);

    if (tintedRatio <= 0.15) {
      if (darkTheme && darkDistinctRatio >= 0.42) {
        return { background: 'white', distinctBubble: true, tintedRatio, neutralBubbleRatio: darkDistinctRatio };
      }
      if (lightGrayCanvas && lightDistinctRatio >= 0.42) {
        return { background: 'white', distinctBubble: true, tintedRatio, neutralBubbleRatio: lightDistinctRatio };
      }
      if (!darkTheme && whiteRatio >= 0.45) {
        return {
          background: 'white',
          distinctBubble: lightGrayCanvas ? lightDistinctRatio >= 0.35 : false,
          tintedRatio,
          neutralBubbleRatio: whiteRatio,
        };
      }
    }

    return { background: 'unknown', distinctBubble: false, tintedRatio, neutralBubbleRatio };
  }
}

export function createBubbleColorSampler(
  o: Pick<Observation, 'screenshot' | 'width' | 'height'>,
  chatTopRatio = 0.15,
  chatBottomRatio = 0.88,
): BubbleColorSampler | null {
  if (!o.screenshot || !Number.isFinite(o.width) || !Number.isFinite(o.height) || o.width <= 0 || o.height <= 0) {
    return null;
  }
  const png = decodePngBase64(o.screenshot);
  if (!png) return null;
  return new BubbleColorSampler(png, o.width, o.height, chatTopRatio, chatBottomRatio);
}

/**
 * Fuses bubble geometry, sampled screenshot background color, and optional avatar adjacency
 * into a single direction and measured background classification.
 */
export function classifyChatBubble(input: {
  bounds: readonly [number, number, number, number];
  screenWidth: number;
  screenHeight: number;
  sampler?: BubbleColorSampler | null;
  avatarSide?: BubbleDirection;
}): BubbleClassification {
  const geo = classifyBubbleGeometry(input.bounds, input.screenWidth);
  const color = input.sampler ? input.sampler.sample(input.bounds) : null;
  const background = color && color.background !== 'unknown' ? color.background : undefined;
  const avatar = input.avatarSide ?? 'unknown';

  if (background === 'tinted') {
    // Strongly left-aligned colored bubbles (e.g. custom QQ VIP themes) still belong to the peer.
    if (geo.side === 'incoming' && geo.strength === 'strong') {
      return { direction: 'incoming', background, basis: 'geometry' };
    }
    return {
      direction: 'outgoing',
      background,
      basis: geo.side === 'outgoing' ? 'color-and-geometry' : 'color',
    };
  }

  if (geo.side !== 'unknown') {
    return {
      direction: geo.side,
      background,
      basis:
        background === 'white' && geo.side === 'incoming' ? 'color-and-geometry' : 'geometry',
    };
  }

  if (avatar !== 'unknown') {
    return { direction: avatar, background, basis: 'avatar' };
  }

  // Wide symmetric bubble with a clear neutral/white bubble fill contrasting the chat canvas.
  if (background === 'white' && color?.distinctBubble && geo.widthRatio >= 0.5) {
    return { direction: 'incoming', background, basis: 'color' };
  }

  return { direction: 'unknown', background, basis: 'unknown' };
}

/**
 * Refines vision-reported chat messages using real screenshot pixel sampling and geometry
 * whenever the observation carries a decodable PNG and a message includes valid bounds.
 */
export function refineVisualMessages(
  o: Pick<Observation, 'screenshot' | 'width' | 'height'>,
  messages: readonly VisualChatMessage[],
): VisualChatMessage[] {
  if (!messages.length) return [];
  const hasAnyBounds = messages.some((m) => Array.isArray(m.bounds) && m.bounds.length === 4);
  if (!hasAnyBounds) return messages.map((m) => ({ ...m }));
  const sampler = createBubbleColorSampler(o);
  if (!sampler) return messages.map((m) => ({ ...m }));
  return messages.map((m) => {
    const b = m.bounds;
    if (
      !Array.isArray(b) ||
      b.length !== 4 ||
      !b.every(Number.isFinite) ||
      b[0] < 0 ||
      b[1] < 0 ||
      b[2] > o.width ||
      b[3] > o.height ||
      b[2] <= b[0] ||
      b[3] <= b[1]
    ) {
      return { ...m };
    }
    const cls = classifyChatBubble({
      bounds: b,
      screenWidth: o.width,
      screenHeight: o.height,
      sampler,
    });
    if (!cls.background) return { ...m };
    const background = cls.background;
    let direction = m.direction;
    if (direction === 'unknown' && cls.direction !== 'unknown') {
      direction = cls.direction;
    } else if (cls.basis === 'color-and-geometry' && cls.direction !== 'unknown') {
      direction = cls.direction;
    } else if (cls.basis === 'color' && cls.background === 'tinted' && cls.direction === 'outgoing') {
      direction = 'outgoing';
    }
    return {
      ...m,
      direction,
      background,
    };
  });
}

/**
 * Computes a deterministic visual hash of the central chat message viewport (y: 15%..84%),
 * excluding top status/title bars (clock, battery, network) and bottom composer/gesture strips
 * so reopening an unchanged canvas chat hours or days later produces the exact same hash.
 */
export function computeChatBodyVisualHash(screenshotBase64: string | undefined): string | null {
  const img = decodePngBase64(screenshotBase64);
  if (!img || img.width < 16 || img.height < 16) return null;
  const cols = 32;
  const rows = 48;
  const x0 = Math.floor(img.width * 0.04);
  const x1 = Math.max(x0 + 1, Math.floor(img.width * 0.96));
  const y0 = Math.floor(img.height * 0.15);
  const y1 = Math.max(y0 + 1, Math.floor(img.height * 0.84));
  const grid = new Uint8Array(cols * rows);
  let out = 0;
  for (let r = 0; r < rows; r++) {
    const py = Math.min(img.height - 1, y0 + Math.floor(((r + 0.5) * (y1 - y0)) / rows));
    const rowOff = py * img.width;
    for (let c = 0; c < cols; c++) {
      const px = Math.min(img.width - 1, x0 + Math.floor(((c + 0.5) * (x1 - x0)) / cols));
      const idx = (rowOff + px) * 4;
      const luma = img.rgba[idx] * 77 + img.rgba[idx + 1] * 150 + img.rgba[idx + 2] * 29;
      grid[out++] = (luma >> 12) & 0x0f;
    }
  }
  return createHash('sha256').update(grid).digest('hex').slice(0, 24);
}
