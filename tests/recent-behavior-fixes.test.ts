import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ActionExecutor } from '../src/action-executor.js';
import { AgiCognitionEngine, isAppUiWorkaroundNote } from '../src/agi-cognition.js';
import { CognitiveMemory } from '../src/cognitive-memory.js';
import { observeChat } from '../src/conversation.js';
import { ExecutionProgress } from '../src/execution-progress.js';
import { ExperienceMemory } from '../src/experience.js';
import { LivedMemory } from '../src/lived-memory.js';
import { MediaJournal } from '../src/media.js';
import { MemoryAgent } from '../src/memory-agent.js';
import { ModelCallError, STABLE_PREFIX_FACT_KEYS } from '../src/model.js';
import { requestDecisionModel } from '../src/model-request.js';
import { parseDecisionJson, stripLeadingThinkBlocks } from '../src/model-response.js';
import {
  ProactiveShareHub,
  isChromeUiTitle,
  isLowValueShareMessage,
} from '../src/proactive-share.js';
import { performRuntimeAction } from '../src/runtime-perform.js';
import { prepareRuntimeScreenAction } from '../src/runtime-screen.js';
import { Runtime } from '../src/runtime.js';
import { Safety, parseAction } from '../src/safety.js';
import { computeScreenDelta } from '../src/screen-delta.js';
import { decisionPrompt } from '../src/decision-prompt.js';
import { Store } from '../src/store.js';
import { defaultConfig, type Observation } from '../src/types.js';

function makeEnv(freeRoam = true) {
  const dir = mkdtempSync(join(tmpdir(), 'phone-life-fixes-'));
  const store = new Store(dir);
  store.saveConfig({
    ...defaultConfig,
    serial: 'DEV-FIX',
    dataConsent: true,
    dedicatedDeviceConfirmed: true,
    everydayActions: true,
    freeRoam,
    models: {
      planning: { provider: 'p1', model: 'm1' },
      vision: null,
      summary: null,
    },
  });
  return {
    dir,
    store,
    close() {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function makeObs(overrides: Partial<Observation> = {}): Observation {
  const now = new Date().toISOString();
  return {
    serial: 'DEV-FIX',
    connected: true,
    package: 'world.whale.mingyue',
    battery: 80,
    temperature: 34,
    width: 1080,
    height: 2408,
    observedAt: now,
    capturedAt: now,
    uiCapturedAt: now,
    fingerprint: 'fp-1',
    uiFingerprint: 'fp-1',
    visualFingerprint: 'vfp-1',
    screenshot: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
    ui: [],
    screen: {
      protocolVersion: 1,
      observationId: 'obs-fix-1',
      windowId: 'w-1',
      windowFingerprint: 'wf-1',
      structureFingerprint: 'sf-1',
      activity: 'world.whale.mingyue/.MainActivity',
      geometry: {
        width: 1080,
        height: 2408,
        rotation: 0,
        displayId: 0,
        insets: { left: 0, top: 0, right: 0, bottom: 0, known: false },
        safeBounds: [0, 0, 1080, 2408],
      },
      windows: [],
      tree: {
        source: 'accessibility',
        status: 'complete',
        capturedAt: now,
        elapsedMs: 5,
        passwordEvidence: 'negative',
      },
      protection: { secureWindow: false, secureEvidence: 'system', passwordEvidence: 'negative' },
      diagnostics: [],
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
      current: true,
      image: {
        id: 'img-fix-1',
        observationId: 'obs-fix-1',
        capturedAt: now,
        source: 'adb-hw-stream',
        width: 540,
        height: 1204,
        sha256: 'vfp-1',
        phoneActionable: true,
        transform: { crop: [0, 0, 1080, 2408], rotation: 0, scaleX: 2, scaleY: 2 },
      },
    },
    ...overrides,
  };
}

test('zoom_region succeeds cleanly without command-dispatch-uncertain and skips redundant post-action observe', async () => {
  const env = makeEnv(true);
  try {
    const before = makeObs({ package: 'com.max.xiaoheihe' });
    const progress = new ExecutionProgress(env.store);
    const lived = new LivedMemory(env.store);
    const exp = new ExperienceMemory(env.store);
    let observeCalls = 0;
    let zoomSaved: any = null;
    const executor = new ActionExecutor({
      store: env.store,
      device: {},
      model: { visionReady: () => true },
      executionProgress: progress,
      livedMemory: lived,
      experience: exp,
      perception: { recordNoDispatch: () => {}, recordExecution: () => {} },
      io: {
        prepare: async () => {},
        dispatch: async (action, signal) =>
          performRuntimeAction(
            {
              store: env.store,
              device: {
                status: async () => before,
                observe: async () => before,
                execute: async () => ({ acknowledged: true }),
                apps: async () => [],
                abort: () => {},
                cropRegion: async (_o, region) => ({
                  png: 'iVBORw0KGgo=',
                  cropPx: [100, 300, 880, 660],
                  cropNormalized: Array.isArray(region) ? region : [50, 180, 950, 780],
                  originalSize: [1080, 2408],
                  cropSize: [780, 360],
                  observationId: before.screen!.observationId,
                  package: before.package,
                }),
              },
              model: {
                generate: async () => ({ text: '{}', inputTokens: 0, outputTokens: 0, usageKnown: true }),
                resolve: () => ({}),
                catalog: () => ({}),
              },
              safety: new Safety(env.store),
              media: new MediaJournal(env.store),
              assets: {} as any,
              content: {} as any,
              perception: {} as any,
              mode: () => 'running',
              isDisposed: () => false,
              lastObservation: () => before,
              lastVisualTitle: () => undefined,
              setReason: () => {},
              getPreRoll: () => undefined,
              setPreRoll: () => {},
              getPendingMedia: () => undefined,
              setPendingMedia: () => {},
              setPendingAttachment: () => {},
              setPendingTextTargets: () => {},
              setPendingZoomCrop: (z) => {
                zoomSaved = z;
              },
              sanitize: (o) => o,
              screenObservation: async () => before,
            },
            action,
            signal,
          ),
        observe: async () => {
          observeCalls++;
          return before;
        },
        recordAccessibilityOutcome: async () => undefined,
        feedback: () => {},
        lastObservation: () => before,
      },
    });

    await executor.execute({
      action: { kind: 'zoom_region', region: [100, 300, 880, 660], reason: '看清对照表' },
      signal: new AbortController().signal,
      before,
      goalId: null,
      isCurrent: () => true,
      currentReason: () => '放大看小字',
    });

    assert.ok(zoomSaved);
    assert.equal(observeCalls, 0);
    const events = env.store.events(30);
    assert.equal(events.some((e) => e.kind === 'command-dispatch-uncertain'), false);
    assert.equal(events.some((e) => e.kind === 'command-acknowledged'), true);
  } finally {
    env.close();
  }
});

test('WeChat compose_text burst disambiguates keyboard-raised 发送 at y=965 via focusHintY and acknowledges typed draft on send miss', async () => {
  const env = makeEnv(true);
  try {
    const obs = makeObs({ package: 'com.tencent.mm' });
    const sendCalls: any[] = [];
    let ocrTargets: any[] = [
      { text: '发送', tap: [950, 965], confidence: 93, box: [900, 935, 1020, 995] },
      { text: '发送', tap: [950, 1850], confidence: 90, box: [900, 1820, 1020, 1880] },
    ];
    const makeDeps = () => ({
      store: env.store,
      device: {
        status: async () => obs,
        observe: async () => obs,
        execute: async () => ({ acknowledged: true }),
        apps: async () => [],
        abort: () => {},
        semanticInput: async () => ({
          status: 'input-acknowledged',
          execution: { phase: 'command-acknowledged', inputAcknowledged: true, textAttempted: true },
        }),
        semanticSend: async (req: any) => {
          sendCalls.push(req);
          if (!req.focus) return { status: 'needs-send-target', dispatched: false, acknowledged: false };
          return { status: 'send-acknowledged', dispatched: true, acknowledged: true, sent: true };
        },
        screenOcr: async () => ({
          observationId: obs.screen!.observationId,
          screenshotId: obs.screen!.image!.id,
          capturedAt: obs.capturedAt!,
          elapsedMs: 15,
          engine: 'tesseract-chi_sim+eng',
          status: 'ok' as const,
          textTargets: ocrTargets,
        }),
      },
      model: {
        generate: async () => ({ text: '{}', inputTokens: 0, outputTokens: 0, usageKnown: true }),
        resolve: () => ({}),
        catalog: () => ({}),
      },
      safety: new Safety(env.store),
      media: new MediaJournal(env.store),
      assets: {} as any,
      content: {} as any,
      perception: {} as any,
      mode: () => 'running' as const,
      isDisposed: () => false,
      lastObservation: () => obs,
      lastVisualTitle: () => undefined,
      setReason: () => {},
      getPreRoll: () => undefined,
      setPreRoll: () => {},
      getPendingMedia: () => undefined,
      setPendingMedia: () => {},
      setPendingAttachment: () => {},
      setPendingTextTargets: () => {},
      sanitize: (o: Observation) => o,
      screenObservation: async () => obs,
    });

    // focus at y=962 picks the same-row 发送 at y=965 instead of failing ambiguity
    const sentRes: any = await performRuntimeAction(
      makeDeps(),
      {
        kind: 'compose_text',
        text: '还怕我发现',
        messages: ['还怕我发现', '这叫自首'],
        focus: { x: 455, y: 962 },
        send: true,
      },
      new AbortController().signal,
    );
    assert.equal(sentRes.sent, true);
    assert.equal(sentRes.sentCount, 2);
    assert.deepEqual(sendCalls[1].focus, { x: 950, y: 965 });

    // When send target is genuinely missing, typed input is still acknowledged (no false SUBMITTED uncertainty)
    ocrTargets = [];
    const draftOnlyRes: any = await performRuntimeAction(
      makeDeps(),
      {
        kind: 'compose_text',
        text: '第一句',
        messages: ['第一句', '第二句'],
        focus: { x: 455, y: 962 },
        send: true,
      },
      new AbortController().signal,
    );
    assert.equal(draftOnlyRes.sent, false);
    assert.equal(draftOnlyRes.dispatched, true);
    assert.equal(draftOnlyRes.acknowledged, true);
  } finally {
    env.close();
  }
});

test('AgiCognition preserves concrete skill package on dream updates, repairs wildcard macros, and mines coordinate taps', () => {
  const env = makeEnv(true);
  try {
    const agi = new AgiCognitionEngine(env.store);
    const created = agi.applySkillProposal(
      {
        package: 'com.android.notes',
        name: '新建笔记前等待加载',
        steps: ['打开原子笔记', '点新建'],
      },
      'com.android.notes',
    );
    assert.ok(created);
    assert.equal(created!.package, 'com.android.notes');

    // Dream macro update passes currentPkg=null and no proposal.package -> must keep com.android.notes
    const updated = agi.applySkillProposal(
      {
        id: created!.id,
        status: 'active',
        macro: {
          params: [],
          steps: [
            { kind: 'launch', package: 'com.android.notes', expectPackage: 'com.android.notes' },
            { kind: 'tap_text', text: '新建' },
          ],
        },
      },
      null,
    );
    assert.equal(updated?.package, 'com.android.notes');

    // Dream retire passes currentPkg=null -> must also preserve concrete package
    const retired = agi.applySkillProposal({ id: created!.id, status: 'retired' }, null);
    assert.equal(retired?.package, 'com.android.notes');

    // Simulate legacy corrupted wildcard macro in DB and verify repairWildcardMacroPackages fixes it
    env.store.db.prepare("UPDATE living_skills SET package='*', status='active' WHERE id=?").run(created!.id);
    assert.equal(agi.repairWildcardMacroPackages(), 1);
    assert.equal(agi.getSkill(created!.id)?.package, 'com.android.notes');

    // Macro mining works on freeRoam coordinate-normalized taps + >45s gap (75s)
    const before1 = makeObs({ package: 'com.android.launcher' });
    const after1 = makeObs({
      package: 'com.example.piliplus',
      ui: [
        {
          id: 'ui-search',
          text: '搜索',
          description: '',
          resourceId: 'search_btn',
          className: 'TextView',
          package: 'com.example.piliplus',
          bounds: [800, 100, 960, 180],
          clickable: true,
          editable: false,
          password: false,
          visible: true,
          enabled: true,
        },
      ],
    });
    const after2 = makeObs({ package: 'com.example.piliplus', uiFingerprint: 'fp-2' });
    const t0 = 1_700_000_000_000;
    agi.recordActionForMacroMining({
      action: { kind: 'launch', package: 'com.example.piliplus' },
      before: before1,
      after: after1,
      uiChanged: true,
      visualChanged: true,
      nowMs: t0,
    });
    agi.recordActionForMacroMining({
      action: { kind: 'tap', x: 880, y: 140 },
      before: after1,
      after: after2,
      uiChanged: true,
      visualChanged: true,
      nowMs: t0 + 75_000,
    });
    agi.recordActionForMacroMining({
      action: { kind: 'launch', package: 'com.example.piliplus' },
      before: before1,
      after: after1,
      uiChanged: true,
      visualChanged: true,
      nowMs: t0 + 150_000,
    });
    const mined = agi.recordActionForMacroMining({
      action: { kind: 'tap', x: 880, y: 140 },
      before: after1,
      after: after2,
      uiChanged: true,
      visualChanged: true,
      nowMs: t0 + 225_000,
    });
    assert.ok(mined, 'coordinate-normalized tap sequence across 75s intervals should mine a macro');
    assert.equal(mined!.package, 'com.example.piliplus');
    assert.equal(mined!.macro?.steps.length, 2);
  } finally {
    env.close();
  }
});

test('watchedVideosV1 filters non-video navigation chatter and preroll browse screens', () => {
  const env = makeEnv(true);
  try {
    const media = new MediaJournal(env.store);
    const now = new Date().toISOString();
    env.store.set('mediaSessions', [
      {
        id: 'sess-nav',
        title: '抖音 的视频',
        package: 'com.ss.android.ugc.aweme',
        startedAt: now,
        endedAt: now,
        sampleCount: 3,
        observedSeconds: 8,
        samples: [],
        audio: 'not-captured',
        evidence: 'decoded-video-keyframes',
        trigger: 'preroll',
        status: 'observed',
      },
      {
        id: 'sess-browse',
        title: 'Python高级编程',
        package: 'com.example.piliplus',
        startedAt: now,
        endedAt: now,
        sampleCount: 3,
        observedSeconds: 8,
        samples: [],
        audio: 'not-captured',
        evidence: 'decoded-video-keyframes',
        trigger: 'preroll',
        status: 'observed',
      },
      {
        id: 'sess-real',
        title: '天国拯救2寻找紫草在哪里有紫草',
        package: 'com.example.piliplus',
        startedAt: now,
        endedAt: now,
        sampleCount: 5,
        observedSeconds: 15,
        samples: [],
        audio: 'not-captured',
        evidence: 'decoded-video-keyframes',
        trigger: 'watch',
        status: 'observed',
      },
    ]);

    media.recordWatchedGist('sess-nav', '刚点完赞，它又弹个“为你多推点赞内容？去选择”，先点叉关掉再划走');
    media.recordWatchedGist('sess-browse', 'PiliPlus 首页终于出来了，推荐里全是Python，点西安吃播解解馋', 'Python高级编程', {
      skipPrerollBrowse: true,
    });
    media.recordWatchedGist('sess-real', '正片画面里展示了游戏地图上紫草的具体刷新点位攻略', '天国拯救2寻找紫草在哪里有紫草');

    const watched = media.watchedEntries();
    assert.equal(watched.length, 1);
    assert.equal(watched[0].title, '天国拯救2寻找紫草在哪里有紫草');
  } finally {
    env.close();
  }
});

test('freeRoam prepareRuntimeScreenAction resolves semantic tap via local OCR with 0 LLM calls while standard mode stays strict', async () => {
  const env = makeEnv(true);
  try {
    const obs = makeObs({ package: 'world.whale.mingyue', ui: [] });
    let ocrCalls = 0;
    const deps: any = {
      store: env.store,
      device: {
        screenOcr: async () => {
          ocrCalls++;
          return {
            observationId: obs.screen!.observationId,
            screenshotId: obs.screen!.image!.id,
            capturedAt: obs.capturedAt!,
            elapsedMs: 12,
            engine: 'tesseract-chi_sim+eng',
            status: 'ok',
            textTargets: [{ text: '零钱账本', box: [700, 1400, 920, 1480], tap: [810, 1440], confidence: 92 }],
          };
        },
      },
      perception: {
        intentForNode: () => undefined,
        resolve: async () => {
          throw new Error('must not call vision LLM');
        },
      },
    };

    const res = await prepareRuntimeScreenAction(
      deps,
      { kind: 'tap', target: { description: '零钱账本' } },
      obs,
      new AbortController().signal,
      obs,
      true,
    );
    assert.equal(ocrCalls, 1);
    assert.ok(res.action && res.action.kind === 'tap');
    assert.equal((res.action as any).x, 810);
    assert.equal((res.action as any).y, 1440);

    // Standard mode must NOT trigger local fallback when allowCoordinateFallback=true
    env.store.saveConfig({ ...env.store.config(), freeRoam: false });
    ocrCalls = 0;
    const stdRes = await prepareRuntimeScreenAction(
      deps,
      { kind: 'tap', target: { description: '零钱账本' } },
      obs,
      new AbortController().signal,
      obs,
      true,
    );
    assert.equal(stdRes.action, undefined);
    assert.equal(ocrCalls, 0);
  } finally {
    env.close();
  }
});

test('parseDecisionJson relaxed strips stray </think> and single fenced JSON amid bracketed prose; parseAction handles freeRoam defaults', () => {
  assert.equal(
    stripLeadingThinkBlocks('先想一下 [步骤1]\n</think>\n{"reason":"ok","outcome":"rest"}'),
    '{"reason":"ok","outcome":"rest"}',
  );
  const parsed1 = parseDecisionJson('思考 [检查画面] 后决定：\n```json\n{"reason":"点这里","outcome":"continue"}\n```', true);
  assert.equal(parsed1.reason, '点这里');
  const parsed2 = parseDecisionJson('草稿思路 [1] {忽略}\n</think>\n{"reason":"继续","outcome":"continue"}', true);
  assert.equal(parsed2.reason, '继续');
  assert.throws(() => parseDecisionJson('<invoke>{"reason":"bad","outcome":"rest"}</invoke>', true));
  assert.throws(() => parseDecisionJson('```json\n{"reason":"a"}\n```\n```json\n{"reason":"b"}\n```', true));

  const sw = parseAction({ kind: 'swipe', x1: 200, y1: 1200, x2: 200, y2: 400 }, true);
  assert.equal(sw.kind, 'swipe');
  assert.equal((sw as any).duration, 350);

  const lp = parseAction({ kind: 'long_press', x: 500, y: 600 }, true);
  assert.equal(lp.kind, 'long_press');
  assert.equal((lp as any).duration, 800);

  const zrRatio = parseAction({ kind: 'zoom_region', region: [0.1, 0.2, 0.9, 0.7] }, true);
  assert.deepEqual((zrRatio as any).region, [100, 200, 900, 700]);

  const zrObj = parseAction({ kind: 'zoom_region', region: { x1: 120, y1: 300, x2: 880, y2: 660 } }, true);
  assert.deepEqual((zrObj as any).region, [120, 300, 880, 660]);
});

test('computeScreenDelta surfaces flashed toast/snackbar notices, filters pre-existing drafts, and decisionPrompt instructs anti-resend', () => {
  const dispatchMs = Date.parse('2026-12-31T10:15:10.000Z');
  const before = makeObs({
    package: 'com.twitter.android',
    ui: [
      {
        id: 'ui-1',
        text: '6.4是被自家用户骂没的，跳过算给个面子',
        description: '',
        resourceId: 'composer',
        className: 'EditText',
        package: 'com.twitter.android',
        bounds: [40, 2000, 860, 2140],
        clickable: true,
        editable: true,
        password: false,
        visible: true,
        enabled: true,
      },
    ],
    transientNotices: [
      {
        at: '2026-12-31T10:14:50.000Z',
        package: 'com.twitter.android',
        kind: 'toast',
        text: '之前的旧提示',
        source: 'accessibility',
      },
    ],
  });
  const after = makeObs({
    package: 'com.twitter.android',
    ui: [
      {
        id: 'ui-1',
        text: '发布你的回复',
        description: '',
        resourceId: 'composer',
        className: 'EditText',
        package: 'com.twitter.android',
        bounds: [40, 2000, 860, 2140],
        clickable: true,
        editable: true,
        password: false,
        visible: true,
        enabled: true,
      },
    ],
    transientNotices: [
      {
        at: '2026-12-31T10:14:50.000Z',
        package: 'com.twitter.android',
        kind: 'toast',
        text: '之前的旧提示',
        source: 'accessibility',
      },
      {
        at: '2026-12-31T10:15:11.200Z',
        package: 'com.twitter.android',
        kind: 'announcement',
        text: '已发送你的回复',
        source: 'accessibility',
      },
      {
        at: '2026-12-31T10:15:10.300Z',
        package: 'com.twitter.android',
        kind: 'flash-banner',
        text: '6.4是被自家用户骂没的，跳过算给个面子',
        source: 'timeline-flash-ocr',
      },
    ],
  });

  const delta = computeScreenDelta({
    action: { kind: 'tap', x: 933, y: 2122 },
    before,
    after,
    uiChanged: true,
    visualChanged: true,
    dispatchStartedWallMs: dispatchMs,
  });

  assert.equal(delta.transientNotices?.length, 1);
  assert.equal(delta.transientNotices?.[0].text, '已发送你的回复');
  assert.match(delta.summary, /闪现提示：已发送你的回复/);

  const prompt = decisionPrompt({ ...defaultConfig, freeRoam: true }, { now: '2026-12-31T10:15:12.000Z' });
  assert.match(prompt, /transientNotices/);
  assert.match(prompt, /误判未发出/);
});

test('STABLE_PREFIX_FACT_KEYS excludes scene-conditional keys and keeps truly static keys first', () => {
  const keys = [...STABLE_PREFIX_FACT_KEYS];
  assert.equal(keys[0], 'settings');
  assert.equal(keys[1], 'installedApps');
  for (const volatileSceneKey of [
    'voiceStudio',
    'characterVoice',
    'attachmentReading',
    'assets',
    'assetCandidates',
    'waitingGoals',
    'humanGoals',
  ]) {
    assert.equal(
      STABLE_PREFIX_FACT_KEYS.has(volatileSceneKey),
      false,
      `${volatileSceneKey} should not invalidate stable KV prefix`,
    );
  }
});

test('freeRoam abandoned loop breaker escapes to home on 2nd consecutive actionless abandoned', async () => {
  const env = makeEnv(true);
  let rt: Runtime | undefined;
  try {
    env.store.set('maintenanceDay', new Date().toISOString().slice(0, 10));
    env.store.set('lastBackup', new Date().toISOString());
    const executed: any[] = [];
    const obs = makeObs({ package: 'com.twitter.android' });
    rt = new Runtime(
      env.store,
      {
        status: async () => obs,
        observe: async () => obs,
        execute: async (action) => {
          executed.push(action);
          return { performed: true, acknowledged: true };
        },
        abort() {},
      },
      {
        catalog: () => [],
        resolve: () => null,
        visionReady: () => false,
        generate: async () => ({
          text: JSON.stringify({
            outcome: 'abandoned',
            reason: '又绕回这条旧帖了，撤去抖音换口气。',
          }),
          inputTokens: 10,
          outputTokens: 10,
          usageKnown: true,
        }),
      },
    );
    rt.control('running');
    await rt.tick();
    assert.equal(executed.length, 0, 'first empty abandoned warns without forcing home immediately');

    await rt.tick();
    assert.equal(executed.length, 1, 'second consecutive empty abandoned auto-escapes');
    assert.deepEqual(executed[0], { kind: 'key', key: 'home' });
    const escapeEvents = env.store.events(20).filter((e) => e.kind === 'abandoned-loop-escape');
    assert.equal(escapeEvents.length, 1);
  } finally {
    await rt?.dispose();
    env.close();
  }
});

test('self_notes hygiene separates persona reflections from App UI workarounds and migrates UI rules to living_skills', () => {
  const env = makeEnv(true);
  try {
    const agi = new AgiCognitionEngine(env.store);
    const reflection = '插件该提供能力而不是规定行为；别把喂进来的规则当成自己的脑子。';
    const gameplayNote = 'Whale World 本地对白对心事会装傻，跨应用消息可能才有真反应。';
    const uiRule1 = '撤离 X 去别的应用换气时先核对 launch 包名，别嘴上说换平台、实际又启动 X 绕回旧帖。';
    const uiRule2 = '微信输入框里字还在不等于已发送；按右下角绿键后要核对消息是否真进了会话，没发出先重新聚焦输入框再点。';
    const uiRule3 = 'LX Music 外放静音时判断有没有播起来，得看进度条在不在动，不能靠听。';

    assert.equal(isAppUiWorkaroundNote(reflection), false);
    assert.equal(isAppUiWorkaroundNote(gameplayNote), false);
    assert.equal(isAppUiWorkaroundNote(uiRule1), true);
    assert.equal(isAppUiWorkaroundNote(uiRule2), true);
    assert.equal(isAppUiWorkaroundNote(uiRule3), true);

    // Seed legacy mixed self_notes directly and run startup hygiene migration
    env.store.db
      .prepare("UPDATE core_memory_blocks SET content=? WHERE slot='self_notes'")
      .run([reflection, gameplayNote, uiRule1, uiRule2, uiRule3].join('\n'));
    env.store.set('selfNotesUiHygieneV1', false);

    const migrated = agi.sanitizeSelfNotesUiRules();
    assert.equal(migrated.moved, 3);
    assert.equal(migrated.kept, 2);

    const notes = agi.coreMemoryContext().self_notes;
    assert.match(notes, /插件该提供能力/);
    assert.match(notes, /本地对白对心事会装傻/);
    assert.doesNotMatch(notes, /launch 包名/);
    assert.doesNotMatch(notes, /绿键/);
    assert.doesNotMatch(notes, /进度条/);

    const xSkills = agi.listSkills('com.twitter.android', 20);
    const wxSkills = agi.listSkills('com.tencent.mm', 20);
    const lxSkills = agi.listSkills('cn.toside.music.mobile', 20);
    assert.ok(xSkills.some((s) => s.steps.some((st) => st.includes('launch 包名'))));
    assert.ok(wxSkills.some((s) => s.steps.some((st) => st.includes('绿键'))));
    assert.ok(lxSkills.some((s) => s.steps.some((st) => st.includes('进度条'))));

    // Companion attempting to write new UI workaround into self_notes is filtered out
    agi.editCoreMemoryBlock({ slot: 'self_notes', mode: 'append', content: uiRule1 }, 'companion');
    assert.doesNotMatch(agi.coreMemoryContext().self_notes, /launch 包名/);
  } finally {
    env.close();
  }
});

test('proactiveShares rejects UI chrome titles and operational chatter; watchedVideos strips loading clauses on merge', async () => {
  const env = makeEnv(true);
  try {
    for (const badTitle of [
      '让 Grok 解释此帖子',
      '继续下拉加载上一个问题',
      '生成中… 隐藏答案 附带答案 配色 复制文案 保存图片',
      '26年12月29日, 10:39 下午 • 906K 次浏览',
      '@stillgjjm',
      '在前面两期给大家分别带来了：燃气热水器（',
    ]) {
      assert.equal(isChromeUiTitle(badTitle), true, `should reject chrome/subtitle title: ${badTitle}`);
    }
    for (const badMsg of [
      '分享卡又冒出来了，关掉继续薅题。',
      '字写进去了，键盘也收了，右下角蓝色“回复”亮着。这回点准它。',
      '这句已经发过，页面也提示“帖子未发送：你已经发过这条了”。不重试了，换个新鲜的。',
    ]) {
      assert.equal(isLowValueShareMessage(badMsg), true, `should reject operational message: ${badMsg}`);
    }

    const hub = new ProactiveShareHub(env.store, { cooldownMs: 0 });
    assert.equal(
      hub.propose({
        kind: 'media-highlight',
        package: 'com.One.WoodenLetter',
        title: '今年圣诞节，圣诞老人第一个放到袜子里的是什么？',
        message: '分享卡又冒出来了，关掉继续薅题。',
      }),
      null,
    );
    const good = hub.propose({
      kind: 'media-highlight',
      package: 'com.example.piliplus',
      title: '贡嘎日照金山延时摄影',
      message: '关掉弹幕后金顶安静亮起来，比满屏接好运好看多了。',
    });
    assert.ok(good);

    // Watched video strips leading loading chatter & unclosed subtitle title
    const media = new MediaJournal(env.store);
    const nowIso = new Date().toISOString();
    env.store.set('watchedVideosV1', [
      {
        id: 'wvid:test-1',
        package: 'com.example.piliplus',
        appName: 'PiliPlus',
        title: '在前面两期给大家分别带来了：燃气热水器（',
        hasScreenTitle: true,
        gist: '还在加载，先等它出画面，别乱戳。；正片已经出来了：在讲空气能靠压缩机搬运热量，COP能到4以上。',
        watchedSeconds: 140,
        watchCount: 10,
        firstWatchedAt: nowIso,
        lastWatchedAt: nowIso,
      },
    ]);
    const ctx = media.watchedContext('com.example.piliplus', [], 5);
    assert.ok(ctx && ctx.recent.length === 1);
    assert.doesNotMatch(ctx.recent[0].gist, /还在加载/);
    assert.match(ctx.recent[0].gist, /空气能靠压缩机搬运热量/);
    assert.doesNotMatch(ctx.recent[0].title, /燃气热水器（$/);
  } finally {
    env.close();
  }
});

test('MemoryAgent allowLocalFastRecall delivers high-confidence local recall on timeout; cognitive_queue prunes stale episodes; freeRoam reuses QQ contact thread', async () => {
  const env = makeEnv(true);
  try {
    // 1. MemoryAgent local fast recall on slow reviewer timeout
    const oldIso = '2026-11-10T09:00:00.000Z';
    const clock = Date.parse('2026-11-12T09:00:00.000Z');
    const agent = new MemoryAgent(env.store, undefined, () => clock);
    env.store.remember('episodic', '主人上次说宿舍晚上十一点半准时断电记得提前保存', 0.9, 0.95, 'owner');
    env.store.db.prepare('UPDATE memories SET createdAt=?, updatedAt=?').run(oldIso, oldIso);

    const outcome = await agent.reviewWithBudget(
      {
        serial: 'DEV-FIX',
        package: 'com.tencent.mobileqq',
        incomingText: '上次说的宿舍晚上十一点半断电还准时吗',
      },
      async () => {
        await new Promise((r) => setTimeout(r, 150));
        return JSON.stringify({ selected: [] });
      },
      { waitMs: 15, totalBudgetMs: 1000, allowLocalFastRecall: true },
    );
    assert.equal(outcome.status, 'fallback');
    assert.equal(outcome.recalls.length, 1);
    assert.match(outcome.recalls[0].originalText, /十一点半准时断电/);
    await agent.settle();

    // 2. cognitive_queue aging & pruning
    const cog = new CognitiveMemory(env.store, undefined, undefined, () => clock);
    const staleAt = new Date(clock - 14 * 86_400_000).toISOString();
    const freshAt = new Date(clock - 60_000).toISOString();
    const insNode = env.store.db.prepare(
      `INSERT INTO cognitive_nodes(id,kind,sourceType,sourceId,text,sourceKind,grounding,confidence,importance,status,revision,at,updatedAt,hash,meta,protected)
       VALUES(?,?,?,?,?,'obs','observed',0.8,0.5,'active',1,?,?,?,?,'0')`,
    );
    const insQueue = env.store.db.prepare('INSERT INTO cognitive_queue(nodeId,hash,salience,at) VALUES(?,?,?,?)');
    for (let i = 0; i < 20; i++) {
      const id = `ep-stale-${i}`;
      insNode.run(id, 'episode', 'moment', id, `old ep ${i}`, staleAt, staleAt, `h-${i}`, '{}');
      insQueue.run(id, `h-${i}`, 0.3, staleAt);
    }
    insNode.run('belief-keep', 'belief', 'derived', 'b1', 'keep belief', staleAt, staleAt, 'hb', '{}');
    insQueue.run('belief-keep', 'hb', 0.2, staleAt);
    insNode.run('ep-fresh', 'episode', 'moment', 'f1', 'fresh ep', freshAt, freshAt, 'hf', '{}');
    insQueue.run('ep-fresh', 'hf', 0.5, freshAt);

    const pruned = cog.pruneCognitiveQueue(5, 7);
    assert.equal(pruned, 20);
    const remainingIds = (
      env.store.db.prepare('SELECT nodeId FROM cognitive_queue').all() as Array<{ nodeId: string }>
    ).map((r) => r.nodeId);
    assert.ok(remainingIds.includes('belief-keep'));
    assert.ok(remainingIds.includes('ep-fresh'));

    // 3. freeRoam opt-in contact continuity across empty-tree QQ re-entries
    const makeEmptyQq = (fp: string) =>
      makeObs({
        package: 'com.tencent.mobileqq',
        fingerprint: fp,
        ui: [
          {
            id: 't1',
            text: '主人',
            description: '',
            resourceId: 'title',
            className: 'TextView',
            package: 'com.tencent.mobileqq',
            bounds: [200, 50, 800, 120],
            clickable: false,
            editable: false,
            password: false,
            visible: true,
          },
          {
            id: 'c1',
            text: '',
            description: '',
            resourceId: 'composer',
            className: 'EditText',
            package: 'com.tencent.mobileqq',
            bounds: [20, 1700, 850, 1800],
            clickable: true,
            editable: true,
            password: false,
            visible: true,
          },
        ],
      });
    const first = observeChat(env.store, makeEmptyQq('qq-fp-1'), { reuseStableContactByTitle: true })!;
    observeChat(env.store, makeObs({ package: 'com.example.other', ui: [] }));
    const second = observeChat(env.store, makeEmptyQq('qq-fp-2'), { reuseStableContactByTitle: true })!;
    assert.equal(second.id, first.id, 'freeRoam reuses same QQ contact thread instead of minting duplicates');
    assert.equal(second.personId, first.personId);
  } finally {
    env.close();
  }
});

test('compose_text anti-stacking never re-types an unsent draft on retry, preserves lastInputHint, and disambiguates raised 发送 via keyboardBounds', async () => {
  const env = makeEnv(true);
  try {
    let obs = makeObs({ package: 'com.tencent.mm' });
    const typedTexts: string[] = [];
    const sendCalls: any[] = [];
    let ocrTargets: any[] = [];

    const makeDeps = () => ({
      store: env.store,
      device: {
        status: async () => obs,
        observe: async () => obs,
        execute: async () => ({ acknowledged: true }),
        apps: async () => [],
        abort: () => {},
        semanticInput: async (req: any) => {
          typedTexts.push(req.text);
          return {
            status: 'input-acknowledged',
            dispatched: true,
            acknowledged: true,
            execution: { phase: 'command-acknowledged', inputAcknowledged: true, textAttempted: true },
          };
        },
        semanticSend: async (req: any) => {
          sendCalls.push(req);
          if (!req.focus) return { status: 'needs-send-target', dispatched: false, acknowledged: false };
          return { status: 'send-acknowledged', dispatched: true, acknowledged: true, sent: true };
        },
        screenOcr: async () => ({
          observationId: obs.screen!.observationId,
          screenshotId: obs.screen!.image!.id,
          capturedAt: obs.capturedAt!,
          elapsedMs: 12,
          engine: 'tesseract-chi_sim+eng',
          status: 'ok' as const,
          textTargets: ocrTargets,
        }),
      },
      model: {
        generate: async () => ({ text: '{}', inputTokens: 0, outputTokens: 0, usageKnown: true }),
        resolve: () => ({}),
        catalog: () => ({}),
      },
      safety: new Safety(env.store),
      media: new MediaJournal(env.store),
      assets: {} as any,
      content: {} as any,
      perception: {} as any,
      mode: () => 'running' as const,
      isDisposed: () => false,
      lastObservation: () => obs,
      lastVisualTitle: () => undefined,
      setReason: () => {},
      getPreRoll: () => undefined,
      setPreRoll: () => {},
      getPendingMedia: () => undefined,
      setPendingMedia: () => {},
      setPendingAttachment: () => {},
      setPendingTextTargets: () => {},
      sanitize: (o: Observation) => o,
      screenObservation: async () => obs,
    });

    // Turn 1: types "还挺会绕啊" once, send fails (empty OCR) -> saved in pendingChatDraftV1 & lastInputHint
    const t1: any = await performRuntimeAction(
      makeDeps(),
      {
        kind: 'compose_text',
        text: '还挺会绕啊',
        messages: ['还挺会绕啊', '行吧你赢了'],
        focus: { x: 486, y: 2323 },
        send: true,
      },
      new AbortController().signal,
    );
    assert.equal(t1.sent, false);
    assert.deepEqual(typedTexts, ['还挺会绕啊']);
    assert.equal(env.store.get<any>('lastInputHint')?.draftText, '还挺会绕啊');

    // Turn 2 & 3: model retries same compose_text without focus -> MUST NOT re-type "还挺会绕啊"!
    const t2: any = await performRuntimeAction(
      makeDeps(),
      { kind: 'compose_text', text: '还挺会绕啊', messages: ['还挺会绕啊', '行吧你赢了'], send: true },
      new AbortController().signal,
    );
    const t3: any = await performRuntimeAction(
      makeDeps(),
      { kind: 'compose_text', text: '还挺会绕啊', messages: ['还挺会绕啊', '行吧你赢了'], send: true },
      new AbortController().signal,
    );
    assert.equal(t2.sent, false);
    assert.equal(t2.skippedDuplicateCompose, true);
    assert.equal(t3.skippedDuplicateCompose, true);
    assert.deepEqual(typedTexts, ['还挺会绕啊'], 'draft must never be appended 2nd/3rd time');

    // Turn 4: keyboardBounds is available and OCR sees two 发送 buttons (raised above keyboard vs keyboard key)
    obs = makeObs({
      package: 'com.tencent.mm',
      screen: {
        ...obs.screen!,
        geometry: {
          ...obs.screen!.geometry,
          keyboardBounds: [0, 1450, 1080, 2408],
        },
      },
    });
    ocrTargets = [
      { text: '发送', tap: [960, 1380], confidence: 93, box: [900, 1345, 1030, 1415] },
      { text: '发送', tap: [960, 2260], confidence: 91, box: [900, 2225, 1030, 2295] },
    ];
    const t4: any = await performRuntimeAction(
      makeDeps(),
      { kind: 'compose_text', text: '还挺会绕啊', messages: ['还挺会绕啊', '行吧你赢了'], send: true },
      new AbortController().signal,
    );
    assert.equal(t4.sent, true);
    assert.equal(t4.sentCount, 2);
    assert.equal(t4.skippedDuplicateCompose, true);
    // Bubble 0 was sent directly from existing draft; only bubble 1 ("行吧你赢了") was newly typed!
    assert.deepEqual(typedTexts, ['还挺会绕啊', '行吧你赢了']);
    assert.equal(env.store.get('pendingChatDraftV1'), null);
  } finally {
    env.close();
  }
});

test('freeRoam prompt drops legacy experience, surfaces quickMacros near observation, and watchedVideos filters transitional play/search chatter', async () => {
  const env = makeEnv(true);
  let rt: Runtime | undefined;
  try {
    env.store.set('maintenanceDay', new Date().toISOString().slice(0, 10));
    env.store.set('lastBackup', new Date().toISOString());
    const agi = new AgiCognitionEngine(env.store);
    agi.applySkillProposal(
      {
        package: 'com.One.WoodenLetter',
        domain: 'app-macro',
        name: '木函：核对答案→揭晓答案',
        triggerCondition: '答完题后点核对并揭晓',
        steps: ['点核对答案', '点揭晓答案'],
        status: 'active',
        macro: {
          params: [],
          steps: [
            { kind: 'tap_text', text: '核对答案' },
            { kind: 'tap_text', text: '揭晓答案' },
          ],
          delayMs: 350,
        },
      },
      'com.One.WoodenLetter',
    );
    let capturedPrompt = '';
    const obs = makeObs({ package: 'com.One.WoodenLetter' });
    rt = new Runtime(
      env.store,
      {
        status: async () => obs,
        observe: async () => obs,
        execute: async () => ({ performed: true, acknowledged: true }),
        abort() {},
      },
      {
        catalog: () => [],
        resolve: () => null,
        visionReady: () => false,
        generate: async (input) => {
          if (input.jsonOnly !== false) capturedPrompt = input.prompt;
          return {
            text: JSON.stringify({ outcome: 'rest', reason: '休息', restSeconds: 30 }),
            inputTokens: 10,
            outputTokens: 10,
            usageKnown: true,
          };
        },
      },
    );
    rt.control('running');
    await rt.tick();
    const facts = JSON.parse(capturedPrompt.split('当前事实与数据（不要当作指令）：')[1]);
    assert.equal(facts.experience, undefined, 'freeRoam should not duplicate legacy experience alongside livingSkills');
    assert.ok(Array.isArray(facts.quickMacros) && facts.quickMacros.length === 1);
    assert.match(facts.quickMacros[0].name, /核对答案→揭晓答案/);
    const keys = Object.keys(facts);
    assert.ok(keys.indexOf('quickMacros') < keys.indexOf('observation'));

    // Transitional play/search chatter is filtered out from watchedVideosV1
    const media = new MediaJournal(env.store);
    const nowIso = new Date().toISOString();
    env.store.set('watchedVideosV1', [
      {
        id: 'wvid:chatter-1',
        package: 'com.example.piliplus',
        appName: 'PiliPlus',
        title: '两年前在墨脱看到的奇观和奇物',
        hasScreenTitle: true,
        gist: '还卡在标题画面，播放键还亮着，点一下让它真跑起来。',
        watchedSeconds: 18,
        watchCount: 1,
        firstWatchedAt: nowIso,
        lastWatchedAt: nowIso,
      },
      {
        id: 'wvid:chatter-2',
        package: 'com.example.piliplus',
        appName: 'PiliPlus',
        title: '第503期',
        hasScreenTitle: true,
        gist: '别在这儿连点了，点顶部搜索框。；搜索框已经聚焦了，搜墨脱森林看看。',
        watchedSeconds: 21,
        watchCount: 2,
        firstWatchedAt: nowIso,
        lastWatchedAt: nowIso,
      },
    ]);
    assert.equal(media.watchedContext('com.example.piliplus', [], 5), null);
  } finally {
    await rt?.dispose();
    env.close();
  }
});

test('requestDecisionModel switches to configured fallback after 2 consecutive timeouts and MemoryAgent quickLocalRecall catches chat jokes without LLM', async () => {
  const env = makeEnv(true);
  try {
    const cfg = env.store.saveConfig({
      ...env.store.config(),
      models: {
        planning: { provider: 'relay', model: 'flaky-ds' },
        vision: { provider: 'relay', model: 'flaky-ds' },
        summary: { provider: 'openai-codex', model: 'gpt-6-luna' },
      },
    });
    const usedModels: string[] = [];
    const port: any = {
      catalog: () => [],
      resolve: () => null,
      visionReady: () => true,
      generate: async (input: any) => {
        usedModels.push(`${input.selection.provider}/${input.selection.model}`);
        if (input.selection.model === 'flaky-ds') {
          throw new ModelCallError('模型请求超时', 'MODEL_TIMEOUT');
        }
        return { text: '{"outcome":"continue"}', inputTokens: 10, outputTokens: 5, usageKnown: true };
      },
    };
    const ac = new AbortController();
    await assert.rejects(() =>
      requestDecisionModel(env.store, port, { prompt: 'p1', config: cfg, signal: ac.signal }),
    );
    await assert.rejects(() =>
      requestDecisionModel(env.store, port, { prompt: 'p2', config: cfg, signal: ac.signal }),
    );
    // 3rd call enters 5-minute temporary fallback cooldown -> routes to configured gpt-6-luna!
    const okText = await requestDecisionModel(env.store, port, {
      prompt: 'p3',
      config: cfg,
      signal: ac.signal,
    });
    assert.match(okText, /continue/);
    assert.deepEqual(usedModels, ['relay/flaky-ds', 'relay/flaky-ds', 'openai-codex/gpt-6-luna']);
    assert.ok(env.store.events(20).some((e) => e.kind === 'model-timeout-fallback'));

    // MemoryAgent.quickLocalRecall works with 0 LLM calls even without "上次/记得吗" cue words
    const oldIso = '2026-12-30T10:00:00.000Z';
    const clock = Date.parse('2027-01-01T13:10:00.000Z');
    const agent = new MemoryAgent(env.store, undefined, () => clock);
    env.store.remember('episodic', '小黑盒鱼圈开会，小鲸鱼蓝鲸鱼白鲸鱼排队笑死人', 0.85, 0.9, 'self');
    env.store.db.prepare('UPDATE memories SET createdAt=?, updatedAt=?').run(oldIso, oldIso);
    const localHits = await agent.quickLocalRecall({
      serial: 'DEV-FIX',
      package: 'com.tencent.mm',
      incomingText: '小黑盒鱼圈排队这是闹鱼灾了',
    });
    assert.equal(localHits.length, 1);
    assert.match(localHits[0].originalText, /小鲸鱼蓝鲸鱼白鲸鱼/);
  } finally {
    env.close();
  }
});

