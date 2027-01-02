import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { MediaJournal } from '../src/media.js';
import { Safety } from '../src/safety.js';
import { buildVideoGapRecap } from '../src/runtime-prompt.js';
import { performRuntimeAction } from '../src/runtime-perform.js';
import type { DevicePort } from '../src/runtime-ports.js';
import type { Observation } from '../src/types.js';

function makeObs(pkg = 'com.example.piliplus'): Observation {
  const now = new Date().toISOString();
  return {
    serial: 'dev-1',
    connected: true,
    unlocked: true,
    package: pkg,
    activity: 'PlayerActivity',
    width: 1080,
    height: 2400,
    observedAt: now,
    capturedAt: now,
    ui: [],
    fingerprint: 'fp-1',
    visualFingerprint: 'vfp-1',
    sensitive: false,
    battery: 85,
    temperature: 32,
  } as unknown as Observation;
}

test('buildVideoGapRecap summarizes heard audio and frame motion during a think gap', () => {
  const nowMs = Date.parse('2026-12-25T14:00:30.000Z');
  const lastEndedAt = '2026-12-25T14:00:05.000Z';
  const obs = makeObs('com.example.piliplus');

  const fakeHearing = {
    windowSummary: (startMs: number, endMs: number, pkg?: string) => {
      assert.equal(pkg, 'com.example.piliplus');
      assert.equal(startMs, Date.parse(lastEndedAt));
      assert.equal(endMs, nowMs);
      return {
        transcript: '沧海号全海深着陆器下潜至马里亚纳海沟一万零九百米。',
      };
    },
  } as any;

  const recap = buildVideoGapRecap({
    observation: obs,
    hasPendingMedia: false,
    recentSessions: [
      { package: 'com.example.piliplus', status: 'observed', endedAt: lastEndedAt },
    ],
    hearing: fakeHearing,
    screenChangesSinceLastDecision: 11,
    nowMs,
  });

  assert.ok(recap);
  assert.equal(recap.package, 'com.example.piliplus');
  assert.equal(recap.gapSeconds, 25);
  assert.equal(recap.sinceAt, lastEndedAt);
  assert.equal(recap.framesChanged, 11);
  assert.match(recap.heardDuringGap ?? '', /沧海号全海深着陆器/);

  // Suppressed when pendingMedia is already attached or gap < 10s
  assert.equal(
    buildVideoGapRecap({
      observation: obs,
      hasPendingMedia: true,
      recentSessions: [
        { package: 'com.example.piliplus', status: 'observed', endedAt: lastEndedAt },
      ],
      hearing: fakeHearing,
      screenChangesSinceLastDecision: 11,
      nowMs,
    }),
    null,
  );
  assert.equal(
    buildVideoGapRecap({
      observation: obs,
      hasPendingMedia: false,
      recentSessions: [
        { package: 'com.example.piliplus', status: 'observed', endedAt: '2026-12-25T14:00:25.000Z' },
      ],
      hearing: fakeHearing,
      screenChangesSinceLastDecision: 11,
      nowMs,
    }),
    null,
  );
});

test('performAction watch forwards previous same-package endedAt as sinceAt for gapless catch-up', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'phone-life-gapless-'));
  const store = new Store(dir);
  try {
    store.saveConfig({
      ...store.config(),
      serial: 'dev-1',
      dedicatedDeviceConfirmed: true,
      dataConsent: true,
      allowMediaObservation: true,
      allowInternalAudio: false,
      allowContinuousHearing: false,
      freeRoam: true,
    });
    const media = new MediaJournal(store);
    const prevEndedAt = new Date(Date.now() - 18_000).toISOString();
    const prevStartedAt = new Date(Date.now() - 30_000).toISOString();
    store.set('mediaSessions', [
      {
        id: 'prev-session',
        title: 'com.example.piliplus 的视频片段',
        package: 'com.example.piliplus',
        startedAt: prevStartedAt,
        endedAt: prevEndedAt,
        sampleCount: 4,
        observedSeconds: 12,
        samples: [],
        audio: 'not-captured',
        evidence: 'decoded-video-keyframes',
        status: 'observed',
      },
    ]);

    let receivedOptions: any = null;
    let pendingMedia: any = null;
    const obs = makeObs('com.example.piliplus');
    const nowIso = new Date().toISOString();

    const device: DevicePort = {
      captureVideo: async (_dur, _sens, _sig, _allowed, opts) => {
        receivedOptions = opts;
        return {
          source: 'screen-timeline-catchup',
          package: 'com.example.piliplus',
          startedAt: prevEndedAt,
          endedAt: nowIso,
          timeBasis: 'host-hardware-timeline; gapless catch-up slice',
          decodedFrames: 6,
          duplicateFrames: 0,
          droppedFrames: 0,
          encodedBytes: 120000,
          maxDecodeGapMs: 3000,
          catchupMs: 18000,
          samples: [{ at: prevEndedAt, text: '', index: 0, offsetMs: 0 }],
          frames: [{ at: `${prevEndedAt} – ${nowIso}`, screenshot: 'AA==', sampleCount: 1 }],
        };
      },
      execute: async () => ({}),
      observe: async () => obs,
      status: async () => obs,
      abort: () => {},
    };

    const result: any = await performRuntimeAction(
      {
        store,
        device,
        model: {
          generate: async () => ({ text: '{}', inputTokens: 0, outputTokens: 0, usageKnown: true }),
          resolve: () => ({}),
          catalog: () => ({}),
          visionReady: () => true,
        },
        safety: new Safety(store),
        media,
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
        getPendingMedia: () => pendingMedia,
        setPendingMedia: (v) => {
          pendingMedia = v;
        },
        setPendingAttachment: () => {},
        setPendingTextTargets: () => {},
        sanitize: (o) => o,
        screenObservation: async () => obs,
      },
      { kind: 'watch', duration: 10000 },
      new AbortController().signal,
    );

    assert.deepEqual(receivedOptions, { sinceAt: prevEndedAt });
    assert.equal(result.observed, true);
    assert.equal(result.captureSource, 'screen-timeline-catchup');
    assert.equal(result.catchupMs, 18000);
    assert.ok(pendingMedia);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('performRuntimeAction tap_and_type does not send both nodeId and focus to semanticInput', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'phone-life-taptype-'));
  const store = new Store(dir);
  try {
    store.saveConfig({
      ...store.config(),
      serial: 'dev-1',
      dedicatedDeviceConfirmed: true,
      dataConsent: true,
      freeRoam: true,
    });
    const media = new MediaJournal(store);
    const obs = makeObs('com.vivo.browser');
    const calls: any[] = [];
    const device: DevicePort = {
      semanticInput: async (req) => {
        calls.push(req);
        return { dispatched: true, acknowledged: true, verified: true, sent: false };
      },
      execute: async () => ({ performed: true, acknowledged: true }),
      observe: async () => obs,
      status: async () => obs,
      abort: () => {},
    };
    await performRuntimeAction(
      {
        store,
        device,
        model: {
          generate: async () => ({ text: '{}', inputTokens: 0, outputTokens: 0, usageKnown: true }),
          resolve: () => ({}),
          catalog: () => ({}),
        },
        safety: new Safety(store),
        media,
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
      { kind: 'tap_and_type', text: '全海深', nodeId: 'ui-32', x: 489, y: 673, submit: false },
      new AbortController().signal,
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].nodeId, undefined);
    assert.deepEqual(calls[0].focus, { x: 489, y: 673 });
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MediaJournal records human-like watched video memory, merges multi-part watches, and surfaces matchedOnScreen in video apps', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'phone-life-watched-'));
  const store = new Store(dir);
  try {
    const media = new MediaJournal(store);
    const t0 = Date.now() - 35_000;
    const obs = makeObs('com.example.piliplus');

    // 1. Sample with real screen titleHint stores actual title instead of "<pkg> 的视频片段".
    const clip1 = {
      source: 'adb-hw-timeline' as const,
      package: 'com.example.piliplus',
      startedAt: new Date(t0).toISOString(),
      endedAt: new Date(t0 + 15_000).toISOString(),
      timeBasis: 'host-hardware-timeline',
      decodedFrames: 10,
      duplicateFrames: 0,
      droppedFrames: 0,
      encodedBytes: 500,
      maxDecodeGapMs: 500,
      samples: [{ at: new Date(t0).toISOString(), text: '', index: 0, offsetMs: 0 }],
      frames: [{ at: '0s–15s', screenshot: 'AAA', sampleCount: 3 }],
    };
    const res1 = await media.sample(
      15_000,
      async () => obs,
      new AbortController().signal,
      async () => {},
      async () => clip1,
      'watch',
      '伊珍火山硫磺矿探险vlog',
    );
    assert.equal(res1.session.title, '伊珍火山硫磺矿探险vlog');

    // 2. reflect(..., { freeRoam: true }) writes plain human memory with zero robotic disclaimers.
    media.reflect(
      res1.session.id,
      '伊珍火山口在冒烟，湖水酸碱度只有0.5',
      '',
      { from: 0, to: 1 },
      { freeRoam: true },
    );
    const memories1 = store.memories('', 10);
    assert.equal(memories1.length, 1);
    assert.match(memories1[0].content, /看过《伊珍火山硫磺矿探险vlog》：伊珍火山口在冒烟/);
    assert.doesNotMatch(memories1[0].content, /非完整观看|丢弃|分镜页|解码接收时间/);

    // 3. Second watch of the same video merges into one WatchedVideoEntry and updates the same memory row.
    const t1 = t0 + 20_000;
    const clip2 = {
      ...clip1,
      startedAt: new Date(t1).toISOString(),
      endedAt: new Date(t1 + 12_000).toISOString(),
    };
    const res2 = await media.sample(
      12_000,
      async () => obs,
      new AbortController().signal,
      async () => {},
      async () => clip2,
      'watch',
      '伊珍火山硫磺矿探险vlog',
    );
    media.recordWatchedGist(res2.session.id, '还拍了硫磺矿工凌晨背矿下山', '伊珍火山硫磺矿探险vlog');

    const watched = media.watchedEntries();
    assert.equal(watched.length, 1);
    assert.equal(watched[0].watchCount, 2);
    assert.equal(watched[0].watchedSeconds, 27);
    assert.match(watched[0].gist, /酸碱度只有0\.5/);
    assert.match(watched[0].gist, /硫磺矿工凌晨背矿下山/);
    assert.equal(store.memories('', 10).length, 1);
    assert.match(store.memories('', 10)[0].content, /硫磺矿工凌晨背矿下山/);

    // 4. watchedContext returns recent list in video apps, flags matchedOnScreen when seen again, and is null outside video apps.
    const feedMatch = media.watchedContext('com.example.piliplus', ['伊珍火山硫磺矿探险vlog', '点赞 3.2万']);
    assert.ok(feedMatch);
    assert.equal(feedMatch!.matchedOnScreen?.length, 1);
    assert.equal(feedMatch!.matchedOnScreen![0].title, '伊珍火山硫磺矿探险vlog');
    assert.equal(feedMatch!.recent.length, 1);

    assert.equal(media.watchedContext('com.tencent.mm', ['晚上吃啥']), null);

    // 5. Non-video apps do not pollute watchedVideosV1, and legacy non-video / chrome-title entries are sanitized on read.
    const browserClip = {
      ...clip1,
      package: 'com.quark.browser',
      startedAt: new Date(t1 + 30_000).toISOString(),
      endedAt: new Date(t1 + 40_000).toISOString(),
    };
    const resBrowser = await media.sample(
      10_000,
      async () => makeObs('com.quark.browser'),
      new AbortController().signal,
      async () => {},
      async () => browserClip,
      'preroll',
      '夸克-新生代智能搜索',
    );
    media.recordWatchedGist(resBrowser.session.id, '翻完了《游戏风云》停播公告', '夸克-新生代智能搜索');
    assert.equal(media.watchedEntries().length, 1);

    const existing = store.get<any[]>('watchedVideosV1') ?? [];
    store.set('watchedVideosV1', [
      ...existing,
      {
        id: 'wvid:legacy-browser',
        package: 'com.quark.browser',
        appName: '夸克',
        title: '夸克-新生代智能搜索',
        hasScreenTitle: true,
        gist: '看了搜索结果页',
        watchedSeconds: 12,
        watchCount: 1,
        firstWatchedAt: new Date(t0).toISOString(),
        lastWatchedAt: new Date(t0).toISOString(),
      },
      {
        id: 'wvid:legacy-chrome',
        package: 'com.ss.android.ugc.aweme',
        appName: '抖音',
        title: '评论117，按钮',
        hasScreenTitle: true,
        gist: '蓝蝴蝶结小猫在镜头前卖萌',
        watchedSeconds: 15,
        watchCount: 1,
        firstWatchedAt: new Date(t0).toISOString(),
        lastWatchedAt: new Date(t0).toISOString(),
      },
      {
        id: 'wvid:legacy-card',
        package: 'com.example.piliplus',
        appName: 'PiliPlus',
        title: '36:54:00 Python高级编程 播放 3162 弹幕 0 UP：工控圈',
        hasScreenTitle: true,
        gist: '推荐页滑过一条长教程',
        watchedSeconds: 5,
        watchCount: 1,
        firstWatchedAt: new Date(t0).toISOString(),
        lastWatchedAt: new Date(t0).toISOString(),
      },
    ]);
    const sanitized = media.watchedEntries();
    assert.equal(sanitized.some((e) => e.package === 'com.quark.browser'), false);
    const douyin = sanitized.find((e) => e.id === 'wvid:legacy-chrome');
    assert.ok(douyin);
    assert.equal(douyin!.hasScreenTitle, false);
    assert.equal(douyin!.title, '蓝蝴蝶结小猫在镜头前卖萌');
    const card = sanitized.find((e) => e.id === 'wvid:legacy-card');
    assert.ok(card);
    assert.equal(card!.hasScreenTitle, true);
    assert.equal(card!.title, 'Python高级编程');
    assert.equal(media.watchedContext('com.ss.android.ugc.aweme', ['评论117，按钮'])?.matchedOnScreen, undefined);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
