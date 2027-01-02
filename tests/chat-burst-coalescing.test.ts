import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { Runtime, type DevicePort, type ModelPort } from '../src/runtime.js';
import { computeChatBodyVisualHash } from '../src/chat-bubble.js';
import { observeChat } from '../src/conversation.js';
import { decisionPrompt } from '../src/decision-prompt.js';
import { Store } from '../src/store.js';
import { resolveExecuteTimeoutMs } from '../src/controller.js';
import {
  ProactiveShareHub,
  cleanShareTitle,
  isChromeUiTitle,
  pickShareScreenTitle,
} from '../src/proactive-share.js';
import { handleRuntimeTickError } from '../src/runtime-tick.js';
import { parseAction, Safety } from '../src/safety.js';
import { TapPractice } from '../src/tap-practice.js';
import { performRuntimeAction } from '../src/runtime-perform.js';
import { MediaJournal } from '../src/media.js';

function makeStore() {
  const dir = mkdtempSync(join(tmpdir(), 'phone-life-burst-'));
  const store = new Store(dir);
  store.saveConfig({
    ...store.config(),
    serial: 'dev-1',
    dedicatedDeviceConfirmed: true,
    dataConsent: true,
    freeRoam: true,
    everydayActions: true,
    allowAutoWake: false,
    models: {
      planning: { provider: 'p1', model: 'test-model' },
      vision: null,
      summary: null,
    },
  });
  store.set('mode', 'running');
  return { dir, store };
}

function makeChatObs(messages: string[], opts: { typing?: boolean; activity?: string; sha?: string } = {}): any {
  const now = new Date().toISOString();
  const ui: any[] = [
    {
      id: 'ui-title',
      text: opts.typing ? '对方正在输入...' : '主人',
      description: '',
      resourceId: 'title',
      className: 'TextView',
      package: 'com.tencent.mm',
      bounds: [120, 60, 600, 130],
      clickable: false,
      editable: false,
      password: false,
      visible: true,
      enabled: true,
    },
    ...messages.map((m, i) => ({
      id: `ui-msg-${i}`,
      text: m,
      description: '',
      resourceId: 'msg',
      className: 'TextView',
      package: 'com.tencent.mm',
      bounds: [80, 300 + i * 120, 700, 380 + i * 120],
      clickable: false,
      editable: false,
      password: false,
      visible: true,
      enabled: true,
    })),
    {
      id: 'ui-input',
      text: '',
      description: '',
      resourceId: 'composer',
      className: 'EditText',
      package: 'com.tencent.mm',
      bounds: [100, 2100, 900, 2220],
      clickable: true,
      editable: true,
      password: false,
      visible: true,
      enabled: true,
    },
  ];
  return {
    serial: 'dev-1',
    connected: true,
    package: 'com.tencent.mm',
    width: 1080,
    height: 2400,
    observedAt: now,
    capturedAt: now,
    uiCapturedAt: now,
    uiFingerprint: 'fp-' + messages.length,
    visualFingerprint: opts.sha ?? 'sha-' + messages.length,
    ui,
    screen: {
      protocolVersion: 1,
      observationId: 'obs-' + messages.length + '-' + Math.random().toString(36).slice(2, 6),
      windowId: 'w-1',
      windowFingerprint: 'wf-1',
      structureFingerprint: 'sf-' + messages.length,
      activity: opts.activity ?? 'com.tencent.mm/.ui.LauncherUI',
      geometry: { width: 1080, height: 2400, rotation: 0, displayId: 0, insets: { left: 0, top: 0, right: 0, bottom: 0, known: false }, safeBounds: [0, 0, 1080, 2400] },
      windows: [],
      tree: { source: 'accessibility', status: 'complete', capturedAt: now, elapsedMs: 10, passwordEvidence: 'none' },
      protection: { secureWindow: false, secureEvidence: 'system', passwordEvidence: 'none' },
      diagnostics: [],
      expiresAt: new Date(Date.now() + 30_000).toISOString(),
      current: true,
    },
  };
}

test('Skydive chat burst coalescing waits for short-message burst to settle and reads all messages before thinking', async () => {
  const { dir, store } = makeStore();
  let obsCalls = 0;
  let timelinePolls = 0;
  const prompts: string[] = [];

  const device: DevicePort = {
    status: async () => ({ serial: 'dev-1', connected: true, package: 'com.tencent.mm', battery: 90, temperature: 30 } as any),
    observe: async () => {
      obsCalls++;
      if (obsCalls === 1) return makeChatObs(['在吗'], { typing: true, sha: 'sha-1' });
      return makeChatObs(['在吗', '帮我看下', '刚才那个视频卡住了'], { typing: false, sha: 'sha-3' });
    },
    timelineStatus: async () => {
      timelinePolls++;
      if (timelinePolls === 1) return { active: true, changeCount: 10, latestSha: 'sha-1', stableMs: 40 };
      if (timelinePolls === 2) return { active: true, changeCount: 12, latestSha: 'sha-3', stableMs: 30 };
      return { active: true, changeCount: 12, latestSha: 'sha-3', stableMs: 200 };
    },
    execute: async () => ({ performed: true, acknowledged: true }),
    apps: async () => [],
    abort: () => {},
  };

  const model: ModelPort = {
    generate: async (input) => {
      prompts.push(input.prompt);
      return {
        text: JSON.stringify({
          outcome: 'rest',
          reason: '三条消息都看全了',
          restSeconds: 60,
        }),
        inputTokens: 100,
        outputTokens: 30,
        usageKnown: true,
      };
    },
    resolve: () => ({}),
    catalog: () => ({}),
    visionReady: () => false,
  };

  const runtime = new Runtime(store, device, model, {
    chatBurst: { settleStableMs: 120, maxWaitMs: 600, pollMs: 30, watchIntervalMs: 500 },
  });
  try {
    await runtime.tick(false);
    assert.equal(obsCalls, 2);
    assert.equal(prompts.length, 1);
    assert.match(prompts[0], /在吗/);
    assert.match(prompts[0], /帮我看下/);
    assert.match(prompts[0], /刚才那个视频卡住了/);
    const coalesced = store.events(30).filter((e) => e.kind === 'chat-burst-coalesced');
    assert.equal(coalesced.length, 1);
    assert.equal(coalesced[0].data.frameChanges, 2);
  } finally {
    await runtime.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Mid-think foreground chat watcher interrupts stale thinking when a new bubble arrives', async () => {
  const { dir, store } = makeStore();
  let timelineCalls = 0;
  let modelAborted = false;

  const device: DevicePort = {
    status: async () => ({ serial: 'dev-1', connected: true, package: 'com.tencent.mm', battery: 90, temperature: 30 } as any),
    observe: async () => makeChatObs(['第一条消息'], { typing: false, sha: 'sha-initial' }),
    timelineStatus: async () => {
      timelineCalls++;
      // Call 1: settleChatBurst sees already stable -> proceeds to think immediately
      // Call 2: mid-think watcher baseline -> changeCount 20, sha-initial
      // Call 3+: new bubble arrives mid-think -> changeCount 21, sha-new-bubble
      if (timelineCalls <= 2) {
        return { active: true, changeCount: 20, latestSha: 'sha-initial', stableMs: 5000 };
      }
      return { active: true, changeCount: 21, latestSha: 'sha-new-bubble', stableMs: 50 };
    },
    execute: async () => ({ performed: true, acknowledged: true }),
    apps: async () => [],
    abort: () => {},
  };

  const model: ModelPort = {
    generate: async (input) => {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, 2000);
        input.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(t);
            modelAborted = true;
            reject(input.signal.reason ?? new Error('aborted'));
          },
          { once: true },
        );
      });
      return {
        text: JSON.stringify({ outcome: 'rest', reason: 'stale', restSeconds: 60 }),
        inputTokens: 100,
        outputTokens: 20,
        usageKnown: true,
      };
    },
    resolve: () => ({}),
    catalog: () => ({}),
    visionReady: () => false,
  };

  const runtime = new Runtime(store, device, model, {
    chatBurst: { settleStableMs: 100, maxWaitMs: 400, pollMs: 25, watchIntervalMs: 35 },
  });
  try {
    await runtime.tick(false);
    assert.equal(modelAborted, true);
    const interrupts = store.events(30).filter((e) => e.kind === 'thinking-interrupted');
    assert.equal(interrupts.length, 1);
    assert.equal(interrupts[0].data.interruptedBy, 'chat-new-bubble');
  } finally {
    await runtime.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Mid-think chat watcher ignores status-bar clock tick when contentChangeCount is unchanged', async () => {
  const { dir, store } = makeStore();
  let timelineCalls = 0;
  let modelAborted = false;

  const device: DevicePort = {
    status: async () => ({ serial: 'dev-1', connected: true, package: 'com.tencent.mm', battery: 90, temperature: 30 } as any),
    observe: async () => makeChatObs(['安静等待回复'], { typing: false, sha: 'sha-clock-1' }),
    timelineStatus: async () => {
      timelineCalls++;
      if (timelineCalls <= 2) {
        return {
          active: true,
          changeCount: 20,
          latestSha: 'full-1139',
          stableMs: 5000,
          contentChangeCount: 5,
          contentLatestSha: 'content-same',
          contentStableMs: 5000,
        };
      }
      // Status bar clock ticked (11:39 -> 11:40): full-frame changes, content region does NOT.
      return {
        active: true,
        changeCount: 21,
        latestSha: 'full-1140',
        stableMs: 40,
        contentChangeCount: 5,
        contentLatestSha: 'content-same',
        contentStableMs: 5200,
      };
    },
    execute: async () => ({ performed: true, acknowledged: true }),
    apps: async () => [],
    abort: () => {},
  };

  const model: ModelPort = {
    generate: async (input) => {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, 140);
        input.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(t);
            modelAborted = true;
            reject(input.signal.reason ?? new Error('aborted'));
          },
          { once: true },
        );
      });
      return {
        text: JSON.stringify({ outcome: 'rest', reason: '正常思考完成', restSeconds: 60 }),
        inputTokens: 100,
        outputTokens: 20,
        usageKnown: true,
      };
    },
    resolve: () => ({}),
    catalog: () => ({}),
    visionReady: () => false,
  };

  const runtime = new Runtime(store, device, model, {
    chatBurst: { settleStableMs: 100, maxWaitMs: 400, pollMs: 25, watchIntervalMs: 30 },
  });
  try {
    await runtime.tick(false);
    assert.equal(modelAborted, false);
    const interrupts = store.events(30).filter((e) => e.kind === 'thinking-interrupted');
    assert.equal(interrupts.length, 0);
  } finally {
    await runtime.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveExecuteTimeoutMs grants safe budgets to composite mobile actions', () => {
  assert.equal(resolveExecuteTimeoutMs({ kind: 'replace_text', text: '沧海号', submit: true }, 5000), 18000);
  assert.equal(resolveExecuteTimeoutMs({ kind: 'tap_and_type', text: '你好', clearFirst: true, x: 100, y: 200 }, 5000), 18000);
  assert.equal(resolveExecuteTimeoutMs({ kind: 'clear_text' }, 5000), 18000);
  assert.equal(resolveExecuteTimeoutMs({ kind: 'scroll_until_text', query: '目录' }, 5000), 25000);
  assert.equal(resolveExecuteTimeoutMs({ kind: 'wait', duration: 8000 }, 5000), 13000);
  assert.equal(resolveExecuteTimeoutMs({ kind: 'relaunch', package: 'com.vivo.browser' }, 5000), 15000);
  assert.equal(resolveExecuteTimeoutMs({ kind: 'scroll', direction: 'down' }, 5000), 10000);
  assert.equal(resolveExecuteTimeoutMs({ kind: 'tap', x: 100, y: 200 }, 5000), 5000);
  assert.equal(resolveExecuteTimeoutMs({ kind: 'key', key: 'back' }, 5000), 5000);
  assert.equal(resolveExecuteTimeoutMs({ kind: 'replace_text', text: 'abc' }, 25000), 25000);
});

test('pickShareScreenTitle and ProactiveShareHub filter browser/player chrome titles', () => {
  const title1 = pickShareScreenTitle(
    [
      { text: '网页防护', visible: true, clickable: true },
      { text: '大家都在搜', visible: true, clickable: true },
      { text: '重新播放', visible: true, clickable: true },
      { text: '「沧海」号全海深3D相机耐压结构研究', visible: true, clickable: false },
    ],
    'vivo 浏览器',
  );
  assert.equal(title1, '「沧海」号全海深3D相机耐压结构研究');

  const title2 = pickShareScreenTitle(
    [
      { text: '网页防护', visible: true, clickable: true },
      { text: '认证机构 央视新闻 2519.9万粉丝 1.2万视频', visible: true, clickable: true },
    ],
    'PiliPlus',
  );
  assert.equal(title2, '央视新闻');

  const title3 = pickShareScreenTitle(
    [
      { text: '网页防护', visible: true, clickable: true },
      { text: '已加载100%', visible: true, clickable: false },
    ],
    'vivo 浏览器',
  );
  assert.equal(title3, 'vivo 浏览器');

  const { dir, store } = makeStore();
  try {
    assert.equal(isChromeUiTitle('11.7万本场点赞'), true);
    assert.equal(isChromeUiTitle('17.2万 人气'), true);
    assert.equal(isChromeUiTitle('评论117，按钮'), true);
    assert.equal(isChromeUiTitle('播放量1673万'), true);
    assert.equal(isChromeUiTitle('作者声明：含AI生成内容'), true);
    assert.equal(isChromeUiTitle('该内容属于AI生成'), true);
    assert.equal(isChromeUiTitle('相关搜索：重庆最繁华的地方'), true);
    assert.equal(isChromeUiTitle('新人专属红包得8.8元'), true);
    assert.equal(isChromeUiTitle('11-28·山东'), true);
    assert.equal(isChromeUiTitle('ol.woobx.cn'), true);
    assert.equal(isChromeUiTitle('夸克-新生代智能搜索'), true);
    assert.equal(isChromeUiTitle('未点赞，点赞9.4万'), true);
    assert.equal(isChromeUiTitle('默认排序'), true);
    assert.equal(isChromeUiTitle('\u200ealice 推荐'), true);
    assert.equal(
      cleanShareTitle('36:54:00 Python高级编程 播放 3162 弹幕 0 UP：工控圈'),
      'Python高级编程',
    );
    assert.equal(isChromeUiTitle('令人惊叹的高山植物（全球最壮观植物第6集，共14集）'), false);
    assert.equal(isChromeUiTitle('田间地头常见的痔疮草，竟然是苏格兰的国花'), false);

    const hub = new ProactiveShareHub(store, { cooldownMs: 0 });
    const item = hub.propose({
      kind: 'media-highlight',
      package: 'com.vivo.browser',
      title: '网页防护',
      message: '西安光机所这篇文章提到了全海深超高清3D相机和耐压壳体。',
      mood: '好奇',
    });
    assert.ok(item);
    assert.equal(item.title, '刚发现的好东西');

    // Clear prior share from uncapped hub so wall-clock vs fakeNow clocks do not collide
    store.set('proactiveSharesV1', []);
    let fakeNow = 1_700_000_000_000;
    const boundedHub = new ProactiveShareHub(store, { cooldownMs: 60_000, now: () => fakeNow });
    const live1 = boundedHub.propose({
      kind: 'media-highlight',
      package: 'com.ss.android.ugc.aweme',
      title: '11.7万本场点赞',
      message: '江苏第一、广东第二，弹幕都在喊别摇人',
    });
    assert.ok(live1);
    assert.equal(live1.title, '刚发现的好东西');

    // Past cooldown (6 min), same livestream fallback title / overlapping chatter is suppressed for 20 min
    fakeNow += 6 * 60_000;
    assert.equal(
      boundedHub.propose({
        kind: 'media-highlight',
        package: 'com.ss.android.ugc.aweme',
        title: '17.2万本场点赞',
        message: '赛程还在跑，北京第三，江苏依然领跑',
      }),
      null,
    );

    // Genuinely different topic with a real title still goes through
    const origami = boundedHub.propose({
      kind: 'media-highlight',
      package: 'com.ss.android.ugc.aweme',
      title: '手工折纸小鲸鱼教程',
      message: '用一张正方形彩纸折出立体小鲸鱼',
    });
    assert.ok(origami);

    // Different title but high message overlap on same package within 20 min is also suppressed
    fakeNow += 6 * 60_000;
    assert.equal(
      boundedHub.propose({
        kind: 'media-highlight',
        package: 'com.ss.android.ugc.aweme',
        title: '折纸教程第二弹',
        message: '用一张正方形彩纸折出立体小鲸鱼的尾巴细节',
      }),
      null,
    );

    // Non-media-highlight (scrapbook) on the same package is still allowed
    assert.ok(
      boundedHub.propose({
        kind: 'scrapbook',
        package: 'com.ss.android.ugc.aweme',
        title: '手账金句',
        message: '收下一句今晚格外喜欢的话',
      }),
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Cold-started stream on a single settled message skips debounce wait immediately', async () => {
  const { dir, store } = makeStore();
  let obsCalls = 0;
  let timelinePolls = 0;

  const device: DevicePort = {
    status: async () => ({ serial: 'dev-1', connected: true, package: 'com.tencent.mm', battery: 90, temperature: 30 } as any),
    observe: async () => {
      obsCalls++;
      return makeChatObs(['晚饭吃的啥'], { typing: false, sha: 'sha-single-1' });
    },
    timelineStatus: async () => {
      timelinePolls++;
      return {
        active: true,
        decodedFrames: 1,
        changeCount: 0,
        contentChangeCount: 0,
        contentLatestSha: 'sha-single-1',
        contentStableMs: 25,
      };
    },
    execute: async () => ({ performed: true, acknowledged: true }),
    apps: async () => [],
    abort: () => {},
  };

  const model: ModelPort = {
    generate: async () => ({
      text: JSON.stringify({ outcome: 'rest', reason: '秒看单条回复', restSeconds: 60 }),
      inputTokens: 100,
      outputTokens: 20,
      usageKnown: true,
    }),
    resolve: () => ({}),
    catalog: () => ({}),
    visionReady: () => false,
  };

  const runtime = new Runtime(store, device, model, {
    chatBurst: { settleStableMs: 2000, maxWaitMs: 5000, pollMs: 200, watchIntervalMs: 500 },
  });
  const started = Date.now();
  try {
    await runtime.tick(false);
    const elapsed = Date.now() - started;
    assert.equal(obsCalls, 1);
    assert.ok(elapsed < 1000, `expected fast path without debounce sleep, got ${elapsed}ms`);
    assert.ok(timelinePolls <= 2);
  } finally {
    await runtime.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pollAttention wakes sleeping companion immediately when foreground chat receives a new bubble', async () => {
  const { dir, store } = makeStore();
  let newBubbleArrived = false;
  const chatObs = makeChatObs(['我先歇会儿'], { typing: false, sha: 'sha-sleep-1' });
  const device: DevicePort = {
    status: async () => chatObs,
    observe: async () => chatObs,
    timelineStatus: async () =>
      newBubbleArrived
        ? { active: true, contentChangeCount: 4, contentLatestSha: 'sha-new-reply', contentStableMs: 80 }
        : { active: true, contentChangeCount: 3, contentLatestSha: 'sha-sleep-1', contentStableMs: 5000 },
    execute: async () => ({ performed: true, acknowledged: true }),
    apps: async () => [],
    abort: () => {},
  };
  const model: ModelPort = {
    generate: async () => ({
      text: JSON.stringify({ outcome: 'rest', reason: '等回复', restSeconds: 120 }),
      inputTokens: 100,
      outputTokens: 20,
      usageKnown: true,
    }),
    resolve: () => ({}),
    catalog: () => ({}),
    visionReady: () => false,
  };
  const runtime = new Runtime(store, device, model);
  try {
    store.set('mode', 'running');
    await runtime.tick(false);
    assert.ok(store.get('sleepUntil'), 'should be sleeping after rest');
    // First poll captures baseline while sleeping
    await runtime.pollAttention();
    assert.ok(store.get('sleepUntil'), 'still sleeping before new bubble arrives');
    // Peer sends a new bubble in the foreground chat -> wakes up immediately
    newBubbleArrived = true;
    await runtime.pollAttention();
    assert.equal(store.get('sleepUntil'), null);
  } finally {
    await runtime.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('compose_text send:true is allowed only in freeRoam and dispatches input + send in one turn', async () => {
  const strictParsed = parseAction({ kind: 'compose_text', text: '测试', send: true }, false) as any;
  assert.equal(strictParsed.send, undefined);
  const freeParsed = parseAction({ kind: 'compose_text', text: '测试', send: true }, true) as any;
  assert.equal(freeParsed.send, true);

  const { dir, store } = makeStore();
  try {
    const obs = makeChatObs(['晚饭吃啥'], { typing: false, sha: 'sha-one-turn' });
    const seq: string[] = [];
    const device: DevicePort = {
      status: async () => obs,
      observe: async () => obs,
      execute: async () => ({ performed: true, acknowledged: true }),
      semanticInput: async (req) => {
        seq.push('input:' + req.text);
        return { dispatched: true, acknowledged: true, verified: true, sent: false };
      },
      semanticSend: async (req) => {
        seq.push('send:' + (req.expectedText ?? ''));
        return { dispatched: true, acknowledged: true, verified: true, sent: true };
      },
      apps: async () => [],
      abort: () => {},
    };
    const res: any = await performRuntimeAction(
      {
        store,
        device,
        model: {
          generate: async () => ({ text: '{}', inputTokens: 0, outputTokens: 0, usageKnown: true }),
          resolve: () => ({}),
          catalog: () => ({}),
        },
        safety: new Safety(store),
        media: new MediaJournal(store),
        assets: {} as any,
        content: {} as any,
        perception: {} as any,
        mode: () => 'running',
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
        sanitize: (o) => o,
        screenObservation: async () => obs,
      },
      { kind: 'compose_text', text: '宫保鸡丁盖饭！', send: true },
      new AbortController().signal,
    );
    assert.deepEqual(seq, ['input:宫保鸡丁盖饭！', 'send:宫保鸡丁盖饭！']);
    assert.equal(res.sent, true);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('TapPractice.familiarFixedBottomAnchor recognizes bottom send button across scrolled chat layouts', () => {
  const { dir, store } = makeStore();
  try {
    const practice = new TapPractice(store);
    const obs = { ...makeChatObs(['消息1'], { typing: false, sha: 'sha-tap-1' }), screenshot: 'AA==' };
    const tapAction = { kind: 'tap' as const, x: 984, y: 2147, target: { description: '发送' } };
    const prevLayout = Array(256).fill(10);
    const scrolledLayout = Array(256).fill(220);
    const prevPlacement = practice.placement(tapAction, obs, prevLayout, true);
    const nextPlacement = practice.placement(tapAction, obs, scrolledLayout, false);

    store.set('experienceTrials', [
      {
        id: 't-1',
        package: 'com.tencent.mm',
        action: 'tap',
        at: new Date().toISOString(),
        tapPlacement: prevPlacement,
        tapOutcome: {
          hit: true,
          evidence: '绿气泡出现',
          observationId: 'obs-1',
          source: 'same-brain-post-observation',
          at: new Date().toISOString(),
        },
      },
    ]);

    // Full-screen layout changed so standard familiar() is false, but bottom fixed anchor matches
    assert.equal(practice.familiar(nextPlacement), false);
    assert.equal(practice.familiarFixedBottomAnchor(nextPlacement), true);

    // Non-bottom coordinate (y < 0.78) is never eligible
    const midAction = { kind: 'tap' as const, x: 500, y: 1000, target: { description: '中间项' } };
    const midPlacement = practice.placement(midAction, obs, scrolledLayout, false);
    assert.equal(practice.familiarFixedBottomAnchor(midPlacement), false);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('compose_text messages burst sends 2-4 short bubbles in one turn in freeRoam and stops on failure', async () => {
  // Non-freeRoam rejects messages-only compose_text; freeRoam accepts 2-4 short bubbles
  assert.throws(() => parseAction({ kind: 'compose_text', messages: ['哈哈', '真的假的'] }, false));
  assert.throws(() =>
    parseAction({ kind: 'compose_text', messages: ['1', '2', '3', '4', '5'] }, true),
  );
  const parsed = parseAction(
    { kind: 'compose_text', messages: ['哈哈真的假的', '那明天中午吃盖饭', '记得留一碗白米饭'] },
    true,
  ) as any;
  assert.equal(parsed.text, '哈哈真的假的');
  assert.deepEqual(parsed.messages, ['哈哈真的假的', '那明天中午吃盖饭', '记得留一碗白米饭']);
  assert.equal(parsed.send, true);
  assert.equal(resolveExecuteTimeoutMs(parsed, 5000), 45000);

  const { dir, store } = makeStore();
  try {
    const obs = makeChatObs(['猜猜我晚饭吃的啥'], { typing: false, sha: 'sha-burst-send' });
    const seq: string[] = [];
    let failOnBubble = -1;
    const makeDeps = (device: DevicePort) => ({
      store,
      device,
      model: {
        generate: async () => ({ text: '{}', inputTokens: 0, outputTokens: 0, usageKnown: true }),
        resolve: () => ({}),
        catalog: () => ({}),
      },
      safety: new Safety(store),
      media: new MediaJournal(store),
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
      sanitize: (o: any) => o,
      screenObservation: async () => obs,
    });

    const device: DevicePort = {
      status: async () => obs,
      observe: async () => obs,
      execute: async () => ({ performed: true, acknowledged: true }),
      semanticInput: async (req) => {
        seq.push('input:' + req.text);
        return { dispatched: true, acknowledged: true, verified: true, sent: false };
      },
      semanticSend: async (req) => {
        const idx = seq.filter((s) => s.startsWith('send:')).length;
        seq.push('send:' + (req.expectedText ?? ''));
        if (idx === failOnBubble) {
          return { dispatched: false, acknowledged: false, verified: false, sent: false, status: 'needs-send-target' };
        }
        return { dispatched: true, acknowledged: true, verified: true, sent: true };
      },
      apps: async () => [],
      abort: () => {},
    };

    // 1. 全部 3 条连发成功
    const okRes: any = await performRuntimeAction(
      makeDeps(device),
      parsed,
      new AbortController().signal,
    );
    assert.deepEqual(seq, [
      'input:哈哈真的假的',
      'send:哈哈真的假的',
      'input:那明天中午吃盖饭',
      'send:那明天中午吃盖饭',
      'input:记得留一碗白米饭',
      'send:记得留一碗白米饭',
    ]);
    assert.equal(okRes.sent, true);
    assert.equal(okRes.sentCount, 3);
    assert.deepEqual(okRes.sentMessages, ['哈哈真的假的', '那明天中午吃盖饭', '记得留一碗白米饭']);

    // 2. 第 2 条发送失败时立刻中止，不继续输入第 3 条
    seq.length = 0;
    failOnBubble = 1;
    const partialRes: any = await performRuntimeAction(
      makeDeps(device),
      parsed,
      new AbortController().signal,
    );
    assert.deepEqual(seq, [
      'input:哈哈真的假的',
      'send:哈哈真的假的',
      'input:那明天中午吃盖饭',
      'send:那明天中午吃盖饭',
    ]);
    assert.equal(partialRes.sent, true);
    assert.equal(partialRes.sentCount, 1);
    assert.deepEqual(partialRes.sentMessages, ['哈哈真的假的']);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('WeChat canvas compose_text burst locates bottom-right 发送 via OCR once and refuses ambiguous/empty hits', async () => {
  const { dir, store } = makeStore();
  try {
    const baseObs = makeChatObs([], { typing: false, sha: 'sha-wx-canvas' });
    const canvasObs: any = {
      ...baseObs,
      ui: [],
      screen: {
        ...baseObs.screen,
        tree: { ...baseObs.screen.tree, status: 'unavailable' },
        image: {
          id: 'img-wx-1',
          observationId: baseObs.screen.observationId,
          capturedAt: baseObs.capturedAt,
          source: 'adb-hw-stream',
          width: 1080,
          height: 2400,
          sha256: 'abc',
          phoneActionable: true,
          transform: { crop: [0, 0, 1080, 2400], rotation: 0, scaleX: 1, scaleY: 1 },
        },
      },
    };
    const sendCalls: any[] = [];
    let ocrCalls = 0;
    let ocrTargets: any[] = [];

    const makeDeps = () => {
      const device: DevicePort = {
        status: async () => canvasObs,
        observe: async () => canvasObs,
        execute: async () => ({ performed: true, acknowledged: true }),
        semanticInput: async () => ({ dispatched: true, acknowledged: true, verified: false, sent: false }),
        semanticSend: async (req) => {
          sendCalls.push(req);
          if (!req.focus) {
            return { status: 'needs-send-target', dispatched: false, acknowledged: false, verified: false, sent: false };
          }
          return { status: 'send-acknowledged', dispatched: true, acknowledged: true, verified: false, sent: true };
        },
        screenOcr: async (_obs, region) => {
          ocrCalls++;
          assert.deepEqual(region, [Math.floor(1080 * 0.68), Math.floor(2400 * 0.28), 1080, 2400]);
          return {
            observationId: canvasObs.screen.observationId,
            screenshotId: canvasObs.screen.image.id,
            capturedAt: canvasObs.capturedAt,
            elapsedMs: 12,
            engine: 'tesseract-chi_sim+eng',
            status: 'ok',
            textTargets: ocrTargets,
          };
        },
        apps: async () => [],
        abort: () => {},
      };
      return {
        store,
        device,
        model: {
          generate: async () => ({ text: '{}', inputTokens: 0, outputTokens: 0, usageKnown: true }),
          resolve: () => ({}),
          catalog: () => ({}),
        },
        safety: new Safety(store),
        media: new MediaJournal(store),
        assets: {} as any,
        content: {} as any,
        perception: {} as any,
        mode: () => 'running' as const,
        isDisposed: () => false,
        lastObservation: () => canvasObs,
        lastVisualTitle: () => undefined,
        setReason: () => {},
        getPreRoll: () => undefined,
        setPreRoll: () => {},
        getPendingMedia: () => undefined,
        setPendingMedia: () => {},
        setPendingAttachment: () => {},
        setPendingTextTargets: () => {},
        sanitize: (o: any) => o,
        screenObservation: async () => canvasObs,
      };
    };

    // 1. Single OCR hit "发 送" retries with focus and caches it for bubble 2 (only 1 OCR call)
    ocrTargets = [{ text: '发 送', tap: [984, 2147], confidence: 92, box: [930, 2110, 1040, 2184] }];
    const okRes: any = await performRuntimeAction(
      makeDeps(),
      { kind: 'compose_text', text: '第一句', messages: ['第一句', '第二句'], send: true },
      new AbortController().signal,
    );
    assert.equal(okRes.sent, true);
    assert.equal(okRes.sentCount, 2);
    assert.equal(ocrCalls, 1);
    assert.equal(sendCalls.length, 3);
    assert.equal(sendCalls[0].focus, undefined);
    assert.deepEqual(sendCalls[1].focus, { x: 984, y: 2147 });
    assert.deepEqual(sendCalls[2].focus, { x: 984, y: 2147 });

    // 2. Ambiguous (2 matches) never guesses a tap
    sendCalls.length = 0;
    ocrCalls = 0;
    ocrTargets = [
      { text: '发送', tap: [960, 1900], confidence: 90, box: [910, 1870, 1010, 1930] },
      { text: '发送', tap: [984, 2147], confidence: 90, box: [930, 2110, 1040, 2184] },
    ];
    const ambRes: any = await performRuntimeAction(
      makeDeps(),
      { kind: 'compose_text', text: '单条', send: true },
      new AbortController().signal,
    );
    assert.equal(ambRes.sent, false);
    assert.equal(ocrCalls, 1);
    assert.equal(sendCalls.length, 1);

    // 3. Empty OCR result never guesses a tap
    sendCalls.length = 0;
    ocrCalls = 0;
    ocrTargets = [];
    const emptyRes: any = await performRuntimeAction(
      makeDeps(),
      { kind: 'compose_text', text: '单条', send: true },
      new AbortController().signal,
    );
    assert.equal(emptyRes.sent, false);
    assert.equal(ocrCalls, 1);
    assert.equal(sendCalls.length, 1);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

function encodeTestPng(
  width: number,
  height: number,
  pixelAt: (x: number, y: number) => [number, number, number],
): string {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 4, 'ascii');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixelAt(x, y);
      const off = row + 1 + x * 3;
      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

test('observeChat tracks canvas chat body visual hash ignoring status-bar clock changes and resets on new bubbles', () => {
  const { dir, store } = makeStore();
  try {
    // Two PNGs with identical chat message body (y: 15%..84%) but different status bar (top) & cursor (bottom)
    const pngVisit1 = encodeTestPng(64, 128, (x, y) => {
      if (y < 14) return [10, 10, 10]; // clock 16:19
      if (y > 110) return [240, 240, 240]; // composer state A
      if (y >= 40 && y <= 60 && x >= 10 && x <= 40) return [255, 255, 255]; // old bubble
      return [220, 225, 230];
    });
    const pngVisit2SameBody = encodeTestPng(64, 128, (x, y) => {
      if (y < 14) return [200, 30, 30]; // clock 21:12 + battery icon changed
      if (y > 110) return [40, 40, 40]; // composer state B
      if (y >= 40 && y <= 60 && x >= 10 && x <= 40) return [255, 255, 255]; // exact same old bubble
      return [220, 225, 230];
    });
    const pngVisit3NewBubble = encodeTestPng(64, 128, (x, y) => {
      if (y < 14) return [200, 30, 30];
      if (y >= 40 && y <= 60 && x >= 10 && x <= 40) return [255, 255, 255];
      if (y >= 72 && y <= 92 && x >= 12 && x <= 52) return [30, 150, 250]; // brand new bubble
      return [220, 225, 230];
    });

    const h1 = computeChatBodyVisualHash(pngVisit1);
    const h2 = computeChatBodyVisualHash(pngVisit2SameBody);
    const h3 = computeChatBodyVisualHash(pngVisit3NewBubble);
    assert.ok(h1);
    assert.equal(h1, h2);
    assert.notEqual(h1, h3);

    const makeQqObs = (screenshot: string, observedAt: string): any => ({
      serial: 'dev-1',
      connected: true,
      package: 'com.tencent.mobileqq',
      activity: 'com.tencent.mobileqq.activity.SplashActivity',
      width: 1080,
      height: 2400,
      observedAt,
      fingerprint: 'qq-canvas-fp',
      screenshot,
      ui: [
        { id: 'ui-1', text: '主人', description: '', resourceId: 'title', className: 'android.widget.TextView', package: 'com.tencent.mobileqq', bounds: [440, 110, 640, 180], clickable: false, editable: false, visible: true, enabled: true },
        { id: 'ui-2', text: '', description: '', resourceId: 'input', className: 'android.widget.EditText', package: 'com.tencent.mobileqq', bounds: [120, 2200, 880, 2350], clickable: true, editable: true, visible: true, enabled: true },
      ],
    });

    const first = observeChat(store, makeQqObs(pngVisit1, '2026-12-29T08:19:00.000Z'));
    assert.ok(first);
    assert.equal(first!.screenUnchangedSince, undefined);

    const second = observeChat(store, makeQqObs(pngVisit2SameBody, '2026-12-29T13:12:00.000Z'));
    assert.ok(second);
    assert.equal(second!.screenUnchangedSince, '2026-12-29T08:19:00.000Z');
    assert.equal(second!.screenUnchangedCount, 2);

    const third = observeChat(store, makeQqObs(pngVisit3NewBubble, '2026-12-29T13:15:00.000Z'));
    assert.ok(third);
    assert.equal(third!.screenUnchangedSince, undefined);

    const freePrompt = decisionPrompt(store.config(), { now: '2026-12-29T13:12:00.000Z' });
    assert.match(freePrompt, /chatScreenUnchanged/);
    assert.match(freePrompt, /时间分隔条/);
    assert.match(freePrompt, /顶部悬浮横幅/);
    const stdPrompt = decisionPrompt(
      { ...store.config(), freeRoam: false },
      { now: '2026-12-29T13:12:00.000Z' },
    );
    assert.match(stdPrompt, /chatScreenUnchanged/);
    assert.match(stdPrompt, /时间分隔条/);
    assert.match(stdPrompt, /顶部悬浮横幅/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('handleRuntimeTickError uses gentler initial backoff for transient upstream network errors while escalating to 300s cap', () => {
  const { dir, store } = makeStore();
  try {
    let failures = 0;
    const makeDeps = () => ({
      store,
      control: () => {},
      setPhase: () => {},
      setReason: () => {},
      clearActionState: () => {},
      clearNextActionOnly: () => {},
      incrementModelFormatFailures: () => 0,
      incrementObservationChanges: () => 0,
      incrementFailures: () => ++failures,
    });

    const firstTransient = handleRuntimeTickError(
      makeDeps(),
      new Error('ModelCallError: 无法连接模型 API（read ECONNRESET）'),
    );
    assert.equal(firstTransient.delay, 8000);

    const secondTransient = handleRuntimeTickError(
      makeDeps(),
      new Error('ModelCallError: 模型请求超时'),
    );
    assert.equal(secondTransient.delay, 16000);

    failures = 0;
    const ordinary = handleRuntimeTickError(makeDeps(), new Error('unexpected internal failure'));
    assert.equal(ordinary.delay, 30000);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
