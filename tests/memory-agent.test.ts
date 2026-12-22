import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { LivedMemory } from '../src/lived-memory.js';
import { MemoryAgent } from '../src/memory-agent.js';
import { Runtime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { defaultConfig, type Conversation, type Observation } from '../src/types.js';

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

function makeObs(pkg: string, atIso: string, text = '宿舍群'): Observation {
  return {
    serial: 'FIXTURE',
    connected: true,
    package: pkg,
    battery: 92,
    temperature: 27,
    width: 1080,
    height: 1920,
    ui: [
      {
        id: 'ui-0',
        text,
        description: '',
        resourceId: 'tv',
        className: 'TextView',
        package: pkg,
        bounds: [0, 0, 600, 120],
        clickable: false,
        editable: false,
        password: false,
        visible: true,
      },
    ],
    observedAt: atIso,
    screenshot: 'base64-fixture-png',
    fingerprint: 'fp-' + atIso,
  };
}

function makeChat(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: 'qq:group:dorm',
    channel: 'qq',
    title: '宿舍群',
    kind: 'group',
    personId: null,
    observedAt: new Date().toISOString(),
    visible: '',
    incoming: '',
    handledIncoming: '',
    outgoing: '',
    ...overrides,
  };
}

test('three-stage MemoryAgent recalls week-old "叶师傅" from "继续打影之刃0？" and preserves ground-truth timestamp', async () => {
  const f = makeTempStore('phone-mem-agent-yeshifu-');
  try {
    const nov7 = Date.parse('2026-11-07T11:00:00.000Z'); // 19:00 (+8)
    const nov14 = Date.parse('2026-11-14T12:00:00.000Z');
    let clock = nov7;
    const lived = new LivedMemory(f.store, () => clock);
    const agent = new MemoryAgent(f.store, undefined, () => clock);

    // Record a week-old group message mentioning 《影之刃零》 and 叶师傅 at 19:00.
    const oldObs = makeObs('com.tencent.mobileqq', new Date(nov7).toISOString());
    lived.observeChat(oldObs, makeChat({ observedAt: new Date(nov7).toISOString() }), {
      title: '宿舍群',
      kind: 'group',
      messages: [
        { text: '影之刃零的叶师傅还没打过，今天先歇了', direction: 'incoming', background: 'white' },
      ],
    });

    // Advance 7 days to Nov 14 and ask only "继续打影之刃0？" (digit 0 vs Chinese 零).
    clock = nov14;
    const outcome = await agent.reviewWithBudget(
      {
        serial: 'FIXTURE',
        package: 'com.tencent.mobileqq',
        incomingText: '继续打影之刃0？',
        conversation: makeChat({ incoming: '继续打影之刃0？', observedAt: new Date(nov14).toISOString() }),
        recentContext: [{ at: new Date(nov14).toISOString(), speaker: '宿舍群', text: '继续打影之刃0？' }],
      },
      async (prompt) => {
        const match = prompt.match(/"id":"(moment:[^"]+)"/);
        assert.ok(match, 'prefilter must surface the 7-day-old moment candidate');
        // Deliberately simulate a model mis-stating the time in its reason; ground-truth originalAt must prevail.
        return JSON.stringify({
          selected: [
            {
              id: match![1],
              reason: '当天上午提到叶师傅还没打过',
              freshnessNote: '上周还没打过，今天过没过需要确认',
            },
          ],
        });
      },
      { waitMs: 1200, totalBudgetMs: 3000 },
    );

    assert.equal(outcome.status, 'verified');
    assert.equal(outcome.strongCue, true);
    assert.equal(outcome.recalls.length, 1);
    assert.match(outcome.recalls[0].originalText, /叶师傅还没打过/);
    assert.equal(outcome.recalls[0].originalAt, new Date(nov7).toISOString());
    assert.match(outcome.recalls[0].freshnessNote, /上周还没打过/);
  } finally {
    f.close();
  }
});

test('MemoryAgent supports query-rewrite second pass (retryQuery) when initial candidates miss', async () => {
  const f = makeTempStore('phone-mem-agent-retry-');
  try {
    const oldIso = '2026-11-10T10:00:00.000Z';
    const clock = Date.parse('2026-11-12T10:00:00.000Z');
    const agent = new MemoryAgent(f.store, undefined, () => clock);
    f.store.remember('episodic', '之前把 GPU 驱动降级到了 566.36 才不黑屏', 0.8, 0.9, 'owner');
    f.store.remember('episodic', '昨天买了两杯生椰拿铁', 0.5, 0.9, 'owner');
    f.store.db.prepare('UPDATE memories SET createdAt=?, updatedAt=?').run(oldIso, oldIso);

    let calls = 0;
    const outcome = await agent.reviewWithBudget(
      {
        serial: 'FIXTURE',
        package: 'com.tencent.mobileqq',
        incomingText: '刚喝完生椰拿铁打游戏画面又卡死报错了',
        conversation: makeChat(),
      },
      async (prompt) => {
        calls++;
        if (calls === 1) {
          return JSON.stringify({ selected: [], retryQuery: 'GPU 驱动 黑屏' });
        }
        const match = prompt.match(/"id":"(memory:[^"]+)"[^}]+566\.36/);
        assert.ok(match, 'second pass should find the GPU driver memory');
        return JSON.stringify({
          selected: [{ id: match![1], reason: '此前降级 GPU 驱动解决过黑屏' }],
        });
      },
      { waitMs: 2000, totalBudgetMs: 4000, allowRetry: true },
    );

    assert.equal(calls, 2);
    assert.equal(outcome.retried, true);
    assert.equal(outcome.recalls.length, 1);
    assert.match(outcome.recalls[0].originalText, /566\.36/);
  } finally {
    f.close();
  }
});

test('speaker-aware deduplication preserves identical text from two different speakers/directions', async () => {
  const f = makeTempStore('phone-mem-agent-dedup-');
  try {
    let clock = Date.parse('2026-11-10T09:00:00.000Z');
    const lived = new LivedMemory(f.store, () => clock);
    const agent = new MemoryAgent(f.store, undefined, () => clock);
    const o = makeObs('com.tencent.mobileqq', new Date(clock).toISOString());
    lived.observeChat(o, makeChat({ observedAt: new Date(clock).toISOString() }), {
      title: '宿舍群',
      kind: 'group',
      messages: [
        { text: '周六读书会我来负责', direction: 'incoming', background: 'white' },
        { text: '周六读书会我来负责', direction: 'outgoing', background: 'tinted' },
      ],
    });

    clock = Date.parse('2026-11-10T11:00:00.000Z');
    const candidates = await agent.prefilter({
      serial: 'FIXTURE',
      package: 'com.tencent.mobileqq',
      incomingText: '周六读书会谁负责来着',
      conversation: makeChat(),
      recentContext: [{ at: new Date(clock).toISOString(), speaker: '自己', text: '周六读书会我来负责' }],
    });

    // Even when "自己" repeated it in recentContext, the incoming speaker's identical message survives!
    assert.ok(
      candidates.some((c) => c.speaker === '宿舍群' && c.excerpt.includes('周六读书会我来负责')),
      'identical text from another speaker must not be deduplicated away',
    );
  } finally {
    f.close();
  }
});

test('concurrent wait budget defers slow reviews and suppresses follow-up when prior delivery is unconfirmed', async () => {
  const f = makeTempStore('phone-mem-agent-async-');
  try {
    const oldIso = '2026-11-10T09:00:00.000Z';
    let clock = Date.parse('2026-11-11T09:00:00.000Z');
    const agent = new MemoryAgent(f.store, undefined, () => clock);
    f.store.remember('episodic', '主人约定周日晚上八点一起联机怪猎', 0.8, 0.9, 'owner');
    f.store.db.prepare('UPDATE memories SET createdAt=?, updatedAt=?').run(oldIso, oldIso);

    const chat = makeChat();
    const outcome = await agent.reviewWithBudget(
      {
        serial: 'FIXTURE',
        package: 'com.tencent.mobileqq',
        incomingText: '周日联机怪猎吗',
        conversation: chat,
      },
      async (prompt) => {
        await new Promise((r) => setTimeout(r, 120));
        const match = prompt.match(/"id":"(memory:[^"]+)"/);
        return JSON.stringify({
          selected: match ? [{ id: match[1], reason: '此前约过周日八点联机怪猎' }] : [],
        });
      },
      { waitMs: 25, totalBudgetMs: 2000 },
    );

    assert.equal(outcome.status, 'deferred-in-flight');
    assert.equal(outcome.recalls.length, 0);
    await agent.settle();

    // Case 1: prior delivery unconfirmed -> suppress follow-up ("better silent than wrong").
    const suppressed = agent.consumeAsyncCorrection({
      package: 'com.tencent.mobileqq',
      conversation: chat,
      priorDeliveryConfirmed: false,
    });
    assert.equal(suppressed.allowedForFollowUp, false);
    assert.equal(suppressed.recalls.length, 0);

    // Trigger again and confirm delivery -> allowed!
    clock += 60_000;
    await agent.reviewWithBudget(
      {
        serial: 'FIXTURE',
        package: 'com.tencent.mobileqq',
        incomingText: '周日联机怪猎几点',
        conversation: chat,
      },
      async (prompt) => {
        await new Promise((r) => setTimeout(r, 80));
        const match = prompt.match(/"id":"(memory:[^"]+)"/);
        return JSON.stringify({
          selected: match ? [{ id: match[1], reason: '约过周日八点' }] : [],
        });
      },
      { waitMs: 15, totalBudgetMs: 2000 },
    );
    await agent.settle();
    const allowed = agent.consumeAsyncCorrection({
      package: 'com.tencent.mobileqq',
      conversation: chat,
      priorDeliveryConfirmed: true,
    });
    assert.equal(allowed.allowedForFollowUp, true);
    assert.equal(allowed.recalls.length, 1);
    assert.match(allowed.recalls[0].originalText, /周日晚上八点/);
  } finally {
    f.close();
  }
});

test('Runtime executes explicit recall action without touching device and delivers originals on next tick', async () => {
  const f = makeTempStore('phone-mem-agent-runtime-');
  let runtime: Runtime | undefined;
  try {
    const oldAt = new Date(Date.now() - 3 * 86_400_000).toISOString();
    f.store.saveConfig({
      ...defaultConfig,
      serial: 'FIXTURE',
      dataConsent: true,
      dedicatedDeviceConfirmed: true,
      allowAutoWake: false,
      models: { planning: { provider: 'fixture', model: 'text' }, vision: null, summary: null },
    });
    f.store.set('maintenanceDay', new Date().toISOString().slice(0, 10));
    f.store.set('lastBackup', new Date().toISOString());
    // Seed an old memory directly with updatedAt 3 days ago.
    f.store.remember('episodic', '主人说最喜欢吃抹茶味的千层蛋糕', 0.8, 0.9, 'owner');
    f.store.db.prepare('UPDATE memories SET createdAt=?, updatedAt=?').run(oldAt, oldAt);

    let deviceExecuteCalls = 0;
    const prompts: string[] = [];
    let tickNum = 0;
    const current = makeObs('com.tencent.mobileqq', new Date().toISOString(), '买个蛋糕吧');
    runtime = new Runtime(
      f.store,
      {
        status: async () => current,
        observe: async () => current,
        execute: async () => {
          deviceExecuteCalls++;
          return { acknowledged: true };
        },
        abort() {},
      },
      {
        catalog: () => [],
        resolve: () => null,
        visionReady: () => false,
        generate: async (input) => {
          prompts.push(input.prompt);
          if (input.prompt.includes('你是只读记忆查证员')) {
            const match = input.prompt.match(/"id":"(memory:[^"]+)"/);
            return {
              text: JSON.stringify({
                selected: match ? [{ id: match[1], reason: '提到过喜欢的蛋糕口味' }] : [],
              }),
              inputTokens: 10,
              outputTokens: 10,
              usageKnown: true,
            };
          }
          tickNum++;
          if (tickNum === 1) {
            return {
              text: JSON.stringify({
                reason: '我好像记得主人提过喜欢什么蛋糕，翻一下旧账',
                outcome: 'continue',
                action: { kind: 'recall', query: '蛋糕 口味' },
              }),
              inputTokens: 10,
              outputTokens: 10,
              usageKnown: true,
            };
          }
          return {
            text: JSON.stringify({
              reason: '想起来了是抹茶千层，先休息一下',
              outcome: 'rest',
              restSeconds: 30,
            }),
            inputTokens: 10,
            outputTokens: 10,
            usageKnown: true,
          };
        },
      },
    );

    runtime.control('running');
    await runtime.tick();
    assert.equal(deviceExecuteCalls, 0, 'recall action must not send any device command');

    // Second tick receives memoryRecallResult with original text!
    await runtime.tick();
    const secondDecisionPrompt = prompts.at(-1)!;
    assert.match(secondDecisionPrompt, /"memoryRecallResult":\{/);
    assert.match(secondDecisionPrompt, /抹茶味的千层蛋糕/);
  } finally {
    await runtime?.dispose();
    f.close();
  }
});
