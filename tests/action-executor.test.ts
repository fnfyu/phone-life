import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ActionExecutor, type ActionExecutionRequest } from '../src/action-executor.js';
import { Store } from '../src/store.js';
import { ExecutionProgress } from '../src/execution-progress.js';
import { LivedMemory } from '../src/lived-memory.js';
import { ExperienceMemory } from '../src/experience.js';
import type { Observation } from '../src/types.js';

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'phone-life-executor-'));
  const store = new Store(directory);
  store.saveConfig({ ...store.config(), serial: 'fixture', dataConsent: true });
  const progress = new ExecutionProgress(store);
  const before: Observation = {
    serial: 'fixture',
    connected: true,
    package: 'com.example.reader',
    width: 1080,
    height: 1920,
    battery: 80,
    temperature: 30,
    ui: [],
    fingerprint: 'before',
    observedAt: new Date().toISOString(),
  };
  const calls = { prepare: 0, dispatch: 0, observe: 0, recovery: 0 };
  const io: ConstructorParameters<typeof ActionExecutor>[0]['io'] = {
    prepare: async () => {
      calls.prepare++;
    },
    dispatch: async () => {
      calls.dispatch++;
      return { dispatched: true, acknowledged: true };
    },
    observe: async () => {
      calls.observe++;
      return { ...before, fingerprint: 'after', observedAt: new Date().toISOString() };
    },
    recordAccessibilityOutcome: async () => {
      calls.recovery++;
    },
    feedback: () => {},
  };
  const executor = new ActionExecutor({
    store,
    device: {},
    model: {},
    executionProgress: progress,
    livedMemory: new LivedMemory(store),
    experience: new ExperienceMemory(store),
    perception: { recordNoDispatch() {}, recordExecution() {} },
    io,
  });
  const abort = new AbortController();
  const request: ActionExecutionRequest = {
    action: { kind: 'key', key: 'back' },
    signal: abort.signal,
    goalId: null,
    before,
    isCurrent: () => true,
    currentReason: () => '返回上一页',
  };
  return {
    store,
    progress,
    executor,
    calls,
    io,
    request,
    abort,
    close() {
      store.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

test('obsolete control context cannot prepare or dispatch an action', async () => {
  const f = fixture();
  try {
    f.request.isCurrent = () => false;
    await assert.rejects(f.executor.execute(f.request), /控制状态已变化/);
    assert.equal(f.calls.prepare, 0);
    assert.equal(f.calls.dispatch, 0);
    assert.deepEqual(f.progress.attempts(), []);
  } finally {
    f.close();
  }
});

test('control changes during preparation cancel before an attempt is submitted', async () => {
  const f = fixture();
  try {
    let current = true;
    f.request.isCurrent = () => current;
    f.io.prepare = async () => {
      current = false;
    };
    await assert.rejects(f.executor.execute(f.request), /控制状态已变化/);
    assert.equal(f.calls.dispatch, 0);
    assert.deepEqual(f.progress.attempts(), []);
    assert.equal(
      f.store.events().some((event) => event.kind === 'action-start'),
      false,
    );
  } finally {
    f.close();
  }
});

test('failed post-observation retains the acknowledged command and clears in-flight state', async () => {
  const f = fixture();
  try {
    f.io.observe = async () => {
      throw new Error('readback unavailable');
    };
    await assert.rejects(f.executor.execute(f.request), /readback unavailable/);
    assert.equal(f.calls.dispatch, 1);
    assert.equal(f.progress.attempts()[0].stage, 'ACKNOWLEDGED_OUTCOME_UNKNOWN');
    const deferred = f.store
      .events()
      .find((event) => event.kind === 'action-verification-deferred');
    assert.equal(deferred?.data.commandAcknowledged, true);
    assert.equal(deferred?.data.commandFailed, false);
    assert.equal(f.store.get('inFlight'), null);
  } finally {
    f.close();
  }
});

test('cancellation while a dispatched command completes preserves its acknowledgement', async () => {
  const f = fixture();
  try {
    let current = true;
    f.request.isCurrent = () => current;
    f.io.dispatch = async () => {
      f.calls.dispatch++;
      current = false;
      f.abort.abort(new Error('owner paused'));
      return { dispatched: true, acknowledged: true };
    };
    await assert.rejects(f.executor.execute(f.request), /owner paused/);
    assert.equal(f.calls.dispatch, 1);
    assert.equal(f.calls.observe, 0);
    assert.equal(f.progress.attempts()[0].commandAcknowledged, true);
    const interrupted = f.store.events().find((event) => event.kind === 'action-interrupted');
    assert.equal(interrupted?.data.commandAcknowledged, true);
    assert.equal(f.store.get('inFlight'), null);
  } finally {
    f.close();
  }
});

test('manual execution skips autonomous preparation and records its caller', async () => {
  const f = fixture();
  try {
    f.request.manualMode = 'takeover';
    const result = await f.executor.execute(f.request);
    assert.deepEqual(result, { dispatched: true, acknowledged: true });
    assert.equal(f.calls.prepare, 0);
    assert.equal(f.calls.dispatch, 1);
    assert.equal(f.calls.observe, 1);
    const started = f.store.events().find((event) => event.kind === 'action-start');
    assert.equal(started?.data.caller, 'manual-screen');
    assert.equal(f.store.get('inFlight'), null);
  } finally {
    f.close();
  }
});
