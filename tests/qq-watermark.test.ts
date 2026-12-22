import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { defaultConfig, type Observation } from '../src/types.js';

function chat(channel: 'qq' | 'wechat', message: string, at: string): Observation {
  const pkg = channel === 'qq' ? 'com.tencent.mobileqq' : 'com.tencent.mm';
  return { serial: 'fixture', connected: true, package: pkg, battery: 90, temperature: 25, width: 1080, height: 1920,
    observedAt: at, fingerprint: channel + '-watermark', ui: [
      { id: 'title', text: channel === 'qq' ? '小李' : '小王', description: '', resourceId: 'toolbar:title', className: 'TextView', package: pkg,
        bounds: [300, 20, 700, 100], clickable: false, editable: false, password: false },
      { id: 'incoming', text: message, description: '', resourceId: 'message', className: 'TextView', package: pkg,
        bounds: [30, 340, 500, 420], clickable: false, editable: false, password: false },
      { id: 'composer', text: '', description: '消息输入框', resourceId: 'chat:composer', className: 'EditText', package: pkg,
        bounds: [100, 1500, 850, 1700], clickable: true, editable: true, password: false, focused: true },
    ] };
}

test('Runtime keeps separate QQ and WeChat incoming watermarks across app navigation', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'phone-qq-watermark-'));
  const store = new Store(directory);
  const config = { ...structuredClone(defaultConfig), serial: 'fixture', dataConsent: true, dedicatedDeviceConfirmed: true,
    allowApps: [], models: { ...defaultConfig.models, planning: { provider: 'fixture', model: 'fixture' } } };
  store.saveConfig(config);
  let current = chat('qq', '周六去爬山吗', new Date().toISOString());
  const prompts: string[] = [];
  const runtime = new Runtime(store, { async status() { return structuredClone(current); }, async observe() { return structuredClone(current); },
    async execute() { throw new Error('resting fixture must not act'); }, abort() {} }, { catalog() { return []; }, resolve() { return {}; },
    async generate(input) { prompts.push(input.prompt); return { text: JSON.stringify({ reason: '保留未读上下文', outcome: 'rest', restSeconds: 60 }), inputTokens: 80, outputTokens: 20, usageKnown: true }; } });
  try {
    runtime.control('running');
    await runtime.tick();
    const qqAt = current.observedAt;
    assert.equal(runtime.snapshot().qq.lastIncomingChangedAt, qqAt);
    assert.equal(runtime.snapshot().wechat.lastIncomingChangedAt, null);
    assert.match(prompts[0], /"incoming":"周六去爬山吗"/);
    assert.equal(store.events(40).filter(e => e.kind === 'qq-incoming-change').length, 1);
    current = chat('wechat', '明天几点出发', new Date(Date.now() + 1000).toISOString());
    runtime.wake();
    await runtime.tick();
    assert.equal(runtime.snapshot().qq.lastIncomingChangedAt, qqAt);
    assert.equal(runtime.snapshot().wechat.lastIncomingChangedAt, current.observedAt);
    assert.match(prompts[1], /"incoming":"明天几点出发"/);
    assert.equal(store.events(40).filter(e => e.kind === 'qq-incoming-change').length, 1);
    assert.equal(store.events(40).filter(e => e.kind === 'wechat-incoming-change').length, 1);
  } finally {
    await runtime.dispose();
    store.close();
    assert.ok(directory.startsWith(join(tmpdir(), 'phone-qq-watermark-')));
    rmSync(directory, { recursive: true, force: true });
  }
});
