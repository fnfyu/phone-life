import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelCallError } from '../src/model.js';
import { Runtime, type ModelPort } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { defaultConfig, type Observation } from '../src/types.js';

const screen = (): Observation => ({
  serial: 'FIXTURE',
  connected: true,
  package: 'com.example.reader',
  battery: 90,
  temperature: 25,
  width: 1080,
  height: 1920,
  ui: [],
  observedAt: new Date().toISOString(),
  fingerprint: 'reader',
});
const valid = JSON.stringify({ reason: '根据新画面休息', outcome: 'rest', restSeconds: 60 });

function fixture(generate: ModelPort['generate'], freeRoam = false) {
  const directory = mkdtempSync(join(tmpdir(), 'phone-model-quota-'));
  const store = new Store(directory);
  let models = 0;
  store.saveConfig({
    ...defaultConfig,
    freeRoam,
    serial: 'FIXTURE',
    dataConsent: true,
    dedicatedDeviceConfirmed: true,
    models: { planning: { provider: 'fixture-provider', model: 'fixture-model' }, vision: null, summary: null },
    budget: { ...defaultConfig.budget, inputTokens: 10000000, outputTokens: 1000000, requests: 100 },
  });
  store.set('lastBackup', new Date().toISOString());
  store.set('maintenanceDay', new Date().toISOString().slice(0, 10));
  const runtime = new Runtime(
    store,
    {
      status: async () => screen(),
      observe: async () => screen(),
      execute: async () => ({ acknowledged: true }),
      abort() {},
    },
    {
      catalog: () => [],
      resolve: () => null,
      visionReady: () => false,
      generate: async (input) => {
        models++;
        return generate(input);
      },
    },
  );
  return {
    store,
    runtime,
    get models() {
      return models;
    },
    async close() {
      await runtime.dispose();
      store.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

for (const freeRoam of [false, true])
  test('upstream quota exhaustion pauses the loop without an automatic retry' + (freeRoam ? ' in free roam' : ''), async () => {
    const f = fixture(async () => {
      throw new ModelCallError(
        'Antigravity 当前模型（gemini-4-neon-low）额度已达上限：Individual quota reached.',
        'QUOTA_EXCEEDED',
        { text: '', inputTokens: 37, outputTokens: 9, usageKnown: true, cachedInputTokens: 5, reasoningOutputTokens: 2 },
      );
    }, freeRoam);
    try {
      f.runtime.control('running');
      await f.runtime.tick();
      assert.equal(f.runtime.mode(), 'paused');
      assert.equal(f.runtime.phase, 'paused');
      assert.match(f.runtime.reason, /额度不足或已达上限/);
      assert.match(f.runtime.reason, /自动暂停/);
      assert.match(f.runtime.reason, /不会继续自动重试/);
      assert.equal(f.store.get('wakeAt'), null);
      assert.equal(f.models, 1);
      const paused = f.store.events(30).find((event) => event.kind === 'model-quota-paused');
      assert.ok(paused);
      assert.equal(paused.data.code, 'QUOTA_EXCEEDED');
      assert.equal(paused.data.policy, 'pause-without-auto-retry');
      await f.runtime.tick();
      assert.equal(f.models, 1, 'a paused loop cannot issue another request');
      const summary = f.store.modelUsage();
      assert.equal(summary.today.requests, 1);
      assert.equal(summary.today.input, 37);
      assert.equal(summary.today.output, 9);
      assert.equal(summary.today.unknown, 0);
      assert.equal(summary.last?.status, 'known');
      assert.equal(summary.last?.purpose, 'decision');
      assert.equal(summary.last?.provider, 'fixture-provider');
      assert.equal(summary.last?.model, 'fixture-model');
      assert.equal(summary.last?.inputTokens, 37);
      assert.equal(summary.last?.outputTokens, 9);
      assert.equal(summary.last?.totalTokens, 46);
      assert.equal(summary.last?.cachedInputTokens, 5);
      assert.equal(summary.last?.reasoningOutputTokens, 2);
    } finally {
      await f.close();
    }
  });

test('successful model requests keep their own input, output, total and purpose in usage history', async () => {
  const f = fixture(async () => ({
    text: valid,
    inputTokens: 101,
    outputTokens: 7,
    usageKnown: true,
  }));
  try {
    f.runtime.control('running');
    await f.runtime.tick();
    assert.equal(f.runtime.phase, 'sleeping');
    const summary = f.store.modelUsage(5);
    assert.equal(summary.recent.length, 1);
    assert.equal(summary.last?.status, 'known');
    assert.equal(summary.last?.inputTokens, 101);
    assert.equal(summary.last?.outputTokens, 7);
    assert.equal(summary.last?.totalTokens, 108);
    assert.equal(summary.last?.purpose, 'decision');
    assert.ok((summary.last?.reservedInputTokens ?? 0) > 100);
    assert.equal(summary.last?.reservedOutputTokens, 8000);
    assert.equal(summary.today.input, 101);
    assert.equal(summary.today.output, 7);
  } finally {
    await f.close();
  }
});

test('unknown upstream usage keeps the conservative reservation visible as an estimate', async () => {
  const f = fixture(async () => {
    throw Object.assign(new Error('upstream reset the connection'), {
      code: 'MODEL_CONNECTION_ERROR',
      usage: { text: '', inputTokens: 0, outputTokens: 0, usageKnown: false },
    });
  });
  try {
    f.runtime.control('running');
    await f.runtime.tick();
    assert.equal(f.runtime.phase, 'error');
    const summary = f.store.modelUsage();
    assert.equal(summary.last?.status, 'unknown');
    assert.equal(summary.last?.inputTokens, null);
    assert.equal(summary.last?.outputTokens, null);
    assert.equal(summary.last?.totalTokens, null);
    assert.ok((summary.last?.reservedInputTokens ?? 0) > 100);
    assert.equal(summary.last?.reservedOutputTokens, 8000);
    assert.equal(summary.today.unknown, 1);
    assert.equal(summary.today.input, summary.last?.reservedInputTokens);
    assert.equal(summary.today.output, 8000);
  } finally {
    await f.close();
  }
});
