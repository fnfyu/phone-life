import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/store.js';
import { CognitiveMemory } from '../src/cognitive-memory.js';
import { cognitionDefaults } from '../src/cognitive-types.js';
import type { MemoryEmbeddingPort } from '../src/memory-embedding.js';
import { AgiCognitionEngine } from '../src/agi-cognition.js';
import { Runtime, type DevicePort, type ModelPort } from '../src/runtime.js';
import {
  snapModelCoordinateToTarget,
  reanchorPreparedTap,
  canUseTapFastPath,
  previewRuntimeTap,
} from '../src/runtime-screen.js';
import { TapPractice } from '../src/tap-practice.js';
import { Safety } from '../src/safety.js';
import { STABLE_PREFIX_FACT_KEYS } from '../src/model.js';
import { validateScreenshotDataUrl } from '../src/vision-model.js';
import { DirectModel, ProviderSettings, extractCompletedActionJson } from '../src/direct-model.js';
import { defaultConfig, type Action, type Observation } from '../src/types.js';

function makeObs(overrides: Partial<Observation> = {}, obsId = 'obs-perf-1'): Observation {
  const at = new Date().toISOString();
  const id = overrides.screen?.observationId ?? obsId;
  const pkg = overrides.package ?? 'com.example.app';
  const ui = overrides.ui ?? [];
  const hasScreenshot = !('screenshot' in overrides) || overrides.screenshot !== undefined;
  return {
    serial: 'FIXTURE',
    connected: true,
    package: pkg,
    battery: 90,
    temperature: 26,
    width: 1080,
    height: 2400,
    observedAt: at,
    capturedAt: at,
    fingerprint: `fp-${id}-${pkg}`,
    visualFingerprint: `vfp-${id}`,
    screenshot: `png-${id}`,
    ui,
    screen: {
      protocolVersion: 1,
      observationId: id,
      windowId: '1',
      windowFingerprint: `win-${pkg}`,
      structureFingerprint: `str-${id}`,
      activity: `${pkg}/.Main`,
      geometry: {
        width: 1080,
        height: 2400,
        rotation: 0,
        displayId: 0,
        insets: { left: 0, top: 0, right: 0, bottom: 0, known: true },
        safeBounds: [0, 0, 1080, 2400],
      },
      windows: [],
      tree: {
        source: 'accessibility',
        status: 'complete',
        capturedAt: at,
        elapsedMs: 10,
        passwordEvidence: 'negative',
      },
      ...(hasScreenshot
        ? {
            image: {
              id: `img-${id}`,
              observationId: id,
              capturedAt: at,
              source: 'adb-hw-stream',
              width: 1080,
              height: 2400,
              sha256: `vfp-${id}`,
              phoneActionable: true,
              transform: { crop: [0, 0, 1080, 2400], rotation: 0, scaleX: 1, scaleY: 1 },
            },
          }
        : {}),
      protection: {
        secureWindow: false,
        secureEvidence: 'system',
        passwordEvidence: 'negative',
      },
      diagnostics: [],
      expiresAt: new Date(Date.now() + 15000).toISOString(),
      current: true,
    },
    ...overrides,
  };
}

function withStore<T>(fn: (store: Store, dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'phone-perf-opt-'));
  const store = new Store(dir);
  return Promise.resolve()
    .then(() => fn(store, dir))
    .finally(() => {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });
}

test('CognitiveMemory incremental node, vector, and access caches stay consistent across writes, deletes, and raw SQL updates', async () => {
  await withStore(async (store) => {
    const vecFor = (text: string) =>
      /火箭|航天|太空/.test(text) ? [1, 0, 0] : /咖啡|拿铁/.test(text) ? [0, 1, 0] : [0, 0, 1];
    let embedCalls = 0;
    const embedding: MemoryEmbeddingPort = {
      modelKey: 'perf-emb@1',
      dimensions: 3,
      async embed(texts) {
        embedCalls++;
        return texts.map(vecFor);
      },
      status() {
        return { state: 'ready', modelKey: this.modelKey, dimensions: 3, localOnly: true as const };
      },
      close() {},
    };
    const cfg = { ...cognitionDefaults, enabled: true };
    const mem = new CognitiveMemory(store, embedding, () => cfg);
    try {
      store.remember('semantic', '喜欢喝热拿铁咖啡', 0.8, 0.9, 'owner');
      await mem.index();
      const first = await mem.search('咖啡', { package: 'com.example.a' });
      assert.equal(first.mode, 'hybrid');
      assert.ok(first.hits.some((h) => h.text.includes('咖啡')), 'should find coffee node');
      assert.ok(mem.lastQueryVector()?.vector.length === 3, 'lastQueryVector should have 3 dims');
      assert.equal(mem.lastQueryVector()?.package, 'com.example.a');

      // Insert-only incremental memory sync + buildIndex in-place vector append
      store.remember('semantic', '关注火箭发射与太空探索', 0.85, 0.9, 'owner');
      await mem.index();
      const second = await mem.search('航天');
      assert.equal(second.mode, 'hybrid');
      assert.equal(second.hits[0]?.text, '关注火箭发射与太空探索');

      // Forget clears both node and vector caches cleanly
      const rocketId = second.hits[0].id;
      mem.forget(rocketId);
      const afterForget = await mem.search('航天');
      assert.equal(afterForget.hits.some((h) => h.id === rocketId), false);

      // Raw SQL UPDATE bypasses class write helpers; trigger mismatch forces clean full reload
      const coffeeNode = first.hits.find((h) => h.text.includes('咖啡'))!;
      store.db
        .prepare('UPDATE cognitive_nodes SET text=? WHERE id=?')
        .run('改喝乌龙茶了', coffeeNode.id);
      const afterRawSql = await mem.search('乌龙茶');
      assert.ok(
        afterRawSql.hits.some((h) => h.text.includes('乌龙茶')),
        'raw SQL text update should be reflected after full reload',
      );
      assert.ok(embedCalls >= 3, `expected at least 3 embed calls, got ${embedCalls}`);
    } finally {
      mem.close();
    }
  });
});

test('AgiCognitionEngine.recallSkillsForContext skips embed without vectors and reuses sharedQuery / LRU cache', async () => {
  await withStore(async (store) => {
    let embedCalls = 0;
    const embedding: MemoryEmbeddingPort = {
      modelKey: 'skill-emb@1',
      dimensions: 3,
      async embed(texts) {
        embedCalls++;
        return texts.map(() => [1, 0, 0]);
      },
      status() {
        return { state: 'ready', modelKey: this.modelKey, dimensions: 3, localOnly: true as const };
      },
      close() {},
    };
    const agi = new AgiCognitionEngine(store, embedding);
    agi.applySkillProposal(
      {
        package: 'com.example.video',
        name: '双击暂停视频',
        triggerCondition: '观看视频需要暂停时',
        steps: ['双击画面中央'],
        status: 'active',
      },
      null,
    );

    // No skill vector stored yet -> must skip embedding entirely
    await agi.recallSkillsForContext({
      package: 'com.example.video',
      screenText: '正在播放猫咪视频',
      freeRoam: true,
    });
    assert.equal(embedCalls, 0);

    // Backfill vectors now
    await agi.backfillSkillVectors(10);
    assert.equal(embedCalls, 1);

    // Passing matching sharedQuery avoids a second embed call
    const shared = {
      package: 'com.example.video',
      terms: new Set(['正在', '播放', '猫咪', '视频', '猫咪视频']),
      vector: [1, 0, 0],
      at: Date.now(),
    };
    const hits1 = await agi.recallSkillsForContext({
      package: 'com.example.video',
      screenText: '正在播放猫咪视频',
      freeRoam: true,
      sharedQuery: shared,
    });
    assert.ok(hits1.length > 0);
    assert.equal(embedCalls, 1);

    // Without sharedQuery, first call embeds once, repeated/similar query hits LRU cache
    await agi.recallSkillsForContext({
      package: 'com.example.video',
      screenText: '首页推荐舞蹈直播',
      freeRoam: true,
    });
    assert.equal(embedCalls, 2);
    await agi.recallSkillsForContext({
      package: 'com.example.video',
      screenText: '首页推荐舞蹈直播',
      freeRoam: true,
    });
    assert.equal(embedCalls, 2);
  });
});

test('Runtime uses chunk-anchored decision history so KV cache prefixes stay byte-identical across turns', async () => {
  await withStore(async (store) => {
    store.saveConfig({
      ...defaultConfig,
      serial: 'FIXTURE',
      dataConsent: true,
      dedicatedDeviceConfirmed: true,
      freeRoam: true,
      models: { planning: { provider: 'fixture', model: 'm' }, vision: null, summary: null },
    });
    // Verify STABLE_PREFIX_FACT_KEYS includes low-frequency background sections and excludes per-tick volatile keys
    for (const kept of [
      'settings',
      'installedApps',
      'coreMemory',
      'activeFacts',
      'evolvingSelf',
      'people',
      'lifePlans',
      'curiositySeeds',
    ]) {
      assert.equal(STABLE_PREFIX_FACT_KEYS.has(kept), true, `${kept} should stay in stable prefix`);
    }
    for (const volatileKey of ['observation', 'workingMemory', 'executionProgress', 'now', 'localTime', 'activityOverview']) {
      assert.equal(STABLE_PREFIX_FACT_KEYS.has(volatileKey), false, `${volatileKey} must stay volatile`);
    }

    const rt = new Runtime(
      store,
      { status: async () => makeObs(), observe: async () => makeObs(), execute: async () => ({}), abort() {} },
      { catalog: () => [], resolve: () => null, generate: async () => ({ text: '{}', inputTokens: 0, outputTokens: 0, usageKnown: true }) },
    );
    try {
      const addDecision = (i: number) =>
        store.event('decision', { outcome: 'continue', reason: `第${i}轮浏览`, evaluation: '正常' }, null, 'com.example.app');
      for (let i = 1; i <= 10; i++) addDecision(i);
      const h1 = (rt as any).buildDecisionHistory(12, 8000, 6);
      assert.equal(h1.length, 20);
      addDecision(11);
      addDecision(12);
      const h2 = (rt as any).buildDecisionHistory(12, 8000, 6);
      assert.equal(h2.length, 24);
      // First 20 messages must remain byte-identical until anchor advances!
      assert.deepEqual(h2.slice(0, 20), h1);

      // Adding turn 13 exceeds maxTurns=12 -> anchor advances by stride=6
      addDecision(13);
      const h3 = (rt as any).buildDecisionHistory(12, 8000, 6);
      assert.equal(h3.length, 14);
      assert.match(h3[1].content, /第7轮浏览/);
    } finally {
      await rt.dispose();
    }
  });
});

test('freeRoam reuses post-action observations for scroll/tap/launch and skips redundant pendingFeedback PNGs on normal changes', async () => {
  await withStore(async (store) => {
    store.saveConfig({
      ...defaultConfig,
      serial: 'FIXTURE',
      dataConsent: true,
      dedicatedDeviceConfirmed: true,
      freeRoam: true,
      perception: { ...defaultConfig.perception, ocrEnabled: false, visionEnabled: false },
      models: { planning: { provider: 'fixture', model: 'm' }, vision: null, summary: null },
      budget: { ...defaultConfig.budget, requests: 100, inputTokens: 10_000_000, outputTokens: 1_000_000 },
    });
    store.set('maintenanceDay', new Date().toISOString().slice(0, 10));
    store.set('lastBackup', new Date().toISOString());

    let seq = 0;
    let observeCalls = 0;
    let step = 0;
    const inputs: any[] = [];
    const actionsToRun: Action[] = [
      { kind: 'scroll', direction: 'down', distance: 'medium' },
      { kind: 'launch', package: 'com.example.b' },
      { kind: 'compose_text', text: '嗨', send: false },
    ];
    let curPkg = 'com.example.a';
    const makeFrame = (capture: boolean, tag: string) =>
      makeObs(
        {
          package: curPkg,
          screenshot: capture ? `png-${tag}` : undefined,
          visualFingerprint: `vfp-${tag}`,
          fingerprint: `fp-${tag}`,
        },
        `obs-${++seq}`,
      );

    const device: DevicePort = {
      status: async () => makeFrame(false, `st-${seq}`),
      observe: async (capture) => {
        observeCalls++;
        return makeFrame(capture, `o-${observeCalls}`);
      },
      execute: async (a) => {
        if (a.kind === 'launch') curPkg = a.package;
        return { acknowledged: true, performed: true };
      },
      semanticInput: async () => ({
        status: 'text-visible',
        dispatched: true,
        acknowledged: true,
        verified: true,
      }),
      abort() {},
    };
    const model: ModelPort = {
      catalog: () => [],
      resolve: () => null,
      visionReady: () => true,
      generate: async (input) => {
        inputs.push(input);
        const action = actionsToRun[step++];
        return {
          text: JSON.stringify({ reason: `执行动作${step}`, outcome: 'continue', ...(action ? { action } : {}) }),
          inputTokens: 100,
          outputTokens: 30,
          usageKnown: true,
        };
      },
    };
    const rt = new Runtime(store, device, model);
    try {
      (rt as any).schedule = () => {};
      (rt as any).queueMemoryMaintenance = () => {};
      rt.control('running');
      // Tick 1: scroll (1 initial obs + 1 post-action obs)
      await rt.tick(true);
      assert.equal(observeCalls, 2);
      // Tick 2: reuses post-action obs from scroll (0 initial obs!), skips pendingFeedback on changed scroll, runs launch (1 post-action obs)
      await rt.tick(true);
      assert.equal(observeCalls, 3);
      assert.equal(inputs[1].frames, undefined, 'changed scroll should not attach redundant before-action PNG');
      // Tick 3: reuses post-action obs from launch, runs compose_text (1 post-action obs)
      await rt.tick(true);
      assert.equal(observeCalls, 4);
      assert.equal(inputs[2].frames, undefined, 'changed launch should not attach redundant before-action PNG');
      // Tick 4: compose_text MUST preserve before-action feedback frame
      await rt.tick(true);
      assert.equal(observeCalls, 4);
      assert.equal(inputs[3].frames?.length, 1, 'compose_text must retain feedback frame');
    } finally {
      await rt.dispose();
    }
  });
});

test('snapModelCoordinateToTarget aggregates child labels with 28px tolerance; reanchorPreparedTap disambiguates list siblings; risk-only skips routine preview', async () => {
  await withStore(async (store) => {
    const obs = makeObs({
      ui: [
        {
          id: 'ui-card',
          text: '',
          description: '',
          resourceId: 'card',
          className: 'android.widget.LinearLayout',
          package: 'com.example.app',
          bounds: [100, 300, 460, 420],
          clickable: true,
          editable: false,
          password: false,
          enabled: true,
          visible: true,
        },
        {
          id: 'ui-card-label',
          parentId: 'ui-card',
          text: '进入频道',
          description: '',
          resourceId: 'label',
          className: 'android.widget.TextView',
          package: 'com.example.app',
          bounds: [140, 330, 320, 390],
          clickable: false,
          editable: false,
          password: false,
          enabled: true,
          visible: true,
        },
        {
          id: 'ui-canvas',
          text: '游戏画布',
          description: '',
          resourceId: 'canvas',
          className: 'CustomCanvas',
          package: 'com.example.app',
          bounds: [0, 500, 1080, 1900],
          clickable: true,
          editable: false,
          password: false,
          enabled: true,
          visible: true,
        },
      ],
    });

    // 22px outside container right edge, explicit semantic intent -> snaps cleanly!
    const snapped = snapModelCoordinateToTarget(
      { x: 482, y: 360 },
      { description: '进入频道', text: '进入频道' },
      obs,
    );
    assert.equal(snapped?.snapped, 'native-node');
    assert.deepEqual(snapped?.point, { x: 280, y: 360 });
    assert.equal(snapped?.origin.sameIdentityCount, 1);

    // CustomCanvas is still strictly refused
    assert.equal(
      snapModelCoordinateToTarget({ x: 500, y: 1000 }, { description: '游戏画布', text: '游戏画布' }, obs),
      null,
    );

    // Multiple sibling list buttons: sameIdentityCount=2 disambiguates by proximity
    const listFrame = makeObs({
      ui: [
        {
          id: 'btn-1',
          nodeRef: 'ref-a',
          text: '关注',
          description: '',
          resourceId: 'follow_btn',
          className: 'android.widget.Button',
          package: 'com.example.app',
          bounds: [800, 400, 1000, 480],
          clickable: true,
          editable: false,
          password: false,
          enabled: true,
          visible: true,
        },
        {
          id: 'btn-2',
          nodeRef: 'ref-b',
          text: '关注',
          description: '',
          resourceId: 'follow_btn',
          className: 'android.widget.Button',
          package: 'com.example.app',
          bounds: [800, 900, 1000, 980],
          clickable: true,
          editable: false,
          password: false,
          enabled: true,
          visible: true,
        },
      ],
    });
    const listOk = reanchorPreparedTap(
      { kind: 'tap', x: 900, y: 440 },
      {
        source: 'native-node',
        sameIdentityCount: 2,
        bounds: [800, 400, 1000, 480],
        treeComplete: true,
        clickable: true,
        visible: true,
        enabled: true,
        resourceId: 'follow_btn',
        className: 'android.widget.Button',
        text: '关注',
        description: '',
        package: 'com.example.app',
      },
      listFrame,
    );
    assert.equal(listOk.matched, true);
    assert.deepEqual({ x: listOk.tap.x, y: listOk.tap.y }, { x: 900, y: 440 });

    // Single original button becoming duplicated MUST still return native-target-ambiguous
    const singleToDup = reanchorPreparedTap(
      { kind: 'tap', x: 900, y: 440 },
      {
        source: 'native-node',
        sameIdentityCount: 1,
        bounds: [800, 400, 1000, 480],
        treeComplete: true,
        clickable: true,
        visible: true,
        enabled: true,
        resourceId: 'follow_btn',
        className: 'android.widget.Button',
        text: '关注',
        description: '',
        package: 'com.example.app',
      },
      listFrame,
    );
    assert.equal(singleToDup.matched, false);
    assert.equal(singleToDup.reason, 'native-target-ambiguous');

    // risk-only fast path: skips routine model-coordinate clicks, blocks high-risk and recent miss
    const tapPractice = new TapPractice(store);
    assert.deepEqual(
      canUseTapFastPath('risk-only', { kind: 'tap', x: 300, y: 400 }, obs, { source: 'model-coordinate' }, tapPractice),
      { eligible: true, reason: 'risk-only-routine' },
    );
    assert.equal(
      canUseTapFastPath(
        'risk-only',
        { kind: 'tap', x: 300, y: 400, target: { description: '发送消息', text: '发送' } },
        obs,
        { source: 'model-coordinate' },
        tapPractice,
      ).eligible,
      false,
    );

    // previewRuntimeTap under risk-only + freeRoam + fresh observation skips screenObservation & preview model completely
    store.saveConfig({
      ...defaultConfig,
      serial: 'FIXTURE',
      dataConsent: true,
      freeRoam: true,
      perception: { ...defaultConfig.perception, tapPreviewEnabled: true, tapPreviewPolicy: 'risk-only' },
    });
    let reobsCount = 0;
    let askCount = 0;
    const previewRes = await previewRuntimeTap(
      {
        store,
        device: {
          status: async () => obs,
          observe: async () => obs,
          execute: async () => ({}),
          abort() {},
          renderTapPreview: async () => {
            throw new Error('should not render preview');
          },
        },
        model: { catalog: () => [], resolve: () => null, generate: async () => ({ text: '', inputTokens: 0, outputTokens: 0, usageKnown: true }) },
        safety: new Safety(store),
        perception: {} as any,
        executionProgress: {} as any,
        livedMemory: { recordReading() {} } as any,
        tapPractice,
        version: '0.8.0',
        mode: () => 'running',
        epoch: () => 1,
        reason: () => '测试点击',
        lastObservation: () => obs,
        setLastObservation() {},
        screenOperation: async (_s, fn) => fn(new AbortController().signal, 1),
        screenObservation: async () => {
          reobsCount++;
          return obs;
        },
        ask: async () => {
          askCount++;
          return '';
        },
        parseDecision: () => ({ outcome: 'continue', reason: '' }),
        execute: async () => ({}),
      },
      { kind: 'tap', x: 500, y: 700, target: { description: '打开帖子' } },
      obs,
      new AbortController().signal,
      1,
      'running',
      { source: 'model-coordinate' },
    );
    assert.equal(reobsCount, 0);
    assert.equal(askCount, 0);
    assert.deepEqual({ x: (previewRes.action as any).x, y: (previewRes.action as any).y }, { x: 500, y: 700 });
  });
});

test('mid-think chat watcher suppresses animated-sticker noise instead of livelocking when re-observed UI is unchanged', async () => {
  await withStore(async (store) => {
    store.saveConfig({
      ...defaultConfig,
      serial: 'FIXTURE',
      dataConsent: true,
      dedicatedDeviceConfirmed: true,
      freeRoam: true,
      allowAutoWake: false,
      perception: { ...defaultConfig.perception, ocrEnabled: false, visionEnabled: false },
      models: { planning: { provider: 'fixture', model: 'm' }, vision: null, summary: null },
      budget: { ...defaultConfig.budget, requests: 100, inputTokens: 10_000_000, outputTokens: 1_000_000 },
    });
    store.set('maintenanceDay', new Date().toISOString().slice(0, 10));
    store.set('lastBackup', new Date().toISOString());

    let timelineTick = 0;
    let modelCompleted = 0;
    let modelAborted = 0;
    const chatObs = () =>
      makeObs({
        package: 'com.tencent.mobileqq',
        fingerprint: 'qq-static-chat-ui',
        ui: [
          {
            id: 'ui-title',
            text: '主人',
            description: '',
            resourceId: 'com.tencent.mobileqq:id/title',
            className: 'android.widget.TextView',
            package: 'com.tencent.mobileqq',
            bounds: [100, 80, 500, 140],
            clickable: false,
            editable: false,
            password: false,
            visible: true,
          },
          {
            id: 'ui-input',
            text: '',
            description: '',
            resourceId: 'com.tencent.mobileqq:id/input',
            className: 'android.widget.EditText',
            package: 'com.tencent.mobileqq',
            bounds: [100, 2100, 900, 2220],
            clickable: true,
            editable: true,
            password: false,
            visible: true,
          },
        ],
      });

    const device: DevicePort = {
      status: async () => chatObs(),
      observe: async () => chatObs(),
      execute: async () => ({ acknowledged: true, performed: true }),
      abort() {},
      // Simulated animated sticker: contentChangeCount & sha keep flipping every poll while UI text never changes
      timelineStatus: async () => {
        timelineTick++;
        return {
          active: true,
          decodedFrames: 10 + timelineTick,
          changeCount: 10 + timelineTick,
          latestSha: `gif-frame-${timelineTick % 2}`,
          stableMs: 5000,
          contentChangeCount: 10 + timelineTick,
          contentLatestSha: `gif-content-${timelineTick % 2}`,
          contentStableMs: 5000,
        };
      },
    };
    const model: ModelPort = {
      catalog: () => [],
      resolve: () => null,
      visionReady: () => false,
      generate: async (input) => {
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, 120);
          input.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(t);
              modelAborted++;
              reject(input.signal.reason ?? new Error('aborted'));
            },
            { once: true },
          );
        });
        modelCompleted++;
        return {
          text: JSON.stringify({ outcome: 'continue', reason: '动画噪音已被抑制，正常完成思考' }),
          inputTokens: 100,
          outputTokens: 20,
          usageKnown: true,
        };
      },
    };
    const rt = new Runtime(store, device, model, {
      chatBurst: { settleStableMs: 80, maxWaitMs: 200, pollMs: 20, watchIntervalMs: 25 },
    });
    try {
      (rt as any).schedule = () => {};
      (rt as any).queueMemoryMaintenance = () => {};
      rt.control('running');
      // Tick 1: first animated frame interrupts thinking once
      await rt.tick(false);
      assert.equal(modelAborted, 1, 'first apparent change may interrupt once');
      assert.equal(modelCompleted, 0);
      // Tick 2: UI fingerprint & incoming are unchanged -> noise cooldown activates and model completes!
      await rt.tick(false);
      assert.equal(modelCompleted, 1, 'second tick must suppress noise and let decision finish');
      assert.ok(
        store.events(50).some((e) => e.kind === 'chat-watcher-noise-suppressed'),
        'should record chat-watcher-noise-suppressed event',
      );
    } finally {
      await rt.dispose();
    }
  });
});

test('validateScreenshotDataUrl accepts valid PNG and JPEG and rejects corrupt payloads', () => {
  // Minimal valid 1x1 PNG
  const validPng =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  assert.equal(validateScreenshotDataUrl(validPng), `data:image/png;base64,${validPng}`);

  // Minimal valid JPEG SOI + APP0 + SOF0 (1x1) + EOI
  const validJpegBuf = Buffer.from([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ]);
  const validJpeg = validJpegBuf.toString('base64');
  assert.equal(validateScreenshotDataUrl(validJpeg), `data:image/jpeg;base64,${validJpeg}`);

  // Truncated JPEG missing EOI must fail with INVALID_SCREENSHOT
  const truncatedJpeg = validJpegBuf.subarray(0, validJpegBuf.length - 2).toString('base64');
  assert.throws(() => validateScreenshotDataUrl(truncatedJpeg), (e: any) => e?.code === 'INVALID_SCREENSHOT');
  assert.throws(() => validateScreenshotDataUrl('not-an-image'), (e: any) => e?.code === 'INVALID_SCREENSHOT');
});

test('extractCompletedActionJson and DirectModel SSE streaming trigger onEarlyAction and report earlyActionMs', async () => {
  assert.equal(extractCompletedActionJson('{"outcome":"continue","action":{"kind":"tap"'), null);
  const extracted = extractCompletedActionJson(
    '{"outcome":"continue","action":{"kind":"tap","x":500,"y":600,"target":{"description":"点\\"播放\\""}},"reason":"还在流式输出中...',
  ) as any;
  assert.equal(extracted?.kind, 'tap');
  assert.equal(extracted?.x, 500);

  await withStore(async (store) => {
    const sseChunks = [
      'data: {"choices":[{"delta":{"content":"{\\"outcome\\":\\"continue\\",\\"action\\":{\\"kind\\":\\"scroll\\",\\"direction\\":\\"down\\",\\"distance\\":\\"medium\\"},"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"\\"reason\\":\\"继续往下逛逛\\"}"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":120,"completion_tokens":28}}\n\n',
      'data: [DONE]\n\n',
    ];
    const server = createServer(async (_req, res) => {
      res.setHeader('Content-Type', 'text/event-stream');
      for (const chunk of sseChunks) {
        res.write(chunk);
        await new Promise((r) => setTimeout(r, 5));
      }
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const settings = new ProviderSettings(store);
    settings.save([
      {
        id: 'mock-stream',
        name: 'MockStream',
        endpoint: `http://127.0.0.1:${address.port}/v1`,
        model: 'm1',
        supportsImages: true,
        apiKeyEnv: '',
        timeoutMs: 3000,
        apiKey: 'sk-test',
      },
    ]);
    const dm = new DirectModel(settings);
    let earlyAction: any = null;
    let earlyElapsed: number | undefined;
    try {
      const res = await dm.generate({
        selection: { provider: 'mock-stream', model: 'm1' },
        prompt: '测试流式提前解析',
        maxOutputTokens: 200,
        signal: new AbortController().signal,
        jsonOnly: true,
        stream: true,
        onEarlyAction: (action, elapsedMs) => {
          earlyAction = action;
          earlyElapsed = elapsedMs;
        },
      });
      assert.deepEqual(earlyAction, { kind: 'scroll', direction: 'down', distance: 'medium' });
      assert.equal(typeof earlyElapsed, 'number');
      assert.equal(res.earlyActionMs, earlyElapsed);
      assert.equal(JSON.parse(res.text).outcome, 'continue');
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  });
});

test('AgiCognitionEngine mines repeated safe non-chat action sequences into runnable active macros ranked first', async () => {
  await withStore(async (store) => {
    const agi = new AgiCognitionEngine(store);
    // Add an existing L1 non-runnable skill first
    agi.applySkillProposal(
      {
        package: 'com.example.video',
        name: '普通浏览技巧',
        triggerCondition: '日常逛视频',
        steps: ['多滑几下找新视频'],
        status: 'active',
      },
      null,
    );

    const beforeSearch = makeObs({
      package: 'com.example.video',
      ui: [
        {
          id: 'ui-search',
          text: '搜索',
          description: '',
          resourceId: 'com.example.video:id/search_btn',
          className: 'android.widget.TextView',
          package: 'com.example.video',
          bounds: [800, 80, 960, 140],
          clickable: true,
          editable: false,
          password: false,
          enabled: true,
          visible: true,
        },
      ],
    });
    const searchInputScreen = makeObs({
      package: 'com.example.video',
      ui: [
        {
          id: 'ui-input',
          text: '搜视频',
          description: '',
          resourceId: 'com.example.video:id/search_input',
          className: 'android.widget.EditText',
          package: 'com.example.video',
          bounds: [120, 80, 880, 150],
          clickable: true,
          editable: true,
          password: false,
          enabled: true,
          visible: true,
        },
      ],
    });
    const resultsScreen = makeObs({ package: 'com.example.video', ui: [] });

    // 1st occurrence -> records trail, does not mine yet
    const t0 = 1_700_000_000_000;
    assert.equal(
      agi.recordActionForMacroMining({
        action: { kind: 'tap', nodeId: 'ui-search' },
        before: beforeSearch,
        after: searchInputScreen,
        uiChanged: true,
        visualChanged: true,
        nowMs: t0,
      }),
      null,
    );
    assert.equal(
      agi.recordActionForMacroMining({
        action: { kind: 'tap_and_type', nodeId: 'ui-input', text: '小猫', submit: true },
        before: searchInputScreen,
        after: resultsScreen,
        uiChanged: true,
        visualChanged: true,
        nowMs: t0 + 1500,
      }),
      null,
    );

    // 2nd occurrence -> automatically mines active runnable macro!
    assert.equal(
      agi.recordActionForMacroMining({
        action: { kind: 'tap', nodeId: 'ui-search' },
        before: beforeSearch,
        after: searchInputScreen,
        uiChanged: true,
        visualChanged: true,
        nowMs: t0 + 4000,
      }),
      null,
    );
    const mined = agi.recordActionForMacroMining({
      action: { kind: 'tap_and_type', nodeId: 'ui-input', text: '风景', submit: true },
      before: searchInputScreen,
      after: resultsScreen,
      uiChanged: true,
      visualChanged: true,
      nowMs: t0 + 5500,
    });
    assert.ok(mined, '2nd occurrence of safe 2-step sequence should mine a macro');
    assert.equal(mined!.status, 'active');
    assert.equal(mined!.domain, 'app-macro');
    assert.deepEqual(mined!.macro?.params, ['query']);
    assert.equal(mined!.macro?.steps.length, 2);

    // Runnable macro must be ranked ahead of non-runnable L1 skill in freeRoam
    const ctx = agi.skillsContextForPackage('com.example.video', 6, true);
    assert.equal(ctx[0]?.id, mined!.id);
    assert.equal(ctx[0]?.runnable, true);

    // Chat packages & risky buttons must NEVER be mined
    const chatObs = makeObs({
      package: 'com.tencent.mm',
      ui: [
        {
          id: 'ui-send',
          text: '发送',
          description: '',
          resourceId: 'send',
          className: 'android.widget.Button',
          package: 'com.tencent.mm',
          bounds: [900, 1800, 1040, 1880],
          clickable: true,
          editable: false,
          password: false,
          enabled: true,
          visible: true,
        },
      ],
    });
    for (let i = 0; i < 4; i++) {
      assert.equal(
        agi.recordActionForMacroMining({
          action: { kind: 'tap', nodeId: 'ui-send' },
          before: chatObs,
          after: chatObs,
          uiChanged: true,
          visualChanged: true,
          nowMs: t0 + 10_000 + i * 2000,
        }),
        null,
      );
    }
  });
});
