import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/store.js';
import { computeRuntimeTelemetry, summarizeDistribution } from '../src/telemetry-metrics.js';
import { defaultConfig } from '../src/types.js';

test('summarizeDistribution computes exact percentiles and handles empty inputs', () => {
  assert.deepEqual(summarizeDistribution([]), {
    count: 0,
    p50: null,
    p90: null,
    p95: null,
    avg: null,
    max: null,
  });
  const dist = summarizeDistribution([100, 500, 200, 400, 300, 1000, 600, 700, 800, 900]);
  assert.equal(dist.count, 10);
  assert.equal(dist.p50, 500);
  assert.equal(dist.p90, 900);
  assert.equal(dist.max, 1000);
  assert.equal(dist.avg, 550);
});

test('computeRuntimeTelemetry aggregates latency, cache hit rate, fast-path snaps, previews, and continuity', () => {
  const dir = mkdtempSync(join(tmpdir(), 'telemetry-metrics-'));
  const store = new Store(dir);
  try {
    store.event('screen-observation-timing', {
      totalMs: 4200,
      observationAndContextMs: 600,
      modelMs: 3100,
      observation: { totalMs: 450, uiMs: 80 },
    });
    store.event('screen-observation-timing', {
      totalMs: 6000,
      observationAndContextMs: 900,
      modelMs: 4500,
      observation: { totalMs: 700, uiMs: 120 },
    });
    store.event('execution-trace-stage', {
      stage: 'observation',
      entry: 'Runtime.screenObservation',
      source: 'adb-hw-stream',
    });
    store.event('execution-trace-stage', {
      stage: 'observation',
      entry: 'Runtime.tick -> reused-post-action-observation',
      source: 'adb-hw-stream',
    });
    store.event('execution-trace-stage', {
      stage: 'prompt-sections',
      instructionChars: 14000,
      factChars: 28000,
    });
    store.event('target-position-selected', { snapped: true });
    store.event('target-position-selected', { snapped: false });
    store.event('execution-trace-stage', { stage: 'tap-preview', status: 'skipped-fast-path' });
    store.event('execution-trace-stage', { stage: 'tap-preview', status: 'truncated-retry' });
    store.event('execution-trace-stage', {
      stage: 'tap-preview',
      status: 'model-result',
      elapsedMs: 1200,
    });
    store.event('execution-trace-stage', { stage: 'tap-preview', status: 'confirmed' });
    store.event('action-result', {
      action: { kind: 'tap' },
      businessVerified: true,
      changed: true,
      commandStage: 'VERIFIED',
    });
    store.event('action-result', {
      action: { kind: 'swipe' },
      businessVerified: false,
      changed: true,
      commandStage: 'ACKNOWLEDGED',
    });
    store.event('thinking-interrupted', { interruptedBy: 'incoming-notification' });
    store.event('cognition-maintenance-yielded', { nextStage: 'reflectCognition', stageIndex: 1 });

    const r1 = store.reserve(20000, 1000, defaultConfig, {
      purpose: 'decision',
      provider: 'fixture',
      model: 'm',
    });
    store.settle(r1, 20000, 300, true, defaultConfig, {
      cachedInputTokens: 15000,
      reasoningOutputTokens: 120,
    });
    const r2 = store.reserve(2000, 500, defaultConfig, {
      purpose: 'summary',
      provider: 'fixture',
      model: 'm',
    });
    store.settle(r2, 2000, 100, true, defaultConfig, { cachedInputTokens: 1000 });

    const report = computeRuntimeTelemetry(store, { hours: 1 });
    assert.equal(report.latency.thinkTotalMs.count, 2);
    assert.equal(report.latency.rawObserveMs.p50, 450);
    assert.equal(report.latency.uiCaptureMs.p50, 80);
    assert.equal(report.observation.totalObservations, 2);
    assert.equal(report.observation.reusedPostAction, 1);
    assert.equal(report.observation.reuseRate, 0.5);
    assert.equal(report.observation.sources['adb-hw-stream'], 2);
    assert.equal(report.promptAndCache.promptCharsP50, 42000);
    assert.equal(report.promptAndCache.decisionRequests, 1);
    assert.equal(report.promptAndCache.summaryRequests, 1);
    assert.equal(report.promptAndCache.totalInputTokens, 22000);
    assert.equal(report.promptAndCache.totalCachedInputTokens, 16000);
    assert.equal(report.promptAndCache.cacheHitRate, 0.727);
    assert.equal(report.tapAndPreview.totalTapSelections, 2);
    assert.equal(report.tapAndPreview.snappedCount, 1);
    assert.equal(report.tapAndPreview.fastPathSkipped, 1);
    assert.equal(report.tapAndPreview.previewModelCalls, 1);
    assert.equal(report.tapAndPreview.previewConfirmed, 1);
    assert.equal(report.tapAndPreview.previewTruncatedRetries, 1);
    assert.equal(report.tapAndPreview.previewTruncatedFallbacks, 0);
    assert.equal(report.actions.totalActions, 2);
    assert.equal(report.actions.verifiedCount, 1);
    assert.equal(report.actions.verifiedRate, 0.5);
    assert.equal(report.actions.changedCount, 2);
    assert.equal(report.continuity.thinkingInterrupts, 1);
    assert.equal(report.continuity.maintenanceYields, 1);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
