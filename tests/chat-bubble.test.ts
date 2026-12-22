import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  classifyBubbleGeometry,
  classifyChatBubble,
  createBubbleColorSampler,
  decodePngBase64,
  detectAvatarSide,
  refineVisualMessages,
} from '../src/chat-bubble.js';
import { observeChat, observeVisualChat } from '../src/conversation.js';
import { LivedMemory } from '../src/lived-memory.js';
import { Store } from '../src/store.js';
import type { Observation, UiNode } from '../src/types.js';

type RGB = [number, number, number];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

/** Synthesizes a valid 8-bit RGB PNG with colored rectangles (and optional ink stripes). */
function makeScreenPng(
  width: number,
  height: number,
  canvas: RGB,
  rects: Array<{ box: [number, number, number, number]; fill: RGB; ink?: RGB }>,
  filterType: 0 | 1 | 2 | 3 | 4 = 0,
): string {
  const pixels = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    pixels[i * 3] = canvas[0];
    pixels[i * 3 + 1] = canvas[1];
    pixels[i * 3 + 2] = canvas[2];
  }
  for (const r of rects) {
    const [x1, y1, x2, y2] = r.box;
    for (let y = Math.max(0, y1); y < Math.min(height, y2); y++) {
      for (let x = Math.max(0, x1); x < Math.min(width, x2); x++) {
        // Simulate ~15% text glyph strokes inside the bubble when ink is specified.
        const isInk =
          r.ink &&
          y > y1 + 4 &&
          y < y2 - 4 &&
          x > x1 + 4 &&
          x < x2 - 4 &&
          (x % 6 === 0 || y % 8 === 0);
        const c = isInk ? r.ink! : r.fill;
        const idx = (y * width + x) * 3;
        pixels[idx] = c[0];
        pixels[idx + 1] = c[1];
        pixels[idx + 2] = c[2];
      }
    }
  }
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1);
    raw[rowOff] = filterType;
    for (let x = 0; x < stride; x++) {
      const curr = pixels[y * stride + x];
      const left = x >= 3 ? pixels[y * stride + x - 3] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const upLeft = y > 0 && x >= 3 ? pixels[(y - 1) * stride + x - 3] : 0;
      let filtered = curr;
      if (filterType === 1) filtered = (curr - left) & 0xff;
      else if (filterType === 2) filtered = (curr - up) & 0xff;
      else if (filterType === 3) filtered = (curr - ((left + up) >> 1)) & 0xff;
      else if (filterType === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        const pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        filtered = (curr - pred) & 0xff;
      }
      raw[rowOff + 1 + x] = filtered;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return png.toString('base64');
}

function uiNode(
  id: string,
  text: string,
  bounds: [number, number, number, number],
  over: Partial<UiNode> = {},
): UiNode {
  return {
    id,
    text,
    description: '',
    resourceId: id,
    className: over.editable ? 'EditText' : 'TextView',
    package: 'com.tencent.mm',
    bounds,
    clickable: false,
    editable: false,
    password: false,
    ...over,
  };
}

function withStore<T>(fn: (store: Store) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'chat-bubble-'));
  const store = new Store(dir);
  try {
    return fn(store);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('PNG decoder supports all 5 PNG scanline filters and rejects synthetic non-PNG strings cleanly', () => {
  for (const filter of [0, 1, 2, 3, 4] as const) {
    const b64 = makeScreenPng(
      40,
      30,
      [237, 237, 237],
      [{ box: [10, 5, 30, 25], fill: [149, 236, 105] }],
      filter,
    );
    const decoded = decodePngBase64(b64);
    assert.ok(decoded, `filter ${filter} should decode`);
    assert.equal(decoded.width, 40);
    assert.equal(decoded.height, 30);
    const idx = (15 * 40 + 20) * 4;
    assert.deepEqual([decoded.rgba[idx], decoded.rgba[idx + 1], decoded.rgba[idx + 2]], [149, 236, 105]);
  }
  assert.equal(decodePngBase64('synthetic-current-screenshot-base64'), null);
  assert.equal(decodePngBase64(''), null);
  assert.equal(decodePngBase64(undefined), null);
});

test('geometry classifier handles long outgoing bubbles crossing center and keeps centered notices unknown', () => {
  const W = 1080;
  // Short incoming
  assert.equal(classifyBubbleGeometry([150, 300, 420, 380], W).side, 'incoming');
  // Short outgoing
  assert.equal(classifyBubbleGeometry([660, 300, 930, 380], W).side, 'outgoing');
  // Long multi-line outgoing crossing screen midpoint (x1 < 0.5*W, right-aligned next to right avatar)
  const longOut = classifyBubbleGeometry([240, 420, 930, 620], W);
  assert.equal(longOut.side, 'outgoing');
  // Long multi-line incoming crossing screen midpoint
  const longIn = classifyBubbleGeometry([150, 650, 840, 850], W);
  assert.equal(longIn.side, 'incoming');
  // Centered system notice ("你撤回了一条消息") must NOT be misclassified as incoming
  const centered = classifyBubbleGeometry([320, 900, 760, 940], W);
  assert.equal(centered.side, 'unknown');
});

test('WeChat light mode pixel sampling + geometry classifies long, wide symmetric, and centered messages accurately', () => {
  // Downscaled 540x960 PNG representing 1080x1920 device screen (scale 0.5)
  const png = makeScreenPng(540, 960, [237, 237, 237], [
    // Incoming white bubble [150, 320, 480, 400] -> [75, 160, 240, 200]
    { box: [75, 160, 240, 200], fill: [255, 255, 255], ink: [25, 25, 25] },
    // Long outgoing WeChat green bubble crossing center [220, 440, 930, 620] -> [110, 220, 465, 310]
    { box: [110, 220, 465, 310], fill: [149, 236, 105], ink: [20, 20, 20] },
    // Extra-wide symmetric outgoing green bubble [150, 660, 930, 820] -> [75, 330, 465, 410]
    { box: [75, 330, 465, 410], fill: [149, 236, 105], ink: [20, 20, 20] },
    // Extra-wide symmetric incoming white bubble [150, 860, 930, 1020] -> [75, 430, 465, 510]
    { box: [75, 430, 465, 510], fill: [255, 255, 255], ink: [25, 25, 25] },
    // Centered bare-canvas system notice [320, 1060, 760, 1100]: no bubble fill, only dark ink on canvas
    { box: [160, 530, 380, 550], fill: [237, 237, 237], ink: [140, 140, 140] },
  ]);

  withStore((store) => {
    const o: Observation = {
      serial: 'fixture',
      connected: true,
      package: 'com.tencent.mm',
      battery: 90,
      temperature: 25,
      width: 1080,
      height: 1920,
      observedAt: '2026-12-22T00:00:00.000Z',
      capturedAt: '2026-12-22T00:00:00.000Z',
      fingerprint: 'wechat-light',
      screenshot: png,
      ui: [
        uiNode('title', '小明', [300, 50, 780, 120]),
        uiNode('m1', '今天有空吗', [150, 320, 480, 400]),
        uiNode('m2', '这是一条非常长横跨屏幕中线的自己发出去的多行回复消息', [220, 440, 930, 620]),
        uiNode('m3', '这是一条左右完全对称的超宽绿色己方气泡消息', [150, 660, 930, 820]),
        uiNode('m4', '这是一条左右完全对称的超宽白色对方气泡消息', [150, 860, 930, 1020]),
        uiNode('sys', '你撤回了一条消息', [320, 1060, 760, 1100]),
        uiNode('composer', '', [100, 1720, 880, 1820], { editable: true, focused: true }),
      ],
    };

    const chat = observeChat(store, o)!;
    assert.ok(chat);
    assert.deepEqual(
      chat.observedMessages?.map((m) => [m.text, m.direction, m.background]),
      [
        ['今天有空吗', 'incoming', 'white'],
        ['这是一条非常长横跨屏幕中线的自己发出去的多行回复消息', 'outgoing', 'tinted'],
        ['这是一条左右完全对称的超宽绿色己方气泡消息', 'outgoing', 'tinted'],
        ['这是一条左右完全对称的超宽白色对方气泡消息', 'incoming', 'white'],
        ['你撤回了一条消息', 'unknown', undefined],
      ],
    );
    assert.equal(chat.incoming, '今天有空吗\n这是一条左右完全对称的超宽白色对方气泡消息');
    assert.equal(
      chat.outgoing,
      '这是一条非常长横跨屏幕中线的自己发出去的多行回复消息\n这是一条左右完全对称的超宽绿色己方气泡消息',
    );
  });
});

test('WeChat dark mode distinguishes dark-gray incoming bubbles from dark-green outgoing bubbles', () => {
  const png = makeScreenPng(270, 480, [17, 17, 17], [
    // Wide symmetric incoming dark-gray bubble #2C2C2C
    { box: [38, 120, 232, 170], fill: [44, 44, 44], ink: [220, 220, 220] },
    // Wide symmetric outgoing WeChat dark-green bubble #28B561
    { box: [38, 200, 232, 250], fill: [40, 181, 97], ink: [15, 25, 18] },
  ]);
  const sampler = createBubbleColorSampler({ screenshot: png, width: 1080, height: 1920 });
  assert.ok(sampler);

  const incomingCls = classifyChatBubble({
    bounds: [152, 480, 928, 680],
    screenWidth: 1080,
    screenHeight: 1920,
    sampler,
  });
  assert.equal(incomingCls.background, 'white');
  assert.equal(incomingCls.direction, 'incoming');

  const outgoingCls = classifyChatBubble({
    bounds: [152, 800, 928, 1000],
    screenWidth: 1080,
    screenHeight: 1920,
    sampler,
  });
  assert.equal(outgoingCls.background, 'tinted');
  assert.equal(outgoingCls.direction, 'outgoing');
});

test('QQ strongly left-aligned VIP colored bubble stays incoming while right blue bubble is outgoing', () => {
  const png = makeScreenPng(270, 480, [242, 242, 242], [
    // Peer uses a pink VIP bubble on the left [150, 320, 440, 400] -> [38, 80, 110, 100]
    { box: [38, 80, 110, 100], fill: [255, 140, 180], ink: [30, 30, 30] },
    // Self blue QQ bubble on the right [240, 480, 930, 620] -> [60, 120, 232, 155]
    { box: [60, 120, 232, 155], fill: [0, 153, 255], ink: [255, 255, 255] },
  ]);
  const sampler = createBubbleColorSampler({ screenshot: png, width: 1080, height: 1920 });
  const peerVip = classifyChatBubble({
    bounds: [150, 320, 440, 400],
    screenWidth: 1080,
    screenHeight: 1920,
    sampler,
  });
  assert.equal(peerVip.direction, 'incoming');

  const selfBlue = classifyChatBubble({
    bounds: [240, 480, 930, 620],
    screenWidth: 1080,
    screenHeight: 1920,
    sampler,
  });
  assert.equal(selfBlue.direction, 'outgoing');
  assert.equal(selfBlue.background, 'tinted');
});

test('avatar adjacency breaks symmetry when screenshot pixels are unavailable', () => {
  const leftAvatar = uiNode('av-left', '', [24, 500, 124, 600], { className: 'ImageView' });
  const rightAvatar = uiNode('av-right', '', [956, 800, 1056, 900], { className: 'ImageView' });
  assert.equal(
    detectAvatarSide([150, 500, 930, 660], [leftAvatar, rightAvatar], 'com.tencent.mm', 1080, 1920),
    'incoming',
  );
  assert.equal(
    detectAvatarSide([150, 800, 930, 960], [leftAvatar, rightAvatar], 'com.tencent.mm', 1080, 1920),
    'outgoing',
  );
});

test('visual reading and livedMemory use real screenshot pixel background to correct misreads and block white-bubble self attribution', () => {
  const png = makeScreenPng(270, 480, [237, 237, 237], [
    // Peer repeats our words in a white bubble on the left [150, 360, 580, 440] -> [38, 90, 145, 110]
    { box: [38, 90, 145, 110], fill: [255, 255, 255], ink: [20, 20, 20] },
    // Our own reply in a green bubble on the right [240, 520, 930, 640] -> [60, 130, 232, 160]
    { box: [60, 130, 232, 160], fill: [149, 236, 105], ink: [20, 20, 20] },
  ]);

  withStore((store) => {
    const lived = new LivedMemory(store, () => Date.parse('2026-12-22T00:00:00.000Z'));
    const editor = {
      id: 'ime',
      text: '',
      description: '',
      resourceId: 'phone-life:ime-focus',
      className: 'com.tencent.mm.ui.widget.MMEditText',
      package: 'com.tencent.mm',
      bounds: [0, 0, 0, 0] as [number, number, number, number],
      clickable: false,
      editable: true,
      focused: true,
      password: false,
      source: 'ime-focus',
      imeFocusKey: 'b'.repeat(64),
      imeActivity: 'com.tencent.mm.ui.LauncherUI',
      imeEditorRole: 'plain',
    } as UiNode;

    const o: Observation = {
      serial: 'fixture',
      connected: true,
      package: 'com.tencent.mm',
      battery: 90,
      temperature: 25,
      width: 1080,
      height: 1920,
      observedAt: '2026-12-22T00:00:00.000Z',
      capturedAt: '2026-12-22T00:00:00.000Z',
      fingerprint: 'visual-fp',
      screenshot: png,
      ui: [editor],
    };

    // Suppose the vision model misread both directions and omitted background, but provided bounds:
    const rawReading = {
      title: 'alice',
      messages: [
        { text: '明天见', direction: 'outgoing' as const, bounds: [150, 360, 580, 440] as [number, number, number, number] },
        { text: '明天见', direction: 'incoming' as const, bounds: [240, 520, 930, 640] as [number, number, number, number] },
      ],
    };

    const refined = refineVisualMessages(o, rawReading.messages);
    assert.equal(refined[0].direction, 'incoming');
    assert.equal(refined[0].background, 'white');
    assert.equal(refined[1].direction, 'outgoing');
    assert.equal(refined[1].background, 'tinted');

    const visualChat = observeVisualChat(store, o, rawReading)!;
    assert.ok(visualChat);
    assert.equal(visualChat.incoming, '明天见');
    assert.equal(visualChat.outgoing, '明天见');

    // Now record that we acknowledged sending '明天见'; livedMemory must mark ONLY the green bubble as self!
    lived.recordAction(1, { kind: 'compose_text', text: '明天见' }, o, 'ACKNOWLEDGED_OUTCOME_UNKNOWN', '道别', visualChat);
    lived.observeChat(o, visualChat, rawReading);
    const seen = lived.context(o, visualChat).currentThread.lastSeen!.messages!;
    assert.equal(seen[0].direction, 'incoming', 'white pixel bubble must never be self-attributed even when text matches ownRecentWords');
    assert.equal(seen[1].direction, 'self');
    assert.equal(seen[1].selfBasis, 'own-words-and-tinted-bubble');

    // UI-tree path with real PNG also prevents white-bubble false self attribution!
    const uiObs: Observation = {
      ...o,
      fingerprint: 'ui-fp',
      ui: [
        uiNode('title', 'alice', [300, 50, 780, 120]),
        uiNode('m-peer', '明天见', [150, 360, 580, 440]),
        uiNode('m-self', '明天见', [240, 520, 930, 640]),
        uiNode('composer', '', [100, 1720, 880, 1820], { editable: true, focused: true }),
      ],
    };
    const uiChat = observeChat(store, uiObs)!;
    lived.recordAction(2, { kind: 'compose_text', text: '明天见' }, uiObs, 'ACKNOWLEDGED_OUTCOME_UNKNOWN', '道别', uiChat);
    lived.observeChat(uiObs, uiChat);
    const uiSeen = lived.context(uiObs, uiChat).currentThread.lastSeen!.messages!;
    assert.equal(uiSeen[0].direction, 'incoming');
    assert.equal(uiSeen[1].direction, 'self');
    assert.equal(uiSeen[1].selfBasis, 'own-words-and-tinted-bubble');
  });
});
