import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { defaultConfig, type Observation } from '../src/types.js';

test('approval and error handling never send through the legacy WeChat notifier callback', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'phone-no-wechat-notify-'));
  const store = new Store(directory);
  const config = structuredClone(defaultConfig);
  Object.assign(config, { serial: 'fixture', allowApps: [], allowAutoMessages: true,
    dataConsent: true, dedicatedDeviceConfirmed: true });
  config.models.planning = { provider: 'fixture', model: 'text' };
  store.saveConfig(config);
  const observation: Observation = {
    serial: 'fixture', connected: true, package: 'com.tencent.mm', battery: 90, temperature: 25,
    width: 1080, height: 1920, observedAt: new Date().toISOString(), fingerprint: 'wechat-payment',
    ui: [{ id: 'pay', text: '支付', description: '', resourceId: 'pay', className: 'Button',
      package: 'com.tencent.mm', bounds: [700, 1700, 1000, 1850], clickable: true, editable: false, password: false }],
  };
  let sends = 0;
  let runtime: Runtime | undefined;
  try {
    runtime = new Runtime(store, {
      async status() { return structuredClone(observation); },
      async observe() { return structuredClone(observation); },
      async execute() { throw new Error('payment must require approval'); }, abort() {},
    }, {
      catalog() { return []; }, resolve() { return {}; },
      async generate() { return { text: JSON.stringify({ reason: 'pay', outcome: 'continue', action: { kind: 'tap', nodeId: 'pay' } }),
        inputTokens: 10, outputTokens: 5, usageKnown: true }; },
    }, async () => { sends++; });
    runtime.control('running');
    await runtime.tick();
    assert.equal(store.approvals().filter(a => a.status === 'pending').length, 1);
    assert.equal(sends, 0, 'Phone Life should not push approval notices to WeChat');
  } finally {
    await runtime?.dispose(); store.close(); rmSync(directory, { recursive: true, force: true });
  }
});
