import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Safety } from '../src/safety.js';
import { Runtime } from '../src/runtime.js';
import { defaultConfig, type Observation } from '../src/types.js';

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'phone-app-scope-'));
  const store = new Store(directory);
  const config = structuredClone(defaultConfig);
  Object.assign(config, { serial: 'fixture', allowApps: [], dataConsent: true, dedicatedDeviceConfirmed: true });
  config.models.planning = { provider: 'fixture', model: 'visual' };
  store.saveConfig(config);
  const observation: Observation = {
    serial: 'fixture', connected: true, package: 'org.example.reader', battery: 90, temperature: 25,
    width: 1080, height: 1920, observedAt: new Date().toISOString(), fingerprint: 'reader',
    ui: [{ id: 'next', text: '下一页', description: '', resourceId: 'next', className: 'Button',
      package: 'org.example.reader', bounds: [0, 0, 200, 100], clickable: true, editable: false, password: false }],
  };
  return { store, config, observation, close() { store.close(); rmSync(directory, { recursive: true, force: true }); } };
}

test('empty app list is unrestricted; populated list and explicit deny still filter', () => {
  const f = fixture();
  try {
    const safety = new Safety(f.store);
    assert.equal(safety.canObserve(f.observation.package, f.config), true);
    assert.equal(safety.check({ kind: 'tap', nodeId: 'next' }, f.observation, f.config, null).allowed, true);
    assert.equal(safety.check({ kind: 'launch', package: 'org.example.browser' }, f.observation, f.config, null).allowed, true);
    f.config.allowApps = ['org.example.other'];
    assert.equal(safety.canObserve(f.observation.package, f.config), false);
    assert.equal(safety.check({ kind: 'launch', package: f.observation.package }, f.observation, f.config, null).allowed, false);
    f.config.allowApps = [];
    f.config.denyApps = [f.observation.package];
    assert.equal(safety.canObserve(f.observation.package, f.config), false);
    assert.equal(safety.check({ kind: 'tap', nodeId: 'next' }, f.observation, f.config, null).allowed, false);
  } finally { f.close(); }
});

test('empty app list supports autonomous startup, tick and manual operation', async () => {
  const f = fixture();
  let runtime: Runtime | undefined;
  let actions = 0;
  try {
    runtime = new Runtime(f.store, {
      async status() { return structuredClone(f.observation); },
      async observe() { return {...structuredClone(f.observation),observedAt:new Date().toISOString()}; },
      async execute() { actions++; }, abort() {},
    }, {
      catalog() { return []; }, resolve() { return {}; },
      async generate(input) {
        assert.ok(input.prompt.includes('allowApps'), 'the public decision prompt includes current app-scope settings');
        return { text: JSON.stringify({ reason: 'read next page', outcome: 'continue', action: { kind: 'tap', nodeId: 'next' } }),
          inputTokens: 100, outputTokens: 30, usageKnown: true };
      },
    }, async () => {});
    runtime.control('running');
    await runtime.tick();
    assert.equal(actions, 1, runtime.reason + '; ' + JSON.stringify(runtime.snapshot()));
    runtime.control('takeover');
    await runtime.manualAction({ kind: 'tap', nodeId: 'next' }, false, f.observation.fingerprint, new AbortController().signal, f.observation);
    assert.equal(actions, 2);
  } finally { await runtime?.dispose(); f.close(); }
});

test('runtime awaits selected host vision readiness before requesting a screenshot', async () => {
  const f = fixture();
  let runtime: Runtime | undefined;
  let receivedImage = false;
  try {
    runtime = new Runtime(f.store, {
      async status() { return structuredClone(f.observation); },
      async observe(includeScreenshot) {
        assert.equal(includeScreenshot, true, 'device port must receive a resolved boolean');
        return { ...structuredClone(f.observation), screenshot: 'synthetic-image' };
      },
      async execute() { throw new Error('resting fixture must not act'); }, abort() {},
    }, {
      catalog() { return []; }, resolve() { return {}; },
      async visionReady(selection) { assert.deepEqual(selection, f.config.models.planning); return true; },
      async generate(input) {
        assert.equal(input.screenshot, 'synthetic-image'); receivedImage = true;
        return { text: JSON.stringify({ reason: 'rest after looking', outcome: 'rest' }), inputTokens: 100, outputTokens: 30, usageKnown: true };
      },
    }, async () => {});
    runtime.control('running');
    await runtime.tick();
    assert.equal(receivedImage, true);
  } finally { await runtime?.dispose(); f.close(); }
});
