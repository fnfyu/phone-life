import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { DirectModel, ProviderSettings } from '../src/direct-model.js';
import {
  API_SUBSCRIPTION_PROVIDER_ID,
  ApiSubscriptionModel,
  validateApiSubscription,
} from '../src/api-subscription.js';

type CatalogRow = { id: string; name?: string; input?: string[] };

test('API subscription discovers models with API Key + URL, reuses saved keys, and reports detailed usage', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'phone-api-subscription-'));
  const store = new Store(dir);
  let catalog: Array<CatalogRow | string> = [
    { id: 'deepseek-official/deepseek-flash', name: 'DeepSeek Flash', input: ['text', 'image'] },
    { id: 'qwen/text-only' },
    'plain-model',
    { id: 'deepseek-official/deepseek-flash', name: 'duplicate' },
    { id: 'bad\nid' },
  ];
  const listRequests: Array<string | undefined> = [];
  const chatRequests: any[] = [];
  let validKey = 'saved-key';
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/models') {
      listRequests.push(req.headers.authorization);
      if (req.headers.authorization !== 'Bearer ' + validKey) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: { message: 'bad key' } }));
        return;
      }
      res.end(JSON.stringify({ object: 'list', data: catalog }));
      return;
    }
    if (req.url === '/v1/chat/completions') {
      let raw = '';
      for await (const part of req) raw += part;
      chatRequests.push({ authorization: req.headers.authorization, body: JSON.parse(raw) });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }],
          usage: {
            prompt_tokens: 12,
            completion_tokens: 5,
            prompt_tokens_details: { cached_tokens: 3 },
            completion_tokens_details: { reasoning_tokens: 2 },
          },
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: { message: 'missing fixture route' } }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const endpoint = 'http://127.0.0.1:' + address.port + '/v1/';
  const settings = new ProviderSettings(store);
  const api = new DirectModel(settings);
  const subscription = new ApiSubscriptionModel(store, api);
  try {
    const saved = subscription.save({
      enabled: true,
      endpoint,
      apiKeyEnv: '',
      timeoutMs: 5000,
      apiKey: 'saved-key',
    });
    assert.equal(saved.endpoint, endpoint.replace(/\/$/, ''));
    assert.equal(Object.hasOwn(saved, 'apiKey'), false);
    assert.equal(listRequests.length, 0, 'saving configuration does not call the upstream');
    assert.equal(existsSync(join(dir, 'api-subscription-key.json')), true);

    const initial = await subscription.status();
    assert.equal(initial.keySource, 'saved');
    assert.equal(initial.hasApiKey, true);
    assert.equal(initial.error, undefined);
    assert.deepEqual(initial.models.map((m) => m.model), [
      'deepseek-official/deepseek-flash',
      'qwen/text-only',
      'plain-model',
    ]);
    assert.equal(initial.models[0].provider, API_SUBSCRIPTION_PROVIDER_ID);
    assert.equal(initial.models[0].name, 'DeepSeek Flash');
    assert.equal(initial.models[0].vision, 'supported');
    assert.equal(initial.models[1].vision, 'unsupported');
    assert.equal(listRequests[0], 'Bearer saved-key');
    assert.equal(JSON.stringify(initial).includes('saved-key'), false, 'public status never returns the key');

    const cached = await subscription.catalog();
    assert.equal(cached.length, 3);
    assert.equal(listRequests.length, 1, 'catalog reuses the discovered model list');

    const result = await subscription.generate({
      selection: { provider: API_SUBSCRIPTION_PROVIDER_ID, model: 'deepseek-official/deepseek-flash' },
      prompt: '只回复 OK',
      maxOutputTokens: 64,
      signal: new AbortController().signal,
      jsonOnly: false,
    });
    assert.equal(result.text, 'OK');
    assert.equal(result.inputTokens, 12);
    assert.equal(result.outputTokens, 5);
    assert.equal(result.usageKnown, true);
    assert.equal(result.cachedInputTokens, 3);
    assert.equal(result.reasoningOutputTokens, 2);
    assert.equal(chatRequests[0].authorization, 'Bearer saved-key');
    assert.equal(chatRequests[0].body.model, 'deepseek-official/deepseek-flash');
    assert.equal(chatRequests[0].body.stream, false);
    assert.equal(chatRequests[0].body.max_tokens, 64);

    catalog = [{ id: 'new-model', name: 'New Model', input: ['text'] }];
    subscription.save({ ...saved, enabled: true });
    assert.equal(existsSync(join(dir, 'api-subscription-key.json')), true);
    const refreshed = await subscription.status();
    assert.deepEqual(refreshed.models.map((m) => m.model), ['new-model']);
    assert.equal(listRequests[1], 'Bearer saved-key');
    await assert.rejects(
      subscription.generate({
        selection: { provider: API_SUBSCRIPTION_PROVIDER_ID, model: 'deepseek-official/deepseek-flash' },
        prompt: '旧模型',
        maxOutputTokens: 64,
        signal: new AbortController().signal,
      }),
      { code: 'UNKNOWN_MODEL' },
    );

    validKey = 'changed-upstream-key';
    const rejected = await subscription.status();
    assert.match(rejected.error ?? '', /HTTP 401/);
    assert.equal(JSON.stringify(rejected).includes('saved-key'), false);

    subscription.save({ ...saved, clearApiKey: true });
    assert.equal(existsSync(join(dir, 'api-subscription-key.json')), false);
    const missing = await subscription.status();
    assert.equal(missing.hasApiKey, false);
    assert.match(missing.error ?? '', /401|密钥/);
  } finally {
    subscription.dispose();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('API subscription recognises the local Get It For Free gateway and uses its installed key without copying it into Phone Life', async () => {
  const root = mkdtempSync(join(tmpdir(), 'phone-api-gateway-'));
  const previousHome = process.env.DSH_HOME;
  const seen: Array<string | undefined> = [];
  const server = createServer(async (req, res) => {
    seen.push(req.headers.authorization);
    res.setHeader('Content-Type', 'application/json');
    if (req.headers.authorization !== 'Bearer gateway-auto-key') {
      res.statusCode = 401;
      res.end(JSON.stringify({ error: { message: 'missing or invalid API key' } }));
      return;
    }
    if (req.url === '/v1/models') {
      res.end(
        JSON.stringify({
          object: 'list',
          data: [
            {
              id: 'deepseek-official/deepseek-flash',
              object: 'model',
              owned_by: 'get-it-for-free',
              name: 'DeepSeek-V4.1-Flash',
              input: ['text', 'image'],
            },
            { id: 'qwenwork/qwen4-max', name: 'Qwen4-Max', input: ['text'] },
          ],
        }),
      );
      return;
    }
    if (req.url === '/v1/chat/completions') {
      for await (const _part of req) {}
      res.end(
        JSON.stringify({
          choices: [{ message: { content: '来自插件网关' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 21, completion_tokens: 6 },
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const dsh = join(root, 'dsh-home');
  mkdirSync(join(dsh, 'get-it-for-free'), { recursive: true });
  mkdirSync(join(dsh, 'openai-gateway'), { recursive: true });
  writeFileSync(join(dsh, 'get-it-for-free', 'settings.json'), JSON.stringify({ forward: { enabled: true, port: address.port } }));
  writeFileSync(join(dsh, 'openai-gateway', 'api-key'), 'gateway-auto-key\n');
  const data = join(root, 'phone-data');
  const store = new Store(data);
  const subscription = new ApiSubscriptionModel(store, new DirectModel(new ProviderSettings(store)));
  try {
    process.env.DSH_HOME = dsh;
    const endpoint = 'http://127.0.0.1:' + address.port + '/v1';
    subscription.save({ enabled: true, endpoint, apiKeyEnv: '', timeoutMs: 5000 });
    const status = await subscription.status();
    assert.equal(status.gatewayEndpoint, endpoint);
    assert.equal(status.gatewayAvailable, true);
    assert.equal(status.keySource, 'get-it-for-free');
    assert.equal(status.hasApiKey, true);
    assert.equal(status.error, undefined);
    assert.equal(status.models.length, 2);
    assert.equal(status.models[0].name, 'DeepSeek-V4.1-Flash');
    assert.equal(existsSync(join(data, 'api-subscription-key.json')), false);
    const result = await subscription.generate({
      selection: { provider: API_SUBSCRIPTION_PROVIDER_ID, model: 'deepseek-official/deepseek-flash' },
      prompt: '你好',
      maxOutputTokens: 64,
      signal: new AbortController().signal,
    });
    assert.equal(result.text, '来自插件网关');
    assert.equal(result.inputTokens, 21);
    assert.ok(seen.length >= 2 && seen.every((value) => value === 'Bearer gateway-auto-key'));
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    subscription.dispose();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('API subscription validation restricts URLs and credentials like direct model connections', () => {
  const base = { enabled: true, endpoint: 'https://api.example.test/v1/', apiKeyEnv: '', timeoutMs: 5000 };
  assert.equal(validateApiSubscription(base).endpoint, 'https://api.example.test/v1');
  assert.throws(() => validateApiSubscription({ ...base, endpoint: 'http://api.example.test/v1' }), /HTTPS/);
  assert.throws(() => validateApiSubscription({ ...base, endpoint: 'https://user:pass@api.example.test/v1' }), /不可带密钥/);
  assert.throws(() => validateApiSubscription({ ...base, endpoint: 'https://api.example.test/v1?key=x' }), /查询/);
  assert.throws(() => validateApiSubscription({ ...base, apiKey: ' padded ' }), /密钥格式/);
  assert.throws(() => validateApiSubscription({ ...base, timeoutMs: 999 }), /超时/);
  assert.equal(
    validateApiSubscription({ ...base, endpoint: 'http://127.0.0.1:8326/v1', apiKeyEnv: 'PHONE_TEST_KEY' }).apiKeyEnv,
    'PHONE_TEST_KEY',
  );
});
