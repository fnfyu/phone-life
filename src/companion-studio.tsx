import React, { useCallback, useEffect, useState } from 'react';
import {
  Brain,
  CheckCircle2,
  Compass,
  Download,
  RefreshCw,
  Sparkles,
  Sprout,
  Sun,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  CuriositySeed,
  DailyPostcard,
  LifeRhythmSnapshot,
  ScrapbookEntry,
} from './life-rhythm.js';
import type { IntelligenceTelemetry } from './intelligence-substrate.js';
import { humanAppName } from './client-format.js';

type RpcFn = (method: string, payload?: any) => Promise<any>;

const ANGLE_LABELS: Record<string, string> = {
  read: '阅读',
  watch: '影音',
  search: '查证',
  create: '创作',
  share: '分享',
};

const SEED_STATUS_LABELS: Record<CuriositySeed['status'], string> = {
  sprouting: '发芽中',
  exploring: '探索中',
  harvested: '已收获',
  dormant: '先搁着',
};

const BAR_COLORS = ['var(--accent)', 'var(--accent-2)', 'var(--accent-3)', 'var(--warn)', 'var(--danger)', 'var(--ok)'];

export function CompanionInteractionRow({
  rhythm,
}: {
  rpc: RpcFn;
  rhythm?: LifeRhythmSnapshot | null;
  busy: boolean;
}) {
  return (
    <section className="studio-card rhythm-card" style={{ marginTop: 18 }}>
      <div className="section-heading">
        <div className="heading-with-icon">
          <span className="icon-badge">
            <Sun size={16} />
          </span>
          <div>
            <h2>此刻节律与状态</h2>
            <small className="muted">
              {rhythm ? `${rhythm.phaseLabel} · 今日涉足 ${rhythm.todayDistinctApps} 个应用` : '读取中…'}
            </small>
          </div>
        </div>
        {rhythm && rhythm.monotonyScore >= 70 && (
          <span className="studio-pill warn">活动偏单一</span>
        )}
      </div>

      {rhythm ? (
        <>
          <p className="studio-vibe">{rhythm.vibe}</p>
          <div className="rhythm-meters">
            <div className="rhythm-meter">
              <span>精力</span>
              <div className="meter-track">
                <div className="meter-fill" style={{ width: `${rhythm.energy}%`, background: 'var(--ok)' }} />
              </div>
              <strong>{rhythm.energy}</strong>
            </div>
            <div className="rhythm-meter">
              <span>好奇心</span>
              <div className="meter-track">
                <div className="meter-fill" style={{ width: `${rhythm.curiosityDrive}%`, background: 'var(--accent)' }} />
              </div>
              <strong>{rhythm.curiosityDrive}</strong>
            </div>
            <div className="rhythm-meter">
              <span>创作欲</span>
              <div className="meter-track">
                <div className="meter-fill" style={{ width: `${rhythm.creativeUrge}%`, background: 'var(--accent-3)' }} />
              </div>
              <strong>{rhythm.creativeUrge}</strong>
            </div>
          </div>
          {rhythm.freshApps.length > 0 && (
            <div className="fresh-apps-row">
              <small className="muted">今天还没去过：</small>
              {rhythm.freshApps.map((app) => (
                <span key={app.package} className="studio-chip">
                  {app.label}
                </span>
              ))}
            </div>
          )}
        </>
      ) : (
        <p className="muted">正在计算当前昼夜节律…</p>
      )}
    </section>
  );
}

export function JournalStudioSection({ rpc }: { rpc: RpcFn; busy: boolean }) {
  const [postcard, setPostcard] = useState<DailyPostcard | null>(null);
  const [day, setDay] = useState('');
  const [scrapbook, setScrapbook] = useState<ScrapbookEntry[]>([]);
  const [seeds, setSeeds] = useState<CuriositySeed[]>([]);
  const [loading, setLoading] = useState(false);

  const loadAll = useCallback(
    async (targetDay?: string) => {
      setLoading(true);
      try {
        const [pc, sb, cs] = await Promise.all([
          rpc('daily-postcard', targetDay ? { day: targetDay } : {}),
          rpc('scrapbook-list', { limit: 30 }),
          rpc('curiosity-list', { limit: 20 }),
        ]);
        if (pc) {
          setPostcard(pc);
          if (!targetDay && pc.day) setDay(pc.day);
        }
        if (Array.isArray(sb)) setScrapbook(sb);
        if (Array.isArray(cs)) setSeeds(cs);
      } catch {}
      setLoading(false);
    },
    [rpc],
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  return (
    <div className="studio-stack">
      <section className="studio-card postcard-card">
        <div className="section-heading">
          <div className="heading-with-icon">
            <span className="icon-badge">
              <Compass size={16} />
            </span>
            <div>
              <h2>每日生活明信片</h2>
              <small className="muted">足迹构成、多样性、心情与亮点切片</small>
            </div>
          </div>
          <div className="controls compact-controls">
            <input
              type="date"
              aria-label="选择明信片日期"
              value={day}
              onChange={(e) => {
                setDay(e.target.value);
                void loadAll(e.target.value);
              }}
            />
            <button
              type="button"
              className="ghost-btn small-btn"
              disabled={loading}
              onClick={() => void loadAll(day || undefined)}
            >
              <RefreshCw size={13} className={loading ? 'spin' : ''} /> 刷新
            </button>
          </div>
        </div>

        {postcard ? (
          <>
            <p className="studio-vibe">{postcard.summaryLine}</p>
            {postcard.apps.length > 0 && (
              <div className="composition-wrap">
                <div className="composition-bar" aria-label="当日应用占比">
                  {postcard.apps.map((app, i) => (
                    <div
                      key={app.package}
                      className="composition-seg"
                      style={{
                        width: `${Math.max(4, app.sharePct)}%`,
                        background: BAR_COLORS[i % BAR_COLORS.length],
                      }}
                      title={`${app.label}：${app.count} 步 (${app.sharePct}%)`}
                    />
                  ))}
                </div>
                <div className="composition-legend">
                  {postcard.apps.map((app, i) => (
                    <span key={app.package} className="legend-item">
                      <i style={{ background: BAR_COLORS[i % BAR_COLORS.length] }} />
                      {app.label} {app.sharePct}%
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="postcard-stats">
              <div className="stat-box">
                <small>探索多样性</small>
                <strong>{postcard.diversityPct}%</strong>
              </div>
              <div className="stat-box">
                <small>涉足应用</small>
                <strong>{postcard.distinctApps} 个</strong>
              </div>
              <div className="stat-box">
                <small>日记 / 手账</small>
                <strong>{postcard.diaryCount + postcard.scrapbookCount} 篇</strong>
              </div>
              <div className="stat-box">
                <small>聊天发送</small>
                <strong>{postcard.socialSends} 次</strong>
              </div>
            </div>

            {postcard.highlights.length > 0 && (
              <div className="postcard-highlights">
                {postcard.highlights.map((h, i) => (
                  <div key={i} className="highlight-chip">
                    <time>
                      {new Date(h.at).toLocaleTimeString('zh-CN', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </time>
                    {h.package && <span className="event-app-tag">{humanAppName(h.package)}</span>}
                    <span>{h.text}</span>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : (
          <p className="muted">正在汇总明信片…</p>
        )}
      </section>

      <div className="studio-duo-grid">
        <section className="studio-card">
          <div className="section-heading">
            <div className="heading-with-icon">
              <span className="icon-badge">
                <Sprout size={16} />
              </span>
              <div>
                <h2>好奇心微课题</h2>
                <small className="muted">跨应用持续探索的兴趣种子</small>
              </div>
            </div>
          </div>

          <div className="seed-list">
            {seeds.length === 0 ? (
              <p className="muted">还没有好奇心种子，她刷到喜欢的话题时会自己种下。</p>
            ) : (
              seeds.slice(0, 8).map((s) => (
                <article key={s.id} className="seed-item">
                  <div className="seed-head">
                    <strong>{s.topic}</strong>
                    <span className={'studio-pill ' + s.status}>
                      {SEED_STATUS_LABELS[s.status] ?? s.status}
                    </span>
                  </div>
                  <p className="muted">{s.sparkReason}</p>
                  {s.angles.length > 0 && (
                    <div className="seed-angles">
                      {s.angles.slice(-4).map((a, idx) => (
                        <span key={idx} className="studio-chip">
                          {ANGLE_LABELS[a.kind] ?? a.kind} · {a.note.slice(0, 28)}
                        </span>
                      ))}
                    </div>
                  )}
                  {s.harvestNote && (
                    <p className="seed-harvest">
                      <CheckCircle2 size={13} /> 收获：{s.harvestNote}
                    </p>
                  )}
                </article>
              ))
            )}
          </div>
        </section>

        <section className="studio-card">
          <div className="section-heading">
            <div className="heading-with-icon">
              <span className="icon-badge">
                <Sparkles size={16} />
              </span>
              <div>
                <h2>图文生活手账</h2>
                <small className="muted">金句剪报与独立本地存档（不依赖手机笔记输入框）</small>
              </div>
            </div>
          </div>

          <div className="scrapbook-list">
            {scrapbook.length === 0 ? (
              <p className="muted">还没有剪报手账，她写日记或摘录金句时会自动收录到这里。</p>
            ) : (
              scrapbook.slice(0, 10).map((entry) => (
                <article key={entry.id} className="scrap-item">
                  <div className="seed-head">
                    <strong>{entry.title}</strong>
                    <span className="muted">{entry.day}</span>
                  </div>
                  {entry.quote && <blockquote className="scrap-quote">“{entry.quote}”</blockquote>}
                  <p>{entry.content}</p>
                  <div className="scrap-meta">
                    {entry.mood && <span className="mood-pill">{entry.mood}</span>}
                    {entry.tags.map((t) => (
                      <span key={t} className="studio-chip">
                        #{t}
                      </span>
                    ))}
                    {entry.package && (
                      <span className="event-app-tag">{humanAppName(entry.package)}</span>
                    )}
                    <button
                      type="button"
                      className="journal-del-btn"
                      title="删除手账"
                      onClick={() =>
                        void rpc('scrapbook-delete', { id: entry.id }).then(() =>
                          loadAll(day || undefined),
                        )
                      }
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </article>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

export function IntelligenceEvolutionPanel({ rpc }: { rpc: RpcFn }) {
  const [data, setData] = useState<IntelligenceTelemetry | null>(null);
  const [exportMsg, setExportMsg] = useState('');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await rpc('intelligence-telemetry');
      if (res) setData(res);
    } catch {}
    setLoading(false);
  }, [rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleExport = async () => {
    setExportMsg('正在导出脱敏高保真轨迹…');
    try {
      const res = await rpc('export-trajectory', { limit: 1000 });
      setExportMsg(`已导出 ${res.records} 条模型无关轨迹至：${res.path}`);
    } catch (err) {
      setExportMsg('导出失败：' + String(err instanceof Error ? err.message : err));
    }
  };

  return (
    <section className="studio-card intelligence-card">
      <div className="section-heading">
        <div className="heading-with-icon">
          <span className="icon-badge">
            <Brain size={16} />
          </span>
          <div>
            <h2>通用智能演进与数据底座</h2>
            <small className="muted">
              可观测的泛化、记忆激活、世界模型预测校准与跨代重算数据资产
            </small>
          </div>
        </div>
        <div className="controls compact-controls">
          <button type="button" className="ghost-btn small-btn" onClick={() => void handleExport()}>
            <Download size={13} /> 导出轨迹 JSONL
          </button>
          <button
            type="button"
            className="ghost-btn small-btn"
            disabled={loading}
            onClick={() => void load()}
          >
            <RefreshCw size={13} className={loading ? 'spin' : ''} /> 刷新
          </button>
        </div>
      </div>

      {exportMsg && <p className="studio-notice">{exportMsg}</p>}

      {data ? (
        <>
          <div className="telemetry-grid">
            <div className="telemetry-box">
              <small>近 7 天行为多样性熵</small>
              <strong>{data.diversity.entropyPct}%</strong>
              <span className="muted">
                {data.diversity.distinctApps} 个应用 · 主应用占比 {data.diversity.dominantSharePct}%
              </span>
            </div>
            <div className="telemetry-box">
              <small>长期记忆复用率</small>
              <strong>{data.memory.memoryReferenceRatePct}%</strong>
              <span className="muted">
                活跃节点 {data.memory.totalCognitiveNodes} · 待整理 {data.memory.pendingLivedDays} 天 · 查证 {data.memory.memoryAgentRuns} 次
              </span>
            </div>
            <div className="telemetry-box">
              <small>世界模型预测校准</small>
              <strong>
                {data.worldModel.resolvedPredictions}/{data.worldModel.totalPredictions}
              </strong>
              <span className="muted">
                高惊奇事件 {data.worldModel.highSurpriseCount} 次 · 均值 {data.worldModel.avgSurprise}
              </span>
            </div>
            <div className="telemetry-box">
              <small>自主策略与微课题闭环</small>
              <strong>
                {data.autonomy.provenStrategies} 实证 / {data.autonomy.harvestedCuriositySeeds} 收获
              </strong>
              <span className="muted">
                目标完成 {data.autonomy.completedGoals}/{data.autonomy.totalGoals} · 探索中 {data.autonomy.activeCuriositySeeds}
              </span>
            </div>
            <div className="telemetry-box">
              <small>模型无关原始数据资产</small>
              <strong>{data.dataSubstrate.livedMomentsCount.toLocaleString()} 瞬间</strong>
              <span className="muted">
                事件 {data.dataSubstrate.eventsCount.toLocaleString()} · 当前模型 {data.currentModelTag}
              </span>
            </div>
          </div>

          {data.worldModel.recentSurprises.length > 0 && (
            <div className="surprise-list">
              <h4>
                <Zap size={13} /> 近期高惊奇度预测误差（世界模型校准样本）
              </h4>
              {data.worldModel.recentSurprises.map((s, i) => (
                <div key={i} className="surprise-item">
                  <span className="studio-pill warn">惊奇 {Math.round(s.surprise * 100)}%</span>
                  <div>
                    <div>
                      <strong>预期：</strong>
                      {s.expectation}
                    </div>
                    <div className="muted">
                      <strong>实际：</strong>
                      {s.actualOutcome}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      ) : (
        <p className="muted">正在计算智能演进指标…</p>
      )}
    </section>
  );
}
