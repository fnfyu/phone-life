import React, { useEffect, useRef, useState } from 'react';
import { Activity, RefreshCw, XCircle } from 'lucide-react';
import type { Rpc } from './settings-rpc.js';
import type { RuntimeTelemetryReport } from './telemetry-metrics.js';

const WINDOWS = [
  { label: '近 1 小时', hours: 1 },
  { label: '近 6 小时', hours: 6 },
  { label: '近 24 小时', hours: 24 },
  { label: '近 7 天', hours: 168 },
] as const;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const formatMs = (value: number | null | undefined) => {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value >= 1000 ? (value / 1000).toFixed(2) + ' s' : Math.round(value) + ' ms';
};

const formatPct = (value: number | null | undefined) => {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return (value * 100).toFixed(1) + '%';
};

const formatCount = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '—'
    : Math.round(value).toLocaleString('zh-CN');

export function TelemetryPanel({ rpc }: { rpc: Rpc }) {
  const [hours, setHours] = useState<number>(24);
  const [report, setReport] = useState<RuntimeTelemetryReport | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  const mounted = useRef(false);

  const load = async (targetHours: number, silent = false) => {
    const id = ++request.current;
    if (!silent) setLoading(true);
    try {
      const next = await rpc('runtime-telemetry', { hours: targetHours });
      if (!mounted.current || id !== request.current) return;
      setReport(next);
      setError('');
    } catch (err) {
      if (mounted.current && id === request.current) setError(messageOf(err));
    } finally {
      if (!silent && mounted.current) setLoading(false);
    }
  };

  useEffect(() => {
    mounted.current = true;
    void load(hours);
    const timer = setInterval(() => void load(hours, true), 5000);
    return () => {
      mounted.current = false;
      ++request.current;
      clearInterval(timer);
    };
  }, [hours]);

  const sourceEntries = report
    ? Object.entries(report.observation.sources).sort((a, b) => b[1] - a[1])
    : [];
  const actionEntries = report
    ? Object.entries(report.actions.byKind).sort((a, b) => b[1] - a[1])
    : [];

  return (
    <section className="usage-panel" aria-label="运行体感指标">
      <div className="usage-head">
        <div className="subhead-row">
          <span className="icon-badge">
            <Activity size={15} />
          </span>
          <div>
            <h3>运行体感指标</h3>
            <p className="muted">本地只读聚合延迟、前缀缓存、快路径与核验覆盖率。</p>
          </div>
        </div>
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
          {WINDOWS.map((w) => (
            <button
              key={w.hours}
              type="button"
              disabled={loading && hours === w.hours}
              onClick={() => setHours(w.hours)}
              style={{ opacity: hours === w.hours ? 1 : 0.65 }}
            >
              {w.label}
            </button>
          ))}
          <button type="button" disabled={loading} onClick={() => void load(hours)}>
            <RefreshCw size={14} /> {loading ? '读取中…' : '刷新'}
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="error">
          <XCircle size={14} /> {error}
        </p>
      )}
      {!report && !error && <p className="muted">正在读取运行遥测…</p>}

      {report && (
        <>
          <div className="usage-metrics">
            <div>
              <span>思考总耗时 (p50 / p90)</span>
              <strong>
                {formatMs(report.latency.thinkTotalMs.p50)} / {formatMs(report.latency.thinkTotalMs.p90)}
              </strong>
            </div>
            <div>
              <span>模型等待 (p50)</span>
              <strong>{formatMs(report.latency.modelWaitMs.p50)}</strong>
            </div>
            <div>
              <span>原始观察 / UI 采样 (p50)</span>
              <strong>
                {formatMs(report.latency.rawObserveMs.p50)} / {formatMs(report.latency.uiCaptureMs.p50)}
              </strong>
            </div>
            <div>
              <span>动作间隔 (p50)</span>
              <strong>{formatMs(report.latency.actionIntervalMs.p50)}</strong>
            </div>
          </div>

          <div className="usage-metrics" style={{ marginTop: '8px' }}>
            <div>
              <span>前缀缓存命中</span>
              <strong>{formatPct(report.promptAndCache.cacheHitRate)}</strong>
            </div>
            <div>
              <span>提示词字符 (p50)</span>
              <strong>{formatCount(report.promptAndCache.promptCharsP50)}</strong>
            </div>
            <div>
              <span>决策输入 / 输出 (p50)</span>
              <strong>
                {formatCount(report.promptAndCache.inputTokensP50)} /{' '}
                {formatCount(report.promptAndCache.outputTokensP50)}
              </strong>
            </div>
            <div>
              <span>动作核验 / 画面变化</span>
              <strong>
                {formatPct(report.actions.verifiedRate)} / {formatPct(report.actions.changedRate)}
              </strong>
            </div>
          </div>

          <div className="usage-last" style={{ marginTop: '8px' }}>
            <div className="usage-last-title">定位、复看与连续性</div>
            <div className="usage-last-meta">
              动作 {formatCount(report.actions.totalActions)} 次
              {report.actions.actionsPerActiveMinute !== null
                ? `（活跃期 ${report.actions.actionsPerActiveMinute} 次/分）`
                : ''}
              {' · '}观察复用 {formatPct(report.observation.reuseRate)}（
              {report.observation.reusedPostAction}/{report.observation.totalObservations}）
            </div>
            <div className="usage-last-meta">
              坐标吸附 {report.tapAndPreview.snappedCount}/{report.tapAndPreview.totalTapSelections}
              {' · '}快路径跳过 {report.tapAndPreview.fastPathSkipped} · 熟手跳过{' '}
              {report.tapAndPreview.familiarSkipped}
              {' · '}视觉复看 {report.tapAndPreview.previewModelCalls} 次（确认{' '}
              {report.tapAndPreview.previewConfirmed}，截断重试{' '}
              {report.tapAndPreview.previewTruncatedRetries}，截断降级{' '}
              {report.tapAndPreview.previewTruncatedFallbacks}，p50{' '}
              {formatMs(report.latency.tapPreviewMs.p50)}）
            </div>
            <div className="usage-last-meta">
              高优打断 {report.continuity.thinkingInterrupts} 次 · 后台维护断点让路{' '}
              {report.continuity.maintenanceYields} 次 · 格式失败{' '}
              {report.continuity.formatFailures} 次
            </div>
            {sourceEntries.length > 0 && (
              <div className="usage-last-meta">
                观察源：{sourceEntries.map(([k, v]) => `${k} ${v}`).join(' · ')}
              </div>
            )}
            {actionEntries.length > 0 && (
              <div className="usage-last-meta">
                动作分布：{actionEntries.map(([k, v]) => `${k} ${v}`).join(' · ')}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
