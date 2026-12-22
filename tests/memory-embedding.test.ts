import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {EventEmitter} from 'node:events';
import {PassThrough, Writable} from 'node:stream';
import type {ChildProcessWithoutNullStreams} from 'node:child_process';
import {resolve, join} from 'node:path';
import {LocalMemoryEmbeddings} from '../src/memory-embedding.js';

const revision = '614241f622f53c4eeff9890bdc4f31cfecc418b3';
const modelKey = `intfloat/multilingual-e5-small@${revision}:mean-l2-e5-v1`;
const manifest = {schemaVersion: 1, ready: true, localOnly: true, modelId: 'intfloat/multilingual-e5-small',
  revision, dimensions: 384, modelKey, format: 'safetensors', pooling: 'attention-mask-mean',
  normalization: 'l2', maxTokens: 512, prefixes: {query: 'query: ', passage: 'passage: '}};
const vector = () => [1, ...Array<number>(383).fill(0)];
type Frame = Record<string, any>;
class Transport extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  requests: Frame[] = [];
  killed = false;
  respond?: (request: Frame) => void;
  stdin = new Writable({write: (chunk, _encoding, callback) => {
    const request = JSON.parse(chunk.toString()); this.requests.push(request);
    queueMicrotask(() => this.respond?.(request)); callback();
  }});
  kill() {this.killed = true; return true;}
  send(frame: Frame | string) {this.stdout.write(typeof frame === 'string' ? frame : JSON.stringify(frame) + '\n');}
  ready() {this.send({type: 'ready', protocol: 1, modelKey, dimensions: 384});}
  result(request: Frame, changes: Frame = {}) {
    this.send({type: 'result', id: request.id, modelKey, dimensions: 384,
      vectors: request.texts.map(vector), ...changes});
  }
}
class FixtureAdapter extends LocalMemoryEmbeddings {
  transport = new Transport();
  spawns = 0;
  protected override spawnWorker() {
    this.spawns++; queueMicrotask(() => this.transport.ready());
    return this.transport as unknown as ChildProcessWithoutNullStreams;
  }
}
function fixture(t: TestContext, timeoutMs = 1000, changes: Frame = {}) {
  const modelPath = resolve('synthetic-memory-fixture');
  const manifestPath = join(modelPath, 'memory-model.json');
  const originalRead = fs.readFileSync;
  const originalStat = fs.statSync;
  const read = t.mock.method(fs, 'readFileSync', (...args: any[]) => args[0] === manifestPath
    ? JSON.stringify({...manifest, ...changes}) : (originalRead as any)(...args));
  const stat = t.mock.method(fs, 'statSync', (...args: any[]) => args[0] === manifestPath
    ? {size: 1000} : (originalStat as any)(...args));
  let adapter: FixtureAdapter;
  try {adapter = new FixtureAdapter({pythonPath: process.execPath, modelPath, timeoutMs});}
  finally {read.mock.restore(); stat.mock.restore();}
  return adapter;
}

test('cold constructor is lazy and identifies exact pinned model, not directory', t => {
  const adapter = fixture(t);
  try {
    assert.deepEqual(adapter.status(), {state: 'cold', modelKey, dimensions: 384, localOnly: true});
    assert.equal(adapter.spawns, 0);
    assert.ok(adapter.modelKey.includes(revision));
  } finally {adapter.close();}
});

test('persistent transport handles query/passage, empty batches and normalized vectors', async t => {
  const adapter = fixture(t);
  adapter.transport.respond = request => adapter.transport.result(request);
  try {
    assert.deepEqual(await adapter.embed([]), []); assert.equal(adapter.spawns, 0);
    const pending = adapter.embed(['synthetic input'], undefined, 'query');
    assert.equal(adapter.status().state, 'loading');
    assert.equal((await pending)[0].length, 384);
    await adapter.embed(['synthetic passage']);
    assert.equal(adapter.spawns, 1);
    assert.equal(adapter.status().state, 'ready');
    assert.deepEqual(adapter.transport.requests.map(request => request.kind), ['query', 'passage']);
    assert.equal(adapter.transport.requests[0].texts[0], 'synthetic input');
  } finally {adapter.close();}
});

test('invalid manifests are explicitly unavailable, never lexical semantic fallback', async t => {
  const adapter = fixture(t, 1000, {revision: 'main'});
  assert.equal(adapter.status().state, 'unavailable');
  await assert.rejects(adapter.embed(['private secret']), /unavailable/);
  assert.equal(adapter.spawns, 0);
  assert.doesNotMatch(adapter.status().error!, /private secret/);
  adapter.close();
});

test('batch bounds and kind are rejected without launching worker', async t => {
  const adapter = fixture(t);
  try {
    for (const texts of [Array(129).fill('x'), ['x'.repeat(16001)], Array(128).fill('x'.repeat(3000)), [null] as any]) {
      await assert.rejects(adapter.embed(texts), /Invalid/);
    }
    await assert.rejects(adapter.embed(['x'], undefined, 'execute' as any), /Invalid/);
    assert.equal(adapter.spawns, 0);
  } finally {adapter.close();}
});

test('malformed frames, mismatched identities, row counts and vectors fail closed without echo', async t => {
  const badFrames: Array<(request: Frame) => Frame | string> = [
    () => 'private secret is not json\n',
    request => ({type: 'result', id: request.id, modelKey: 'wrong', dimensions: 384, vectors: [vector()]}),
    request => ({type: 'result', id: request.id, modelKey, dimensions: 384, vectors: []}),
    request => ({type: 'result', id: request.id, modelKey, dimensions: 384, vectors: [[1, 0]]}),
    request => ({type: 'result', id: request.id, modelKey, dimensions: 384, vectors: [Array(384).fill(0)]}),
    request => ({type: 'result', id: request.id, modelKey, dimensions: 384, vectors: [[null, ...vector().slice(1)]]}),
    request => ({type: 'result', id: request.id + 1, modelKey, dimensions: 384, vectors: [vector()]}),
    () => ({type: 'error', id: 1, error: 'private secret'}),
    () => ({type: 'fatal', error: 'private secret'}),
  ];
  for (const makeFrame of badFrames) {
    const adapter = fixture(t);
    adapter.transport.respond = request => adapter.transport.send(makeFrame(request));
    await assert.rejects(adapter.embed(['private secret']), error => {
      assert.doesNotMatch(String(error), /private secret/); return true;
    });
    assert.equal(adapter.status().state, 'unavailable'); assert.equal(adapter.transport.killed, true);
    adapter.close();
  }
});

test('fragmented JSONL works and slightly rounded unit vectors are normalized', async t => {
  const adapter = fixture(t);
  adapter.transport.respond = request => {
    const row = vector(); row[0] = 0.999;
    const frame = JSON.stringify({type: 'result', id: request.id, modelKey, dimensions: 384, vectors: [row]}) + '\n';
    adapter.transport.send(frame.slice(0, 20)); adapter.transport.send(frame.slice(20));
  };
  try {assert.equal((await adapter.embed(['x']))[0][0], 1);} finally {adapter.close();}
});

test('cancellation kills shared worker and rejects every pending request', async t => {
  const adapter = fixture(t);
  const controller = new AbortController();
  const first = adapter.embed(['first'], controller.signal);
  const second = adapter.embed(['second']);
  const checked = Promise.all([assert.rejects(first, {name: 'AbortError'}), assert.rejects(second, {name: 'AbortError'})]);
  controller.abort(); await checked;
  assert.equal(adapter.transport.killed, true);
  assert.equal(adapter.status().state, 'unavailable'); adapter.close();
});

test('already aborted signals never launch worker', async t => {
  const adapter = fixture(t); const controller = new AbortController(); controller.abort();
  await assert.rejects(adapter.embed(['x'], controller.signal), {name: 'AbortError'});
  assert.equal(adapter.spawns, 0); adapter.close();
});

test('close kills worker, rejects pending work and permanently prevents reuse', async t => {
  const adapter = fixture(t); const pending = adapter.embed(['private secret']);
  const checked = assert.rejects(pending, /closed/); adapter.close(); await checked;
  await assert.rejects(adapter.embed(['x']), /closed/); assert.equal(adapter.transport.killed, true);
});

test('timeout and unexpected process exit kill and reject safely', async t => {
  const timed = fixture(t, 10);
  await assert.rejects(timed.embed(['private secret']), /timed out/);
  assert.equal(timed.transport.killed, true); timed.close();
  const stopped = fixture(t);
  const pending = stopped.embed(['private secret']); const checked = assert.rejects(pending, /stopped/);
  stopped.transport.emit('close', 1); await checked; stopped.close();
});

test('pending queue is bounded and oversized output frames fail closed', async t => {
  const adapter = fixture(t);
  const pending = Array.from({length: 8}, () => adapter.embed(['x']));
  const checked = Promise.all(pending.map(promise => assert.rejects(promise, /protocol error/)));
  await assert.rejects(adapter.embed(['x']), /queue full/);
  adapter.transport.send('x'.repeat(2 * 1024 * 1024 + 1)); await checked;
  assert.equal(adapter.transport.killed, true); adapter.close();
});

test('actual local multilingual semantic recall (explicit opt-in, synthetic only)', {
  skip: process.env.MEMORY_MODEL_SMOKE !== '1', timeout: 180000,
}, async () => {
  const pythonPath = process.env.MEMORY_EMBEDDING_PYTHON;
  const modelPath = process.env.MEMORY_EMBEDDING_MODEL;
  assert.ok(pythonPath && modelPath, 'Set MEMORY_EMBEDDING_PYTHON and MEMORY_EMBEDDING_MODEL absolute paths');
  const adapter = new LocalMemoryEmbeddings({pythonPath, modelPath});
  try {
    const started = performance.now();
    const passages = await adapter.embed([
      '我玩过《刺客信条：枭雄》，探索维多利亚时代伦敦的工厂、蒸汽火车和工人生活。',
      '晚饭吃了西红柿炒鸡蛋和米饭，还买了新鲜苹果。',
    ], undefined, 'passage');
    const passageMs = performance.now() - started;
    const queryStarted = performance.now();
    const queries = await adapter.embed(['英国工业革命时期城市社会与机械化发展的历史',
      'British Industrial Revolution: steam-powered factories and urban workers'], undefined, 'query');
    const queryMs = performance.now() - queryStarted;
    const scores = queries.map(query => passages.map(passage => query.reduce((sum, value, i) => sum + value * passage[i], 0)));
    const repeated = await adapter.embed(['英国工业革命时期城市社会与机械化发展的历史',
      'British Industrial Revolution: steam-powered factories and urban workers'], undefined, 'query');
    const repeatCosines = queries.map((query, row) => query.reduce((sum, value, i) => sum + value * repeated[row][i], 0));
    console.log(JSON.stringify({modelKey: adapter.modelKey, passageIncludingLoadMs: passageMs,
      queryMs, scores, repeatCosines}));
    for (const cosine of repeatCosines) assert.ok(cosine > 0.99999);
    // E5 has high similarity baselines; require a positive ranking margin,
    // not a calibrated probability or an architecture-dependent 0.05 cutoff.
    for (const row of scores) assert.ok(row[0] > row[1] + 0.02);
    assert.equal(adapter.status().state, 'ready');
  } finally {adapter.close();}
});
