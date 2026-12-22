#!/usr/bin/env tsx
/**
 * Read-only local telemetry summary CLI.
 * Usage:
 *   npm run telemetry
 *   node node_modules/tsx/dist/cli.mjs scripts/telemetry-report.ts --hours 6 --json
 */
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { defaultDataDirectory } from '../src/index.js';
import { computeRuntimeTelemetry, type LatencyDistribution } from '../src/telemetry-metrics.js';
import type { Store } from '../src/store.js';

function parseArgs(argv: string[]) {
  let hours = 24;
  let dataDir = defaultDataDirectory();
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--hours' && argv[i + 1]) hours = Number(argv[++i]) || 24;
    else if (arg === '--data' && argv[i + 1]) dataDir = resolve(argv[++i]);
    else if (arg === '--json') json = true;
  }
  return { hours, dataDir, json };
}

const fmtMs = (v: number | null) =>
  v === null ? '—' : v >= 1000 ? `${(v / 1000).toFixed(2)}s` : `${Math.round(v)}ms`;
const fmtPct = (v: number | null) => (v === null ? '—' : `${(v * 100).toFixed(1)}%`);
const fmtDist = (d: LatencyDistribution) =>
  d.count === 0 ? '— (n=0)' : `p50=${fmtMs(d.p50)}  p90=${fmtMs(d.p90)}  max=${fmtMs(d.max)} (n=${d.count})`;

const { hours, dataDir, json } = parseArgs(process.argv.slice(2));
const dbPath = join(dataDir, 'phone-life.sqlite');
if (!existsSync(dbPath)) {
  console.error(`Telemetry database not found: ${dbPath}`);
  process.exit(1);
}

// Open strictly read-only so running host processes are never locked or mutated.
const db = new DatabaseSync(dbPath, { readOnly: true });
try {
  const report = computeRuntimeTelemetry({ db } as unknown as Store, { hours });
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`Phone Life 体感遥测报告（窗口：最近 ${report.windowHours} 小时）`);
    console.log(`数据库：${dbPath}`);
    console.log(`时间段：${report.since} -> ${report.until}`);
    console.log('------------------------------------------------------------');
    console.log(`思考阶段总时长   : ${fmtDist(report.latency.thinkTotalMs)}`);
    console.log(`观察+上下文准备  : ${fmtDist(report.latency.observeAndContextMs)}`);
    console.log(`等待模型完整回复 : ${fmtDist(report.latency.modelWaitMs)}`);
    console.log(`单次原始观察     : ${fmtDist(report.latency.rawObserveMs)}`);
    console.log(`UI 树采样        : ${fmtDist(report.latency.uiCaptureMs)}`);
    console.log(`相邻动作间隔     : ${fmtDist(report.latency.actionIntervalMs)}`);
    console.log(`落点复看模型     : ${fmtDist(report.latency.tapPreviewMs)}`);
    console.log('------------------------------------------------------------');
    console.log(
      `提示词与缓存     : chars p50=${report.promptAndCache.promptCharsP50 ?? '—'} p90=${report.promptAndCache.promptCharsP90 ?? '—'} | ` +
        `input p50=${report.promptAndCache.inputTokensP50 ?? '—'} output p50=${report.promptAndCache.outputTokensP50 ?? '—'} | ` +
        `cacheHit=${fmtPct(report.promptAndCache.cacheHitRate)} (${report.promptAndCache.totalCachedInputTokens}/${report.promptAndCache.totalInputTokens})`,
    );
    console.log(
      `观察与复用       : total=${report.observation.totalObservations} reused=${report.observation.reusedPostAction} (${fmtPct(report.observation.reuseRate)}) | ` +
        `sources=${JSON.stringify(report.observation.sources)}`,
    );
    console.log(
      `落点与快路径     : taps=${report.tapAndPreview.totalTapSelections} snapped=${report.tapAndPreview.snappedCount} ` +
        `fastPath=${report.tapAndPreview.fastPathSkipped} familiar=${report.tapAndPreview.familiarSkipped} | ` +
        `preview=${report.tapAndPreview.previewModelCalls} confirmed=${report.tapAndPreview.previewConfirmed} ` +
        `truncRetry=${report.tapAndPreview.previewTruncatedRetries} truncFallback=${report.tapAndPreview.previewTruncatedFallbacks}`,
    );
    console.log(
      `动作与核验       : total=${report.actions.totalActions} verified=${report.actions.verifiedCount} (${fmtPct(report.actions.verifiedRate)}) ` +
        `changed=${report.actions.changedCount} (${fmtPct(report.actions.changedRate)}) ` +
        `cadence=${report.actions.actionsPerActiveMinute ?? '—'}/min | byKind=${JSON.stringify(report.actions.byKind)}`,
    );
    console.log(
      `中断与后台心智   : thinkingInterrupts=${report.continuity.thinkingInterrupts} ` +
        `maintenanceYields=${report.continuity.maintenanceYields} formatFailures=${report.continuity.formatFailures}`,
    );
  }
} finally {
  db.close();
}
