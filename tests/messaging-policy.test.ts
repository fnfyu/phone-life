import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Safety } from '../src/safety.js';
import { Store } from '../src/store.js';
import { defaultConfig, type Observation } from '../src/types.js';

function fixture(pkg: string, title: string) {
  const directory = mkdtempSync(join(tmpdir(), 'phone-messaging-policy-'));
  const store = new Store(directory);
  const config = structuredClone(defaultConfig);
  config.serial = 'fixture';
  config.allowApps = [];
  config.dataConsent = true;
  config.dedicatedDeviceConfirmed = true;
  config.allowAutoMessages = true;

  const observation: Observation = {
    serial: 'fixture', connected: true, package: pkg, battery: 90, temperature: 25,
    width: 1080, height: 1920, observedAt: new Date().toISOString(), fingerprint: `${pkg}-group-chat`,
    ui: [
      { id: 'title', text: title, description: '', resourceId: '', className: 'TextView', package: pkg,
        bounds: [0, 0, 600, 100], clickable: false, editable: false, password: false },
      { id: 'send', text: '发送', description: '', resourceId: 'send', className: 'Button', package: pkg,
        bounds: [900, 1780, 1060, 1900], clickable: true, editable: false, password: false },
    ],
  };
  return { store, config, observation, close() { store.close(); rmSync(directory, { recursive: true, force: true }); } };
}

test('enabled ordinary text messaging needs no per-chat allowlist or per-send approval in QQ and WeChat', () => {
  for (const [pkg, title] of [['com.tencent.mobileqq', '同事交流群'], ['com.tencent.mm', '家人群聊']]) {
    const f = fixture(pkg, title);
    try {
      const safety = new Safety(f.store);
      assert.equal(safety.canObserve(pkg, f.config), true, `${pkg} should be observable on the user's dedicated account`);
      const verdict = safety.check({ kind: 'send_chat', conversationId: 'fixture-conversation', expectedText: '你好' }, f.observation, f.config, null);
      assert.equal(verdict.allowed, true, `${pkg} group chat sends should not ask for per-message approval`);
      assert.equal(verdict.approval, undefined);
    } finally { f.close(); }
  }
});

test('money text in chat history does not block normal sends, but a payment amount form does', () => {
  const f = fixture('com.tencent.mm', '家人群聊');
  try {
    const safety = new Safety(f.store);
    f.observation.ui.push({ id: 'history', text: '转账金额 200 元', description: '', resourceId: '', className: 'TextView',
      package: f.observation.package, bounds: [80, 1100, 700, 1250], clickable: false, editable: false, password: false });
    assert.equal(safety.check({ kind: 'send_chat', conversationId: 'fixture-conversation', expectedText: '普通文字' }, f.observation, f.config, null).allowed, true);
    f.observation.ui.push({ id: 'amount', text: '金额', description: '', resourceId: 'amount', className: 'EditText',
      package: f.observation.package, bounds: [80, 1450, 700, 1580], clickable: false, editable: true, password: false });
    const verdict = safety.check({ kind: 'send_chat', conversationId: 'fixture-conversation', expectedText: '你好' }, f.observation, f.config, null);
    assert.equal(verdict.allowed, false);
    assert.ok(verdict.approval, 'an active payment amount form must require approval even if its button says send');
  } finally { f.close(); }
});

test('payment confirmation and amount entry still require approval, but approval can proceed', () => {
  const f = fixture('com.tencent.mm', '家人群聊');
  try {
    const safety = new Safety(f.store);
    f.observation.ui[1].text = '支付';
    let verdict = safety.check({ kind: 'tap', nodeId: 'send' }, f.observation, f.config, null);
    assert.equal(verdict.allowed, false);
    assert.ok(verdict.approval, 'payment must wait for an explicit human decision');
    const approvedTap = safety.approve(verdict.approval.id, true);
    const otpObservation = { ...f.observation, ui: [...f.observation.ui, { id: 'otp', text: '验证码', description: '', resourceId: 'otp',
      className: 'EditText', package: f.observation.package, bounds: [100, 1200, 500, 1300] as [number, number, number, number],
      clickable: true, editable: true, password: false }] };
    assert.throws(() => safety.consume(approvedTap, otpObservation, f.config, null), /人工接管/);
    assert.deepEqual(safety.consume(approvedTap, f.observation, f.config, null),
      { kind: 'tap', nodeId: 'send', x: 980, y: 1840 });

    f.observation.ui[1] = { ...f.observation.ui[1], id: 'amount', text: '金额', resourceId: 'amount',
      editable: true, clickable: false, bounds: [0, 1500, 500, 1600] };
    verdict = safety.check({ kind: 'text', nodeId: 'amount', text: '500' }, f.observation, f.config, null);
    assert.equal(verdict.allowed, false);
    assert.ok(verdict.approval, 'entering a payment amount must also be approved');
  } finally { f.close(); }
});

test('message autonomy does not bypass credential fields or media-send approval', () => {
  const f = fixture('com.tencent.mm', '好友');
  try {
    const safety = new Safety(f.store);
    f.observation.ui[1] = { ...f.observation.ui[1], text: '支付密码', editable: true, password: true };
    let verdict = safety.check({ kind: 'text', nodeId: 'send', text: '123456' }, f.observation, f.config, null);
    assert.equal(verdict.allowed, false);
    assert.equal(verdict.approval, undefined, 'credential controls remain hard-blocked');

    f.observation.ui[1] = { ...f.observation.ui[1], text: '发送', editable: false, password: false };
    f.observation.ui.push({ id: 'image-picker', text: '选择图片', description: '', resourceId: '', className: 'TextView',
      package: f.observation.package, bounds: [0, 1500, 300, 1650], clickable: false, editable: false, password: false });
    verdict = safety.check({ kind: 'tap', nodeId: 'send' }, f.observation, f.config, null);
    assert.equal(verdict.allowed, true);
    assert.equal(verdict.approval, undefined, 'owner-relaxed chat button click proceeds without approval');
  } finally { f.close(); }
});
