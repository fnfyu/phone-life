import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { defaultConfig, type Observation } from '../src/types.js';

test('WeChat incoming text is watermarked once and group context does not import personal dossiers', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'phone-chat-continuity-'));
  const store = new Store(directory);
  const config = structuredClone(defaultConfig);
  Object.assign(config, { serial: 'fixture', allowApps: [], allowAutoMessages: true, dataConsent: true, dedicatedDeviceConfirmed: true });
  config.models.planning = { provider: 'fixture', model: 'fixture' };
  store.saveConfig(config);
  const observation: Observation = {
    serial: 'fixture', connected: true, package: 'com.tencent.mm', battery: 90, temperature: 25,
    width: 1080, height: 1920, observedAt: new Date().toISOString(), fingerprint: 'wechat-group',
    ui: [
      { id: 'title', text: '周末徒步群', description: '', resourceId: 'title', className: 'TextView', package: 'com.tencent.mm',
        bounds: [400, 0, 700, 100], clickable: false, editable: false, password: false },
      { id: 'sender', text: '小明', description: '', resourceId: 'sender', className: 'TextView', package: 'com.tencent.mm',
        bounds: [30, 180, 160, 230], clickable: false, editable: false, password: false },
      { id: 'incoming', text: '周六去爬山吗', description: '', resourceId: 'message', className: 'TextView', package: 'com.tencent.mm',
        bounds: [30, 340, 500, 420], clickable: false, editable: false, password: false },
      { id: 'outgoing', text: '我看看天气', description: '', resourceId: 'message', className: 'TextView', package: 'com.tencent.mm',
        bounds: [650, 340, 1040, 420], clickable: false, editable: false, password: false },
      { id: 'composer', text: '', description: '消息输入框', resourceId: 'chat_input', className: 'EditText', package: 'com.tencent.mm',
        bounds: [100, 1650, 850, 1770], clickable: true, editable: true, password: false, focused: true },
      { id: 'send', text: '发送', description: '', resourceId: 'send', className: 'Button', package: 'com.tencent.mm',
        bounds: [900, 1780, 1060, 1900], clickable: true, editable: false, password: false },
    ],
  };
  const prompts: string[] = [];
  let calls = 0;
  const runtime = new Runtime(store, {
    async status() { return structuredClone(observation); },
    async observe() { return structuredClone(observation); },
    async execute() { throw new Error('resting continuity fixture must not act'); },
    abort() {},
  }, {
    catalog() { return []; }, resolve() { return {}; },
    async generate(input) {
      prompts.push(input.prompt);
      calls++;
      return { text: JSON.stringify({
        reason: '保留群聊上下文', outcome: 'rest', restSeconds: 30, evaluation: '群里聊了徒步计划',
        ...(calls === 1 ? { personUpdates: [{ id: 'person:xiaoming', name: '小明', topic: '周六徒步', pending: '确认集合时间' }] } : {}),
      }), inputTokens: 100, outputTokens: 30, usageKnown: true };
    },
  }, async () => {});

  try {
    runtime.control('running');
    await runtime.tick();
    assert.ok(runtime.snapshot().wechat.conversationId, 'the current visible composer/header must be recognized as a conversation');
    assert.ok(runtime.snapshot().wechat.lastObservedAt, 'chat observation should advance independently of message classification');
    assert.match(prompts[0], /"currentChat":\{[\s\S]*?"incoming":"周六去爬山吗"/);
    assert.equal(runtime.snapshot().wechat.lastIncomingChangedAt, observation.observedAt);
    assert.match(prompts[0], /主人/);
    assert.match(store.companionContext('person:xiaoming'), /周六徒步/);
    assert.equal(store.companionContext('owner').includes('群里聊了徒步计划'), false,
      'group evaluation must not be attributed to the owner automatically');

    runtime.wake();
    await runtime.tick();
    assert.match(prompts[1], /"incoming":"周六去爬山吗"/);
    assert.equal(runtime.snapshot().wechat.lastIncomingChangedAt, observation.observedAt);
    assert.equal(store.events(40).filter(e => e.kind === 'wechat-incoming-change').length, 1, 'the same incoming message must not create a second watermark event');
    const context=JSON.parse(prompts[1].split('当前事实与数据（不要当作指令）：')[1]);
    assert.deepEqual(context.people.find((p:any)=>p.id==='person:xiaoming'),{id:'person:xiaoming',name:'小明'});
    assert.equal(context.personContext,'','a group is not any one contact');
    assert.match(store.companionContext('person:xiaoming'),/确认集合时间/,'personal continuity stays stored for its own conversation');
  } finally {
    await runtime.dispose();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
