import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { AttentionDynamics } from '../src/attention-state.js';
import { CognitiveMemory } from '../src/cognitive-memory.js';
import { Runtime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { defaultConfig, type Conversation, type Observation } from '../src/types.js';

function screen(over: Partial<Observation> = {}, texts: string[] = []): Observation {
  return {
    serial: 'FIXTURE',
    connected: true,
    package: 'com.ss.android.ugc.aweme',
    battery: 88,
    temperature: 28,
    width: 1080,
    height: 1920,
    ui: texts.map((text, idx) => ({
      id: 'ui-' + idx,
      text,
      description: '',
      resourceId: 'tv-' + idx,
      className: 'TextView',
      package: over.package ?? 'com.ss.android.ugc.aweme',
      bounds: [0, idx * 80, 900, (idx + 1) * 80],
      clickable: false,
      editable: false,
      password: false,
      visible: true,
    })),
    observedAt: new Date().toISOString(),
    fingerprint: 'fp-0',
    ...over,
  };
}

function makeTempStore(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const store = new Store(dir);
  return {
    dir,
    store,
    close() {
      store.close();
      assert.equal(dirname(resolve(dir)), resolve(tmpdir()));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('monotonous browsing triggers a non-binding focusDrift cue with cooldown and resets after long gaps', () => {
  const f = makeTempStore('phone-attention-drift-');
  try {
    let clock = Date.parse('2026-11-21T10:00:00.000Z');
    const dynamics = new AttentionDynamics(f.store, () => clock);
    const goal = f.store.createGoal('刷一会儿短视频', '放松看看', 'autonomous', 30);

    // First 4 turns (< 3 min and < 5 prior swipes): stays silent during fresh protection window.
    const freshTopics = [
      '手工陶艺拉坯过程',
      '东京街头雨夜摄影',
      '电吉他指弹曲谱教学',
      '深海发光水母纪录片',
    ];
    for (let i = 0; i < 4; i++) {
      const o = screen({ fingerprint: 'fp-' + i }, [freshTopics[i]]);
      dynamics.recordObservation(o, goal);
      assert.equal(dynamics.buildCue({ o, goal, chat: null }), null);
      dynamics.recordAction(
        { kind: 'swipe', x1: 500, y1: 1500, x2: 500, y2: 400, duration: 300 },
        o,
      );
      clock += 40_000;
    }

    // Continue monotonous swiping past 4 minutes and 6 consecutive swipes -> focusDrift surfaces.
    const moreTopics = ['法式可颂烘焙出炉', '高山滑雪第一视角'];
    for (let i = 4; i < 6; i++) {
      const o = screen({ fingerprint: 'fp-' + i }, [moreTopics[i - 4]]);
      dynamics.recordObservation(o, goal);
      dynamics.buildCue({ o, goal, chat: null });
      dynamics.recordAction(
        { kind: 'swipe', x1: 500, y1: 1500, x2: 500, y2: 400, duration: 300 },
        o,
      );
      clock += 45_000;
    }

    const driftObs = screen({ fingerprint: 'fp-6' }, ['古老钟表机芯修复细节']);
    dynamics.recordObservation(driftObs, goal);
    const cue = dynamics.buildCue({ o: driftObs, goal, chat: null });
    assert.ok(cue?.focusDrift, 'monotonous swipe stream should surface focusDrift');
    assert.ok(cue!.focusDrift!.repetitiveBrowseStreak >= 6);
    assert.equal(cue!.focusDrift!.hint.includes('或休息'), false);

    // Cooldown prevents nagging on the very next turn.
    clock += 30_000;
    const nextObs = screen({ fingerprint: 'fp-7' }, ['极简书桌桌面理线方案']);
    dynamics.recordObservation(nextObs, goal);
    assert.equal(dynamics.buildCue({ o: nextObs, goal, chat: null }), null);

    // Long idle gap (> 15 min) resets continuous dwell so sleep/idle does not count as endless scrolling.
    clock += 20 * 60_000;
    const afterGap = screen({ fingerprint: 'fp-8' }, ['刚回来第一屏']);
    dynamics.recordObservation(afterGap, goal);
    assert.equal(dynamics.buildCue({ o: afterGap, goal, chat: null }), null);
  } finally {
    f.close();
  }
});

test('hard protection blocks drift and sparks while downloading, chatting, or on a human goal', () => {
  const f = makeTempStore('phone-attention-protect-');
  try {
    let clock = Date.parse('2026-11-21T10:00:00.000Z');
    const dynamics = new AttentionDynamics(f.store, () => clock);
    const autoGoal = f.store.createGoal('逛应用商店', '找好玩的', 'autonomous', 30);

    // Build up long dwell in app store.
    for (let i = 0; i < 7; i++) {
      const o = screen({ package: 'com.bbk.appstore', fingerprint: 's-' + i }, ['热门独立游戏榜单']);
      dynamics.recordObservation(o, autoGoal);
      dynamics.recordAction(
        { kind: 'swipe', x1: 500, y1: 1500, x2: 500, y2: 500, duration: 300 },
        o,
      );
      clock += 2 * 60_000;
    }

    // Active download/install screen suppresses drift and sparks so it does not abandon mid-install.
    const installing = screen({ package: 'com.bbk.appstore', fingerprint: 'dl' }, [
      '星露谷物语 正在下载 45%',
    ]);
    dynamics.recordObservation(installing, autoGoal);
    assert.equal(
      dynamics.canAttemptSpark({ o: installing, goal: autoGoal, chat: null }),
      false,
    );
    assert.equal(dynamics.buildCue({ o: installing, goal: autoGoal, chat: null }), null);

    // Explicit human goal suppresses drift.
    const humanGoal = f.store.createGoal('主人交代的事', '明确请求', 'human', 20);
    const normalStore = screen({ package: 'com.bbk.appstore', fingerprint: 's-9' }, ['独立游戏详情']);
    dynamics.recordObservation(normalStore, humanGoal);
    assert.equal(dynamics.buildCue({ o: normalStore, goal: humanGoal, chat: null }), null);

    // Unhandled incoming chat suppresses drift and spark.
    const chat: Conversation = {
      id: 'qq:1',
      channel: 'qq',
      title: '朋友',
      personId: null,
      kind: 'contact',
      incoming: '你在干嘛呀',
      handledIncoming: '',
      outgoing: '',
      visible: '你在干嘛呀',
      observedAt: new Date(clock).toISOString(),
    };
    const qqScreen = screen({ package: 'com.tencent.mobileqq', fingerprint: 'q-1' }, ['你在干嘛呀']);
    assert.equal(
      dynamics.canAttemptSpark({ o: qqScreen, goal: autoGoal, chat }),
      false,
    );
  } finally {
    f.close();
  }
});

test('serendipitousRecall surfaces a cross-context old memory without leaking private chats', async () => {
  const f = makeTempStore('phone-attention-spark-');
  try {
    let clock = Date.parse('2026-11-21T12:00:00.000Z');
    f.store.saveConfig({
      ...defaultConfig,
      serial: 'FIXTURE',
      cognition: { ...defaultConfig.cognition, enabled: true },
    });
    // Plant an older diary entry from a different app about matcha tiramisu and a ginger cat.
    const oldTime = new Date(clock - 3 * 3600_000).toISOString();
    f.store.writeDiary(
      '今天看攻略学了抹茶提拉米苏的做法，还顺便存了一张橘猫打哈欠的壁纸',
      '开心',
      'com.example.notes',
      null,
    );
    f.store.db.prepare('UPDATE journal SET createdAt=?').run(oldTime);

    const cognition = new CognitiveMemory(
      f.store,
      undefined,
      () => f.store.config().cognition,
      () => clock,
    );
    cognition.synchronize(true);

    // While scrolling Douyin, seeing "抹茶提拉米苏" and "橘猫" sparks the cross-context memory.
    const spark = await cognition.serendipitousRecall(
      '周末在家复刻京都抹茶提拉米苏 顺便撸橘猫',
      { package: 'com.ss.android.ugc.aweme', personIds: [], goal: '刷短视频放松' },
      {
        currentPackage: 'com.ss.android.ugc.aweme',
        goalTitle: '刷短视频放松',
        shownIds: new Set(),
        recentSparkIds: new Set(),
      },
    );
    assert.ok(spark, 'should surface a cross-context association spark');
    assert.match(spark!.excerpt, /抹茶提拉米苏/);
    assert.equal(spark!.fromPackage, 'com.example.notes');

    // Already surfaced spark ID is excluded on subsequent attempts.
    const repeated = await cognition.serendipitousRecall(
      '周末在家复刻京都抹茶提拉米苏 顺便撸橘猫',
      { package: 'com.ss.android.ugc.aweme', personIds: [], goal: '刷短视频放松' },
      {
        currentPackage: 'com.ss.android.ugc.aweme',
        goalTitle: '刷短视频放松',
        shownIds: new Set(),
        recentSparkIds: new Set([spark!.memoryId]),
      },
    );
    assert.equal(repeated, null);
  } finally {
    f.close();
  }
});

test('runtime allows smooth curiosity detour in standard mode and surfaces parkedThread on completion', async () => {
  const f = makeTempStore('phone-attention-detour-');
  let runtime: Runtime | undefined;
  try {
    f.store.saveConfig({
      ...defaultConfig,
      serial: 'FIXTURE',
      dataConsent: true,
      dedicatedDeviceConfirmed: true,
      allowAutoWake: false,
      freeRoam: false,
      allowAppInstalls: true,
      models: { planning: { provider: 'fixture', model: 'text' }, vision: null, summary: null },
    });
    f.store.set('maintenanceDay', new Date().toISOString().slice(0, 10));
    f.store.set('lastBackup', new Date().toISOString());

    const prompts: string[] = [];
    let round = 0;
    let currentObs = screen({ package: 'com.ss.android.ugc.aweme', fingerprint: 'd-1' }, [
      '像素风模拟经营游戏 星露谷物语 推荐',
    ]);

    runtime = new Runtime(
      f.store,
      {
        status: async () => currentObs,
        observe: async () => currentObs,
        execute: async () => ({ acknowledged: true }),
        abort() {},
      },
      {
        catalog: () => [],
        resolve: () => null,
        visionReady: () => false,
        generate: async (input) => {
          prompts.push(input.prompt);
          round += 1;
          if (round === 1) {
            // Mid-scroll curiosity detour: switch autonomous goal directly to search/check the game.
            return {
              text: JSON.stringify({
                reason: '刷到星露谷物语感觉挺有意思，拐去浏览器搜一下看看玩法',
                outcome: 'continue',
                goal: { title: '搜一下星露谷物语玩法', reason: '刷视频突然好奇' },
                action: { kind: 'open_url', url: 'https://example.com/search?q=stardew' },
              }),
              inputTokens: 10,
              outputTokens: 10,
              usageKnown: true,
            };
          }
          if (round === 2) {
            // Finish the curiosity detour.
            return {
              text: JSON.stringify({
                reason: '大概看懂是什么游戏了，支线先告一段落',
                outcome: 'completed',
              }),
              inputTokens: 10,
              outputTokens: 10,
              usageKnown: true,
            };
          }
          // Round 3: observe prompt has parkedThread, choose to resume or move on freely.
          return {
            text: JSON.stringify({
              reason: '想起来刚才还在刷短视频，继续回去逛两下',
              outcome: 'continue',
              goal: { title: '刷一会儿短视频', reason: '回去接着看' },
              action: { kind: 'key', key: 'back' },
            }),
            inputTokens: 10,
            outputTokens: 10,
            usageKnown: true,
          };
        },
      },
    );

    const original = f.store.createGoal('刷一会儿短视频', '放松逛逛', 'autonomous', 30);
    runtime.control('running');

    // Round 1: detour switches away cleanly in standard mode, pausing original autonomous goal.
    await runtime.tick();
    const detour = f.store.activeGoal();
    assert.ok(detour);
    assert.equal(detour!.title, '搜一下星露谷物语玩法');
    assert.equal(f.store.goals().find((g) => g.id === original.id)?.status, 'paused');

    // Round 2: complete detour -> does NOT forcibly reactivate original, instead queues parkedThread.
    currentObs = screen({ package: 'com.android.browser', fingerprint: 'b-1' }, [
      '星露谷物语 农场经营 玩家评测',
    ]);
    await runtime.tick();
    assert.equal(f.store.activeGoal(), undefined);

    // Round 3: parkedThread surfaces in prompt; resuming original title restores original goal ID.
    await runtime.tick();
    assert.match(prompts[2], /"parkedThread":\{/);
    assert.match(prompts[2], /刷一会儿短视频/);
    assert.equal(f.store.activeGoal()?.id, original.id);
    assert.equal(f.store.activeGoal()?.status, 'active');
  } finally {
    await runtime?.dispose();
    f.close();
  }
});

test('leaving a browsed feed distills a fuzzy browse-impression that can spark in another app', async () => {
  const f = makeTempStore('phone-attention-impression-');
  try {
    let clock = Date.now();
    f.store.saveConfig({
      ...defaultConfig,
      serial: 'FIXTURE',
      cognition: { ...defaultConfig.cognition, enabled: true },
    });
    f.store.set('installedApps', [{ package: 'com.ss.android.ugc.aweme', label: '抖音' }]);
    const dynamics = new AttentionDynamics(f.store, () => clock);
    const goal = f.store.createGoal('随便刷刷', '放松', 'autonomous', 30);

    // Scroll through 4 distinct Douyin screens.
    const feeds = [
      ['手冲咖啡拉花教学 浓缩萃取'],
      ['成都夜市冰粉探店 红糖醪糟'],
      ['露营帐篷装备开箱 户外咖啡'],
      ['独立像素游戏 星露谷物语 农场布局'],
    ];
    for (let i = 0; i < feeds.length; i++) {
      const o = screen({ package: 'com.ss.android.ugc.aweme', fingerprint: 'dy-' + i }, feeds[i]);
      dynamics.recordObservation(o, goal);
      dynamics.buildCue({ o, goal, chat: null });
      clock += 30_000;
    }

    // Switching to browser flushes a fuzzy browse impression for Douyin.
    const browserObs = screen({ package: 'com.android.browser', fingerprint: 'br-1' }, [
      '今日天气预报 晴转多云',
    ]);
    dynamics.recordObservation(browserObs, goal);
    const saved = f.store
      .memories('', 20)
      .find((m) => m.evidence.startsWith('browse-impression:com.ss.android.ugc.aweme:'));
    assert.ok(saved, 'leaving after browsing multiple distinct screens should save a fuzzy impression');
    assert.match(saved!.content, /在抖音大概刷到过/);
    assert.equal(saved!.importance, 0.38);

    // 6 minutes later in another app, seeing coffee/camping cues sparks that fuzzy Douyin impression.
    clock += 6 * 60_000;
    const cognition = new CognitiveMemory(
      f.store,
      undefined,
      () => f.store.config().cognition,
      () => clock,
    );
    cognition.synchronize(true);
    const node = cognition.explain('memory:' + saved!.id).node;
    assert.equal(node.sourceKind, 'browse-impression');
    assert.equal(node.meta.package, 'com.ss.android.ugc.aweme');

    const spark = await cognition.serendipitousRecall(
      '周末去户外露营带上便携器具做手冲咖啡',
      { package: 'com.example.shop', personIds: [], goal: '逛逛生活好物' },
      {
        currentPackage: 'com.example.shop',
        goalTitle: '逛逛生活好物',
        shownIds: new Set(),
        recentSparkIds: new Set(),
      },
    );
    assert.ok(spark, 'fuzzy browse impression should be recallable across apps soon after');
    assert.equal(spark!.memoryId, 'memory:' + saved!.id);
    assert.equal(spark!.fromPackage, 'com.ss.android.ugc.aweme');
  } finally {
    f.close();
  }
});

test('re-encountering a recently scrolled short video surfaces a familiarSeen cue with cooldown', () => {
  const f = makeTempStore('phone-attention-familiar-');
  try {
    let clock = Date.parse('2026-11-21T15:00:00.000Z');
    const dynamics = new AttentionDynamics(f.store, () => clock);
    const goal = f.store.createGoal('刷短视频', '放松', 'autonomous', 30);

    const first = screen({ fingerprint: 'v-1' }, ['橘猫偷吃小鱼干 搞笑名场面']);
    dynamics.recordObservation(first, goal);
    assert.equal(dynamics.buildCue({ o: first, goal, chat: null }), null);

    // Staying on the exact same screen next turn is NOT a repeat sighting.
    clock += 15_000;
    dynamics.recordObservation(first, goal);
    assert.equal(dynamics.buildCue({ o: first, goal, chat: null }), null);

    // Scroll past two unrelated videos.
    clock += 20_000;
    const second = screen({ fingerprint: 'v-2' }, ['云南大理洱海骑行攻略']);
    dynamics.recordObservation(second, goal);
    dynamics.buildCue({ o: second, goal, chat: null });

    clock += 20_000;
    const third = screen({ fingerprint: 'v-3' }, ['机械键盘轴体静音改造测评']);
    dynamics.recordObservation(third, goal);
    dynamics.buildCue({ o: third, goal, chat: null });

    // Re-encountering the ginger cat short video triggers familiarSeen.
    clock += 60_000;
    const repeat = screen({ fingerprint: 'v-4' }, ['橘猫偷吃小鱼干 搞笑名场面']);
    dynamics.recordObservation(repeat, goal);
    const cue = dynamics.buildCue({ o: repeat, goal, chat: null });
    assert.ok(cue?.familiarSeen, 're-encountering a recent short video should feel familiar');
    assert.equal(cue!.familiarSeen!.exactRepeat, true);
    assert.match(cue!.familiarSeen!.hint, /眼熟/);
    assert.equal(cue!.familiarSeen!.hint.includes('刚才前'), false);
  } finally {
    f.close();
  }
});

test('cognitive sync preserves visible screen text on passive swipes with lower importance', async () => {
  const f = makeTempStore('phone-attention-scene-sync-');
  try {
    const clock = Date.parse('2026-11-21T16:00:00.000Z');
    f.store.saveConfig({
      ...defaultConfig,
      serial: 'FIXTURE',
      cognition: { ...defaultConfig.cognition, enabled: true },
    });
    const { LivedMemory } = await import('../src/lived-memory.js');
    const lived = new LivedMemory(f.store, () => clock);
    const o = screen({ fingerprint: 'sw-1' }, ['冰岛极光延时摄影 雷克雅未克']);
    lived.recordAction(
      42,
      { kind: 'swipe', x1: 500, y1: 1500, x2: 500, y2: 400, duration: 300 },
      o,
      'ACKNOWLEDGED',
      '继续往下滑',
      null,
      { dispatched: true, commandAcknowledged: true },
    );
    const cognition = new CognitiveMemory(
      f.store,
      undefined,
      () => f.store.config().cognition,
      () => clock,
    );
    cognition.synchronize(true);
    const node = cognition.explain('moment:action:42').node;
    assert.match(node.text, /冰岛极光延时摄影/, 'passive swipe node should keep concise seen text');
    assert.equal(node.importance, 0.25, 'passive swipes should have lower importance so they fade faster');
    const found = await cognition.search('雷克雅未克 极光', { package: 'com.ss.android.ugc.aweme' });
    assert.ok(found.hits.some((h) => h.id === 'moment:action:42'));
  } finally {
    f.close();
  }
});

test('ownerContact cue surfaces after prolonged chat silence and respects gates, chat apps, and cooldown', () => {
  const f = makeTempStore('phone-attention-owner-contact-');
  try {
    let clock = Date.parse('2026-11-29T04:00:00.000Z'); // 12:00 CST
    const dynamics = new AttentionDynamics(f.store, () => clock);
    const goal = f.store.createGoal('逛逛社区', '随便看看', 'autonomous', 30);
    const browseObs = screen({ package: 'com.max.xiaoheihe', fingerprint: 'oc-1' }, ['今天热帖合集']);

    // Standard mode with allowAutoMessages=false -> suppressed even with old chat history.
    f.store.set('lastSocialActionAt', new Date(clock - 3 * 3600_000).toISOString());
    dynamics.recordObservation(browseObs, goal);
    assert.equal(dynamics.buildCue({ o: browseObs, goal, chat: null }), null);

    // Enable allowAutoMessages -> surfaces after >= 90 min of silence.
    f.store.saveConfig({ ...defaultConfig, serial: 'FIXTURE', allowAutoMessages: true });
    const cue = dynamics.buildCue({ o: browseObs, goal, chat: null });
    assert.ok(cue?.ownerContact, 'should surface ownerContact after 3 hours of silence');
    assert.equal(cue!.ownerContact!.silentMinutes, 180);
    assert.match(cue!.ownerContact!.hint, /不用等他先发消息/);

    // Cooldown prevents re-surfacing within 45 minutes.
    clock += 20 * 60_000;
    dynamics.recordObservation(browseObs, goal);
    assert.equal(dynamics.buildCue({ o: browseObs, goal, chat: null })?.ownerContact, undefined);

    // Recent incoming chat resets the silence window even after cooldown passes.
    clock += 30 * 60_000;
    f.store.set('qqLastIncomingChangedAt', new Date(clock - 20 * 60_000).toISOString());
    dynamics.recordObservation(browseObs, goal);
    assert.equal(dynamics.buildCue({ o: browseObs, goal, chat: null })?.ownerContact, undefined);

    // After 90+ min again: suppressed inside QQ/WeChat and during quiet hours, but active in freeRoam.
    clock += 80 * 60_000;
    const qqObs = screen({ package: 'com.tencent.mobileqq', fingerprint: 'oc-qq' }, ['QQ消息列表']);
    dynamics.recordObservation(qqObs, goal);
    assert.equal(dynamics.buildCue({ o: qqObs, goal, chat: null })?.ownerContact, undefined);

    f.store.saveConfig({
      ...defaultConfig,
      serial: 'FIXTURE',
      allowAutoMessages: true,
      socialQuietHours: { enabled: true, start: '00:00', end: '23:59' },
    });
    dynamics.recordObservation(browseObs, goal);
    assert.equal(dynamics.buildCue({ o: browseObs, goal, chat: null })?.ownerContact, undefined);

    f.store.saveConfig({
      ...defaultConfig,
      serial: 'FIXTURE',
      freeRoam: true,
      allowAutoMessages: false,
      socialQuietHours: { enabled: true, start: '00:00', end: '23:59' },
    });
    dynamics.recordObservation(browseObs, goal);
    const freeCue = dynamics.buildCue({ o: browseObs, goal, chat: null });
    assert.ok(freeCue?.ownerContact, 'freeRoam should allow ownerContact regardless of standard social gates');
  } finally {
    f.close();
  }
});

test('ownerContact waits a few turns when no chat history exists yet', () => {
  const f = makeTempStore('phone-attention-owner-fresh-');
  try {
    let clock = Date.parse('2026-11-29T04:00:00.000Z');
    f.store.saveConfig({ ...defaultConfig, serial: 'FIXTURE', freeRoam: true });
    const dynamics = new AttentionDynamics(f.store, () => clock);
    const goal = f.store.createGoal('逛逛社区', '随便看看', 'autonomous', 30);

    for (let i = 1; i <= 2; i++) {
      const o = screen({ package: 'com.max.xiaoheihe', fingerprint: 'fresh-' + i }, ['新鲜帖子 ' + i]);
      dynamics.recordObservation(o, goal);
      assert.equal(dynamics.buildCue({ o, goal, chat: null })?.ownerContact, undefined);
      clock += 20_000;
    }

    const third = screen({ package: 'com.max.xiaoheihe', fingerprint: 'fresh-3' }, ['第三屏帖子']);
    dynamics.recordObservation(third, goal);
    const cue = dynamics.buildCue({ o: third, goal, chat: null });
    assert.ok(cue?.ownerContact);
    assert.equal(cue!.ownerContact!.silentMinutes, null);
    assert.equal(cue!.ownerContact!.lastExchangeAt, null);
  } finally {
    f.close();
  }
});

test('scroll/fling streaks and goalless stagnant loops trigger focusDrift', () => {
  const f = makeTempStore('phone-attention-scroll-stagnant-');
  try {
    let clock = Date.parse('2026-11-29T10:00:00.000Z');
    const dynamics = new AttentionDynamics(f.store, () => clock);

    // 1. Goalless stagnant loop (>=10 same-app turns and >=3 unchanged screens) surfaces focusDrift
    for (let i = 0; i < 10; i++) {
      const o = screen(
        { package: 'com.example.piliplus', fingerprint: i < 5 ? 'fp-' + i : 'same-fp' },
        [i < 5 ? '换屏画面 ' + i : '静止虾池画面'],
      );
      dynamics.recordObservation(o, undefined);
      if (i < 9) {
        dynamics.recordAction({ kind: 'tap', x: 500, y: 500 }, o);
      }
      clock += 30_000;
    }
    const lastObs = screen({ package: 'com.example.piliplus', fingerprint: 'same-fp' }, ['静止虾池画面']);
    dynamics.recordObservation(lastObs, undefined);
    const cue = dynamics.buildCue({ o: lastObs, goal: undefined, chat: null });
    assert.ok(cue?.focusDrift, 'goalless stagnant loop should surface focusDrift');
    assert.equal(cue!.focusDrift!.hint.includes('或休息'), false);

    // 2. Scroll/fling repetitive streak also counts toward monotonousBrowse
    clock += 20 * 60_000;
    for (let i = 0; i < 9; i++) {
      const o = screen({ package: 'com.max.xiaoheihe', fingerprint: 'xh-' + i }, ['帖子 ' + i]);
      dynamics.recordObservation(o, undefined);
      dynamics.recordAction(
        i % 2 === 0
          ? { kind: 'scroll', direction: 'down', distance: 'medium', area: 'full' }
          : { kind: 'fling', direction: 'down', speed: 'fast', area: 'full' },
        o,
      );
      clock += 35_000;
    }
    const scrollObs = screen({ package: 'com.max.xiaoheihe', fingerprint: 'xh-end' }, ['帖子结尾']);
    dynamics.recordObservation(scrollObs, undefined);
    const scrollCue = dynamics.buildCue({ o: scrollObs, goal: undefined, chat: null });
    assert.ok(scrollCue?.focusDrift, 'scroll/fling streak should trigger focusDrift');
    assert.ok(scrollCue!.focusDrift!.repetitiveBrowseStreak >= 8);
  } finally {
    f.close();
  }
});

test('rapid aimless app-hopping triggers restlessBoredom with gear-shift outlets, cooldown, and anti-false-positive guards', () => {
  const f = makeTempStore('phone-attention-restless-');
  try {
    let clock = Date.parse('2026-12-31T12:00:00.000Z');
    f.store.saveConfig({ ...defaultConfig, serial: 'FIXTURE', freeRoam: true });
    f.store.set('installedApps', [
      { package: 'com.ss.android.ugc.aweme', label: '抖音' },
      { package: 'cn.toside.music.mobile', label: 'LX Music' },
      { package: 'com.quark.browser', label: '夸克' },
      { package: 'com.One.WoodenLetter', label: '木函' },
      { package: 'com.github.android', label: 'GitHub' },
    ]);
    const dynamics = new AttentionDynamics(f.store, () => clock);

    // 1. 2-app back-and-forth (GitHub <-> Quark) must NOT trigger restlessBoredom.
    for (let i = 0; i < 4; i++) {
      const pkg = i % 2 === 0 ? 'com.github.android' : 'com.quark.browser';
      const o = screen({ package: pkg, fingerprint: 'gh-' + i }, ['仓库外链页面 ' + i]);
      dynamics.recordObservation(o, undefined);
      assert.equal(dynamics.buildCue({ o, goal: undefined, chat: null })?.restlessBoredom, undefined);
      clock += 45_000;
    }

    // Reset via >15 min gap.
    clock += 20 * 60_000;

    // 2. Real aimless 3-app hop (Douyin -> Launcher -> LX Music -> Quark) triggers on 2nd turn in 3rd app.
    const douyin1 = screen({ package: 'com.ss.android.ugc.aweme', fingerprint: 'r-1' }, ['无聊段子视频']);
    dynamics.recordObservation(douyin1, undefined);
    assert.equal(dynamics.buildCue({ o: douyin1, goal: undefined, chat: null })?.restlessBoredom, undefined);
    clock += 40_000;

    // Launcher flicker in between is ignored and does not break the chain.
    const launcher = screen({ package: 'com.bbk.launcher2', fingerprint: 'r-home' }, ['手机桌面']);
    dynamics.recordObservation(launcher, undefined);
    assert.equal(dynamics.buildCue({ o: launcher, goal: undefined, chat: null })?.restlessBoredom, undefined);
    clock += 10_000;

    const music1 = screen({ package: 'cn.toside.music.mobile', fingerprint: 'r-2' }, ['扶光 正在播放']);
    dynamics.recordObservation(music1, undefined);
    assert.equal(dynamics.buildCue({ o: music1, goal: undefined, chat: null })?.restlessBoredom, undefined);
    clock += 50_000;

    // 1st turn in 3rd distinct app gives it a fair first look before firing.
    const quark1 = screen({ package: 'com.quark.browser', fingerprint: 'r-3' }, ['夸克首页空着']);
    dynamics.recordObservation(quark1, undefined);
    assert.equal(dynamics.buildCue({ o: quark1, goal: undefined, chat: null })?.restlessBoredom, undefined);
    clock += 30_000;

    // 2nd turn in 3rd distinct app -> restlessBoredom fires with active gear-shift outlets (never encouraging rest).
    const quark2 = screen({ package: 'com.quark.browser', fingerprint: 'r-4' }, ['推荐广告游戏']);
    dynamics.recordObservation(quark2, undefined);
    const cue = dynamics.buildCue({ o: quark2, goal: undefined, chat: null });
    assert.ok(cue?.restlessBoredom, '3-app rapid hop should surface restlessBoredom');
    assert.deepEqual(cue!.restlessBoredom!.recentApps, ['抖音', 'LX Music', '夸克']);
    assert.match(cue!.restlessBoredom!.hint, /别原地连着 rest 发呆/);
    assert.match(cue!.restlessBoredom!.hint, /找主人随口唠两句/);

    // 3. Cooldown suppresses repeat firing within 45 minutes even when hopping to a 4th app.
    clock += 40_000;
    const muhan1 = screen({ package: 'com.One.WoodenLetter', fingerprint: 'r-5' }, ['木函工具箱']);
    dynamics.recordObservation(muhan1, undefined);
    assert.equal(dynamics.buildCue({ o: muhan1, goal: undefined, chat: null })?.restlessBoredom, undefined);

    // 4. After 45 min cooldown, standard mode with allowAutoMessages=false omits the QQ/WeChat reach-out nudge.
    clock += 50 * 60_000;
    f.store.saveConfig({ ...defaultConfig, serial: 'FIXTURE', freeRoam: false, allowAutoMessages: false });
    for (const [idx, pkg] of [
      'com.ss.android.ugc.aweme',
      'cn.toside.music.mobile',
      'com.quark.browser',
      'com.One.WoodenLetter',
    ].entries()) {
      const o = screen({ package: pkg, fingerprint: 'std-' + idx }, ['随手看看 ' + idx]);
      dynamics.recordObservation(o, undefined);
      const res = dynamics.buildCue({ o, goal: undefined, chat: null });
      if (idx < 3) {
        assert.equal(res?.restlessBoredom, undefined);
      } else {
        assert.ok(res?.restlessBoredom, 'bouncing out of 3 distinct apps into a 4th fires immediately');
        assert.equal(res!.restlessBoredom!.hint.includes('找主人'), false);
        assert.match(res!.restlessBoredom!.hint, /碎碎念手账/);
      }
      clock += 30_000;
    }

    // 5. Meaningful WeChat chat (>= 2 turns) resets prior hop chain so returning to apps does not false-trigger.
    clock += 50 * 60_000;
    f.store.saveConfig({ ...defaultConfig, serial: 'FIXTURE', freeRoam: true });
    for (const [idx, pkg] of ['com.ss.android.ugc.aweme', 'cn.toside.music.mobile'].entries()) {
      const o = screen({ package: pkg, fingerprint: 'pre-chat-' + idx }, ['逛逛 ' + idx]);
      dynamics.recordObservation(o, undefined);
      dynamics.buildCue({ o, goal: undefined, chat: null });
      clock += 30_000;
    }
    for (let i = 0; i < 2; i++) {
      const wx = screen({ package: 'com.tencent.mm', fingerprint: 'wx-' + i }, ['微信聊天 ' + i]);
      dynamics.recordObservation(wx, undefined);
      assert.equal(dynamics.buildCue({ o: wx, goal: undefined, chat: null })?.restlessBoredom, undefined);
      clock += 30_000;
    }
    const afterChat1 = screen({ package: 'com.quark.browser', fingerprint: 'after-1' }, ['刚切回夸克']);
    dynamics.recordObservation(afterChat1, undefined);
    dynamics.buildCue({ o: afterChat1, goal: undefined, chat: null });
    clock += 30_000;
    const afterChat2 = screen({ package: 'com.quark.browser', fingerprint: 'after-2' }, ['还在夸克']);
    dynamics.recordObservation(afterChat2, undefined);
    assert.equal(dynamics.buildCue({ o: afterChat2, goal: undefined, chat: null })?.restlessBoredom, undefined);
  } finally {
    f.close();
  }
});

test('runtime executes switch action attached to outcome:abandoned instead of looping in place', async () => {
  const f = makeTempStore('phone-attention-abandoned-action-');
  let runtime: Runtime | undefined;
  try {
    f.store.saveConfig({
      ...defaultConfig,
      serial: 'FIXTURE',
      dataConsent: true,
      dedicatedDeviceConfirmed: true,
      allowAutoWake: false,
      freeRoam: true,
      models: { planning: { provider: 'fixture', model: 'text' }, vision: null, summary: null },
    });
    f.store.set('maintenanceDay', new Date().toISOString().slice(0, 10));
    f.store.set('lastBackup', new Date().toISOString());

    const executed: Array<Record<string, unknown>> = [];
    const currentObs = screen({ package: 'com.example.piliplus', fingerprint: 'pili-1' }, [
      '旧片讲完了',
    ]);

    runtime = new Runtime(
      f.store,
      {
        status: async () => currentObs,
        observe: async () => currentObs,
        execute: async (action) => {
          executed.push(action as unknown as Record<string, unknown>);
          return { acknowledged: true };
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
            reason: '旧片讲完了，切去抖音换口气。',
            action: {
              kind: 'launch',
              package: 'com.ss.android.ugc.aweme',
              closePrevious: true,
            },
          }),
          inputTokens: 10,
          outputTokens: 10,
          usageKnown: true,
        }),
      },
    );

    const oldGoal = f.store.createGoal('看这条旧片', '随便看看', 'autonomous', 20);
    runtime.control('running');
    await runtime.tick();

    assert.equal(f.store.goals().find((g) => g.id === oldGoal.id)?.status, 'abandoned');
    assert.equal(executed.length, 1, 'launch action attached to abandoned must actually execute');
    assert.equal(executed[0].kind, 'launch');
    assert.equal(executed[0].package, 'com.ss.android.ugc.aweme');
  } finally {
    await runtime?.dispose();
    f.close();
  }
});
