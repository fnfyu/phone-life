import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import type { Context as HostContext } from '@deepseek-ai/cordis';
import type { GenerateOptions, ImageBlock, StreamChunk } from '@deepseek-ai/dsh-llm';
import { HostModel, ModelCallError, type GenerationInput } from '../src/host-model.js';

// Exercise the complete installed host attachment implementation, not the
// research extraction (which omits transitive dependencies and declarations).
const require = createRequire(import.meta.url);
const hostRequire = createRequire(require.resolve('@deepseek-ai/dsh/package.json'));
const load = (name: string) => import(pathToFileURL(hostRequire.resolve(name)).href);
const { Context } = await load('@deepseek-ai/cordis');
const { LocalAttachmentStore } = await load('@deepseek-ai/dsh-attachment-local');

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let n = 0; n < 8; n++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, bytes: Buffer): Buffer {
  const name = Buffer.from(type); const size = Buffer.alloc(4); size.writeUInt32BE(bytes.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([name, bytes])));
  return Buffer.concat([size, name, bytes, crc]);
}
// Synthetic two-pixel red/blue raster. No real screenshots, device, credentials,
// HTTP server, provider requests, discovery probes, or user DSH_HOME involved.
const header = Buffer.alloc(13); header.writeUInt32BE(2); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 2;
const png = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), pngChunk('IHDR', header),
  pngChunk('IDAT', deflateSync(Buffer.from([0,255,0,0,0,0,255]))), pngChunk('IEND', Buffer.alloc(0))]);
const screenshot = png.toString('base64');
const selection = { provider: 'offline-host', model: 'fixture-image-model' };
const complete: StreamChunk[] = [
  { type: 'text-delta', index: 0, text: 'red ' }, { type: 'text-delta', index: 0, text: 'and blue' },
  { type: 'usage', usage: { inputTokens: 11, outputTokens: 3, cacheReadTokens: 5, cacheWriteTokens: 2 } },
  { type: 'finish', reason: { kind: 'stop' } },
];
function fixture(options: {
  attachments?: unknown; catalogModalities?: string[]; resolvedModalities?: string[];
  resolveError?: Error; chunks?: StreamChunk[];
  consume?: (request: GenerateOptions) => Promise<void>;
} = {}) {
  const requests: GenerateOptions[] = [];
  let resolutions = 0;
  const llm = {
    listProviders: () => [{ id: selection.provider }],
    listModels: async () => [{ id: selection.model, name: 'Offline fixture', inputModalities: options.catalogModalities }],
    resolveModelInfo: async () => {
      resolutions++;
      if (options.resolveError) throw options.resolveError;
      return { id: selection.model, name: 'Offline fixture', inputModalities: options.resolvedModalities };
    },
    stream: async function* (request: GenerateOptions) {
      requests.push(request);
      await options.consume?.(request);
      yield* options.chunks ?? complete;
    },
  };
  const ctx = { get: (name: string) => name === 'llm' ? llm : name === 'attachments' ? options.attachments : undefined };
  return { model: new HostModel(ctx as HostContext), requests, resolutions: () => resolutions };
}
function input(extra: Partial<GenerationInput> = {}): GenerationInput {
  return { selection, prompt: 'Describe this screen', maxOutputTokens: 80, signal: new AbortController().signal, ...extra };
}
async function withStore(run: (store: HostContext['attachments'], home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(join(tmpdir(), 'phone-life-host-image-'));
  const ctx = new Context();
  try { await run(new LocalAttachmentStore(ctx, { dshHome: home }), home); }
  finally {
    // Only remove the temporary directory this test owns, never user DSH_HOME.
    assert.equal(dirname(resolve(home)), resolve(tmpdir()));
    assert.ok(basename(home).startsWith('phone-life-host-image-'));
    await rm(home, { recursive: true, force: true });
  }
}

test('host image generation stores a real attachment and its provider request projection is readable', async () => {
  await withStore(async (store, home) => {
    let image: ImageBlock | undefined;
    const f = fixture({ attachments: store, resolvedModalities: ['text', 'image'], consume: async request => {
      assert.deepEqual(request.messages[0].content[0], { type: 'text', text: 'Describe this screen' });
      image = request.messages[0].content.find((part): part is ImageBlock => part.type === 'image');
      assert.ok(image);
      assert.match(image.attachment.attachmentId, /^sha256:[a-f0-9]{64}$/);
      assert.equal(image.attachment.mediaType, 'image/png');
      assert.equal(image.attachment.width, 2); assert.equal(image.attachment.height, 1);
      const stored = await store.readImage(image.attachment);
      assert.deepEqual(Buffer.from(stored.data), png);
      const projection = await store.readImageRequest(image.attachment, { width: 2, height: 1, maxBytes: 10000 }, request.signal);
      assert.equal(projection.width, 2); assert.equal(projection.height, 1);
      assert.ok(projection.data.length > 0);
    } });
    assert.equal(await f.model.visionReady(selection), true, 'resolved metadata suffices without a standalone endpoint/probe');
    assert.equal(f.requests.length, 0, 'readiness must not generate');
    assert.deepEqual(await f.model.generate(input({ screenshot })), {
      text: 'red and blue', inputTokens: 18, outputTokens: 3, usageKnown: true,
    });
    assert.equal(f.requests[0].maxTokens, 80);
    assert.ok(image);
    // Persistence is the normal host contract, including reuse by a new store.
    const resumedStore = new LocalAttachmentStore(new Context(), { dshHome: home });
    assert.deepEqual(Buffer.from((await resumedStore.readImage(image.attachment)).data), png);
    await f.model.generate(input({ screenshot: `data:image/png;base64,${screenshot}` }));
    const secondImage = f.requests[1].messages[0].content.find(part => part.type === 'image');
    assert.equal(secondImage?.attachment.attachmentId, image.attachment.attachmentId);
  });
});

test('host vision readiness requires the actual resolved capability and a usable attachment service', async () => {
  const service = { saveImage: async () => { throw new Error('readiness must not save'); } };
  for (const modalities of [undefined, ['text']]) {
    const f = fixture({ attachments: service, catalogModalities: ['text', 'image'], resolvedModalities: modalities });
    assert.equal(await f.model.visionReady(selection), false, 'catalog claims do not override resolved metadata');
    await assert.rejects(f.model.generate(input({ screenshot })), { code: 'VISION_UNSUPPORTED' });
    assert.equal(f.requests.length, 0);
  }
  for (const attachments of [undefined, {}, { saveImage: true }]) {
    const f = fixture({ attachments, resolvedModalities: ['image'] });
    assert.equal(await f.model.visionReady(selection), false);
    await assert.rejects(f.model.generate(input({ screenshot })), { code: 'NO_ATTACHMENT_SERVICE' });
    assert.equal(f.requests.length, 0);
  }
  const f = fixture({ attachments: service, resolvedModalities: ['image'] });
  assert.equal(await f.model.visionReady(null), false);
  assert.equal(await f.model.visionReady({ ...selection, model: 'not-in-catalog' }), false);
  assert.equal(await fixture({ attachments: service, resolveError: new Error('adapter unavailable') }).model.visionReady(selection), false);
});

test('host rejects invalid screenshot encodings before saving or generating', async () => {
  let saves = 0;
  const f = fixture({ resolvedModalities: ['image'], attachments: { saveImage: async () => { saves++; } } });
  for (const invalid of ['', 'not base64', 'data:image/jpeg;base64,' + screenshot, screenshot + '\n', 'AAAA', 'A'.repeat(16 * 1024 * 1024 + 4)]) {
    await assert.rejects(f.model.generate(input({ screenshot: invalid })), { code: 'INVALID_SCREENSHOT' });
  }
  assert.equal(saves, 0); assert.equal(f.requests.length, 0);
});

test('host accepts a normal screenshot payload larger than one MiB of base64', async () => {
  const width = 512; const height = 512;
  const ihdr = Buffer.from(header); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4);
  const pixels = Buffer.alloc(height * (width * 3 + 1)); let seed = 1;
  for (let y = 0; y < height; y++) for (let x = 1; x <= width * 3; x++) {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    pixels[y * (width * 3 + 1) + x] = seed & 255;
  }
  const large = Buffer.concat([png.subarray(0, 8), pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(pixels)), pngChunk('IEND', Buffer.alloc(0))]).toString('base64');
  assert.ok(large.length > 1024 * 1024);
  await withStore(async store => {
    const f = fixture({ attachments: store, resolvedModalities: ['image'] });
    const result = await f.model.generate(input({ screenshot: large }));
    assert.equal(result.text, 'red and blue');
    const image = f.requests[0].messages[0].content.find(part => part.type === 'image');
    assert.ok(image); assert.equal(image.attachment.width, width); assert.equal(image.attachment.height, height);
    assert.ok((await store.readImage(image.attachment)).data.length > 0);
  });
});

test('real host attachment admission rejects a truncated PNG without starting generation', async () => {
  await withStore(async store => {
    const f = fixture({ attachments: store, resolvedModalities: ['image'] });
    await assert.rejects(f.model.generate(input({ screenshot: png.subarray(0, 16).toString('base64') })));
    assert.equal(f.requests.length, 0);
  });
});

test('abort before generation or during durable image preparation never starts the model stream', async () => {
  let saves = 0;
  const controller = new AbortController();
  controller.abort(new Error('cancel before preparation'));
  const f = fixture({ attachments: { saveImage: async () => { saves++; } }, resolvedModalities: ['image'] });
  await assert.rejects(f.model.generate(input({ screenshot, signal: controller.signal })), /cancel before preparation/);
  assert.equal(f.resolutions(), 0); assert.equal(saves, 0); assert.equal(f.requests.length, 0);
  await withStore(async store => {
    const during = new AbortController();
    const g = fixture({ resolvedModalities: ['image'], attachments: { saveImage: async (value: Parameters<typeof store.saveImage>[0]) => {
      const ref = await store.saveImage(value);
      during.abort(new Error('cancel after durable save'));
      return ref;
    } } });
    await assert.rejects(g.model.generate(input({ screenshot, signal: during.signal })), /cancel after durable save/);
    assert.equal(g.requests.length, 0);
  });
});

test('text-only host streaming needs no attachment service and preserves known/unknown usage', async () => {
  const f = fixture();
  assert.deepEqual(await f.model.generate(input()), { text: 'red and blue', inputTokens: 18, outputTokens: 3, usageKnown: true });
  assert.deepEqual(f.requests[0].messages, [{ role: 'user', content: [{ type: 'text', text: 'Describe this screen' }] }]);
  const g = fixture({ chunks: [{ type: 'text-delta', index: 0, text: 'plain' }, { type: 'finish', reason: { kind: 'stop' } }] });
  assert.deepEqual(await g.model.generate(input()), { text: 'plain', inputTokens: 0, outputTokens: 0, usageKnown: false });
});

test('temporal frames share one decision request with time labels and a four-image bound', async () => {
 await withStore(async store=>{
  const f=fixture({attachments:store,resolvedModalities:['image']});
  await f.model.generate(input({screenshot,frames:[{at:'2026-10-16T01:00:00Z',screenshot},{at:'2026-10-16T01:00:05Z',screenshot},{at:'2026-10-16T01:00:10Z',screenshot}]}));
  assert.equal(f.requests.length,1);
  const content=f.requests[0].messages[0].content;
  assert.equal(content.filter(p=>p.type==='image').length,4);
  assert.ok(content.some(p=>p.type==='text'&&p.text.includes('01:00:05')));
  await assert.rejects(f.model.generate(input({screenshot,frames:Array.from({length:4},()=>({at:'fixture',screenshot}))})),{code:'INVALID_SCREENSHOT'});
  assert.equal(f.requests.length,1);
 });
});

test('host streaming failures retain accumulated output and usage', async () => {
  for (const [reason, code] of [
    [{ kind: 'max-tokens' }, 'OUTPUT_TRUNCATED'],
    [{ kind: 'error', failure: { code: 'OFFLINE_FAILURE', message: 'fixture rejected' } }, 'OFFLINE_FAILURE'],
  ] as const) {
    const f = fixture({ chunks: [...complete.slice(0, -1), { type: 'finish', reason }] });
    await assert.rejects(f.model.generate(input()), (error: unknown) => {
      assert.ok(error instanceof ModelCallError); assert.equal(error.code, code);
      assert.deepEqual(error.usage, { text: 'red and blue', inputTokens: 18, outputTokens: 3, usageKnown: true });
      return true;
    });
  }
  await assert.rejects(fixture({ chunks: complete.slice(0, -1) }).model.generate(input()), { code: 'INCOMPLETE_STREAM' });
  await assert.rejects(fixture({ chunks: [{ type: 'finish', reason: { kind: 'stop' } }] }).model.generate(input()), { code: 'EMPTY_RESPONSE' });
  await assert.rejects(fixture({ chunks: [{ type: 'usage', usage: { inputTokens: -1, outputTokens: 2 } }] }).model.generate(input()), { code: 'INVALID_USAGE' });
});
