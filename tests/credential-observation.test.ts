import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { defaultConfig, type Observation } from '../src/types.js';

test('an OTP field on an otherwise allowed WeChat screen is not sent to the model', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'phone-otp-observation-'));
  const store = new Store(directory);
  const config = structuredClone(defaultConfig);
  Object.assign(config, { serial: 'fixture', allowApps: [], allowAutoMessages: true,
    dataConsent: true, dedicatedDeviceConfirmed: true });
  config.models.planning = { provider: 'fixture', model: 'text' };
  store.saveConfig(config);
  const observation: Observation = {
    serial: 'fixture', connected: true, package: 'com.tencent.mm', battery: 90, temperature: 25,
    width: 1080, height: 1920, observedAt: new Date().toISOString(), fingerprint: 'wechat-otp',
    ui: [{ id: 'otp', text: '验证码', description: '输入验证码', resourceId: 'otp', className: 'EditText',
      package: 'com.tencent.mm', bounds: [100, 800, 900, 950], clickable: true, editable: true, password: false }],
  };
  let modelCalls = 0;
  let runtime: Runtime | undefined;
  try {
    runtime = new Runtime(store, {
      async status() { return structuredClone(observation); },
      async observe() { return structuredClone(observation); },
      async execute() {}, abort() {},
    }, {
      catalog() { return []; }, resolve() { return {}; },
      async generate() { modelCalls++; return { text: JSON.stringify({ reason: 'rest', outcome: 'rest', restSeconds: 30 }),
        inputTokens: 10, outputTokens: 5, usageKnown: true }; },
    });
    runtime.control('running');
    await runtime.tick();
    assert.equal(modelCalls, 0);
    assert.equal(runtime.lastObservation?.ui.length, 0);
    assert.equal(runtime.lastObservation?.sensitive, true);
  } finally {
    await runtime?.dispose(); store.close(); rmSync(directory, { recursive: true, force: true });
  }
});
