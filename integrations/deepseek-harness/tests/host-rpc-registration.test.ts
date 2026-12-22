import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';

// Resolve complete installed dependencies; the research extraction omits some
// transitive packages. The installed Cordis, Connection and WebServer bundles
// have been byte-compared with that extraction and are identical.
const require = createRequire(import.meta.url);
const hostRequire = createRequire(require.resolve('@deepseek-ai/dsh/package.json'));
const load = (name: string) => import(pathToFileURL(hostRequire.resolve(name)).href);
const { Context } = await load('@deepseek-ai/cordis');
const { WebServer } = await load('@deepseek-ai/dsh-host-webserver');
const installedConnectionEntry = hostRequire.resolve('@deepseek-ai/dsh-client-connection');
const selectedEntry = process.env.PHONE_LIFE_CONNECTION_ENTRY;
async function loadConnection() {
  if (!selectedEntry || selectedEntry === 'installed') return load('@deepseek-ai/dsh-client-connection');
  // An ASAR extraction can omit transitive dependencies. Load its exact source
  // with dependencies resolved from the complete installed Connection package.
  const dependencyRequire = createRequire(installedConnectionEntry);
  const source = (await readFile(selectedEntry, 'utf8')).replace(
    /\bfrom\s+(["'])([^"']+)\1/g,
    (statement, quote: string, specifier: string) => specifier.startsWith('node:') ? statement
      : `from ${quote}${pathToFileURL(dependencyRequire.resolve(specifier)).href}${quote}`,
  );
  return import(`data:text/javascript;base64,${Buffer.from(source + '\n//# sourceURL=phone-life-host-connection-candidate.js').toString('base64')}`);
}
const { HostConnectionService } = await loadConnection();
const frontendStatic = await load('@deepseek-ai/dsh-host-frontend-static');

test('custom RPC mounts on a sibling WebServer, authenticates, remounts and disposes', {
  skip: !selectedEntry && 'Opt in with PHONE_LIFE_CONNECTION_ENTRY=installed or an extracted Host Connection entry',
}, async () => {
  const ctx = new Context();
  let authenticated = false;
  const startWeb = () => ctx.plugin(WebServer, { host: '127.0.0.1', port: 0, compression: 'none' });
  let web = startWeb();
  let connection: any;
  let fallback: any;
  let rpc: any;
  let disposeChannel: any;
  let registerChannel: any;
  const settle = () => Promise.all([...ctx.registry.values()].flatMap((runtime: any) =>
    [...runtime.fibers].map((fiber: any) => fiber.await())));
  try {
    await web.await();
    // Deliberately separate provider fibers, as in the real Host composition.
    // Do not inject webServer here: production Connection only injects credentials.
    connection = ctx.plugin({ name: 'isolated-connection', apply(c: any) {
      new HostConnectionService(c, [], { isAuthenticated: () => authenticated });
    } });
    await connection.await();
    fallback = ctx.plugin(frontendStatic, { distIndex: 'unused-isolated-dist/index.html' });
    await fallback.await();
    const post = async () => fetch(`http://127.0.0.1:${ctx.get('webServer').port}/phone-life/config`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'isolated-config', method: 'config', payload: {} }),
    });
    // This is the actual shipped static fallback's exact failure signature.
    assert.equal((await post()).status, 405);
    rpc = ctx.plugin({ name: 'isolated-phone-life-rpc', inject: ['connection'], apply(c: any) {
      registerChannel = () => c.get('connection').rpc.handle('/phone-life', async (method: string) => {
        assert.equal(method, 'config');
        return { ok: true, value: { fixture: true } };
      });
      disposeChannel = registerChannel();
    } });
    await rpc.await();
    await settle();
    assert.equal((await post()).status, 401, 'a mounted channel must apply Connection authentication');
    authenticated = true;
    const response = await post();
    assert.equal(response.status, 200, 'config RPC must not fall through to static 405');
    assert.deepEqual(await response.json(), {
      type: 'server-response', rpcId: 'isolated-config', result: { ok: true, value: { fixture: true } },
    });
    assert.equal(typeof disposeChannel, 'function', 'rpc.handle must preserve its callable disposer contract');
    await disposeChannel();
    assert.equal((await post()).status, 405, 'the direct channel disposer must release its route');
    disposeChannel = registerChannel();
    await settle();
    assert.equal((await post()).status, 200, 'the active owner can register the channel again');
    const originalOperatorId = ctx.get('connection').operator.id;
    await web.dispose();
    web = startWeb();
    await web.await();
    await fallback.await();
    await rpc.await();
    await settle();
    assert.equal(ctx.get('connection').operator.id, originalOperatorId, 'WebServer replacement must not require replacing Connection');
    assert.equal((await post()).status, 200, 'custom RPC must remount when its HTTP carrier is replaced');
    await rpc.dispose(); rpc = undefined;
    assert.equal((await post()).status, 405, 'unloading the RPC owner must release its route');
  } finally {
    await rpc?.dispose();
    await fallback?.dispose();
    await connection?.dispose();
    await web.dispose();
  }
});

test('custom RPC can register before its WebServer carrier becomes available', {
  skip: !selectedEntry && 'Opt in with PHONE_LIFE_CONNECTION_ENTRY=installed or an extracted Host Connection entry',
}, async () => {
  const ctx = new Context();
  let web: any;
  let rpc: any;
  let disposeChannel: any;
  const connection = ctx.plugin({ name: 'late-carrier-connection', apply(c: any) {
    new HostConnectionService(c, [], { isAuthenticated: () => true });
  } });
  const settle = () => Promise.all([...ctx.registry.values()].flatMap((runtime: any) =>
    [...runtime.fibers].map((fiber: any) => fiber.await())));
  try {
    await connection.await();
    rpc = ctx.plugin({ name: 'late-carrier-rpc', inject: ['connection'], apply(c: any) {
      disposeChannel = c.get('connection').rpc.handle('/phone-life', async () => ({ ok: true, value: 'late-carrier' }));
    } });
    await rpc.await();
    await settle();
    assert.equal(typeof disposeChannel, 'function');
    assert.equal(ctx.get('webServer'), undefined);
    web = ctx.plugin(WebServer, { host: '127.0.0.1', port: 0, compression: 'none' });
    await web.await();
    await settle();
    const post = () => fetch(`http://127.0.0.1:${ctx.get('webServer').port}/phone-life/config`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'late-config', method: 'config', payload: {} }),
    });
    const response = await post();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      type: 'server-response', rpcId: 'late-config', result: { ok: true, value: 'late-carrier' },
    });
    await disposeChannel();
    assert.equal((await post()).status, 404);
  } finally {
    await rpc?.dispose();
    await connection.dispose();
    await web?.dispose();
  }
});
