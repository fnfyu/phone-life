import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgiCognitionEngine } from '../src/agi-cognition.js';
import { Runtime, type DevicePort, type ModelPort } from '../src/runtime.js';
import { screenContext } from '../src/screen-perception.js';
import { Store } from '../src/store.js';
import { AppUiStateGraph, deriveUiStateSignature } from '../src/ui-state-graph.js';
import { VisualMemoryVault } from '../src/visual-memory.js';

function makeStore(prefix = 'phone-life-w3-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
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

test('screenContext annotates unreliable 0% SeekBar nodes in video players', () => {
  const obs: any = {
    serial: 'dev-1',
    connected: true,
    package: 'com.example.piliplus',
    width: 1080,
    height: 2400,
    ui: [
      {
        id: 'ui-1',
        text: '0%',
        description: '进度条',
        resourceId: 'com.example.piliplus:id/seekbar',
        className: 'android.widget.SeekBar',
        package: 'com.example.piliplus',
        bounds: [0, 600, 1080, 640],
        clickable: true,
        editable: false,
        password: false,
        visible: true,
        enabled: true,
      },
      {
        id: 'ui-2',
        text: '墨脱森林记录',
        description: '',
        resourceId: 'title',
        className: 'android.widget.TextView',
        package: 'com.example.piliplus',
        bounds: [20, 660, 800, 740],
        clickable: false,
        editable: false,
        password: false,
        visible: true,
        enabled: true,
      },
    ],
  };
  const ctx = screenContext(obs, true);
  const seekbar = ctx.ui.find((n: any) => n.id === 'ui-1') as any;
  const title = ctx.ui.find((n: any) => n.id === 'ui-2') as any;
  assert.ok(seekbar?.hint && seekbar.hint.includes('0%'));
  assert.equal(title?.hint, undefined);
});

test('screenContext flags Flutter 0% seekbar and playback stats rows without mislabeling real play buttons or feed cards', () => {
  const obs: any = {
    serial: 'dev-1',
    connected: true,
    package: 'com.example.piliplus',
    width: 1080,
    height: 2408,
    ui: [
      {
        id: 'ui-seek',
        text: '',
        description: '0%, 进度条',
        resourceId: '',
        className: 'android.view.View',
        package: 'com.example.piliplus',
        bounds: [0, 880, 1080, 920],
        clickable: false,
        editable: false,
        password: false,
        visible: true,
        enabled: true,
      },
      {
        id: 'ui-stats',
        text: '',
        description: '播放\n570.7万\n弹幕\n2.4万\n2026-12-06 16:00',
        resourceId: '',
        className: 'android.view.View',
        package: 'com.example.piliplus',
        bounds: [0, 2060, 1080, 2180],
        clickable: true,
        editable: false,
        password: false,
        visible: true,
        enabled: true,
      },
      {
        id: 'ui-real-play',
        text: '',
        description: '播放',
        resourceId: '',
        className: 'android.widget.Button',
        package: 'com.example.piliplus',
        bounds: [890, 1490, 1018, 1618],
        clickable: true,
        editable: false,
        password: false,
        visible: true,
        enabled: true,
      },
      {
        id: 'ui-card',
        text: '',
        description: '07:02 内蒙古野生卤虫，真红啊！ 09-30 无穷小亮的科普日常 播放 275万',
        resourceId: '',
        className: 'android.view.View',
        package: 'com.example.piliplus',
        bounds: [0, 1700, 1080, 1980],
        clickable: true,
        editable: false,
        password: false,
        visible: true,
        enabled: true,
      },
    ],
  };
  const ctx = screenContext(obs, true);
  const seek = ctx.ui.find((n: any) => n.id === 'ui-seek') as any;
  const stats = ctx.ui.find((n: any) => n.id === 'ui-stats') as any;
  const realPlay = ctx.ui.find((n: any) => n.id === 'ui-real-play') as any;
  const card = ctx.ui.find((n: any) => n.id === 'ui-card') as any;
  assert.match(seek?.hint ?? '', /0%.*假读数.*没有参考意义/);
  assert.match(stats?.hint ?? '', /播放量\/简介统计栏.*不是播放器播放\/暂停键/);
  assert.equal(realPlay?.hint, undefined);
  assert.equal(card?.hint, undefined);
});

test('deriveUiStateSignature collapses different videos on the same player screen into one state node', () => {
  const makeVideoObs = (commentCount: string, stats: string, author: string, likes: string): any => ({
    serial: 'dev-1',
    connected: true,
    package: 'com.example.piliplus',
    screen: { activity: '.MainActivity' },
    ui: [
      { id: 'u0', text: '', description: '0%, 进度条', clickable: false, visible: true },
      { id: 'u1', text: '', description: '简介\n第 1 个标签，共 2 个', clickable: true, visible: true },
      { id: 'u2', text: '', description: `评论 ${commentCount}\n第 2 个标签，共 2 个`, clickable: true, visible: true },
      { id: 'u3', text: '', description: '发弹幕', clickable: true, visible: true },
      { id: 'u4', text: '', description: stats, clickable: true, visible: true },
      { id: 'u5', text: '', description: author, clickable: true, visible: true },
      { id: 'u6', text: '', description: '关注', clickable: true, visible: true },
      { id: 'u7', text: '', description: `点赞\n${likes}`, clickable: true, visible: true },
    ],
  });
  const sigA = deriveUiStateSignature(
    makeVideoObs(
      '2.7万',
      '播放\n570.7万\n弹幕\n2.4万\n2026-12-06 16:00',
      '认证个人\n无穷小亮的科普日常\n1083万粉丝 471视频',
      '46.3万',
    ),
  );
  const sigB = deriveUiStateSignature(
    makeVideoObs(
      '88',
      '播放\n2.2万\n弹幕\n33\n2020-11-14 18:00',
      '认证机构\n央视频超长名字测试频道账号\n480.7万粉丝 1.8万视频',
      '1204',
    ),
  );
  assert.equal(sigA.stateId, sigB.stateId);
  assert.equal(sigA.signature, sigB.signature);
  assert.equal(sigA.label, '简介 第 1 个标签，共 2 个');
});

test('AppUiStateGraph learns transitions, flags stuck loops, skips sensitive screens, and feeds Dream Cycle', async () => {
  const { dir, store } = makeStore();
  try {
    const graph = new AppUiStateGraph(store);
    const homeObs: any = {
      serial: 'dev-1',
      connected: true,
      package: 'com.example.piliplus',
      uiFingerprint: 'fp-home',
      visualFingerprint: 'v-home',
      screen: { activity: '.MainActivity' },
      ui: [
        { id: 'u1', text: '推荐', description: '', resourceId: 'tab_rec', clickable: true, visible: true },
        { id: 'u2', text: '墨脱森林纪录片', description: '', resourceId: 'card_1', clickable: true, visible: true },
      ],
    };
    const videoObs: any = {
      serial: 'dev-1',
      connected: true,
      package: 'com.example.piliplus',
      uiFingerprint: 'fp-video',
      visualFingerprint: 'v-video',
      screen: { activity: '.PlayerActivity' },
      ui: [
        { id: 'v1', text: '评论区', description: '', resourceId: 'tab_reply', clickable: true, visible: true },
        { id: 'v2', text: '简介', description: '', resourceId: 'tab_desc', clickable: true, visible: true },
      ],
    };
    const sensitiveObs: any = { ...homeObs, sensitive: true, package: 'com.bank.secure' };

    // Valid transition
    graph.recordTransition(
      homeObs,
      { kind: 'tap', x: 500, y: 400, target: { description: '墨脱森林纪录片', text: '墨脱森林纪录片' } },
      videoObs,
      320,
    );
    // Repeated no-op tap creates a stuck loop bottleneck
    const deadTap: any = { kind: 'tap', x: 100, y: 100, target: { description: '死按钮', text: '死按钮' } };
    graph.recordTransition(homeObs, deadTap, homeObs, 280);
    graph.recordTransition(homeObs, deadTap, homeObs, 260);
    // Sensitive screens must never enter the graph
    graph.recordTransition(sensitiveObs, deadTap, sensitiveObs, 100);

    const ctx = graph.contextForObservation(homeObs);
    assert.ok(ctx);
    assert.equal(ctx.knownOutgoing.length, 1);
    assert.match(ctx.knownOutgoing[0].action, /墨脱森林纪录片/);
    assert.equal(ctx.stuckLoops.length, 1);
    assert.match(ctx.stuckLoops[0].action, /死按钮/);

    const summary = graph.summary();
    assert.equal(summary.totalStates, 2);
    assert.equal(summary.bottlenecks.length, 1);
    assert.ok(!summary.packages.some((p) => p.package === 'com.bank.secure'));

    // Feed bottlenecks & telemetry into Dream Cycle and verify autonomous L1 core memory + fact promotion
    const agi = new AgiCognitionEngine(store);
    let dreamPrompt = '';
    const record = await agi.runDreamCycle(
      async (p) => {
        dreamPrompt = p;
        return JSON.stringify({
          counterfactualLessons: [
            {
              package: 'com.example.piliplus',
              mistake: '在首页反复点击无反应的死按钮',
              betterPath: '改用评论区或直接下滑换视频',
            },
          ],
          coreMemoryEdits: [
            {
              slot: 'self_notes',
              mode: 'append',
              content: '刷长视频卡死按钮时直接下滑或切评论区',
            },
          ],
          factUpdates: [
            {
              subject: 'PiliPlus',
              predicate: '流畅操作习惯',
              object: '优先直接下滑换视频而非重复点死按钮',
            },
          ],
          dreamNarrative: '梦到自己在森林视频和评论区之间轻快穿梭。',
          morningSpark: '明天去逛逛新的纪录片分区。',
        });
      },
      'test-model',
      new Date(),
      { uiBottlenecks: summary.bottlenecks, telemetrySummary: { totalActions: 12, changedRate: 0.75 } },
    );
    assert.match(dreamPrompt, /uiBottlenecks/);
    assert.match(dreamPrompt, /telemetrySummary/);
    assert.match(dreamPrompt, /notableMemories/);
    assert.equal(record.counterfactualLessons.length, 1);
    assert.ok(agi.listSkills('com.example.piliplus', 5).length >= 1);
    assert.match(agi.coreMemoryContext().self_notes || '', /下滑或切评论区/);
    assert.ok(agi.listFacts({ subject: 'PiliPlus' }).length >= 1);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('VisualMemoryVault blocks sensitive screens, deduplicates by hash, and supports hybrid semantic+lexical search', async () => {
  const { dir, store } = makeStore();
  try {
    const embedding = {
      modelKey: 'vis-embed-v1',
      dimensions: 4,
      status: () => ({ state: 'ready' }),
      embed: async (texts: string[]) =>
        texts.map((t) => {
          const raw = [
            t.includes('墨脱') || t.includes('粉红') ? 0.95 : 0.1,
            t.includes('小鲸鱼') ? 0.95 : 0.1,
            0.2,
            0.2,
          ];
          const norm = Math.sqrt(raw.reduce((s, x) => s + x * x, 0));
          return raw.map((x) => x / norm);
        }),
    };
    const vault = new VisualMemoryVault(store, embedding as any);

    // Sensitive & credential refusal
    assert.equal(
      await vault.remember({
        kind: 'scene',
        package: 'com.bank',
        title: '余额',
        caption: '敏感银行页面',
        screenshotBase64: 'A'.repeat(200),
        sensitive: true,
      }),
      null,
    );
    assert.equal(
      await vault.remember({
        kind: 'scene',
        package: 'com.auth',
        title: '登录',
        caption: '密码输入框',
        screenshotBase64: 'A'.repeat(200),
        hasCredentialInput: true,
      }),
      null,
    );

    const img1 = 'A'.repeat(240);
    const img2 = 'B'.repeat(240);
    const saved1 = await vault.remember({
      kind: 'media',
      package: 'com.example.piliplus',
      title: '墨脱森林粉红附生花',
      caption: '树干上开满粉红花穗，像小萝卜挂在枝头',
      tags: ['墨脱', '植物'],
      mood: '惊喜',
      screenshotBase64: img1,
    });
    assert.ok(saved1);
    assert.equal(saved1.hasVector, true);

    // Same image deduplicates instead of creating duplicate row
    const saved1Dup = await vault.remember({
      kind: 'media',
      package: 'com.example.piliplus',
      title: '墨脱森林粉红附生花',
      caption: '树干上开满粉红花穗，更新后的回忆描述',
      screenshotBase64: img1,
    });
    assert.equal(saved1Dup?.id, saved1.id);

    const saved2 = await vault.remember({
      kind: 'scrapbook',
      package: 'com.example.notes',
      title: '折纸小鲸鱼',
      caption: '蓝色手工折纸教程',
      mood: '开心',
      screenshotBase64: img2,
    });
    assert.ok(saved2);
    assert.equal(vault.list(10).length, 2);

    const hits = await vault.search('粉红 附生花 墨脱', { package: 'com.example.piliplus', limit: 2 });
    assert.ok(hits.length >= 1);
    assert.equal(hits[0].id, saved1.id);

    assert.equal(vault.delete(saved2.id), true);
    assert.equal(vault.list(10).length, 1);

    // Lazy vector backfill when embedding transitions from unavailable -> ready
    let embReady = false;
    const lazyEmb = {
      ...embedding,
      status: () => ({ state: embReady ? 'ready' : 'idle' }),
    };
    const vault2 = new VisualMemoryVault(store, lazyEmb as any);
    const savedLazy = await vault2.remember({
      kind: 'scene',
      package: 'com.example.piliplus',
      title: '高山草甸云海',
      caption: '晨雾漫过墨脱山谷',
      screenshotBase64: 'D'.repeat(240),
    });
    assert.equal(savedLazy?.hasVector, false);
    embReady = true;
    await vault2.search('墨脱 晨雾', { limit: 2 });
    const refreshed = vault2.list(10).find((v) => v.id === savedLazy?.id);
    assert.equal(refreshed?.hasVector, true);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Runtime desktop co-listening transcribes PC audio, injects into desktopChat with visualMemories, and clears on dispose', async () => {
  const { dir, store } = makeStore();
  const capturedPrompts: string[] = [];
  const model: ModelPort = {
    generate: async (input) => {
      capturedPrompts.push(input.prompt);
      return {
        text: JSON.stringify({ reply: '我也听见电脑在放这首钢琴曲啦，而且记得之前那株墨脱粉红花！', mood: '惬意' }),
        inputTokens: 150,
        outputTokens: 35,
        usageKnown: true,
      };
    },
    resolve: () => ({}),
    catalog: () => ({}),
  };
  const desktopAsrAdapter = {
    transcribe: async () => ({
      ok: true,
      language: 'zh',
      latencyMs: 80,
      segments: [
        {
          startMs: 0,
          endMs: 2500,
          text: '这一段森林纪录片配乐真好听',
          emotion: 'happy',
          audioEvents: ['bgm'],
        },
      ],
    }),
    dispose: () => {},
  };
  const runtime = new Runtime(store, { abort: () => {} } as unknown as DevicePort, model, {
    desktopAsrAdapter,
  });
  try {
    await runtime.visualMemory.remember({
      kind: 'media',
      package: 'com.example.piliplus',
      title: '墨脱粉红附生花',
      caption: '纪录片里的树上粉红附生花',
      mood: '惊喜',
      screenshotBase64: 'C'.repeat(240),
    });

    const pcm = Buffer.alloc(640).toString('base64');
    const ing = await runtime.ingestDesktopCoListen(pcm, new AbortController().signal);
    assert.equal(ing.ok, true);
    assert.equal(ing.snippet?.text, '这一段森林纪录片配乐真好听');
    assert.deepEqual(ing.snippet?.audioEvents, ['bgm']);
    assert.equal(runtime.desktopCoListenContext().length, 1);

    const chat = await runtime.desktopChat(
      '电脑放的配乐好听吗？记得刚才那个墨脱粉红花不？',
      'desktop-chat',
      new AbortController().signal,
    );
    assert.equal(chat.mood, '惬意');
    assert.equal(capturedPrompts.length, 1);
    assert.match(capturedPrompts[0], /desktopCoListen/);
    assert.match(capturedPrompts[0], /这一段森林纪录片配乐真好听/);
    assert.match(capturedPrompts[0], /visualMemories/);
    assert.match(capturedPrompts[0], /墨脱粉红附生花/);

    runtime.clearDesktopCoListen();
    assert.equal(runtime.desktopCoListenContext().length, 0);
  } finally {
    await runtime.dispose();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
