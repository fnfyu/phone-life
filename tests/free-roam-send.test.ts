import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Controller } from '../src/controller.js';
import { Runtime } from '../src/runtime.js';
import { Store } from '../src/store.js';
import { parseAction } from '../src/safety.js';
import { defaultConfig, type Config, type Observation } from '../src/types.js';
const python =
  process.env.PHONE_LIFE_PYTHON ||
  (existsSync('runtime/python/python.exe') ? resolve('runtime/python/python.exe') : 'python');
const script = `import sys,json
sys.path.insert(0,'controller');sys.path.insert(0,'controller/tests')
from test_semantic_input import Fixture,frame,node
from android_controller import response,ControllerError
from unittest.mock import Mock
req=json.load(sys.stdin);c=Fixture();c.status=Mock(return_value=dict(width=1080,height=2408));c.current=frame([node(editable=False,focused=False)])
if req.pop('fixtureButton',False):c.current=frame([node('ui-8',text='发送',editable=False,focused=False,bounds=[900,2100,1000,2200])])
if req.pop('fixtureTimeout',False):c.execute.side_effect=ControllerError('ADB_TIMEOUT','fixture')
r=response(req,lambda:c)
print(json.dumps(dict(reply=r,taps=c.execute.call_count,texts=c._portal_input.call_count),ensure_ascii=False))`;
class PythonTransport extends Controller {
  requests: any[] = [];
  taps = 0;
  texts = 0;
  timeout = false;
  button = false;
  constructor(config: () => Config) {
    super(config);
  }
  override async call<T>(method: string, params: Record<string, unknown>): Promise<T> {
    this.requests.push({ method, params });
    const p = spawnSync(python, ['-c', script], {
      cwd: process.cwd(),
      input: JSON.stringify({
        id: 1,
        method,
        params,
        fixtureTimeout: this.timeout,
        fixtureButton: this.button,
      }),
      encoding: 'utf8',
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    assert.equal(p.status, 0, p.stderr);
    const r = JSON.parse(p.stdout);
    this.taps += r.taps;
    this.texts += r.texts;
    if (!r.reply.ok)
      throw Object.assign(new Error(r.reply.error.message), {
        code: r.reply.error.code,
        ...(typeof r.reply.error.dispatched === 'boolean'
          ? { dispatched: r.reply.error.dispatched }
          : {}),
      });
    return r.reply.result;
  }
}
const screen = (): Observation => ({
  serial: 'FIXTURE',
  connected: true,
  package: 'com.tencent.mm',
  battery: 90,
  temperature: 25,
  width: 1080,
  height: 2408,
  ui: [],
  observedAt: new Date().toISOString(),
  fingerprint: 'canvas',
});
function fixture(action: any) {
  const dir = mkdtempSync(join(tmpdir(), 'free-send-')),
    store = new Store(dir);
  store.saveConfig({
    ...defaultConfig,
    serial: 'FIXTURE',
    freeRoam: true,
    dataConsent: true,
    dedicatedDeviceConfirmed: true,
    models: { planning: { provider: 'fixture', model: 'brain' }, vision: null, summary: null },
  });
  store.set('maintenanceDay', new Date().toISOString().slice(0, 10));
  store.set('lastBackup', new Date().toISOString());
  const transport = new PythonTransport(() => store.config());
  const prompts: string[] = [];
  const runtime = new Runtime(
    store,
    {
      status: async () => screen(),
      observe: async () => screen(),
      execute: async () => {
        throw Error('unexpected bypass of send adapter');
      },
      semanticSend: transport.semanticSend.bind(transport),
      abort() {},
    },
    {
      catalog: () => [],
      resolve: () => null,
      visionReady: () => false,
      generate: async (input) => {
        prompts.push(input.prompt);
        return {
          text: JSON.stringify({ reason: '按当前画面发送', outcome: 'continue', action }),
          inputTokens: 1,
          outputTokens: 1,
          usageKnown: true,
        };
      },
    },
  );
  return {
    store,
    runtime,
    transport,
    prompts,
    async close() {
      await runtime.dispose();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
test('actual Runtime -> Controller -> Python accepts canvas send without conversation id/title/proof and taps exactly once', async () => {
  const f = fixture({ kind: 'send_chat', focus: { x: 980, y: 2200 } });
  try {
    f.runtime.control('running');
    await f.runtime.tick();
    assert.equal(f.transport.taps, 1);
    assert.equal(f.transport.texts, 0);
    assert.equal(f.transport.requests[0].params.freeRoam, true);
    assert.equal(f.transport.requests[0].params.expectedConversationTitle, undefined);
    const a = f.runtime.snapshot().executionProgress.attempts[0];
    assert.equal(a.stage, 'ACKNOWLEDGED');
    assert.equal(a.dispatched, true);
    assert.equal(a.commandAcknowledged, true);
    assert.equal(f.runtime.executionProgress.attempts()[0].goalAchieved, false);
    assert.equal(f.runtime.executionProgress.attempts()[0].businessEvidence, undefined);
    const result = f.store.events(40).find((e) => e.kind === 'action-result')!;
    assert.equal(result.data.result.deliveryVerified, false);
    assert.equal(
      f.store.events(40).some((e) => e.kind === 'runtime-error'),
      false,
    );
    assert.match(f.prompts[0], /conversationId\?/);
    assert.equal(
      f.runtime.livedMemory.context(screen(), null).recent.at(-1)?.actionKind,
      'send_chat',
    );
  } finally {
    await f.close();
  }
});
test('old send_chat with unknown id resolves a real send node rather than sending empty title to strict path', async () => {
  const f = fixture({
    kind: 'send_chat',
    conversationId: 'unregistered:chat',
    expectedText: '你好',
  });
  f.transport.button = true;
  try {
    f.runtime.control('running');
    await f.runtime.tick();
    assert.equal(f.transport.taps, 1);
    const attempt = f.runtime.snapshot().executionProgress.attempts[0];
    assert.equal(attempt.stage, 'ACKNOWLEDGED');
    assert.equal(attempt.commandAcknowledged, true);
    assert.equal(attempt.dispatched, true);
    assert.equal(f.runtime.executionProgress.attempts()[0].goalAchieved, false);
    assert.equal(f.runtime.executionProgress.attempts()[0].businessEvidence, undefined);
  } finally {
    await f.close();
  }
});
test('canvas missing target is an ordinary no-dispatch result with coordinates guidance, not a runtime title exception', async () => {
  const f = fixture({ kind: 'send_chat', conversationId: 'missing', expectedText: '你好' });
  try {
    f.runtime.control('running');
    await f.runtime.tick();
    assert.equal(f.transport.taps, 0);
    assert.equal(f.runtime.snapshot().executionProgress.attempts[0].stage, 'NOT_DISPATCHED');
    assert.equal(
      f.store.events(40).some((e) => e.kind === 'runtime-error'),
      false,
    );
    assert.match(f.runtime.reason, /发送按钮|坐标/);
  } finally {
    await f.close();
  }
});
test('timeout remains uncertain and adapter never auto replays send', async () => {
  const f = fixture({ kind: 'send_chat', expectedText: '你好', focus: { x: 980, y: 2200 } });
  f.transport.timeout = true;
  try {
    f.runtime.control('running');
    await f.runtime.tick();
    assert.equal(f.transport.taps, 1);
    const attempt = f.runtime.snapshot().executionProgress.attempts[0];
    assert.equal(attempt.stage, 'SUBMITTED');
    assert.equal(attempt.dispatched, null);
    assert.equal(attempt.commandAcknowledged, false);
    assert.equal(f.runtime.executionProgress.attempts()[0].goalAchieved, false);
    assert.equal(f.runtime.executionProgress.attempts()[0].businessEvidence, undefined);
    const uncertain = f.store.events(40).find((e) => e.kind === 'command-dispatch-uncertain')!;
    assert.equal(uncertain.data.outcomeVerified, false);
    assert.equal(uncertain.data.dispatched, null);
    assert.equal(
      f.store.events(40).some((e) => e.kind === 'runtime-error'),
      false,
    );
  } finally {
    await f.close();
  }
});
test('free mode remains authoritative when everyday and auto-message switches are off', async () => {
  const f = fixture({ kind: 'send_chat', focus: { x: 980, y: 2200 } });
  try {
    f.store.saveConfig({
      ...f.store.config(),
      everydayActions: false,
      allowAutoMessages: false,
      allowVisualActions: false,
    });
    f.runtime.control('running');
    await f.runtime.tick();
    assert.equal(f.transport.taps, 1);
  } finally {
    await f.close();
  }
});
test('send adapter mode comes from configuration rather than request flags', async () => {
  const c = new PythonTransport(() => ({ ...defaultConfig, serial: 'FIXTURE', freeRoam: true }));
  await c.semanticSend({
    expectedPackage: 'com.tencent.mm',
    focus: { x: 980, y: 2200 },
    freeRoam: false,
  });
  assert.equal(c.requests[0].params.freeRoam, true);
  assert.equal(c.taps, 1);
  const normal = new PythonTransport(() => ({
    ...defaultConfig,
    serial: 'FIXTURE',
    freeRoam: false,
  }));
  await assert.rejects(
    normal.semanticSend({ expectedPackage: 'com.tencent.mm', expectedText: 'hi', freeRoam: true }),
  );
  assert.equal(normal.requests[0].params.freeRoam, false);
  assert.equal(normal.taps, 0);
});
test('pre-dispatch validation exception is marked not dispatched and normal mode remains strict', async () => {
  const c = new PythonTransport(() => ({ ...defaultConfig, serial: 'FIXTURE' }));
  await assert.rejects(
    c.semanticSend({
      expectedPackage: 'com.tencent.mm',
      expectedConversationTitle: '',
      expectedText: '你好',
    }),
    (e) => (e as any).code === 'INVALID_PARAMS' && (e as any).dispatched === false,
  );
  assert.equal(c.taps, 0);
  assert.throws(() => parseAction({ kind: 'send_chat', expectedText: 'hi' }));
  const free = { kind: 'send_chat', expectedText: 'hi', focus: { x: 100, y: 200 } };
  assert.deepEqual((parseAction as any)(free, true), free);
});
