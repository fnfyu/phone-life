import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deflateSync, crc32 } from 'node:zlib';
import { AGY_PROVIDER_ID, AgySubscriptionModel } from '../src/agy-model.js';
import { ModelCallError } from '../src/model.js';
import { ModelResponseFormatError, validateMemorySummary } from '../src/model-response.js';
import { Store } from '../src/store.js';

function makePngBase64(): string {
  const chunk = (name: string, data: Buffer) => {
    const size = Buffer.alloc(4);
    const type = Buffer.from(name);
    const crc = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(Buffer.concat([type, data])));
    return Buffer.concat([size, type, data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0]))),
    chunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

const PNG_B64 = makePngBase64();

function createFakeAgyExecutable(dir: string): string {
  const serverPath = join(dir, 'fake-agy-acp.mjs');
  const script = `
import { createInterface } from 'node:readline';

let seq = 0;
const sessions = new Map();
const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n');

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) {
    if (m.method === 'session/cancel') {
      const s = sessions.get(m.params?.sessionId);
      if (s?.pendingCancel) s.pendingCancel();
    }
    return;
  }
  if (m.method === 'initialize') {
    send({
      id: m.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'Fake Antigravity ACP', version: '1.5.13-test' },
        agentCapabilities: { promptCapabilities: { image: true }, sessionCapabilities: { close: {} } },
      },
    });
    return;
  }
  if (m.method === 'session/new') {
    const sessionId = 'sess-' + (++seq);
    sessions.set(sessionId, { model: 'gemini-3.8-flash-low' });
    send({
      id: m.id,
      result: {
        sessionId,
        models: {
          availableModels: [
            { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
            { modelId: 'gemini-3.8-flash-low', name: 'Gemini 3.8 Flash (Low)' },
          ],
        },
      },
    });
    return;
  }
  if (m.method === 'session/set_model') {
    const s = sessions.get(m.params?.sessionId);
    if (s) s.model = m.params?.modelId;
    send({ id: m.id, result: {} });
    return;
  }
  if (m.method === 'session/close') {
    sessions.delete(m.params?.sessionId);
    send({ id: m.id, result: {} });
    return;
  }
  if (m.method === 'session/prompt') {
    const sessionId = m.params?.sessionId;
    const s = sessions.get(sessionId);
    const blocks = Array.isArray(m.params?.prompt) ? m.params.prompt : [];
    const textBlock = blocks.find((b) => b.type === 'text')?.text ?? '';
    const hasImage = blocks.some((b) => b.type === 'image' && b.mimeType === 'image/png' && b.data);
    if (textBlock.includes('TRIGGER_TOOL')) {
      send({
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: 'tool_call', name: 'shell' } },
      });
      send({ id: m.id, result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 2 } } });
      return;
    }
    if (textBlock.includes('TRIGGER_TRUNCATED')) {
      send({
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"cut":' } } },
      });
      send({ id: m.id, result: { stopReason: 'max_tokens', usage: { inputTokens: 15, outputTokens: 30 } } });
      return;
    }
    if (textBlock.includes('TRIGGER_QUOTA')) {
      if (textBlock.includes('TRIGGER_QUOTA_RPC')) {
        send({ id: m.id, error: { code: 8, message: 'RESOURCE_EXHAUSTED: quota has been exhausted' } });
        return;
      }
      send({
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'text',
              text: '\\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h57m46s.\\n',
            },
          },
        },
      });
      send({ id: m.id, result: { stopReason: 'end_turn' } });
      return;
    }
    if (textBlock.includes('TRIGGER_LOCATION')) {
      send({
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'text',
              text: '\\n⚠ FAILED_PRECONDITION (code 400): User location is not supported for the API use.\\n',
            },
          },
        },
      });
      send({ id: m.id, result: { stopReason: 'end_turn' } });
      return;
    }
    if (textBlock.includes('TRIGGER_UPSTREAM_ERR')) {
      send({
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'text',
              text: '\\n⚠ UNAVAILABLE (code 503): Service temporarily unavailable.\\n',
            },
          },
        },
      });
      send({ id: m.id, result: { stopReason: 'end_turn' } });
      return;
    }
    if (textBlock.includes('TRIGGER_HANG')) {
      if (s) {
        s.pendingCancel = () => {
          send({ id: m.id, result: { stopReason: 'cancelled' } });
        };
      }
      return;
    }
    // Also exercise server-to-client permission request rejection
    send({ id: 9001, method: 'session/request_permission', params: { sessionId } });
    const reply = JSON.stringify({ model: s?.model, hasImage, ok: true });
    send({
      method: 'session/update',
      params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply.slice(0, 10) } } },
    });
    send({
      method: 'session/update',
      params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply.slice(10) } } },
    });
    send({
      id: m.id,
      result: {
        stopReason: 'end_turn',
        usage: { inputTokens: 120, outputTokens: 25, cachedReadTokens: 40, thoughtTokens: 12 },
      },
    });
    return;
  }
  send({ id: m.id, error: { code: -32601, message: 'unknown method ' + m.method } });
});
`;
  writeFileSync(serverPath, script, 'utf8');
  if (process.platform === 'win32') {
    const cmdPath = join(dir, 'agy.cmd');
    writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${serverPath}" %*\r\n`, 'utf8');
    return cmdPath;
  }
  const shPath = join(dir, 'agy');
  writeFileSync(shPath, `#!/bin/sh\nexec "${process.execPath}" "${serverPath}" "$@"\n`, 'utf8');
  chmodSync(shPath, 0o755);
  return shPath;
}

async function cleanupDir(dir: string) {
  for (let i = 0; i < 6; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 80));
    }
  }
}

test('AgySubscriptionModel validates executable paths and persists configuration', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'phone-life-agy-cfg-'));
  const store = new Store(dir);
  const agy = new AgySubscriptionModel(store);
  try {
    assert.deepEqual(agy.config(), { enabled: false, executablePath: '' });
    assert.throws(() => agy.save({ enabled: true, executablePath: 'agy.exe' }), /绝对路径/);
    const wrongName = join(dir, 'not-agy.exe');
    writeFileSync(wrongName, 'stub');
    assert.throws(() => agy.save({ enabled: true, executablePath: wrongName }), /绝对路径/);
    assert.throws(
      () => agy.save({ enabled: true, executablePath: join(dir, 'missing', 'agy.exe') }),
      /绝对路径/,
    );

    const savedDisabled = agy.save({ enabled: false, executablePath: '' });
    assert.deepEqual(savedDisabled, { enabled: false, executablePath: '' });
  } finally {
    agy.dispose();
    store.close();
    await cleanupDir(dir);
  }
});

test('AgySubscriptionModel discovers models, generates multimodal replies, reports usage, and enforces tool/truncation/abort guards', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'phone-life-agy-acp-'));
  const store = new Store(dir);
  const agy = new AgySubscriptionModel(store);
  try {
    const exe = createFakeAgyExecutable(dir);
    agy.save({ enabled: true, executablePath: exe });

    const st = await agy.status();
    assert.equal(st.signedIn, true);
    assert.equal(st.modelCount, 2);
    assert.equal(st.version, '1.5.13-test');

    const catalog = await agy.catalog();
    assert.equal(catalog.length, 2);
    assert.equal(catalog[0].provider, AGY_PROVIDER_ID);
    assert.equal(catalog[0].vision, 'supported');

    const res = await agy.generate({
      selection: { provider: AGY_PROVIDER_ID, model: 'gemini-4-neon-low' },
      prompt: '描述屏幕并输出 JSON',
      screenshot: PNG_B64,
      maxOutputTokens: 256,
      signal: new AbortController().signal,
    });
    const parsed = JSON.parse(res.text);
    assert.equal(parsed.model, 'gemini-4-neon-low');
    assert.equal(parsed.hasImage, true);
    assert.equal(res.inputTokens, 120);
    assert.equal(res.outputTokens, 25);
    assert.equal(res.cachedInputTokens, 40);
    assert.equal(res.reasoningOutputTokens, 12);
    assert.equal(res.usageKnown, true);

    await assert.rejects(
      () =>
        agy.generate({
          selection: { provider: AGY_PROVIDER_ID, model: 'gemini-4-neon-low' },
          prompt: 'TRIGGER_TOOL',
          maxOutputTokens: 128,
          signal: new AbortController().signal,
        }),
      (err: unknown) => err instanceof ModelCallError && err.code === 'MODEL_RESPONSE_FORMAT',
    );

    await assert.rejects(
      () =>
        agy.generate({
          selection: { provider: AGY_PROVIDER_ID, model: 'gemini-4-neon-low' },
          prompt: 'TRIGGER_TRUNCATED',
          maxOutputTokens: 128,
          signal: new AbortController().signal,
        }),
      (err: unknown) => err instanceof ModelCallError && err.code === 'OUTPUT_TRUNCATED',
    );

    await assert.rejects(
      () =>
        agy.generate({
          selection: { provider: AGY_PROVIDER_ID, model: 'gemini-4-neon-low' },
          prompt: 'TRIGGER_QUOTA',
          maxOutputTokens: 128,
          signal: new AbortController().signal,
        }),
      (err: unknown) =>
        err instanceof ModelCallError &&
        err.code === 'QUOTA_EXCEEDED' &&
        err.usage?.usageKnown === true &&
        err.usage?.inputTokens === 0,
    );

    await assert.rejects(
      () =>
        agy.generate({
          selection: { provider: AGY_PROVIDER_ID, model: 'gemini-4-neon-low' },
          prompt: 'TRIGGER_QUOTA_RPC',
          maxOutputTokens: 128,
          signal: new AbortController().signal,
        }),
      (err: unknown) =>
        err instanceof ModelCallError &&
        err.code === 'QUOTA_EXCEEDED' &&
        /额度不足|已达上限/.test(err.message) &&
        /RESOURCE_EXHAUSTED/.test(err.message),
    );

    await assert.rejects(
      () =>
        agy.generate({
          selection: { provider: AGY_PROVIDER_ID, model: 'gemini-4-neon-low' },
          prompt: 'TRIGGER_LOCATION',
          maxOutputTokens: 128,
          signal: new AbortController().signal,
        }),
      (err: unknown) =>
        err instanceof ModelCallError &&
        err.code === 'LOCATION_UNSUPPORTED' &&
        err.message.includes('地区') &&
        err.usage?.usageKnown === true &&
        err.usage?.inputTokens === 0,
    );

    await assert.rejects(
      () =>
        agy.generate({
          selection: { provider: AGY_PROVIDER_ID, model: 'gemini-4-neon-low' },
          prompt: 'TRIGGER_UPSTREAM_ERR',
          maxOutputTokens: 128,
          signal: new AbortController().signal,
        }),
      (err: unknown) =>
        err instanceof ModelCallError &&
        err.code === 'UPSTREAM_ERROR' &&
        err.message.includes('UNAVAILABLE') &&
        err.usage?.usageKnown === true &&
        err.usage?.inputTokens === 0,
    );

    assert.throws(
      () =>
        validateMemorySummary(
          '⚠ FAILED_PRECONDITION (code 400): User location is not supported for the API use.',
        ),
      (err: unknown) => err instanceof ModelResponseFormatError,
    );
    assert.throws(
      () => validateMemorySummary('⚠ UNAVAILABLE (code 503): Service temporarily unavailable.'),
      (err: unknown) => err instanceof ModelResponseFormatError,
    );

    const abortController = new AbortController();
    const pendingAbort = agy.generate({
      selection: { provider: AGY_PROVIDER_ID, model: 'gemini-4-neon-low' },
      prompt: 'TRIGGER_HANG',
      maxOutputTokens: 128,
      signal: abortController.signal,
    });
    setTimeout(() => abortController.abort(), 80);
    await assert.rejects(
      () => pendingAbort,
      (err: unknown) => err instanceof ModelCallError && err.code === 'ABORTED',
    );

    const testResult = await agy.testConnection(undefined, new AbortController().signal);
    assert.equal(testResult.ok, true);
    assert.equal(testResult.model, 'gemini-3.8-flash-low');
    assert.equal(testResult.supportsImagesTested, true);
    assert.equal(testResult.usageKnown, true);
  } finally {
    agy.dispose();
    store.close();
    await cleanupDir(dir);
  }
});
