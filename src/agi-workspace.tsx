import React, { useCallback, useEffect, useState } from 'react';
import {
  Image as ImageIcon,
  Layers,
  Map as MapIcon,
  Moon,
  RefreshCw,
  Search,
  Trash2,
  Wrench,
} from 'lucide-react';
import type { DreamRecord, LivingSkill } from './agi-cognition.js';
import type { UiStateGraphSummary } from './ui-state-graph.js';
import type { VisualMemoryEntry } from './visual-memory.js';
import { humanAppName, humanDateTime } from './client-format.js';

type RpcFn = (method: string, payload?: any) => Promise<any>;

/** 记忆星图页下方：认知与技能演进工作台（活体技能包 / 视觉记忆相册 / App 界面地图 / 夜间做梦复盘） */
export function AgiEvolutionStudio({ rpc }: { rpc: RpcFn }) {
  const [subTab, setSubTab] = useState<'skills' | 'visual' | 'ui-graph' | 'dream'>('skills');
  const [skills, setSkills] = useState<LivingSkill[]>([]);
  const [visuals, setVisuals] = useState<VisualMemoryEntry[]>([]);
  const [visualQuery, setVisualQuery] = useState('');
  const [uiGraph, setUiGraph] = useState<UiStateGraphSummary | null>(null);
  const [dreams, setDreams] = useState<DreamRecord[]>([]);

  const loadAll = useCallback(async () => {
    try {
      const [s, v, g, d] = await Promise.all([
        rpc('agi-skills'),
        rpc('visual-memories', { limit: 24, ...(visualQuery.trim() ? { query: visualQuery.trim() } : {}) }).catch(() => []),
        rpc('ui-state-graph', { limit: 10 }).catch(() => null),
        rpc('dreams-list'),
      ]);
      if (Array.isArray(s)) setSkills(s);
      if (Array.isArray(v)) setVisuals(v);
      if (g && typeof g === 'object') setUiGraph(g);
      if (Array.isArray(d)) setDreams(d);
    } catch {}
  }, [rpc, visualQuery]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  return (
    <section className="studio-card">
      <div className="section-heading">
        <div className="heading-with-icon">
          <span className="icon-badge">
            <Layers size={16} />
          </span>
          <div>
            <h2>认知与技能演进实验室</h2>
            <small className="muted">活体技能包 · 视觉记忆相册 · App 界面地图 · 夜间做梦复盘</small>
          </div>
        </div>
        <button type="button" className="ghost-btn small-btn" onClick={() => void loadAll()}>
          <RefreshCw size={13} /> 刷新
        </button>
      </div>

      <div className="tl-filter-bar" role="tablist">
        {(
          [
            ['skills', `活体技能包 (${skills.length})`, Wrench],
            ['visual', `视觉记忆相册 (${visuals.length})`, ImageIcon],
            ['ui-graph', `App 界面地图 (${uiGraph?.totalStates ?? 0})`, MapIcon],
            ['dream', `夜间做梦复盘 (${dreams.length})`, Moon],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={'tl-filter-chip' + (subTab === id ? ' active' : '')}
            onClick={() => setSubTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {subTab === 'skills' && (
        <div className="seed-list">
          {skills.length === 0 ? (
            <p className="muted">
              还没有沉淀出活体技能包；她在手机里摸索出稳定步骤，或夜间做梦反事实复盘后会自动沉淀到这里。
            </p>
          ) : (
            skills.map((s) => (
              <article key={s.id} className="seed-item">
                <div className="seed-head">
                  <strong>
                    {s.name} <span className="event-app-tag">{humanAppName(s.package)}</span>
                    {s.domain && s.domain !== 'app-play' && (
                      <span className="studio-chip">{s.domain}</span>
                    )}
                    {s.macro && s.macro.steps.length > 0 && (
                      <span className="studio-pill harvested">
                        ⚡ 肌肉记忆 {s.macro.steps.length}步
                        {s.macro.params.length ? ` (${s.macro.params.join(', ')})` : ''}
                        {(s.macro.consecutiveMacroFails ?? 0) >= 2 ? ' · 待修复' : ''}
                      </span>
                    )}
                  </strong>
                  <span className={'studio-pill ' + (s.status === 'proven' ? 'harvested' : '')}>
                    v{s.version} · {s.status} · {s.successCount}成/{s.failCount}败
                  </span>
                </div>
                <p className="muted">触发：{s.triggerCondition}</p>
                <div className="seed-angles">
                  {s.steps.map((st, idx) => (
                    <span key={idx} className="studio-chip">
                      {idx + 1}. {st}
                    </span>
                  ))}
                </div>
                {s.recoveryRules.length > 0 && (
                  <p className="seed-harvest">回退避坑：{s.recoveryRules.join('；')}</p>
                )}
              </article>
            ))
          )}
        </div>
      )}

      {subTab === 'visual' && (
        <div className="studio-stack">
          <form
            className="fact-form"
            onSubmit={(e) => {
              e.preventDefault();
              void loadAll();
            }}
          >
            <input
              type="text"
              placeholder="按画面内容、话题、情绪或 App 检索视觉记忆…"
              value={visualQuery}
              onChange={(e) => setVisualQuery(e.target.value)}
            />
            <button type="submit" className="primary small-btn">
              <Search size={13} /> 检索
            </button>
            {visualQuery && (
              <button
                type="button"
                className="ghost-btn small-btn"
                onClick={() => setVisualQuery('')}
              >
                清空
              </button>
            )}
          </form>
          {visuals.length === 0 ? (
            <p className="muted">还没有存下视觉记忆片段；她在刷视频、记手账或发现有趣画面时会自动收藏到这里。</p>
          ) : (
            <div className="visual-memory-grid">
              {visuals.map((v) => (
                <article key={v.id} className="visual-memory-card">
                  {v.imageDataUrl && (
                    <img src={v.imageDataUrl} alt={v.title} className="visual-memory-img" />
                  )}
                  <div className="visual-memory-body">
                    <div className="seed-head">
                      <strong>{v.title}</strong>
                      <button
                        type="button"
                        className="journal-del-btn"
                        title="删除这张视觉记忆"
                        onClick={() =>
                          void rpc('visual-memory-delete', { id: v.id }).then(() => loadAll())
                        }
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                    <p>{v.caption}</p>
                    <small className="muted">
                      {humanAppName(v.package)} · {v.mood} · {humanDateTime(v.at)}
                    </small>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'ui-graph' && (
        <div className="studio-stack">
          {!uiGraph || uiGraph.totalStates === 0 ? (
            <p className="muted">
              正在持续记录她的真实操作轨迹，积累页面跳转后会自动形成各 App 的可导航界面地图与卡点提示。
            </p>
          ) : (
            <>
              <div className="seed-angles">
                <span className="studio-chip">已记住界面：{uiGraph.totalStates}</span>
                <span className="studio-chip">已验证跳转边：{uiGraph.totalEdges}</span>
                {uiGraph.packages.map((p) => (
                  <span key={p.package} className="studio-chip">
                    {humanAppName(p.package)} · {p.states}页/{p.edges}边
                    {p.deadEnds > 0 ? ` · ${p.deadEnds}卡点` : ''}
                  </span>
                ))}
              </div>
              {uiGraph.bottlenecks.length > 0 && (
                <div className="seed-list">
                  <strong>近期卡点（已自动喂入夜间做梦复盘）</strong>
                  {uiGraph.bottlenecks.map((b, idx) => (
                    <div key={idx} className="seed-item">
                      <div className="seed-head">
                        <span>
                          [{humanAppName(b.package)}] {b.stateLabel} → {b.action}
                        </span>
                        <span className="studio-pill dormant">
                          尝试 {b.attempts} 次 · 变化率 {Math.round(b.changedRate * 100)}%
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {uiGraph.recentTransitions.length > 0 && (
                <div className="seed-list">
                  <strong>已验证有效跳转</strong>
                  {uiGraph.recentTransitions.map((t, idx) => (
                    <div key={idx} className="seed-item">
                      <div className="seed-head">
                        <span>
                          [{humanAppName(t.package)}] {t.from} —({t.action})→ {t.to}
                        </span>
                        <span className="studio-pill harvested">
                          {t.attempts}次 · {Math.round(t.changedRate * 100)}%
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {subTab === 'dream' && (
        <div className="seed-list">
          {dreams.length === 0 ? (
            <p className="muted">还没有梦境记录，她在后台整理复盘后会自动沉淀到这里。</p>
          ) : (
            dreams.slice(0, 8).map((d) => (
              <article key={d.id} className="scrap-item">
                <div className="seed-head">
                  <strong>{d.day} 的梦</strong>
                  <small className="muted">{d.modelTag}</small>
                </div>
                <p>{d.dreamNarrative}</p>
                <blockquote className="scrap-quote">晨间念头：{d.morningSpark}</blockquote>
                {d.counterfactualLessons.map((l, i) => (
                  <div key={i} className="muted" style={{ fontSize: 12 }}>
                    • [{humanAppName(l.package)}] {l.mistake} → {l.betterPath}
                  </div>
                ))}
              </article>
            ))
          )}
        </div>
      )}
    </section>
  );
}
