import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Compass,
  RefreshCw,
  Sparkles,
  Sprout,
  Sun,
  Trash2,
} from 'lucide-react';
import type {
  CuriositySeed,
  DailyPostcard,
  LifeRhythmSnapshot,
  ScrapbookEntry,
} from './life-rhythm.js';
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
