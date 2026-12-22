import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CognitiveMemory } from '../src/cognitive-memory.js';
import { cognitionDefaults } from '../src/cognitive-types.js';
import { LivedMemory } from '../src/lived-memory.js';
import { Store } from '../src/store.js';
import type { Observation } from '../src/types.js';

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

const screen = (): Observation => ({
  serial: 'fixture',
  connected: true,
  package: 'com.example.reader',
  battery: 88,
  temperature: 28,
  width: 1080,
  height: 2400,
  observedAt: new Date().toISOString(),
  fingerprint: 'fp',
  ui: [],
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'phone-cognition-invariants-'));
  const store = new Store(dir);
  let now = Date.parse('2026-11-01T09:00:00.000Z');
  const config = { ...structuredClone(cognitionDefaults), enabled: true, reflectionRequests: 20 };
  const memory = new CognitiveMemory(store, undefined, () => config, () => now);
  const lived = new LivedMemory(store, () => now);
  return {
    dir,
    store,
    config,
    memory,
    lived,
    get now() {
      return now;
    },
    advance(ms: number) {
      now += ms;
    },
    source(
      content: string,
      type: 'interest' | 'goal' | 'episodic' | 'semantic' | 'procedural' = 'semantic',
      evidence = 'model inference',
    ) {
      store.remember(type, content, 0.7, 0.8, evidence);
      const id = store.memories(content)[0].id;
      memory.synchronize();
      return 'memory:' + id;
    },
    batch(inline = false) {
      memory.synchronize();
      const b = memory.reflectionSource(true, inline);
      assert.ok(b, 'expected a reflection batch');
      memory.reserveReflection(b);
      return b;
    },
    close() {
      memory.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('constructor safely invalidates legacy empty-sourceHash derived nodes without crashing on uninitialized nodeById', () => {
  const f = fixture();
  try {
    const src = f.source('原始记录内容');
    const b = f.batch();
    f.memory.applyReflection(b, {
      beliefs: [{ text: '基于原始记录的理解', sources: [src] }],
    });
    const derived = (
      f.store.db.prepare("SELECT id FROM cognitive_nodes WHERE sourceType='derived'").get() as {
        id: string;
      }
    ).id;
    f.store.db.prepare("UPDATE cognitive_sources SET sourceHash='' WHERE nodeId=?").run(derived);

    const reopened = new CognitiveMemory(f.store, undefined, () => f.config, () => f.now);
    try {
      const explained = reopened.explain(derived);
      assert.equal(explained.node.status, 'archived');
      assert.equal(explained.node.meta.sourceChanged, true);
    } finally {
      reopened.close();
    }
  } finally {
    f.close();
  }
});

test('erase precomputes exact claim-signature tombstones before ON DELETE CASCADE removes parent links', () => {
  const f = fixture();
  try {
    const src = f.source('初始线索：喜欢夜观星空');
    const b1 = f.batch();
    f.memory.applyReflection(b1, {
      beliefs: [{ text: '上游理解：对天文有持续兴趣', sources: [src] }],
    });
    const parentBelief = (
      f.store.db.prepare("SELECT id FROM cognitive_nodes WHERE sourceType='derived'").get() as {
        id: string;
      }
    ).id;
    const parentNode = f.memory.explain(parentBelief).node;
    f.store.db
      .prepare('INSERT OR REPLACE INTO cognitive_queue VALUES(?,?,?,?)')
      .run(parentBelief, parentNode.hash, 1, new Date(f.now).toISOString());

    const b2 = f.batch();
    f.memory.applyReflection(b2, {
      beliefs: [{ text: '下游理解：可能会关注流星雨预报', sources: [parentBelief] }],
    });
    const childBelief = (
      f.store.db
        .prepare("SELECT id FROM cognitive_nodes WHERE sourceType='derived' AND id<>?")
        .get(parentBelief) as { id: string }
    ).id;

    const expectedChildSignature =
      'claim-signature:' +
      sha256(
        JSON.stringify([
          '下游理解：可能会关注流星雨预报',
          [[parentBelief, sha256(parentNode.text)]],
        ]),
      );
    const emptyRefsSignature =
      'claim-signature:' + sha256(JSON.stringify(['下游理解：可能会关注流星雨预报', []]));

    const res = f.memory.forget(parentBelief);
    assert.ok(res.deletedIds.includes(childBelief));
    const tombstones = (
      f.store.db.prepare('SELECT id FROM cognitive_tombstones').all() as { id: string }[]
    ).map((r) => r.id);
    assert.ok(
      tombstones.includes(expectedChildSignature),
      'child tombstone must preserve full parent source signature despite CASCADE delete',
    );
    assert.equal(
      tombstones.includes(emptyRefsSignature),
      false,
      'must not write corrupted empty-refs tombstone',
    );
  } finally {
    f.close();
  }
});

test('superseded beliefs and archived source memories invalidate downstream beliefs and hide stale suggestions', () => {
  const f = fixture();
  try {
    const src = f.source('朋友以前常喝咖啡');
    const b1 = f.batch();
    f.memory.applyReflection(b1, {
      beliefs: [{ text: '朋友偏好咖啡', subject: '朋友', predicate: '饮品', sources: [src] }],
    });
    const oldBelief = (
      f.store.db.prepare("SELECT id FROM cognitive_nodes WHERE sourceType='derived'").get() as {
        id: string;
      }
    ).id;
    const oldNode = f.memory.explain(oldBelief).node;
    f.store.db
      .prepare('INSERT OR REPLACE INTO cognitive_queue VALUES(?,?,?,?)')
      .run(oldBelief, oldNode.hash, 1, new Date(f.now).toISOString());

    const b2 = f.batch();
    f.memory.applyReflection(b2, {
      beliefs: [{ text: '可以聊聊手冲咖啡豆', sources: [oldBelief] }],
      suggestions: [{ title: '推荐手冲咖啡店', reason: '基于朋友偏好咖啡', sources: [oldBelief] }],
    });
    const downstream = (
      f.store.db
        .prepare("SELECT id FROM cognitive_nodes WHERE sourceType='derived' AND id<>?")
        .get(oldBelief) as { id: string }
    ).id;
    assert.equal(f.memory.suggestions().length, 1);

    // Owner creates another belief with the same (subject, predicate) via revise on a sibling belief.
    const src2 = f.source('朋友现在只喝乌龙茶');
    const b3 = f.batch();
    f.memory.applyReflection(b3, {
      beliefs: [{ text: '朋友也许改喝茶了', subject: '朋友', predicate: '饮品', sources: [src2] }],
    });
    const sibling = (
      f.store.db
        .prepare(
          "SELECT id FROM cognitive_nodes WHERE sourceType='derived' AND id NOT IN (?,?)",
        )
        .get(oldBelief, downstream) as { id: string }
    ).id;
    f.memory.revise(sibling, '朋友明确改喝乌龙茶，不再喝咖啡', '主人确认最新偏好', 1);

    assert.equal(f.memory.explain(oldBelief).node.status, 'superseded');
    assert.equal(f.memory.explain(downstream).node.status, 'archived');
    assert.equal(f.memory.suggestions().length, 0, 'suggestions backed by superseded belief must disappear');

    // Archiving a raw memory also invalidates its derived belief.
    const rawMem = f.source('旧项目计划书草稿');
    const b4 = f.batch();
    f.memory.applyReflection(b4, {
      beliefs: [{ text: '旧项目仍在推进', sources: [rawMem] }],
      suggestions: [{ title: '继续旧项目草稿', reason: '来自旧计划书', sources: [rawMem] }],
    });
    const projectBelief = (
      f.store.db
        .prepare("SELECT id FROM cognitive_nodes WHERE text='旧项目仍在推进'")
        .get() as { id: string }
    ).id;
    f.store.db.prepare("UPDATE memories SET status='archived' WHERE id=?").run(rawMem.slice(7));
    f.memory.synchronize();
    assert.equal(f.memory.explain(projectBelief).node.status, 'archived');
    assert.equal(
      f.memory.suggestions().some((s) => s.title === '继续旧项目草稿'),
      false,
    );
  } finally {
    f.close();
  }
});

test('context isolation blocks 2-hop graph leakage through another person and respects revised current sources', async () => {
  const f = fixture();
  try {
    f.store.rememberCompanion('a', { name: '甲', fact: '甲聊过量子物理' });
    f.store.rememberCompanion('b', { name: '乙', fact: '乙的秘密线索' });
    const pub = f.source('无关的公开天文新闻');
    f.memory.synchronize();

    // Link person:a -> person:b -> pub so a 2-hop walk without context filtering would boost pub in chat A.
    const b = f.batch();
    f.memory.applyReflection(b, {
      links: [
        { from: 'person:a', to: 'person:b', kind: 'related', sources: ['person:a', 'person:b'], reason: 'bridge1' },
        { from: 'person:b', to: pub, kind: 'related', sources: ['person:b', pub], reason: 'bridge2' },
      ],
      beliefs: [{ text: '最初误归到乙的常识理解', sources: ['person:b'] }],
    });
    const scopeA = { package: 'com.tencent.mm', conversationId: 'chat-a', personIds: ['a'] };
    const searchRes = await f.memory.search('量子物理', scopeA);
    assert.equal(
      searchRes.hits.some((h) => h.id === pub),
      false,
      '2-hop graph traversal must not traverse through out-of-scope person:b to boost public nodes',
    );

    // After owner revises the belief onto a clean manual source, historical v1 source person:b must not hide v2 in scopeA.
    const beliefId = (
      f.store.db.prepare("SELECT id FROM cognitive_nodes WHERE sourceType='derived'").get() as {
        id: string;
      }
    ).id;
    f.memory.revise(beliefId, '通用的量子物理科普笔记', '移除误关联人物来源', 1);
    const revisedSearch = await f.memory.search('量子物理科普', scopeA);
    assert.ok(
      revisedSearch.hits.some((h) => h.id === beliefId),
      'revised belief backed by current manual source should be visible in chat A',
    );
  } finally {
    f.close();
  }
});

test('non-substantive metadata updates keep cognitive_sources aligned so archived derived beliefs remain restorable', () => {
  const f = fixture();
  try {
    f.store.rememberCompanion('p1', { name: '小李', fact: '喜欢爬山' });
    f.memory.synchronize();
    const b = f.batch();
    f.memory.applyReflection(b, {
      beliefs: [{ text: '小李喜欢周末户外徒步', sources: ['person:p1'] }],
    });
    const beliefId = (
      f.store.db.prepare("SELECT id FROM cognitive_nodes WHERE sourceType='derived'").get() as {
        id: string;
      }
    ).id;
    f.memory.archive(beliefId, 1, true);

    // Non-substantive timestamp update on person:p1 (text unchanged).
    f.advance(60000);
    f.store.rememberCompanion('p1', { name: '小李' });
    f.memory.synchronize();

    const restored = f.memory.archive(beliefId, 2, false).node;
    assert.equal(restored?.status, 'active');
    const explained = f.memory.explain(beliefId);
    assert.equal(
      explained.sources.some((s: any) => s.currentSourceChanged === true),
      false,
    );
  } finally {
    f.close();
  }
});

test('property: negative preference expressions never satisfy positive explicit interest gate', () => {
  const f = fixture();
  try {
    for (let day = 0; day < 3; day++) {
      f.lived.recordAction(
        day + 1,
        { kind: 'watch', duration: 5000 },
        screen(),
        'ACKNOWLEDGED_OUTCOME_UNKNOWN',
        '观看绘画内容',
        { title: '绘画' },
        { dispatched: true, commandAcknowledged: true, participation: true },
      );
      const b = f.batch();
      f.memory.applyReflection(b, {
        interests: [{ topic: '绘画', stance: 'positive', sources: ['moment:action:' + (day + 1)] }],
      });
      if (day < 2) f.advance(86400000);
    }

    const negativeSelfReports = [
      '我根本不喜欢绘画',
      '对绘画完全没有兴趣',
      '我不太喜欢画画，也不感兴趣',
      "I really don't like painting and I am not interested",
    ];
    for (const phrase of negativeSelfReports) {
      const expr = f.source(phrase, 'interest');
      const b = f.batch();
      f.memory.applyReflection(b, {
        interests: [{ topic: '绘画', stance: 'positive', explicit: true, sources: [expr] }],
      });
      const topic = f.memory.interests().find((i) => i.topic === '绘画')!;
      assert.equal(topic.explicit, false, `phrase "${phrase}" must not count as positive explicit interest`);
      assert.equal(topic.state, 'emerging');
    }
  } finally {
    f.close();
  }
});

test('property: unverified delivery/payment claims with unrelated negations are rejected and revise is atomic', () => {
  const f = fixture();
  try {
    const src = f.source('尝试点过按钮，结果未知');
    const sneakyClaims = [
      '虽未收到回复但消息已送达',
      '不管是否在线对方已读',
      '尚未看到回执不过已经付款',
      '无论是否刷新都转账成功',
      '没有确认记录却发送成功',
    ];
    for (const claim of sneakyClaims) {
      const b = f.batch();
      assert.throws(
        () => f.memory.applyReflection(b, { beliefs: [{ text: claim, sources: [src] }] }),
        /来源不能证明送达|本次认知提案均无有效来源/,
        `claim "${claim}" must be rejected`,
      );
    }

    // Honest negative statements remain allowed.
    const honestBatch = f.batch();
    f.memory.applyReflection(honestBatch, {
      beliefs: [{ text: '目前不能证明消息已送达，结果仍未知', sources: [src] }],
    });
    const beliefId = (
      f.store.db.prepare("SELECT id FROM cognitive_nodes WHERE sourceType='derived'").get() as {
        id: string;
      }
    ).id;

    // revise() with blank content must fail atomically without leaving dangling manual:* nodes.
    const beforeManuals = (
      f.store.db.prepare("SELECT count(*) n FROM cognitive_nodes WHERE sourceType='manual'").get() as {
        n: number;
      }
    ).n;
    assert.throws(() => f.memory.revise(beliefId, '   ', '尝试空更正', 1), /认知内容为空/);
    const afterManuals = (
      f.store.db.prepare("SELECT count(*) n FROM cognitive_nodes WHERE sourceType='manual'").get() as {
        n: number;
      }
    ).n;
    assert.equal(afterManuals, beforeManuals, 'failed revise must not leave orphan manual nodes');
  } finally {
    f.close();
  }
});

test('property: malformed timestamps never produce NaN scores in search() or interests()', async () => {
  const f = fixture();
  try {
    const ids = [
      f.source('天文学观测记录一'),
      f.source('天文学观测记录二'),
      f.source('天文学观测记录三'),
    ];
    const badTimestamps = ['not-a-date', '', '9999-99-99T99:99:99Z'];
    for (let i = 0; i < ids.length; i++) {
      f.store.db
        .prepare('UPDATE cognitive_nodes SET at=?, updatedAt=?, meta=? WHERE id=?')
        .run(
          badTimestamps[i],
          badTimestamps[i],
          JSON.stringify({ sourceUpdatedAt: badTimestamps[i] }),
          ids[i],
        );
      f.store.db
        .prepare('INSERT OR REPLACE INTO cognitive_access VALUES(?,?,?)')
        .run(ids[i], badTimestamps[i], 3);
      f.store.db
        .prepare(
          'INSERT OR REPLACE INTO cognitive_interest_evidence VALUES(?,?,?,?,?,?,?)',
        )
        .run('天文', ids[i], badTimestamps[i], 'positive', 1, 1, f.memory.explain(ids[i]).node.hash);
    }

    const res = await f.memory.search('天文学');
    assert.ok(res.hits.length > 0);
    for (const hit of res.hits) {
      assert.ok(Number.isFinite(hit.score) && hit.score >= 0, `invalid search score ${hit.score}`);
      assert.ok(Number.isFinite(hit.scoreParts.time));
    }

    const interests = f.memory.interests();
    for (const item of interests) {
      assert.ok(Number.isFinite(item.score) && item.score >= 0, `invalid interest score ${item.score}`);
    }
  } finally {
    f.close();
  }
});
