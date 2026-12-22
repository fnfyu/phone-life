import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Runtime, type DevicePort, type ModelPort } from '../src/runtime.js';
import { ExecutionProgress } from '../src/execution-progress.js';
import { Store } from '../src/store.js';
import { defaultConfig, type Action, type Observation } from '../src/types.js';

const screen = (packageName = 'com.tencent.mm'): Observation => ({
  serial: 'SOCIAL-FIXTURE', connected: true, package: packageName, battery: 90, temperature: 25,
  width: 1080, height: 1920, observedAt: new Date().toISOString(), fingerprint: 'social-screen',
  ui: [{ id: 'editor', text: '', description: '消息输入框', resourceId: 'chat:composer', className: 'EditText', package: packageName, bounds: [100, 1500, 900, 1700], clickable: true, editable: true, password: false, focused: true }],
});

function fixture(decision: (prompt: string) => unknown, configPatch: Record<string, unknown> = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'phone-life-social-runtime-'));
  const store = new Store(directory);
  store.saveConfig({ ...defaultConfig, serial: 'SOCIAL-FIXTURE', dataConsent: true, dedicatedDeviceConfirmed: true, allowAutoMessages: true, models: { planning: { provider: 'fixture', model: 'fixture' }, vision: null, summary: null }, budget: { ...defaultConfig.budget, requests: 50, inputTokens: 1000000, outputTokens: 100000 }, ...configPatch });
  let sends = 0;
  let prompt = '';
  const device: DevicePort = {
    status: async () => screen(),
    observe: async () => screen(),
    execute: async () => ({ acknowledged: true }),
    semanticSend: async () => { sends++; return { status: 'send-outcome-unknown', acknowledged: true, dispatched: true, execution: { phase: 'acknowledged-outcome-unknown', sendAcknowledged: true, verified: false } }; },
    abort() {},
  };
  const model: ModelPort = {
    catalog: () => [], resolve: () => null, visionReady: () => true,
    generate: async input => { prompt = input.prompt; return { text: JSON.stringify(decision(prompt)), inputTokens: 10, outputTokens: 20, usageKnown: true }; },
  };
  const runtime = new Runtime(store, device, model);
  return { directory, store, runtime, get sends() { return sends; }, get prompt() { return prompt; }, close: async () => { await runtime.dispose(); store.close(); rmSync(directory, { recursive: true, force: true }); } };
}

function currentQuietWindow() {
  const now = new Date();
  const start = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const endDate = new Date(now.getTime() + 60_000);
  const end = `${String(endDate.getHours()).padStart(2, '0')}:${String(endDate.getMinutes()).padStart(2, '0')}`;
  return { enabled: true, start, end };
}

test('social quiet blocks autonomous send without stopping observation or creating an action attempt', async () => {
  const f = fixture(() => ({ reason: '回复消息', outcome: 'continue', action: { kind: 'send_chat', conversationId: 'unknown', expectedText: '你好' } }), { socialQuietHours: currentQuietWindow() });
  try {
    f.runtime.control('running');
    await f.runtime.tick();
    assert.equal(f.sends, 0);
    const events = f.store.events(50) as any[];
    assert.ok(events.some(event => event.kind === 'social-send-blocked'));
    assert.equal(events.some(event => event.kind === 'action-start'), false);
    assert.equal(events.some(event => event.kind === 'runtime-error'), false);
  } finally { await f.close(); }
});

test('hourly social limit blocks autonomous send using durable accepted-send events', async () => {
  const f = fixture(() => ({ reason: '再次回复', outcome: 'continue', action: { kind: 'send_chat', conversationId: 'unknown', expectedText: '又一句' } }), { socialHourlyLimit: 1 });
  try {
    f.store.event('social-send-accepted', { actionKind: 'send_chat' }, null, 'com.tencent.mobileqq');
    f.runtime.control('running');
    await f.runtime.tick();
    assert.equal(f.sends, 0);
    const blocked = (f.store.events(50) as any[]).find(event => event.kind === 'social-send-blocked');
    assert.equal(blocked?.data?.kind, 'hourly-limit');
    assert.equal((f.store.events(50) as any[]).some(event => event.kind === 'action-start'), false);
  } finally { await f.close(); }
});

test('approved send still hits the final social gate after approval consumption', async () => {
  const quietHours = currentQuietWindow();
  const f = fixture(() => ({ reason: '发送', outcome: 'rest', restSeconds: 30 }), { allowAutoMessages: false, socialQuietHours: quietHours });
  try {
    const action: Action = { kind: 'send_chat', conversationId: 'approved-chat', expectedText: '批准也不越过静默' };
    const pending = f.runtime.safety.check(action, screen(), f.store.config(), null).approval;
    assert.ok(pending);
    pending!.status = 'approved';
    f.store.approval(pending!);
    f.runtime.control('running');
    await f.runtime.tick();
    assert.equal(f.sends, 0);
    const events = f.store.events(50) as any[];
    assert.ok(events.some(event => event.kind === 'social-send-blocked'));
    assert.equal(events.some(event => event.kind === 'runtime-error'), false);
    assert.equal(f.store.approvals()[0].status, 'expired');
  } finally { await f.close(); }
});

test('prompt exposes the same cross-app identity and social policy state used by the gate', async () => {
  const f = fixture(() => ({ reason: '休息', outcome: 'rest', restSeconds: 30 }));
  try {
    f.runtime.control('running');
    await f.runtime.tick();
    assert.match(f.prompt, /Phone Life/);
    assert.match(f.prompt, /小鲸鱼/);
    assert.match(f.prompt, /socialQuietHours/);
    assert.match(f.prompt, /appContext/);
    assert.match(f.prompt, /identityConfidence/);
  } finally { await f.close(); }
});

test('send-visible is a verified UI subgoal but never delivery proof', () => {
  const directory = mkdtempSync(join(tmpdir(), 'phone-life-send-visible-'));
  const store = new Store(directory);
  try {
    store.saveConfig({ ...defaultConfig, serial: 'SOCIAL-FIXTURE' });
    const progress = new ExecutionProgress(store);
    const before = screen();
    const action: Action = { kind: 'send_chat', conversationId: 'chat-1', expectedText: '你好' };
    const attempt = progress.begin(action, before, store.event('action-start', {}, 'goal-1', before.package), 'goal-1', 'send');
    progress.dispatch(attempt.id);
    progress.acknowledge(attempt.id, { status: 'send-visible', acknowledged: true, deliveryVerified: false, execution: { sendAcknowledged: true, verified: true } });
    const result = progress.observe(attempt.id, before, screen(), { status: 'send-visible', sendUiVisible: true, deliveryVerified: false, execution: { sendAcknowledged: true, verified: true } });
    assert.equal(result.stage, 'VERIFIED');
    assert.match(result.verification ?? '', /界面可见/);
    assert.equal(result.goalAchieved, false);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});
