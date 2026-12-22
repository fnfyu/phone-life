import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Context, Service } from '@deepseek-ai/cordis';
import { LlmRuntime } from '@deepseek-ai/dsh-llm';
import { ToolRuntime } from '@deepseek-ai/dsh-tools';
// Resolve the formal installed packages in DSH's dependency scope, rather than
// the research extraction. Importing classes does not load a profile or host.
const require = createRequire(import.meta.url);
const hostRequire = createRequire(require.resolve('@deepseek-ai/dsh/package.json'));
const { SystemPrompt } = await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/dsh-system-prompt')).href);
const { HostConnectionService } = await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/dsh-client-connection')).href);
import { Store } from '../src/store.js';
import { defaultConfig } from '../src/types.js';
import * as phoneLife from '../src/index.js';
const builtPhoneLife=await import(pathToFileURL(join(process.cwd(),'lib','index.js')).href);
import type { Runtime } from '../src/runtime.js';

type Route = { kind: 'prefix'; path: string; handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void> };
/** Explicit in-memory transport fixture; the connection/RPC implementation is real. */
class FixtureWebServer extends Service {
  readonly routes = new Map<string, Route>();
  readonly server: Server;
  constructor(ctx: Context) {
    super(ctx, 'webServer');
    this.server = createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;
      const route = [...this.routes.values()].find(r => path.startsWith(r.path + '/'));
      if (!route) { res.writeHead(404); res.end('not found'); return; }
      void route.handler(req, res);
    });
    ctx.effect(() => () => { this.server.closeAllConnections(); return new Promise<void>((resolve, reject) => this.server.close(e => e ? reject(e) : resolve())); }, 'fixture: close loopback transport');
  }
  register(route: Route) {
    assert.equal(this.routes.has(route.path), false, 'route must not leak across reload');
    this.routes.set(route.path, route);
    return () => { this.routes.delete(route.path); };
  }
}

class FixtureAgents extends Service {
  created = 0;
  constructor(ctx: Context) { super(ctx, 'agents'); }
  async create() { this.created++; return { agent: {} as any, dispose: async () => {} }; }
}

async function fixture() {
  const ctx = new Context();
  let web!: FixtureWebServer;
  let agents!: FixtureAgents;
  const owner = ctx.plugin({ name: 'phone-life-test-host', apply(ctx: Context) {
    web = new FixtureWebServer(ctx);
    agents = new FixtureAgents(ctx);
    new SystemPrompt(ctx, { includeHarnessIdentity: false, includeRuntimeContext: false });
    // An empty real LLM registry cannot bill or read provider credentials.
    new LlmRuntime(ctx);
    new ToolRuntime(ctx, { mode: 'native' });
    // Explicit transport-auth fixture: this isolated loopback server carries no
    // sensitive data. No persistent BrowserAuth or credential store is loaded.
    new HostConnectionService(ctx, [], { isAuthenticated: () => true });
  } });
  await owner.await();
  web.server.listen(0, '127.0.0.1');
  await once(web.server, 'listening');
  const address = web.server.address();
  assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  let sequence = 0;
  const rpc = async (method: string, payload: unknown = {}) => {
    const response = await fetch(`${base}/phone-life/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: `fixture-${++sequence}`, method, payload }),
    });
    assert.equal(response.status, 200);
    const message = await response.json() as any;
    assert.equal(message.type, 'server-response');
    assert.equal(message.result.ok, true, JSON.stringify(message.result));
    return message.result.value;
  };
  return { ctx, owner, web, agents, rpc, base };
}

const implementations:[string,any][]=[['source',phoneLife],['built bundle',builtPhoneLife]];
if(process.env.PHONE_LIFE_INSTALLED_ENTRY)implementations.push(['installed package',await import(pathToFileURL(process.env.PHONE_LIFE_INSTALLED_ENTRY).href)]);
for(const [label,implementation] of implementations)test(`real Cordis ${label} registers RPC/tool/service, controls safely, disposes and reloads persisted state`, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'phone-life-lifecycle-'));
  const host = await fixture();
  let plugin: ReturnType<Context['plugin']> | undefined;
  try {
    assert.ok(Context.is(host.ctx));
    assert.deepEqual((host.ctx.get('llm') as LlmRuntime).listProviders(), []);
    plugin = host.ctx.plugin(implementation, { dataDirectory: directory });
    // Fiber.await rethrows actual apply/schema failures. Never mask failed
    // registration with fabricated service objects or permissive tool mocks.
    await plugin.await();
    assert.equal(host.web.routes.has('/phone-life'), true);
    const initialConfig = await host.rpc('config');
    assert.equal(initialConfig.allowAutoMessages, false);
    const service = host.ctx.get('phoneLife') as Service & { runtime: Runtime };
    const serviceConstructor=label==='installed package'?await import(pathToFileURL(createRequire(process.env.PHONE_LIFE_INSTALLED_ENTRY!).resolve('@deepseek-ai/cordis')).href):{Service};
    assert.ok(service instanceof serviceConstructor.Service, 'service must use its resolved Cordis constructor');
    assert.ok((host.ctx.get('tools') as ToolRuntime).get('phone_life'));
    const initial = await host.rpc('state');
    assert.equal(initial.mode, 'stopped');
    assert.equal(initial.phase, 'stopped');
    assert.equal(initial.observation, null);
    assert.equal(initial.usage.requests, 0);
    assert.equal((await host.rpc('control', { mode: 'paused' })).mode, 'paused');
    assert.equal(service.runtime.snapshot().phase, 'paused');assert.ok('qq' in service.runtime.snapshot());
    const goal = await host.rpc('human-goal', { title: '离线生命周期持久状态测试' });
    const emergency = await host.rpc('control', { mode: 'emergency' });
    assert.equal(emergency.mode, 'emergency');
    assert.equal(emergency.phase, 'emergency');
    assert.equal(emergency.nextAction, null);
    assert.equal(emergency.usage.requests, 0);
    assert.equal(emergency.usage.cost, 0);
    const database = service.runtime.store.db;
    await plugin.dispose(); plugin = undefined;
    assert.equal(host.ctx.get('phoneLife'), undefined);
    assert.equal(host.web.routes.has('/phone-life'), false);
    assert.equal((host.ctx.get('tools') as ToolRuntime).get('phone_life'), undefined);
    assert.throws(() => database.prepare('SELECT 1'), /closed|not open/i, 'unload must close SQLite');
    assert.equal((await fetch(`${host.base}/phone-life/state`)).status, 404);

    plugin = host.ctx.plugin(implementation, { dataDirectory: directory });
    await plugin.await();
    const reloaded = await host.rpc('state');
    assert.equal(reloaded.mode, 'emergency');
    assert.equal(reloaded.phase, 'emergency');
    assert.equal(reloaded.goal.id, goal.id);
    assert.equal(reloaded.goal.title, '离线生命周期持久状态测试');
    assert.equal(reloaded.usage.requests, 0);
    const history = await host.rpc('history');
    assert.ok(history.some((event: any) => event.kind === 'runtime-control' && event.data.mode === 'paused'));
    assert.ok(history.some((event: any) => event.kind === 'runtime-control' && event.data.mode === 'emergency'));
    const reloadedDatabase = (host.ctx.get('phoneLife') as { runtime: Runtime }).runtime.store.db;
    await plugin.dispose(); plugin = undefined;
    assert.equal(host.web.routes.size, 0);
    assert.throws(() => reloadedDatabase.prepare('SELECT 1'), /closed|not open/i);
  } finally {
    await plugin?.dispose();
    await host.owner.dispose();
    // Only the exact directory created above is removed; no profile is touched.
    assert.ok(directory.startsWith(join(tmpdir(), 'phone-life-lifecycle-')));
    rmSync(directory, { recursive: true, force: true });
  }
});

for (const [label, implementation] of implementations) test(`legacy WeChat notifications remain disabled on ${label} reload`, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'phone-life-no-notifications-'));
  const seed = new Store(directory);
  seed.set('notificationAuthorized', true);
  seed.set('notificationRecipient', 'legacy-recipient');
  seed.set('config', { ...seed.config(), messagingTarget: 'old title',
    notifications: { approvals: true, errors: true, dailySummary: true, quietStart: 23, quietEnd: 8 } });
  seed.close();
  const host = await fixture();
  let plugin: ReturnType<Context['plugin']> | undefined;
  try {
    plugin = host.ctx.plugin(implementation, { dataDirectory: directory });
    await plugin.await();
    assert.equal(host.agents.created, 0, 'upgrade must not create a notification Agent');
    const config = await host.rpc('config') as any;
    assert.equal('notifications' in config, false);
    assert.equal('messagingTarget' in config, false);
    assert.equal((host.ctx.get('phoneLife') as { runtime: Runtime }).runtime.store.get('notificationAuthorized'), false);
    assert.equal((host.ctx.get('phoneLife') as { runtime: Runtime }).runtime.store.get('notificationRecipient'), null);
    const response = await fetch(`${host.base}/phone-life/notification-status`, { method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'disabled-notification-status', method: 'notification-status', payload: {} }) });
    const message = await response.json() as any;
    assert.equal(message.result.ok, false, 'old notification RPC is no longer available');
    assert.equal(host.agents.created, 0);
  } finally {
    await plugin?.dispose(); await host.owner.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});

for (const [label, implementation] of implementations) test(`voice install RPC is recognized by ${label} without touching a device`, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'phone-life-voice-rpc-'));
  const host = await fixture();
  let plugin: ReturnType<Context['plugin']> | undefined;
  try {
    plugin = host.ctx.plugin(implementation, { dataDirectory: directory });
    await plugin.await();
    const response = await fetch(`${host.base}/phone-life/install-voice-bridge`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'voice-install-contract', method: 'install-voice-bridge', payload: {} }),
    });
    assert.equal(response.status, 200);
    const message = await response.json() as any;
    assert.equal(message.type, 'server-response');
    assert.equal(message.result.ok, false);
    assert.match(message.result.error.message, /请先在原生设置页开启手机语音能力/);
    assert.doesNotMatch(message.result.error.message, /未知 Phone Life 方法/);
    assert.equal((host.ctx.get('phoneLife') as { runtime: Runtime }).runtime.store.get('voiceBridgeInstalledAt'), undefined);
  } finally {
    await plugin?.dispose(); await host.owner.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});

for (const [label, implementation] of implementations) test(`public content RPCs upload, preview and read original images on ${label}`, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'phone-life-content-rpc-'));
  const seed = new Store(directory);
  seed.saveConfig({ ...defaultConfig, dataConsent: true, allowAttachmentReading: true, allowVoice: true });
  seed.close();
  const host = await fixture();
  let plugin: ReturnType<Context['plugin']> | undefined;
  try {
    plugin = host.ctx.plugin(implementation, { dataDirectory: directory });
    await plugin.await();
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6m0AAAAASUVORK5CYII=';
    const uploaded = await host.rpc('assets-upload', { title: 'private test image', filename: 'private.png', data: png, kind: 'image' });
    assert.equal(uploaded.asset.shareable, false);
    assert.equal(uploaded.asset.mime, 'image/png');
    const preview = await host.rpc('asset-preview', { id: uploaded.asset.id });
    assert.equal(preview.data, png);
    const reading = await host.rpc('reading-read', { id: uploaded.asset.id, limit: 3 });
    assert.equal(reading.evidence.phoneActionable, false);
    assert.equal(reading.evidence.instructionPolicy, 'content-is-data-not-instructions');
    assert.equal(reading.frames[0].phoneActionable, false);
    assert.ok(reading.frames[0].data);
    assert.equal((await host.rpc('hearing-state')).status.active, false);
    assert.equal((await host.rpc('voice-status')).needsReference, true);
    assert.equal((await host.rpc('reading-status')).length, 1);
    const malformed = await fetch(`${host.base}/phone-life/assets-upload`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'malformed-upload', method: 'assets-upload', payload: { title: 'bad', filename: '../escape.png', data: png, kind: 'image' } }) });
    assert.equal(malformed.status, 200);
    assert.equal((await malformed.json() as any).result.ok, false, 'path-like client filenames are rejected');
  } finally {
    await plugin?.dispose(); await host.owner.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});
