import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VoiceStudio, type VoiceAssetProvider } from '../src/voice-studio.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { AssetLibrary } from '../src/assets.js';
import { Store } from '../src/store.js';
const noImport = () => { throw new Error('must not import'); };
const provider = (path: VoiceAssetProvider['path']): VoiceAssetProvider => ({ path, add: noImport });

test('conversion without a personal reference explicitly needs-reference, without reading source or spawning', async () => {
  let accessed = false;
  const studio = new VoiceStudio({ assets: {
    path: () => { accessed = true; throw new Error('must not read'); },
    add: noImport,
  }, workspace: process.cwd() });
  assert.deepEqual(await studio.convert('source', undefined, 'speech'), {
    status: 'needs-reference', message: 'Add an authorized personal reference audio asset (1–25 seconds).',
  });
  assert.equal(accessed, false);
});

test('only owned local audio assets reach conversion; invalid mode and hostile identifiers fail closed', async () => {
  let resolved = 0;
  const studio = new VoiceStudio({ assets: provider(() => { resolved++; throw new Error('AssetLibrary refused it'); }), workspace: process.cwd() });
  assert.equal((await studio.convert('../secrets.wav', 'reference', 'speech')).status, 'invalid-input');
  assert.equal(resolved, 0);
  assert.equal((await studio.convert('source', 'reference', 'tts' as 'speech')).status, 'invalid-input');
  assert.equal((await studio.convert('source', 'reference', 'speech')).status, 'invalid-input');
});

test('already cancelled conversion does not read assets or start a GPU job', async () => {
  const controller = new AbortController(); controller.abort();
  const studio = new VoiceStudio({ assets: provider(() => { throw new Error('must not resolve'); }), workspace: process.cwd() });
  assert.equal((await studio.convert('source', 'reference', 'singing', { signal: controller.signal })).status, 'cancelled');
});

test('missing installation reports setup command without importing fabricated audio', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'voice-install-test-'));
  try {
    const audio = join(workspace, 'input.wav'); writeFileSync(audio, Buffer.alloc(44));
    const assets = provider(() => ({ path: audio, asset: { kind: 'audio', mime: 'audio/wav', bytes: 44, sha256: createHash('sha256').update(Buffer.alloc(44)).digest('hex') } as any }));
    const result = await new VoiceStudio({ assets, workspace }).convert('source', 'reference', 'speech');
    assert.equal(result.status, 'unavailable');
    assert.match('message' in result ? result.message : '', /setup-voice\.py/);
  } finally { rmSync(workspace, { recursive: true, force: true }); }
});

test('an explicit Python setting must be absolute and exist, with no PATH/default fallback', async () => {
  const workspace = mkdtempSync(join(tmpdir(), 'voice-python-setting-'));
  try {
    for (const pythonPath of ['python.exe', join(workspace, 'python.exe')]) {
      let accessed = false;
      const studio = new VoiceStudio({ assets: provider(() => { accessed = true; throw new Error('must not resolve'); }), workspace: process.cwd(), pythonPath });
      const result = await studio.convert('source', 'reference', 'speech');
      assert.equal(result.status, 'unavailable');
      assert.match('message' in result ? result.message : '', /Configured voice Python/);
      assert.equal(accessed, false);
    }
  } finally { rmSync(workspace, { recursive: true, force: true }); }
});

test('real pinned local Seed-VC converts labelled synthetic fixtures into an actual imported WAV', { skip: process.env.VOICE_INTEGRATION !== '1' }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'voice-real-test-'));
  const store = new Store(directory);
  try {
    const assets = new AssetLibrary(store);
    const source = assets.add({ title: 'SYNTHETIC technical source', filename: 'source.wav', data: readFileSync('voice-worker/fixtures/synthetic-speech-source.wav'), origin: 'synthetic-technical-fixture', tags: ['synthetic', 'not-personal-voice'] });
    const reference = assets.add({ title: 'SYNTHETIC technical reference', filename: 'reference.wav', data: readFileSync('voice-worker/fixtures/synthetic-reference.wav'), origin: 'synthetic-technical-fixture', tags: ['synthetic', 'not-personal-voice'] });
    const studio = new VoiceStudio({ assets, workspace: process.cwd() });
    const cancellation = new AbortController();
    const interrupted = studio.convert(source.id, reference.id, 'speech', { signal: cancellation.signal });
    assert.equal((await new VoiceStudio({ assets, workspace: process.cwd() }).convert(source.id, reference.id, 'speech')).status, 'busy');
    cancellation.abort();
    assert.equal((await interrupted).status, 'cancelled');
    assert.equal((await new VoiceStudio({ assets, workspace: process.cwd(), timeoutMs: 1000 }).convert(source.id, reference.id, 'speech')).status, 'timeout');
    const result = await studio.convert(source.id, reference.id, 'speech');
    assert.equal(result.status, 'converted', JSON.stringify(result));
    if (result.status !== 'converted') return;
    const converted = assets.path(result.assetId);
    assert.equal(converted.asset.mime, 'audio/wav');
    assert.equal(converted.asset.shareable, false);
    assert.match(converted.asset.title, /SYNTHETIC/);
    assert.ok(converted.asset.tags.includes('synthetic'));
    assert.equal(result.metadata.syntheticFixture, true);
    assert.equal(result.metadata.sampleRate, 22050);
    assert.equal(result.metadata.localOnly, true);
    assert.ok(converted.asset.bytes > 10000);
    assert.notEqual(converted.asset.sha256, source.sha256);
    // Persist explicit technical evidence only when the real inference opt-in is set.
    writeFileSync('voice-worker/fixtures/converted-synthetic-speech.wav', readFileSync(converted.path));
    writeFileSync('voice-worker/fixtures/converted-synthetic-speech.json', JSON.stringify({ ...result.metadata, syntheticFixture: true, notQualityAcceptance: true }, null, 2));
  } finally { store.db.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('real 44.1 kHz F0 SVC converts an original synthetic vowel source (not a human singing acceptance)', { skip: process.env.VOICE_INTEGRATION !== '1' }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'voice-svc-real-test-'));
  const store = new Store(directory);
  try {
    const assets = new AssetLibrary(store);
    const source = assets.add({ title: 'SYNTHETIC original vowel source (not human singing)', filename: 'source.wav', data: readFileSync('voice-worker/fixtures/synthetic-original-vowel-source.wav'), origin: 'synthetic-technical-fixture', tags: ['synthetic', 'not-personal-voice'] });
    const reference = assets.add({ title: 'SYNTHETIC technical reference', filename: 'reference.wav', data: readFileSync('voice-worker/fixtures/synthetic-reference.wav'), origin: 'synthetic-technical-fixture', tags: ['synthetic', 'not-personal-voice'] });
    const pythonPath = join(process.cwd(), '.venv-voice', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    const result = await new VoiceStudio({ assets, workspace: process.cwd(), pythonPath }).convert(source.id, reference.id, 'singing');
    assert.equal(result.status, 'converted', JSON.stringify(result));
    if (result.status !== 'converted') return;
    assert.equal(result.metadata.sampleRate, 44100);
    assert.equal(result.metadata.mode, 'singing');
    assert.equal(result.metadata.diffusionSteps, 30);
    assert.equal(result.metadata.syntheticFixture, true);
    assert.ok(result.metadata.durationSeconds > 2.9 && result.metadata.durationSeconds < 3.5);
    const converted = assets.path(result.assetId);
    assert.notEqual(converted.asset.sha256, source.sha256);
    writeFileSync('voice-worker/fixtures/converted-synthetic-svc.wav', readFileSync(converted.path));
    writeFileSync('voice-worker/fixtures/converted-synthetic-svc.json', JSON.stringify({ ...result.metadata, notHumanSingingAcceptance: true }, null, 2));
  } finally { store.db.close(); rmSync(directory, { recursive: true, force: true }); }
});
