import test from 'node:test';
import assert from 'node:assert/strict';
import { createModelRouter } from '../src/model-router.js';

const selection = { provider: 'fixture-host', model: 'visual' };
const input = { selection, prompt: 'look', screenshot: 'synthetic-png', maxOutputTokens: 80, signal: new AbortController().signal };
const result = { text: 'fixture', inputTokens: 12, outputTokens: 3, usageKnown: true };

test('image-capable host is used directly without an independent endpoint or probe', async () => {
  const requests: unknown[] = [];
  const router = createModelRouter({
    catalog: async () => [], resolve: async () => ({} as any),
    async visionReady(selected) { assert.deepEqual(selected, selection); return true; },
    async generate(request) { requests.push(request); return result; },
  }, {
    capability() { throw new Error('independent endpoint is disabled'); },
    async generate() { throw new Error('independent endpoint must not be called'); },
  }, () => false);
  assert.equal(await router.visionReady!(selection), true);
  assert.deepEqual(await router.generate(input), result);
  assert.deepEqual(requests, [input]);
});

test('explicit independent vision overrides images only, with no silent fallback', async () => {
  let enabled = true;
  let verified = false;
  let hostCalls = 0;
  let independentCalls = 0;
  const router = createModelRouter({
    catalog: async () => [], resolve: async () => ({} as any),
    async visionReady() { return true; },
    async generate() { hostCalls++; return result; },
  }, {
    capability() { return verified ? 'supported' : 'unknown'; },
    async generate() { independentCalls++; throw new Error('independent fixture failure'); },
  }, () => enabled);
  assert.equal(await router.visionReady!(selection), false);
  verified = true;
  assert.equal(await router.visionReady!(selection), true);
  await assert.rejects(router.generate(input), /independent fixture failure/);
  assert.equal(hostCalls, 0);
  await router.generate({ ...input, screenshot: undefined });
  assert.equal(hostCalls, 1);
  enabled = false;
  assert.equal(await router.visionReady!(selection), true);
  await router.generate(input);
  assert.equal(hostCalls, 2);
  assert.equal(independentCalls, 1);
});
