import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LivedMemory, localMemoryDay } from '../src/lived-memory.js';
import {
  isSocialQuietHours,
  socialBlockReason,
  socialPolicyStatus,
  socialQuietRemainingMs,
} from '../src/social-policy.js';
import { Store } from '../src/store.js';
import { defaultConfig, type Action, type Observation } from '../src/types.js';

function withLived(run: (lived: LivedMemory, store: Store, clock: { now: number }) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'phone-lived-invariants-'));
  const store = new Store(dir);
  const clock = { now: Date.parse('2026-11-10T10:00:00.000Z') };
  const lived = new LivedMemory(store, () => clock.now);
  try {
    run(lived, store, clock);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function obs(over: Partial<Observation> = {}): Observation {
  return {
    serial: 'FIXTURE',
    connected: true,
    package: 'com.tencent.mm',
    battery: 90,
    temperature: 26,
    width: 1080,
    height: 2400,
    observedAt: '2026-11-10T10:00:00.000Z',
    fingerprint: 'fp-1',
    ui: [],
    ...over,
  };
}

test('property: socialPolicyStatus.canSend === false iff socialBlockReason blocks send across degenerate and random inputs', () => {
  const action: Action = { kind: 'send_chat', conversationId: 'c1', expectedText: 'hi' };
  const quietCases = [
    { enabled: true, start: '23:00', end: '23:00' },
    { enabled: true, start: '23:00', end: '07:00' },
    { enabled: true, start: '09:00', end: '12:00' },
    { enabled: true, start: 'invalid', end: '25:99' },
    { enabled: false, start: '00:00', end: '23:59' },
  ];
  const counts = [0, 1, 5, -3, Number.NaN, Number.POSITIVE_INFINITY];
  const limits = [0, 1, 5, -1, Number.NaN];
  const hours = [0, 6, 9, 12, 18, 23];

  for (const quietHours of quietCases) {
    for (const recentSendCount of counts) {
      for (const socialHourlyLimit of limits) {
        for (const h of hours) {
          const at = new Date(2026, 10, 10, h, 30, 0);
          const cfg = {
            ...defaultConfig,
            freeRoam: false,
            socialQuietHours: quietHours,
            socialCooldownSeconds: 60,
            socialHourlyLimit,
          };
          const status = socialPolicyStatus(cfg, null, recentSendCount, at);
          const block = socialBlockReason(cfg, action, 'com.tencent.mm', null, recentSendCount, at);
          assert.equal(
            status.canSend,
            block === undefined,
            `mismatch for quiet=${JSON.stringify(quietHours)}, count=${recentSendCount}, limit=${socialHourlyLimit}, hour=${h}`,
          );
          assert.ok(Number.isFinite(status.quietRemainingMs) && status.quietRemainingMs >= 0);
          assert.ok(Number.isFinite(status.cooldownRemainingMs) && status.cooldownRemainingMs >= 0);
          assert.ok(Number.isFinite(status.hourlyCount) && status.hourlyCount >= 0);
          assert.ok(Number.isFinite(status.hourlyLimit) && status.hourlyLimit >= 0);
        }
      }
    }
  }

  // Equal start and end represents an empty exclusive range, never 24h lock.
  const emptyRange = { enabled: true, start: '23:00', end: '23:00' };
  assert.equal(isSocialQuietHours(emptyRange, new Date(2026, 10, 10, 23, 0, 0)), false);
  assert.equal(socialQuietRemainingMs(emptyRange, new Date(2026, 10, 10, 23, 0, 0)), 0);
});

test('lived-memory: daySource closes exhausted incomplete days and skips malformed day strings instead of starving newer days', () => {
  withLived((lived, store, clock) => {
    // Insert a malformed day row, an older day whose cursor is already past its max seq (complete=0), and a real pending day.
    const day1 = '2026-11-08';
    const day2 = '2026-11-09';
    store.db
      .prepare('INSERT INTO lived_moments(id,at,day,serial,package,value) VALUES(?,?,?,?,?,?)')
      .run(
        'bad-day-row',
        'bad',
        '',
        'FIXTURE',
        'com.example.app',
        JSON.stringify({ id: 'bad-day-row', at: 'bad', day: '', serial: 'FIXTURE', package: 'com.example.app', kind: 'decision', source: 'model-decision', note: 'bad' }),
      );
    clock.now = Date.parse('2026-11-08T10:00:00.000Z');
    lived.recordDecision(1, 'continue', obs(), '第一天记录');
    const maxSeqDay1 = (
      store.db.prepare('SELECT MAX(seq) s FROM lived_moments WHERE day=?').get(day1) as { s: number }
    ).s;
    store.db
      .prepare('INSERT INTO lived_days VALUES(?,?,?,?,?)')
      .run(day1, maxSeqDay1, 1, 0, new Date(clock.now).toISOString());

    clock.now = Date.parse('2026-11-09T10:00:00.000Z');
    lived.recordDecision(2, 'continue', obs(), '第二天有效记录');

    clock.now = Date.parse('2026-11-10T10:00:00.000Z');
    const next = lived.daySource();
    assert.ok(next, 'day2 must not be starved by malformed or exhausted day1');
    assert.equal(next.day, day2);
    const day1Complete = (
      store.db.prepare('SELECT complete FROM lived_days WHERE day=?').get(day1) as { complete: number }
    ).complete;
    assert.equal(day1Complete, 1);
  });
});

test('lived-memory: commandAcknowledged is monotonic per eventId and recallLongTerm never produces NaN', () => {
  withLived((lived, store) => {
    const action: Action = { kind: 'send_chat', conversationId: 'c1', expectedText: '你好' };
    lived.recordAction(10, action, obs(), 'ACKNOWLEDGED_OUTCOME_UNKNOWN', '发消息', null, {
      dispatched: true,
      commandAcknowledged: true,
    });
    // A late or out-of-order unacknowledged update must not erase prior acknowledgement.
    const after = lived.recordAction(10, action, obs(), 'NOT_DISPATCHED', '发消息', null, {
      dispatched: false,
      commandAcknowledged: false,
    });
    assert.equal(after.commandAcknowledged, true);
    assert.equal(after.dispatched, true);
    assert.notEqual(after.stage, 'NOT_DISPATCHED');

    // localMemoryDay never returns NaN-NaN-NaN on invalid timestamps.
    assert.match(localMemoryDay(Number.NaN), /^\d{4}-\d{2}-\d{2}$/);

    // recallLongTerm never returns NaN retrievalStrength on corrupted timestamps.
    store.remember('semantic', '火星探测器着陆分析', 0.8, 0.8, 'fixture');
    store.db.prepare("UPDATE memories SET updatedAt='not-a-date'").run();
    const hits = lived.recallLongTerm('火星探测器');
    assert.ok(hits.length > 0);
    for (const h of hits) {
      assert.ok(Number.isFinite(h.retrievalStrength) && h.retrievalStrength >= 0);
    }
  });
});
