import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { LivedMemory } from '../src/lived-memory.js';
import { isChatNoiseText, isPlausibleContactTitle } from '../src/conversation.js';
import { SelfEvolution } from '../src/self-evolution.js';
import { CompanionLifeStudio, computeLifeRhythm } from '../src/life-rhythm.js';
import { IntelligenceSubstrate } from '../src/intelligence-substrate.js';
import { computeAppComposition, groupTimelineEpisodes, humanAppName } from '../src/client-format.js';
import type { Observation } from '../src/types.js';

function withStore<T>(fn: (store: Store, dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'phone-life-opt-'));
  const store = new Store(dir);
  try {
    return fn(store, dir);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function makeObs(pkg = 'com.max.xiaoheihe'): Observation {
  return {
    serial: 'TESTDEV',
    connected: true,
    package: pkg,
    battery: 88,
    temperature: 30,
    width: 1080,
    height: 2400,
    ui: [],
    observedAt: new Date().toISOString(),
    fingerprint: 'fp-' + pkg,
  };
}

test('chat noise filter blocks Chinese timestamps and implausible long-sentence contact titles', () => {
  assert.equal(isChatNoiseText('晚上11:35'), true);
  assert.equal(isChatNoiseText('昨天 22:10'), true);
  assert.equal(isChatNoiseText('12月10日 09:00'), true);
  assert.equal(isChatNoiseText('2026年12月10日 晚上11:41'), true);
  assert.equal(isChatNoiseText('晚安~快去睡吧'), false);

  assert.equal(isPlausibleContactTitle('主人'), true);
  assert.equal(isPlausibleContactTitle('alice'), true);
  assert.equal(isPlausibleContactTitle('看下你的微信有我给你发的消息哦'), false);
  assert.equal(isPlausibleContactTitle('晚上11:35'), false);
});

test('lived-memory daySource prioritizes newest pending days first while still closing exhausted old days', () => {
  withStore((store) => {
    let now = Date.parse('2026-12-08T10:00:00.000Z');
    const lived = new LivedMemory(store, () => now);
    lived.recordDecision(1, 'continue', makeObs(), '旧日未完记录');
    now = Date.parse('2026-12-09T10:00:00.000Z');
    lived.recordDecision(2, 'continue', makeObs(), '昨日最新记录');
    now = Date.parse('2026-12-10T10:00:00.000Z');

    const first = lived.daySource();
    assert.ok(first);
    assert.equal(first.day, '2026-12-09', 'should prioritize most recent unconsolidated day');
    lived.consolidate(first, '整理了 12 月 9 日的经历。');

    const second = lived.daySource();
    assert.ok(second);
    assert.equal(second.day, '2026-12-08', 'after newest day is done, should backfill older day');
  });
});

test('self-evolution surfaces monotonyAlert and personaAnchor in freeRoam reflection without rigid quotas', () => {
  withStore((store) => {
    const baseMs = Date.parse('2026-12-10T10:00:00.000Z');
    store.saveConfig({
      ...store.config(),
      companionName: '小鲸鱼',
      personality: '顶级乐子人，喜欢到处瞎逛找新鲜事。',
      roleCard: '二次元小鲸鱼',
      freeRoam: true,
    });
    const lived = new LivedMemory(store, () => baseMs);
    for (let i = 0; i < 20; i++) {
      store.db
        .prepare('INSERT INTO lived_moments(id,at,day,serial,package,value) VALUES(?,?,?,?,?,?)')
        .run(
          `m-d1-${i}`,
          '2026-12-08T10:00:00.000Z',
          '2026-12-08',
          'TESTDEV',
          'com.max.xiaoheihe',
          JSON.stringify({ id: `m-d1-${i}`, kind: 'decision', day: '2026-12-08', at: '2026-12-08T10:00:00.000Z' }),
        );
      store.db
        .prepare('INSERT INTO lived_moments(id,at,day,serial,package,value) VALUES(?,?,?,?,?,?)')
        .run(
          `m-d2-${i}`,
          '2026-12-09T10:00:00.000Z',
          '2026-12-09',
          'TESTDEV',
          'com.max.xiaoheihe',
          JSON.stringify({ id: `m-d2-${i}`, kind: 'decision', day: '2026-12-09', at: '2026-12-09T10:00:00.000Z' }),
        );
    }
    const evo = new SelfEvolution(store, () => baseMs);
    const habits = evo.computeHabits('TESTDEV');
    assert.ok(habits?.monotonyAlert, 'computeHabits reports monotony telemetry');
    assert.equal(habits.monotonyAlert.dominantPackage, 'com.max.xiaoheihe');
    assert.equal(habits.monotonyAlert.sharePct, 100);
    const src = evo.reflectionSource('TESTDEV', true, true);
    assert.ok(src);
    assert.ok(src.habits?.monotonyAlert, 'freeRoam reflection should retain monotonyAlert');
    assert.equal(src.personaAnchor?.name, '小鲸鱼');
    assert.match(src.personaAnchor?.personality ?? '', /乐子人/);
    const prompt = evo.reflectionPrompt(src, true);
    assert.equal(prompt.includes('多样性防坍缩约束'), false);
    assert.match(prompt, /质检员|文献核查员/);
    void lived;
  });
});

test('life rhythm, curiosity seeds, owner notes, scrapbook and daily postcard form a full closed loop', () => {
  withStore((store) => {
    store.set('installedApps', [
      { package: 'com.max.xiaoheihe', label: '小黑盒' },
      { package: 'com.example.piliplus', label: 'PiliPlus' },
      { package: 'cn.toside.music.mobile', label: 'LX Music' },
    ]);
    const studio = new CompanionLifeStudio(store);

    // Owner drops a note and companion replies
    const note = studio.addOwnerNote('今天去听听老歌或者逛逛 B 站吧', 'wish');
    assert.equal(studio.pendingOwnerNotes().length, 1);
    const replied = studio.applyOwnerNoteReply({ id: note.id, reply: '好呀，我一会儿就去 LX Music 逛逛！' });
    assert.equal(replied?.status, 'responded');
    assert.equal(studio.pendingOwnerNotes().length, 0);

    // Curiosity seed lifecycle: sprout -> explore -> harvest
    const seed = studio.applyCuriosityProposal(
      { topic: '敦煌放妻书与民间日常', sparkReason: '刷到很有意思的古文' },
      'com.max.xiaoheihe',
    );
    assert.ok(seed);
    assert.equal(seed.status, 'sprouting');
    const updated = studio.applyCuriosityProposal(
      {
        id: seed.id,
        angle: { kind: 'watch', note: '在 B 站看了相关解读视频' },
      },
      'com.example.piliplus',
    );
    assert.equal(updated?.status, 'exploring');
    assert.equal(updated?.angles.length, 1);
    const harvested = studio.applyCuriosityProposal(
      { id: seed.id, status: 'harvested', harvestNote: '原来古人离婚书也写得这么温柔。' },
      'com.quark.browser',
    );
    assert.equal(harvested?.status, 'harvested');

    // Scrapbook entry
    const scrap = studio.addScrapbookEntry({
      title: '今天心里一软的一句话',
      content: '读到很真诚的文字，记进本地手账。',
      quote: '但今天，我还在',
      mood: '温柔',
      tags: ['金句'],
      package: 'com.max.xiaoheihe',
    });
    assert.equal(studio.listScrapbook().length, 1);
    assert.equal(scrap.quote, '但今天，我还在');

    // Rhythm & Postcard
    store.event('decision', { reason: '在小黑盒逛逛', outcome: 'continue' }, null, 'com.max.xiaoheihe');
    store.event('decision', { reason: '去 PiliPlus 看视频很开心', outcome: 'completed' }, null, 'com.example.piliplus');
    const rhythm = computeLifeRhythm(store, new Date(), 'com.max.xiaoheihe');
    assert.ok(rhythm.freshApps.some((a) => a.package === 'cn.toside.music.mobile'));
    const postcard = studio.buildDailyPostcard();
    assert.equal(postcard.distinctApps, 2);
    assert.equal(postcard.scrapbookCount, 1);
    assert.equal(postcard.curiosityHarvested, 1);
    assert.equal(postcard.ownerNotesResponded, 1);
  });
});

test('intelligence substrate tracks prediction surprise, computes telemetry, and exports JSONL trajectory', () => {
  withStore((store) => {
    const intel = new IntelligenceSubstrate(store);
    store.event('decision', { reason: '点开评论区', evaluation: '看到帖子', outcome: 'continue' }, null, 'com.max.xiaoheihe');

    const ep = intel.recordExpectation({
      expectation: '点击评论图标后应该打开评论列表',
      package: 'com.max.xiaoheihe',
      goalId: null,
      actionKind: 'tap',
    });
    assert.ok(ep);
    const resolved = intel.resolveLatestExpectation({
      actualOutcome: '画面没有变化，评论区没打开',
      uiChanged: false,
      visualChanged: false,
      packageAfter: 'com.max.xiaoheihe',
    });
    assert.ok(resolved);
    assert.ok(resolved.surprise >= 0.65, `expected high surprise, got ${resolved.surprise}`);

    const ep2 = intel.recordExpectation({
      expectation: '往下翻看看推荐列表',
      package: 'com.max.xiaoheihe',
      goalId: null,
      actionKind: 'swipe',
    });
    assert.ok(ep2);
    const discovery = intel.resolveLatestExpectation({
      actualOutcome: '意外发现帖子底部的隐藏彩蛋，原来还能这样玩',
      uiChanged: true,
      visualChanged: true,
      packageAfter: 'com.max.xiaoheihe',
      actionErrored: false,
    });
    assert.ok(discovery);
    assert.ok(discovery.surprise >= 0.55, `positive discovery should register high surprise, got ${discovery.surprise}`);

    const tele = intel.telemetry();
    assert.equal(tele.worldModel.totalPredictions, 2);
    assert.equal(tele.worldModel.resolvedPredictions, 2);
    assert.equal(tele.worldModel.highSurpriseCount, 2);
    assert.equal(tele.dataSubstrate.reconsolidationReady, true);

    const exported = intel.exportTrajectoryDataset(50);
    assert.ok(exported.records >= 1);
    const content = readFileSync(exported.path, 'utf8').trim();
    const firstLine = JSON.parse(content.split('\n')[0]);
    assert.equal(firstLine.schema, 'phone-life.trajectory.v1');
  });
});

test('timeline episode grouper collapses consecutive same-app steps and resolves real app names', () => {
  assert.equal(humanAppName('com.max.xiaoheihe'), '小黑盒');
  assert.equal(humanAppName('com.example.piliplus'), 'PiliPlus');
  assert.equal(humanAppName('cn.toside.music.mobile'), 'LX Music');

  const items = [
    { id: 3, at: '2026-12-10T12:10:00.000Z', kind: 'decision', package: 'com.max.xiaoheihe', data: { reason: '继续翻评论' } },
    { id: 2, at: '2026-12-10T12:05:00.000Z', kind: 'goal-created', package: 'com.max.xiaoheihe', data: { title: '看看RimWorld帖子' } },
    { id: 1, at: '2026-12-10T12:00:00.000Z', kind: 'social-send-accepted', package: 'com.tencent.mobileqq', data: { text: '晚安' } },
  ];
  const episodes = groupTimelineEpisodes(items);
  assert.equal(episodes.length, 2);
  assert.equal(episodes[0].stepCount, 2);
  assert.match(episodes[0].headline, /RimWorld/);
  const comp = computeAppComposition(items);
  assert.equal(comp[0].label, '小黑盒');
  assert.equal(comp[0].pct, 67);
});

test('CompanionLifeStudio deduplicates fuzzy curiosity topics and caps active seeds at 15', () => {
  withStore((store) => {
    const studio = new CompanionLifeStudio(store);
    const baseNow = new Date('2026-12-27T12:00:00.000Z');

    // Pair 1: livestream sub-topics merge instead of multiplying
    const s1 = studio.applyCuriosityProposal(
      { topic: '省份闯关直播里的抽象整活', sparkReason: '给乌龟戴墨镜太荒诞' },
      'com.ss.android.ugc.aweme',
      baseNow,
    )!;
    const s1Merged = studio.applyCuriosityProposal(
      { topic: '省份闯关直播的摇人梗', sparkReason: '弹幕集体喊广东摇人' },
      'com.ss.android.ugc.aweme',
      new Date(baseNow.getTime() + 60_000),
    )!;
    assert.equal(s1Merged.id, s1.id);
    assert.equal(s1Merged.status, 'exploring');
    assert.equal(s1Merged.angles.length, 1);

    // Pair 2: bilingual overlap merges across apps
    const s2 = studio.applyCuriosityProposal(
      { topic: 'AI 伴侣的记忆机制', sparkReason: '好奇别人怎么存长期记忆' },
      'com.twitter.android',
      baseNow,
    )!;
    const s2Merged = studio.applyCuriosityProposal(
      { topic: 'AI companion memory 的记忆机制', sparkReason: '换去微信继续想' },
      'com.tencent.mm',
      new Date(baseNow.getTime() + 120_000),
    )!;
    assert.equal(s2Merged.id, s2.id);

    // Insert 15 more distinct topics -> active count capped at 15, oldest pruned to dormant
    const distinctTopics = [
      '手工折纸蓝色小鲸鱼折法',
      '东京秋叶原中古游戏店攻略',
      '塞尔达旷野之息风弹速通路线',
      '抹茶巴斯克蛋糕配方调整',
      '深夜电台城市民谣歌单整理',
      '独立游戏像素风着色器写法',
      '老式胶片相机测光表校准',
      '机械键盘客制化润轴手感',
      '北欧极简客厅绿植搭配指南',
      '家常红烧牛肉炖软烂诀窍',
      '粤语流行金曲填词韵脚规律',
      '自行车长途骑行补胎工具清单',
      '水彩风景写生天空渐变画法',
      '猫咪行为学尾巴语言图鉴',
      '开源家庭影音服务器搭建笔记',
    ];
    for (let i = 0; i < distinctTopics.length; i++) {
      studio.applyCuriosityProposal(
        { topic: distinctTopics[i], sparkReason: `新发现 ${i}` },
        `com.distinct.app${i}`,
        new Date(baseNow.getTime() + (i + 3) * 60_000),
      );
    }
    const all = studio.listCuriositySeeds(50);
    const active = all.filter((s) => s.status === 'sprouting' || s.status === 'exploring');
    assert.equal(active.length, 15);
    assert.equal(all.find((s) => s.id === s1.id)?.status, 'dormant');
  });
});

test('computeLifeRhythm surfaces high monotonyScore when staying in one app recently despite earlier variety', () => {
  withStore((store) => {
    store.set('installedApps', [
      { package: 'com.ss.android.ugc.aweme', label: '抖音' },
      { package: 'cn.toside.music.mobile', label: 'LX Music' },
    ]);
    const baseNow = new Date('2026-12-27T14:00:00.000Z');
    const insertEvent = store.db.prepare(
      'INSERT INTO events(at,kind,goalId,package,data) VALUES(?,?,?,?,?)',
    );
    const earlierApps = ['com.max.xiaoheihe', 'com.example.piliplus', 'com.github.android', 'com.twitter.android'];
    for (let i = 0; i < 12; i++) {
      insertEvent.run(
        new Date('2026-12-27T10:00:00.000Z').toISOString(),
        'decision',
        null,
        earlierApps[i % earlierApps.length],
        JSON.stringify({ reason: '早些时候随便逛逛', outcome: 'continue' }),
      );
    }
    for (let i = 0; i < 8; i++) {
      const t = new Date(baseNow.getTime() - (20 - i * 2) * 60_000).toISOString();
      insertEvent.run(
        t,
        'decision',
        null,
        'com.ss.android.ugc.aweme',
        JSON.stringify({ reason: '还在蹲直播间', outcome: 'continue' }),
      );
      insertEvent.run(
        t,
        'action-start',
        null,
        'com.ss.android.ugc.aweme',
        JSON.stringify({ kind: 'watch', action: { kind: 'watch', duration: 10000 } }),
      );
    }
    const rhythm = computeLifeRhythm(store, baseNow, 'com.ss.android.ugc.aweme');
    assert.ok(rhythm.monotonyScore >= 70, `expected monotonyScore >= 70, got ${rhythm.monotonyScore}`);
    assert.match(rhythm.vibe, /在同一处连逛很久/);
  });
});

test('computeLifeRhythm stays energetic at late night without false low-battery or sleep hypnosis', () => {
  withStore((store) => {
    const rhythm = computeLifeRhythm(
      store,
      new Date(2026, 11, 27, 23, 30, 0),
      'cn.toside.music.mobile',
    );
    assert.equal(rhythm.phase, 'late-night-calm');
    assert.equal(rhythm.phaseLabel, '夜猫漫游');
    assert.ok(rhythm.energy >= 50, `expected late-night energy >= 50, got ${rhythm.energy}`);
    assert.ok(rhythm.curiosityDrive >= 75, `expected late-night curiosity >= 75, got ${rhythm.curiosityDrive}`);
    assert.equal(rhythm.vibe.includes('电量偏低'), false);
    assert.equal(rhythm.vibe.includes('早点歇息'), false);
  });
});
