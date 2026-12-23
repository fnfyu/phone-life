import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DirectModel, ProviderSettings } from '../src/direct-model.js';
import { generationImages } from '../src/model.js';
import { RuntimeCognitionMaintenance } from '../src/runtime-cognition.js';
import { performRuntimeAction, type PerformActionDeps } from '../src/runtime-perform.js';
import { parseAction, Safety } from '../src/safety.js';
import { Store } from '../src/store.js';

function makeStore() {
  const dir = mkdtempSync(join(tmpdir(), 'phone-life-w1-'));
  const store = new Store(dir);
  store.saveConfig({
    ...store.config(),
    serial: 'dev-1',
    dataConsent: true,
    freeRoam: true,
    allowMediaObservation: true,
    allowInternalAudio: true,
    allowContinuousHearing: true,
    models: {
      planning: { provider: 'p1', model: 'test-model' },
      vision: null,
      summary: null,
    },
  });
  return { dir, store };
}

test('parseAction & Safety.check support pinch_zoom, drag_slider, zoom_region, tap_and_type, and scroll_until_text', () => {
  const { dir, store } = makeStore();
  try {
    const safety = new Safety(store);
    const obs: any = {
      serial: 'dev-1',
      connected: true,
      package: 'com.example.piliplus',
      width: 1080,
      height: 2400,
      screenshot: 'AAAA',
      ui: [
        {
          id: 'ui-1',
          text: '搜索',
          description: '',
          resourceId: 'search',
          className: 'EditText',
          package: 'com.example.piliplus',
          bounds: [100, 100, 900, 180],
          clickable: true,
          editable: true,
          password: false,
          visible: true,
          enabled: true,
        },
      ],
    };
    const cfg = store.config();

    const pinch = parseAction({ kind: 'pinch_zoom', scale: 2.0 }, true);
    const pinchV = safety.check(pinch, obs, cfg, null);
    assert.equal(pinchV.allowed, true);
    assert.equal((pinchV.action as any).x, 540);

    const drag = parseAction(
      { kind: 'drag_slider', fromX: 100, fromY: 1800, toX: 700, toY: 1800, holdMs: 200 },
      true,
    );
    assert.equal(safety.check(drag, obs, cfg, null).allowed, true);

    const zoom = parseAction({ kind: 'zoom_region', region: [100, 200, 900, 800], reason: '看清弹幕' }, true);
    assert.equal(safety.check(zoom, obs, cfg, null).allowed, true);

    const tat = parseAction({ kind: 'tap_and_type', nodeId: 'ui-1', text: '小鲸鱼', submit: true }, true);
    const tatV = safety.check(tat, obs, cfg, null);
    assert.equal(tatV.allowed, true);
    assert.equal((tatV.action as any).x, 500);

    const scroll = parseAction({ kind: 'scroll_until_text', query: '评论区', maxSwipes: 4 }, true);
    assert.equal(safety.check(scroll, obs, cfg, null).allowed, true);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('zoom_region crops high-res detail and scroll_until_text stops as soon as target text appears', async () => {
  const { dir, store } = makeStore();
  try {
    let pendingZoom: any;
    let swipes = 0;
    const baseObs: any = {
      serial: 'dev-1',
      connected: true,
      package: 'com.example.piliplus',
      width: 1080,
      height: 2400,
      uiFingerprint: 'fp-0',
      fingerprint: 'fp-0',
      screenshot: 'AAAA',
      screen: { observationId: 'obs-1', image: { id: 'img-1', width: 540, height: 1200 } },
      ui: [{ id: 'ui-0', text: '首页推荐', description: '', visible: true }],
    };
    const deps: PerformActionDeps = {
      store,
      media: {} as any,
      safety: new Safety(store),
      assets: {} as any,
      content: {} as any,
      perception: {} as any,
      mode: () => 'running',
      isDisposed: () => false,
      lastObservation: () => baseObs,
      lastVisualTitle: () => undefined,
      setReason: () => {},
      getPreRoll: () => undefined,
      setPreRoll: () => {},
      getPendingMedia: () => undefined,
      setPendingMedia: () => {},
      setPendingAttachment: () => {},
      setPendingTextTargets: () => {},
      setPendingZoomCrop: (z) => {
        pendingZoom = z;
      },
      sanitize: (o) => o,
      screenObservation: async () => ({
        ...baseObs,
        uiFingerprint: `fp-${swipes}`,
        fingerprint: `fp-${swipes}`,
        ui:
          swipes >= 2
            ? [{ id: 'ui-2', text: '热门评论区', description: '', visible: true }]
            : [{ id: 'ui-1', text: '继续往下翻', description: '', visible: true }],
      }),
      model: {
        generate: async () => ({ text: '', inputTokens: 0, outputTokens: 0, usageKnown: true }),
        resolve: () => ({}),
        catalog: () => [],
      },
      device: {
        cropRegion: async (_o, region) => ({
          png: 'iVBORw0KGgo=',
          cropPx: [100, 200, 900, 800],
          cropNormalized: Array.isArray(region) ? region : [50, 180, 950, 780],
          originalSize: [1080, 2400],
          cropSize: [800, 600],
          observationId: 'obs-1',
          package: 'com.example.piliplus',
        }),
        status: async () => baseObs,
        observe: async () => baseObs,
        execute: async (a) => {
          if (a.kind === 'swipe') swipes++;
          return { performed: true, acknowledged: true };
        },
        abort: () => {},
      },
    };

    const zRes: any = await performRuntimeAction(
      deps,
      { kind: 'zoom_region', region: [100, 200, 900, 800], reason: '看清小字' },
      new AbortController().signal,
    );
    assert.equal(zRes.cropped, true);
    assert.equal(pendingZoom.reason, '看清小字');

    const imgs = generationImages({
      zoomCrop: {
        png: pendingZoom.png,
        cropNormalized: pendingZoom.cropNormalized,
        originalSize: pendingZoom.originalSize,
        reason: pendingZoom.reason,
      },
    });
    assert.equal(imgs[0].source, 'zoom-region-detail');
    assert.match(imgs[0].label, /看清小字/);

    const sRes: any = await performRuntimeAction(
      deps,
      { kind: 'scroll_until_text', query: '评论区', direction: 'down', maxSwipes: 5 },
      new AbortController().signal,
    );
    assert.equal(sRes.found, true);
    assert.equal(sRes.swipes, 2);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('DirectModel parses OpenAI SSE streaming responses with usage and firstTokenMs', async () => {
  const { dir, store } = makeStore();
  let capturedBody: any;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      capturedBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      res.write(
        'data: ' +
          JSON.stringify({ choices: [{ delta: { content: '{"outcome":"continue",' }, finish_reason: null }] }) +
          '\n\n',
      );
      res.write(
        'data: ' +
          JSON.stringify({
            choices: [{ delta: { content: '"reason":"快速点一下"}' }, finish_reason: 'stop' }],
          }) +
          '\n\n',
      );
      res.write(
        'data: ' +
          JSON.stringify({
            choices: [],
            usage: { prompt_tokens: 120, completion_tokens: 18, prompt_tokens_details: { cached_tokens: 80 } },
          }) +
          '\n\n',
      );
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as any).port;
  try {
    const settings = new ProviderSettings(store);
    settings.save([
      {
        id: 'sse-p',
        name: 'SSE Test',
        endpoint: `http://127.0.0.1:${port}/v1`,
        model: 'fast-model',
        supportsImages: true,
        supportsAudio: true,
        apiKeyEnv: '',
        timeoutMs: 10000,
      },
    ]);
    const model = new DirectModel(settings);
    assert.equal(await model.audioReady({ provider: 'sse-p', model: 'fast-model' }), true);
    const result = await model.generate({
      selection: { provider: 'sse-p', model: 'fast-model' },
      prompt: '测试流式决策',
      maxOutputTokens: 256,
      signal: new AbortController().signal,
      jsonOnly: true,
      stream: true,
    });
    assert.equal(capturedBody.stream, true);
    assert.equal(result.text, '{"outcome":"continue","reason":"快速点一下"}');
    assert.equal(result.inputTokens, 120);
    assert.equal(result.outputTokens, 18);
    assert.equal(result.cachedInputTokens, 80);
    assert.equal(typeof result.firstTokenMs, 'number');
  } finally {
    server.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('RuntimeCognitionMaintenance asyncSlowMind synthesizes buffered fast-hand turns in background', async () => {
  const { dir, store } = makeStore();
  try {
    let summaryCalls = 0;
    const maint = new RuntimeCognitionMaintenance({
      store,
      cognition: { index: async () => {}, reflectionSource: () => null } as any,
      livedMemory: { daySource: () => null } as any,
      experience: { reviewSource: () => [], failureReviewSource: () => ({ failedTrials: [], staleTips: [] }) } as any,
      memorySummaries: {} as any,
      notebook: { sync: async () => {} } as any,
      askSummary: async () => {
        summaryCalls++;
        return JSON.stringify({
          thought: '刚才刷了好几个有趣的视频，心情很好',
          mood: '开心',
          memories: [{ type: 'interest', content: '喜欢看搞笑动画短片', importance: 0.7, confidence: 0.8 }],
        });
      },
      backup: async () => {},
      mode: () => 'running',
      isDisposed: () => false,
    });
    for (let i = 0; i < 4; i++) {
      maint.recordFastActionContext({
        at: new Date().toISOString(),
        package: 'com.example.piliplus',
        actionKind: 'swipe',
        reason: `刷第${i + 1}个视频`,
      });
    }
    maint.queue();
    await maint.settle();
    assert.equal(summaryCalls, 1);
    assert.equal(store.life().mood, '开心');
    assert.match(store.life().thought, /搞笑|视频/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
