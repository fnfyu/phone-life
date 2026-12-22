// Read-only route diagnostic: no authentication, device, model, or config mutation.
const base = process.argv[2] ?? 'http://127.0.0.1:19387';
const target = new URL('/phone-life/config', base);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname)) throw new Error('Use the existing loopback Host');
const response = await fetch(target, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ type: 'client-request', rpcId: 'phone-life-route-check', method: 'config', payload: {} }),
  signal: AbortSignal.timeout(5000), redirect: 'manual',
});
await response.body?.cancel();
console.log(`POST ${target.pathname}: HTTP ${response.status}`);
if (response.status !== 401) throw new Error(`Expected authentication rejection (401) from registered Phone Life route; got ${response.status}`);
console.log('Phone Life route is mounted and authentication is enforced.');
