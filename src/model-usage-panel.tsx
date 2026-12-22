import React, { useEffect, useRef, useState } from 'react';
import { Cpu, RefreshCw, XCircle } from 'lucide-react';
import type { Rpc } from './settings-rpc.js';
import type { ModelUsageRecord, ModelUsageSummary } from './store.js';
import { TelemetryPanel } from './telemetry-panel.js';

const PURPOSE_LABELS: Record<string, string> = {
  decision: '生活决策',
  summary: '摘要与整理',
  'screen-grounding': '截图定位',
  'connection-test': '连接测试',
  'vision-probe': '视觉探测',
  model: '模型请求',
};
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const formatTokens = (value: number | null | undefined) =>
  value === null || value === undefined ? '—' : Math.round(value).toLocaleString('zh-CN');
const formatRequestTime = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false });
};

function usageLine(row: ModelUsageRecord): string {
  if (row.status === 'known')
    return (
      formatTokens(row.inputTokens) +
      ' 输入 + ' +
      formatTokens(row.outputTokens) +
      ' 输出 = ' +
      formatTokens(row.totalTokens) +
      ' tokens'
    );
  if (row.status === 'pending')
    return (
      '请求中 · 预留 ' +
      formatTokens(row.reservedInputTokens) +
      ' 输入 / ' +
      formatTokens(row.reservedOutputTokens) +
      ' 输出'
    );
  return (
    '上游未返回用量 · 按预留估算 ' +
    formatTokens(row.reservedInputTokens) +
    ' 输入 / ' +
    formatTokens(row.reservedOutputTokens) +
    ' 输出'
  );
}

export function ModelUsagePanel({ rpc }: { rpc: Rpc }) {
  const [summary, setSummary] = useState<ModelUsageSummary | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  const mounted = useRef(false);
  const load = async (silent = false) => {
    const id = ++request.current;
    if (!silent) setLoading(true);
    try {
      const next = await rpc('model-usage', { limit: 6 });
      if (!mounted.current || id !== request.current) return;
      setSummary(next);
      setError('');
    } catch (err) {
      if (mounted.current && id === request.current) setError(messageOf(err));
    } finally {
      if (!silent && mounted.current) setLoading(false);
    }
  };
  useEffect(() => {
    mounted.current = true;
    void load();
    const timer = setInterval(() => void load(true), 3000);
    return () => {
      mounted.current = false;
      ++request.current;
      clearInterval(timer);
    };
  }, []);
  const today = summary?.today;
  const last = summary?.last;
  const lastExtras = last
    ? [
        last.cachedInputTokens !== null ? '缓存读取 ' + formatTokens(last.cachedInputTokens) + ' tokens' : '',
        last.cacheWriteInputTokens !== null
          ? '缓存写入 ' + formatTokens(last.cacheWriteInputTokens) + ' tokens'
          : '',
        last.reasoningOutputTokens !== null
          ? '思考 ' + formatTokens(last.reasoningOutputTokens) + ' tokens'
          : '',
      ].filter(Boolean)
    : [];
  return (
    <section className="usage-panel" aria-label="Token 用量">
      <div className="usage-head">
        <div className="subhead-row">
          <span className="icon-badge">
            <Cpu size={15} />
          </span>
          <div>
            <h3>Token 用量</h3>
            <p className="muted">一次请求消耗的 Token = 上游返回的输入 Token + 输出 Token。</p>
          </div>
        </div>
        <button disabled={loading} onClick={() => void load()}>
          <RefreshCw size={14} /> {loading ? '正在读取…' : '刷新用量'}
        </button>
      </div>
      {error && (
        <p role="alert" className="error">
          <XCircle size={14} /> {error}
        </p>
      )}
      {!summary && !error && <p className="muted">正在读取请求用量…</p>}
      {summary && today && (
        <>
          <div className="usage-metrics">
            <div>
              <span>今日请求</span>
              <strong>{formatTokens(today.requests)}</strong>
            </div>
            <div>
              <span>今日输入</span>
              <strong>{formatTokens(today.input)}</strong>
            </div>
            <div>
              <span>今日输出</span>
              <strong>{formatTokens(today.output)}</strong>
            </div>
            <div>
              <span>今日合计</span>
              <strong>{formatTokens(today.input + today.output)}</strong>
            </div>
          </div>
          <div className="usage-last">
            <div className="usage-last-title">最近一次请求</div>
            {!last ? (
              <p className="muted">还没有模型请求记录。</p>
            ) : (
              <>
                <div className="usage-last-tokens">{usageLine(last)}</div>
                <div className="usage-last-meta">
                  {formatRequestTime(last.at)} · {PURPOSE_LABELS[last.purpose] ?? last.purpose}
                  {last.provider || last.model
                    ? ' · ' + (last.provider || '—') + ' / ' + (last.model || '—')
                    : ''}
                </div>
                {last.status === 'known' && lastExtras.length > 0 && (
                  <div className="usage-last-meta">{lastExtras.join(' · ')}</div>
                )}
              </>
            )}
          </div>
          {today.unknown > 0 && (
            <p className="muted usage-note">
              今日有 {formatTokens(today.unknown)} 次请求未返回实际用量，账本暂按预留额度计入输入与输出。
            </p>
          )}
          {summary.recent.length > 0 && (
            <details className="usage-history">
              <summary>最近 {summary.recent.length} 次请求</summary>
              <div className="usage-rows">
                {summary.recent.map((row) => (
                  <div className="usage-row" key={row.id}>
                    <div>
                      <strong>{PURPOSE_LABELS[row.purpose] ?? row.purpose}</strong>
                      <span>
                        {formatRequestTime(row.at)} · {usageLine(row)}
                        {row.provider || row.model
                          ? ' · ' + (row.provider || '—') + ' / ' + (row.model || '—')
                          : ''}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </details>
          )}
        </>
      )}
      <TelemetryPanel rpc={rpc} />
    </section>
  );
}
