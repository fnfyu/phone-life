import type { Store } from './store.js';

export interface LatencyDistribution {
  count: number;
  p50: number | null;
  p90: number | null;
  p95: number | null;
  avg: number | null;
  max: number | null;
}

export interface RuntimeTelemetryReport {
  windowHours: number;
  since: string;
  until: string;
  latency: {
    thinkTotalMs: LatencyDistribution;
    observeAndContextMs: LatencyDistribution;
    modelWaitMs: LatencyDistribution;
    rawObserveMs: LatencyDistribution;
    uiCaptureMs: LatencyDistribution;
    actionIntervalMs: LatencyDistribution;
    tapPreviewMs: LatencyDistribution;
  };
  observation: {
    totalObservations: number;
    reusedPostAction: number;
    reuseRate: number | null;
    sources: Record<string, number>;
  };
  promptAndCache: {
    promptCharsP50: number | null;
    promptCharsP90: number | null;
    totalRequests: number;
    decisionRequests: number;
    summaryRequests: number;
    inputTokensP50: number | null;
    outputTokensP50: number | null;
    reasoningTokensP50: number | null;
    totalInputTokens: number;
    totalCachedInputTokens: number;
    cacheHitRate: number | null;
  };
  tapAndPreview: {
    totalTapSelections: number;
    snappedCount: number;
    fastPathSkipped: number;
    familiarSkipped: number;
    previewModelCalls: number;
    previewConfirmed: number;
    previewTruncatedRetries: number;
    previewTruncatedFallbacks: number;
  };
  actions: {
    totalActions: number;
    byKind: Record<string, number>;
    verifiedCount: number;
    verifiedRate: number | null;
    changedCount: number;
    changedRate: number | null;
    actionsPerActiveMinute: number | null;
  };
  continuity: {
    thinkingInterrupts: number;
    maintenanceYields: number;
    formatFailures: number;
  };
}

function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return Math.round(sorted[idx] * 10) / 10;
}

export function summarizeDistribution(values: number[]): LatencyDistribution {
  const clean = values.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (!clean.length) {
    return { count: 0, p50: null, p90: null, p95: null, avg: null, max: null };
  }
  const sum = clean.reduce((acc, v) => acc + v, 0);
  return {
    count: clean.length,
    p50: percentile(clean, 0.5),
    p90: percentile(clean, 0.9),
    p95: percentile(clean, 0.95),
    avg: Math.round((sum / clean.length) * 10) / 10,
    max: Math.round(clean[clean.length - 1] * 10) / 10,
  };
}

function ratio(num: number, den: number): number | null {
  if (!den) return null;
  return Math.round((num / den) * 1000) / 1000;
}

/**
 * Pure read-only aggregation over local SQLite `events` and `request_usage` tables.
 * Emits only aggregate numeric telemetry; never exposes private chat or screen text.
 */
export function computeRuntimeTelemetry(
  store: Store,
  options: { hours?: number; nowMs?: number } = {},
): RuntimeTelemetryReport {
  const windowHours = Math.min(24 * 30, Math.max(0.25, Number(options.hours ?? 24) || 24));
  const nowMs = options.nowMs ?? Date.now();
  const sinceIso = new Date(nowMs - windowHours * 3600_000).toISOString();
  const untilIso = new Date(nowMs).toISOString();

  const eventRows = store.db
    .prepare(
      `SELECT at, kind, data FROM events
       WHERE at >= ? AND at <= ?
         AND kind IN (
           'screen-observation-timing',
           'execution-trace-stage',
           'target-position-selected',
           'action-result',
           'thinking-interrupted',
           'cognition-maintenance-yielded',
           'model-format-error'
         )
       ORDER BY id ASC`,
    )
    .all(sinceIso, untilIso) as Array<{ at: string; kind: string; data: string }>;

  const thinkTotalMs: number[] = [];
  const observeAndContextMs: number[] = [];
  const modelWaitMs: number[] = [];
  const rawObserveMs: number[] = [];
  const uiCaptureMs: number[] = [];
  const actionTimestampsMs: number[] = [];
  const tapPreviewMs: number[] = [];
  const promptChars: number[] = [];

  let totalObservations = 0;
  let reusedPostAction = 0;
  const sources: Record<string, number> = {};

  let totalTapSelections = 0;
  let snappedCount = 0;
  let fastPathSkipped = 0;
  let familiarSkipped = 0;
  let previewModelCalls = 0;
  let previewConfirmed = 0;
  let previewTruncatedRetries = 0;
  let previewTruncatedFallbacks = 0;

  let totalActions = 0;
  const byKind: Record<string, number> = {};
  let verifiedCount = 0;
  let changedCount = 0;

  let thinkingInterrupts = 0;
  let maintenanceYields = 0;
  let formatFailures = 0;

  for (const row of eventRows) {
    let data: any;
    try {
      data = JSON.parse(row.data);
    } catch {
      continue;
    }
    if (row.kind === 'screen-observation-timing') {
      if (typeof data.totalMs === 'number') thinkTotalMs.push(data.totalMs);
      if (typeof data.observationAndContextMs === 'number')
        observeAndContextMs.push(data.observationAndContextMs);
      if (typeof data.modelMs === 'number') modelWaitMs.push(data.modelMs);
      if (typeof data.observation?.totalMs === 'number')
        rawObserveMs.push(data.observation.totalMs);
      if (typeof data.observation?.uiMs === 'number') uiCaptureMs.push(data.observation.uiMs);
      continue;
    }
    if (row.kind === 'target-position-selected') {
      totalTapSelections++;
      if (data.snapped === true) snappedCount++;
      continue;
    }
    if (row.kind === 'action-result') {
      totalActions++;
      const kind = typeof data.action?.kind === 'string' ? data.action.kind : 'unknown';
      byKind[kind] = (byKind[kind] ?? 0) + 1;
      if (data.businessVerified === true || data.commandStage === 'VERIFIED') verifiedCount++;
      if (
        data.changed === true ||
        data.effect?.uiChanged === true ||
        data.effect?.visualChanged === true
      )
        changedCount++;
      const ts = Date.parse(row.at);
      if (Number.isFinite(ts)) actionTimestampsMs.push(ts);
      continue;
    }
    if (row.kind === 'thinking-interrupted') {
      thinkingInterrupts++;
      continue;
    }
    if (row.kind === 'cognition-maintenance-yielded') {
      maintenanceYields++;
      continue;
    }
    if (row.kind === 'model-format-error') {
      formatFailures++;
      continue;
    }
    if (row.kind === 'execution-trace-stage') {
      const stage = data.stage;
      if (stage === 'observation') {
        totalObservations++;
        if (typeof data.entry === 'string' && data.entry.includes('reused-post-action')) {
          reusedPostAction++;
        }
        const src = typeof data.source === 'string' && data.source ? data.source : 'none';
        sources[src] = (sources[src] ?? 0) + 1;
      } else if (stage === 'prompt-sections') {
        const total =
          (typeof data.instructionChars === 'number' ? data.instructionChars : 0) +
          (typeof data.factChars === 'number' ? data.factChars : 0);
        if (total > 0) promptChars.push(total);
      } else if (stage === 'tap-preview') {
        const st = data.status;
        if (st === 'skipped-fast-path') fastPathSkipped++;
        else if (st === 'skipped-familiar') familiarSkipped++;
        else if (st === 'model-result') {
          previewModelCalls++;
          if (typeof data.elapsedMs === 'number') tapPreviewMs.push(data.elapsedMs);
        } else if (st === 'confirmed') previewConfirmed++;
        else if (st === 'truncated-retry') previewTruncatedRetries++;
        else if (
          st === 'unavailable-use-selected-point' &&
          (data.accuracyGrade === 'unverified-truncated-fallback' ||
            /截断|OUTPUT_TRUNCATED/i.test(String(data.reason ?? '')))
        ) {
          previewTruncatedFallbacks++;
        }
      }
    }
  }

  const actionIntervals: number[] = [];
  let activeDurationMs = 0;
  for (let i = 1; i < actionTimestampsMs.length; i++) {
    const gap = actionTimestampsMs[i] - actionTimestampsMs[i - 1];
    // Ignore long sleep/pause gaps (> 5 minutes) when measuring active action cadence.
    if (gap > 0 && gap <= 5 * 60_000) {
      actionIntervals.push(gap);
      activeDurationMs += gap;
    }
  }
  const actionsPerActiveMinute =
    activeDurationMs >= 10_000 && actionIntervals.length > 0
      ? Math.round(((actionIntervals.length + 1) / (activeDurationMs / 60_000)) * 100) / 100
      : null;

  const usageRows = store.db
    .prepare(
      `SELECT purpose, inputTokens, outputTokens, cachedInputTokens, reasoningOutputTokens, usageKnown
       FROM request_usage
       WHERE at >= ? AND at <= ? AND settledAt IS NOT NULL`,
    )
    .all(sinceIso, untilIso) as Array<{
    purpose: string;
    inputTokens: number | null;
    outputTokens: number | null;
    cachedInputTokens: number | null;
    reasoningOutputTokens: number | null;
    usageKnown: number | null;
  }>;

  let decisionRequests = 0;
  let summaryRequests = 0;
  let totalInputTokens = 0;
  let totalCachedInputTokens = 0;
  const decisionInputs: number[] = [];
  const decisionOutputs: number[] = [];
  const reasoningOutputs: number[] = [];

  for (const row of usageRows) {
    if (row.purpose === 'decision') decisionRequests++;
    else if (row.purpose === 'summary') summaryRequests++;
    if (row.usageKnown === 1 && typeof row.inputTokens === 'number') {
      totalInputTokens += row.inputTokens;
      if (typeof row.cachedInputTokens === 'number' && row.cachedInputTokens >= 0) {
        totalCachedInputTokens += row.cachedInputTokens;
      }
      if (row.purpose === 'decision') {
        decisionInputs.push(row.inputTokens);
        if (typeof row.outputTokens === 'number') decisionOutputs.push(row.outputTokens);
      }
      if (typeof row.reasoningOutputTokens === 'number' && row.reasoningOutputTokens > 0) {
        reasoningOutputs.push(row.reasoningOutputTokens);
      }
    }
  }

  const promptDist = summarizeDistribution(promptChars);
  const inputDist = summarizeDistribution(decisionInputs);
  const outputDist = summarizeDistribution(decisionOutputs);
  const reasoningDist = summarizeDistribution(reasoningOutputs);

  return {
    windowHours,
    since: sinceIso,
    until: untilIso,
    latency: {
      thinkTotalMs: summarizeDistribution(thinkTotalMs),
      observeAndContextMs: summarizeDistribution(observeAndContextMs),
      modelWaitMs: summarizeDistribution(modelWaitMs),
      rawObserveMs: summarizeDistribution(rawObserveMs),
      uiCaptureMs: summarizeDistribution(uiCaptureMs),
      actionIntervalMs: summarizeDistribution(actionIntervals),
      tapPreviewMs: summarizeDistribution(tapPreviewMs),
    },
    observation: {
      totalObservations,
      reusedPostAction,
      reuseRate: ratio(reusedPostAction, totalObservations),
      sources,
    },
    promptAndCache: {
      promptCharsP50: promptDist.p50,
      promptCharsP90: promptDist.p90,
      totalRequests: usageRows.length,
      decisionRequests,
      summaryRequests,
      inputTokensP50: inputDist.p50,
      outputTokensP50: outputDist.p50,
      reasoningTokensP50: reasoningDist.p50,
      totalInputTokens,
      totalCachedInputTokens,
      cacheHitRate: ratio(totalCachedInputTokens, totalInputTokens),
    },
    tapAndPreview: {
      totalTapSelections,
      snappedCount,
      fastPathSkipped,
      familiarSkipped,
      previewModelCalls,
      previewConfirmed,
      previewTruncatedRetries,
      previewTruncatedFallbacks,
    },
    actions: {
      totalActions,
      byKind,
      verifiedCount,
      verifiedRate: ratio(verifiedCount, totalActions),
      changedCount,
      changedRate: ratio(changedCount, totalActions),
      actionsPerActiveMinute,
    },
    continuity: {
      thinkingInterrupts,
      maintenanceYields,
      formatFailures,
    },
  };
}
