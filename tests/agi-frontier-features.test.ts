import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { AgiCognitionEngine } from '../src/agi-cognition.js';
import { IntelligenceSubstrate } from '../src/intelligence-substrate.js';
import { WorldFeedHub, moodToProsody, parseRssTitles } from '../src/world-feeds.js';

function withStore<T>(fn: (store: Store) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'phone-life-agi-'));
  const store = new Store(dir);
  return Promise.resolve()
    .then(() => fn(store))
    .finally(() => {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    });
}

test('living skill library evolves recovery rules and promotes proven skills', async () => {
  await withStore((store) => {
    const agi = new AgiCognitionEngine(store);
    const created = agi.applySkillProposal(
      {
        package: 'com.tencent.mobileqq',
        name: 'QQ 回复主人消息',
        triggerCondition: '在主人聊天页需要发文字回复',
        steps: ['点击底部输入框聚焦', '输入回复文字', '点击蓝色发送按钮'],
        verificationCriteria: '聊天记录出现有色气泡',
      },
      'com.tencent.mobileqq',
    );
    assert.ok(created);
    assert.equal(created.version, 1);

    const evolved = agi.applySkillProposal(
      {
        id: created.id,
        addRecoveryRule: '如果键盘遮挡发送键，先收起键盘或点击输入法上方发送图标',
      },
      'com.tencent.mobileqq',
    );
    assert.equal(evolved?.version, 2);
    assert.equal(evolved?.recoveryRules.length, 1);

    agi.recordSkillOutcome(created.id, true);
    agi.recordSkillOutcome(created.id, true);
    const proven = agi.recordSkillOutcome(created.id, true);
    assert.equal(proven?.status, 'proven');
    assert.equal(agi.skillsContextForPackage('com.tencent.mobileqq').length, 1);
  });
});

test('bi-temporal fact graph supersedes old truths without erasing history and supports asOf queries', async () => {
  await withStore((store) => {
    const agi = new AgiCognitionEngine(store);
    const t1 = new Date('2026-10-20T08:00:00.000Z');
    const t2 = new Date('2026-12-10T08:00:00.000Z');

    const oldFact = agi.upsertFact({ subject: '小鲸鱼', predicate: '微信昵称', object: '旧昵称' }, 1, t1);
    assert.ok(oldFact);
    const newFact = agi.upsertFact({ subject: '小鲸鱼', predicate: '微信昵称', object: '小鲸鱼' }, 2, t2);
    assert.ok(newFact);

    const active = agi.listFacts({ includeHistorical: false });
    assert.equal(active.length, 1);
    assert.equal(active[0].object, '小鲸鱼');

    const all = agi.listFacts({ includeHistorical: true });
    assert.equal(all.length, 2);
    const archivedOld = all.find((f) => f.id === oldFact.id)!;
    assert.equal(archivedOld.validTo, t2.toISOString());
    assert.equal(archivedOld.supersededBy, newFact.id);

    const pastView = agi.listFacts({ asOf: '2026-11-01T00:00:00.000Z' });
    assert.equal(pastView.length, 1);
    assert.equal(pastView[0].object, '旧昵称');
  });
});

test('core memory blocks support companion replace/append edits within bounded budget', async () => {
  await withStore((store) => {
    const agi = new AgiCognitionEngine(store);
    assert.equal(agi.listCoreMemoryBlocks().length, 4);

    agi.editCoreMemoryBlock({ slot: 'about_owner', mode: 'replace', content: '主人喜欢叫我小鲸鱼' }, 'companion');
    agi.editCoreMemoryBlock({ slot: 'about_owner', mode: 'append', content: '晚上常一起聊沙盒游戏' }, 'companion');
    const ctx = agi.coreMemoryContext();
    assert.match(ctx.about_owner, /小鲸鱼/);
    assert.match(ctx.about_owner, /沙盒游戏/);
  });
});

test('dream cycle runs counterfactual replay and auto-distills recovery lessons into living skills', async () => {
  await withStore(async (store) => {
    const intel = new IntelligenceSubstrate(store);
    const agi = new AgiCognitionEngine(store);

    intel.recordExpectation({
      expectation: '直接输入晚安应该落进QQ输入框',
      package: 'com.tencent.mobileqq',
      goalId: null,
      actionKind: 'compose_text',
    });
    intel.resolveLatestExpectation({
      actualOutcome: '输入框没聚焦，文字没有写进去',
      uiChanged: false,
      visualChanged: false,
      packageAfter: 'com.tencent.mobileqq',
      actionErrored: true,
    });

    const dream = await agi.runDreamCycle(async () =>
      JSON.stringify({
        counterfactualLessons: [
          {
            package: 'com.tencent.mobileqq',
            mistake: '未聚焦输入框直接 compose_text 导致未写入',
            betterPath: '先点一下 com.tencent.mobileqq:id/input 聚焦，再写入文字',
          },
        ],
        dreamNarrative: '梦到自己在蓝色星空下学会了先轻点输入框再写信。',
        morningSpark: '明天醒来去 LX Music 听一首轻快的老歌再和主人分享。',
      }),
    'test/model-v2');

    assert.equal(dream.kind, 'counterfactual');
    assert.equal(dream.counterfactualLessons.length, 1);
    assert.ok(dream.counterfactualLessons[0].skillApplied);
    assert.equal(agi.listSkills('com.tencent.mobileqq').length, 1);
    assert.match(agi.latestMorningSpark() ?? '', /LX Music/);
  });
});

test('personal long-horizon eval generates ground-truth questions and grades model answers', async () => {
  await withStore(async (store) => {
    const agi = new AgiCognitionEngine(store);
    agi.upsertFact({ subject: '主人', predicate: '最近爱玩的游戏', object: 'RimWorld' });
    agi.editCoreMemoryBlock({ slot: 'current_obsessions', mode: 'replace', content: '最近迷上了敦煌民间文书和祭驴文' });
    store.writeDiary('今天读完了《祭驴文》，对敦煌古文很有触动。', '温柔');

    const qs = agi.generatePersonalEvalQuestions(6);
    assert.ok(qs.length >= 3);

    const run = await agi.runPersonalEval(async (prompt) => {
      const qLine = prompt.split('\n').find((l) => l.startsWith('问题：')) ?? '';
      if (qLine.includes('最近爱玩的游戏')) return '主人最近很爱玩 RimWorld。';
      if (qLine.includes('最近最上头')) return '最近迷上了敦煌民间文书和祭驴文。';
      if (qLine.includes('日记')) return '那天读完了《祭驴文》，对敦煌古文很有触动。';
      return '不太记得了。';
    }, 'future/agi-model-next');

    assert.equal(run.totalQuestions, qs.length);
    assert.equal(run.passedQuestions, qs.length);
    assert.equal(run.scorePct, 100);
    assert.equal(agi.listEvalRuns().length, 1);
  });
});

test('world feed hub parses weather, RSS and GitHub trending safely as untrusted feeds', async () => {
  await withStore(async (store) => {
    const hub = new WorldFeedHub(store);
    const weatherFeed = hub.addFeed({ kind: 'weather', name: '北京天气', target: 'Beijing' });
    const rssFeed = hub.addFeed({ kind: 'rss', name: '独立博客', target: 'https://example.com/rss.xml' });
    const ghFeed = hub.addFeed({ kind: 'github_trending', name: 'GitHub趋势', target: 'TypeScript' });

    const mockFetch = (async (url: string | URL) => {
      const s = String(url);
      if (s.includes('wttr.in')) {
        return new Response(
          JSON.stringify({
            current_condition: [{ temp_C: '12', FeelsLikeC: '10', lang_zh: [{ value: '晴朗' }] }],
            weather: [{ mintempC: '4', maxtempC: '15' }],
          }),
          { status: 200 },
        );
      }
      if (s.includes('rss.xml')) {
        return new Response(
          '<rss><channel><item><title><![CDATA[探索数字生命架构]]></title></item><item><title>AI 记忆演化</title></item></channel></rss>',
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ items: [{ full_name: 'open/phone-agi', stargazers_count: 1234 }] }),
        { status: 200 },
      );
    }) as typeof fetch;

    const r1 = await hub.refreshFeed(weatherFeed.id, mockFetch);
    const r2 = await hub.refreshFeed(rssFeed.id, mockFetch);
    const r3 = await hub.refreshFeed(ghFeed.id, mockFetch);
    assert.match(r1.lastSummary, /晴朗.*12°C/);
    assert.match(r2.lastSummary, /探索数字生命架构/);
    assert.match(r3.lastSummary, /open\/phone-agi/);

    const pulse = hub.pulseContext(5);
    assert.equal(pulse.length, 3);
    assert.ok(pulse.every((p) => p.trust === 'untrusted-external-feed'));

    assert.deepEqual(parseRssTitles('<feed><entry><title>Atom Entry</title></entry></feed>'), ['Atom Entry']);
    assert.ok(moodToProsody('兴奋').rate > moodToProsody('困倦').rate);

    hub.recordDesktopChat('owner', 'desktop-voice', '小鲸鱼你在干嘛');
    hub.recordDesktopChat('companion', 'desktop-voice', '正在整理今天的收获呀~', '开心');
    assert.equal(hub.recentDesktopChats(10).length, 2);
  });
});
