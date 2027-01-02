import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ContinuousHearing } from '../src/hearing.js';
import { MediaJournal } from '../src/media.js';
import { generationAudioClips, generationImages } from '../src/model.js';
import { performRuntimeAction, type PerformActionDeps } from '../src/runtime-perform.js';
import { Safety } from '../src/safety.js';
import { Store } from '../src/store.js';

const evidence = {
  source: 'android-audio-playback-capture',
  microphoneUsed: false,
  rawAudioSaved: false,
};

function setupStore() {
  const dir = mkdtempSync(join(tmpdir(), 'phone-life-hv-'));
  const store = new Store(dir);
  store.saveConfig({
    ...store.config(),
    serial: 'dev-1',
    dataConsent: true,
    allowMediaObservation: true,
    allowInternalAudio: true,
    allowContinuousHearing: true,
    freeRoam: true,
    models: {
      planning: { provider: 'test', model: 'test-model' },
      vision: null,
      summary: null,
    },
  });
  return { dir, store };
}

test('watch reuses active ContinuousHearing without colliding with captureAudio and aligns audio captions', async () => {
  const { dir, store } = setupStore();
  try {
    let now = Date.now();
    let captureAudioCalled = 0;
    const hearing = new ContinuousHearing({
      hostProcessing: () => true,
      windowMs: 6000,
      overlapMs: 1500,
      clock: { now: () => now, setTimeout: () => 0, clearTimeout: () => {} },
      device: {
        async hearing(command) {
          if (command === 'hearing-start')
            return { ...evidence, sessionId: 's1', active: true, state: 'listening' };
          return {
            ...evidence,
            sessionId: 's1',
            active: true,
            events: [{ seq: 1, type: 'final', text: '这段视频太好笑了', startMs: 0, endMs: 4000 }],
          };
        },
      },
    });
    await hearing.target('com.example.piliplus');
    await hearing.poll();

    const media = new MediaJournal(store);
    let pendingMedia: any;
    const deps: PerformActionDeps = {
      store,
      media,
      hearing,
      safety: new Safety(store),
      assets: {} as any,
      content: {} as any,
      perception: {} as any,
      mode: () => 'running',
      isDisposed: () => false,
      lastObservation: () => ({ package: 'com.example.piliplus', serial: 'dev-1' }) as any,
      lastVisualTitle: () => undefined,
      setReason: () => {},
      getPreRoll: () => undefined,
      setPreRoll: () => {},
      getPendingMedia: () => pendingMedia,
      setPendingMedia: (s) => {
        pendingMedia = s;
      },
      setPendingAttachment: () => {},
      setPendingTextTargets: () => {},
      sanitize: (o) => o,
      screenObservation: async () => ({}) as any,
      model: {
        visionReady: async () => true,
        generate: async () => ({ text: '', inputTokens: 0, outputTokens: 0, usageKnown: true }),
        resolve: () => ({}),
        catalog: () => [],
      },
      device: {
        captureAudio: async () => {
          captureAudioCalled++;
          return { ...evidence, status: 'busy' };
        },
        captureVideo: async () => ({
          source: 'adb-hw-timeline',
          package: 'com.example.piliplus',
          startedAt: new Date(now - 2000).toISOString(),
          endedAt: new Date(now + 2000).toISOString(),
          timeBasis: 'host-hardware-timeline',
          decodedFrames: 2,
          duplicateFrames: 0,
          droppedFrames: 0,
          encodedBytes: 100,
          maxDecodeGapMs: 500,
          samples: [{ at: new Date(now).toISOString(), text: '', index: 0, offsetMs: 0 }],
          frames: [{ at: new Date(now).toISOString(), screenshot: 'AAAA', sampleCount: 1 }],
        }),
        status: async () => ({}) as any,
        observe: async () => ({}) as any,
        execute: async () => ({}),
        abort: () => {},
      },
    };

    const res: any = await performRuntimeAction(
      deps,
      { kind: 'watch', duration: 6000 },
      new AbortController().signal,
    );
    assert.equal(captureAudioCalled, 0);
    assert.equal(res.audio.mode, 'continuous-hearing');
    assert.match(res.audio.transcript, /这段视频太好笑了/);
    assert.match(pendingMedia.frames[0].audioCaption, /这段视频太好笑了/);

    const imgs = generationImages({ frames: pendingMedia.frames });
    assert.match(imgs[0].label, /对齐同期音轨转写\/声音线索：这段视频太好笑了/);
    await hearing.dispose();
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('failed watch recovers audio capture with resume and resync instead of leaving ears paused', async () => {
  const { dir, store } = setupStore();
  try {
    const controls: string[] = [];
    let resynced = 0;
    const media = new MediaJournal(store);
    const deps: PerformActionDeps = {
      store,
      media,
      resyncHearing: () => {
        resynced++;
      },
      safety: new Safety(store),
      assets: {} as any,
      content: {} as any,
      perception: {} as any,
      mode: () => 'running',
      isDisposed: () => false,
      lastObservation: () => ({ package: 'com.example.piliplus', serial: 'dev-1' }) as any,
      lastVisualTitle: () => undefined,
      setReason: () => {},
      getPreRoll: () => undefined,
      setPreRoll: () => {},
      getPendingMedia: () => undefined,
      setPendingMedia: () => {},
      setPendingAttachment: () => {},
      setPendingTextTargets: () => {},
      sanitize: (o) => o,
      screenObservation: async () => ({}) as any,
      model: {
        visionReady: async () => true,
        generate: async () => ({ text: '', inputTokens: 0, outputTokens: 0, usageKnown: true }),
        resolve: () => ({}),
        catalog: () => [],
      },
      device: {
        captureControl: async (action) => {
          controls.push(action);
        },
        captureAudio: async () => ({ ...evidence, status: 'cancelled', completed: false }),
        captureVideo: async () => {
          throw new Error('capture-video timeout');
        },
        status: async () => ({}) as any,
        observe: async () => ({}) as any,
        execute: async () => ({}),
        abort: () => {},
      },
    };

    await assert.rejects(
      performRuntimeAction(deps, { kind: 'watch', duration: 6000 }, new AbortController().signal),
      /capture-video timeout/,
    );
    assert.deepEqual(controls, ['pause', 'resume']);
    assert.equal(resynced, 1);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('generationAudioClips validates bounded base64 WAV clips', () => {
  const valid = generationAudioClips({
    audioClips: [{ label: 'clip', wavBase64: 'A'.repeat(128), durationMs: 4000 }],
  });
  assert.equal(valid.length, 1);
  assert.throws(
    () =>
      generationAudioClips({
        audioClips: [{ label: 'bad', wavBase64: 'not*base64', durationMs: 4000 }],
      }),
    /内存音轨片段格式或长度无效/,
  );
});

test('local ASR continuous hearing does not fall back to on-device captureAudio when projection is missing', async () => {
  const { dir, store } = setupStore();
  store.saveConfig({ ...store.config(), hearingAsr: 'local' });
  try {
    let captureAudioCalled = 0;
    const hearing = new ContinuousHearing({
      hostProcessing: () => true,
      windowMs: 6000,
      overlapMs: 1500,
      clock: { now: () => Date.now(), setTimeout: () => 0, clearTimeout: () => {} },
      device: {
        async hearing() {
          return {
            ...evidence,
            status: 'projection_permission_required',
            active: false,
            state: 'stopped',
            reason: 'projection_permission_required',
          };
        },
      },
    });
    const media = new MediaJournal(store);
    const deps: PerformActionDeps = {
      store,
      media,
      hearing,
      safety: new Safety(store),
      assets: {} as any,
      content: {} as any,
      perception: {} as any,
      mode: () => 'running',
      isDisposed: () => false,
      lastObservation: () => ({ package: 'com.smile.gifmaker', serial: 'dev-1' }) as any,
      lastVisualTitle: () => undefined,
      setReason: () => {},
      getPreRoll: () => undefined,
      setPreRoll: () => {},
      getPendingMedia: () => undefined,
      setPendingMedia: () => {},
      setPendingAttachment: () => {},
      setPendingTextTargets: () => {},
      sanitize: (o) => o,
      screenObservation: async () => ({}) as any,
      model: {
        visionReady: async () => true,
        generate: async () => ({ text: '', inputTokens: 0, outputTokens: 0, usageKnown: true }),
        resolve: () => ({}),
        catalog: () => [],
      },
      device: {
        captureAudio: async () => {
          captureAudioCalled++;
          return { ...evidence, status: 'completed', completed: true };
        },
        captureVideo: async () => ({
          source: 'adb-hw-timeline',
          package: 'com.smile.gifmaker',
          startedAt: new Date(Date.now() - 2000).toISOString(),
          endedAt: new Date().toISOString(),
          timeBasis: 'host-hardware-timeline',
          decodedFrames: 1,
          duplicateFrames: 0,
          droppedFrames: 0,
          encodedBytes: 50,
          maxDecodeGapMs: 0,
          samples: [{ at: new Date().toISOString(), text: '', index: 0, offsetMs: 0 }],
          frames: [{ at: new Date().toISOString(), screenshot: 'AAAA', sampleCount: 1 }],
        }),
        status: async () => ({}) as any,
        observe: async () => ({}) as any,
        execute: async () => ({}),
        abort: () => {},
      },
    };
    const res: any = await performRuntimeAction(
      deps,
      { kind: 'watch', duration: 6000 },
      new AbortController().signal,
    );
    assert.equal(captureAudioCalled, 0);
    assert.equal(res.audio.status, 'projection_permission_required');
    assert.equal(res.audio.completed, false);
    assert.equal(res.audio.mode, 'continuous-hearing');
    await hearing.dispose();
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
