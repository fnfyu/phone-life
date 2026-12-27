import React, { useState } from 'react';
import { evidenceText, humanDateTime, humanMode, visibleRuntimeReason } from './client-format.js';
import type { LifePlan } from './continuity.js';
import type { Rpc } from './settings-rpc.js';
import { requestConfirm } from './confirm-dialog.js';

export function useLifeWorkspace({
  active,
  companionName,
  companionRole,
  rpc,
  state,
  setState,
  busy,
  run,
  setNotice,
  refresh,
  control,
  changeTab,
}: {
  active: boolean;
  companionName?: string;
  companionRole?: string;
  rpc: Rpc;
  state: any;
  setState: React.Dispatch<React.SetStateAction<any>>;
  busy: boolean;
  run: (fn: () => Promise<any>) => Promise<any>;
  setNotice: (message: string) => void;
  refresh: () => Promise<void>;
  control: (mode: string) => Promise<any>;
  changeTab: (tab: string) => void;
}) {
  const [planTitle, setPlanTitle] = useState(''),
    [planNextStep, setPlanNextStep] = useState(''),
    [planWhy, setPlanWhy] = useState(''),
    [preparation, setPreparation] = useState<any>(null);
  const refreshPlans = async () => {
    const plans = await rpc('life-plans');
    setState((current: any) => (current ? { ...current, plans } : current));
  };
  const finishPlan = (plan: LifePlan, cancel: boolean) =>
    run(async () => {
      if (cancel) await rpc('cancel-life-plan', { id: plan.id });
      else
        await rpc('save-life-plan', {
          id: plan.id,
          title: plan.title,
          nextStep: plan.nextStep,
          why: plan.why,
          status: 'completed',
          dueAt: plan.dueAt,
          source: plan.source,
        });
      setNotice(cancel ? '计划已取消。' : '计划已标记完成。');
      await refreshPlans();
    });
  return active && state ? (
    <div className="stack">
      <section className="life">
        <p className="muted">{companionRole || '你的手机伙伴'}</p>
        <h2>{companionName || '伙伴'}的生活</h2>
        <p>
          运行状态：<strong>{humanMode(state.mode)}</strong>
          {visibleRuntimeReason(state.reason) ? ` · ${visibleRuntimeReason(state.reason)}` : ''}
        </p>
        {state.life ? (
          <>
            <div className="metrics">
              <div>
                <span>正在做什么</span>
                <strong>{state.life.activity || '尚未记录'}</strong>
              </div>
              <div>
                <span>此刻心情</span>
                <strong>{state.life.mood || '尚未记录'}</strong>
              </div>
            </div>
            <h3>此刻的想法</h3>
            <p className="prose">
              {state.life.thought || '还没有留下想法。'}
            </p>
            <p className="muted">
              最近更新：{humanDateTime(state.life.updatedAt, '尚未记录')}
            </p>
          </>
        ) : (
          <p className="empty">
            还没有动静。启动后，她在做什么、想什么、心情怎样都会显示在这里。
          </p>
        )}
        <p className="muted">
          下次活动：{humanDateTime(state.wakeAt, '尚未安排')} · 当前目标：
          {state.goal?.title || '没有进行中的目标'}
        </p>
        <div className="controls">
          <button
            className="primary"
            disabled={busy || state.mode === 'running'}
            onClick={() => control('running')}
          >
            {state.mode === 'stopped' ? '启动自主生活' : '恢复自主生活'}
          </button>
          <button
            disabled={busy}
            onClick={() =>
              run(async () => {
                await rpc('wake');
                await refresh();
                setNotice('已叫醒她。');
              })
            }
          >
            唤醒并恢复运行
          </button>
          <button disabled={busy || state.mode !== 'running'} onClick={() => control('paused')}>
            暂停陪伴活动
          </button>
          <button disabled={busy} onClick={() => changeTab('journal')}>
            翻开日记
          </button>
        </div>
        <small>
          唤醒会打断她的休息或暂停，让她接着活动。
        </small>
      </section>
      <section>
        <h2>设备准备</h2>
        <p className="muted">
          点亮手机屏幕，她不会因此开始活动。手机设了锁屏密码时无法自动解锁。
        </p>
        <button
          disabled={busy}
          onClick={() =>
            run(async () => {
              setPreparation(null);
              const result = await rpc('prepare-device');
              setPreparation(result);
            })
          }
        >
          准备设备
        </button>
        {preparation !== null && (
          <div role="status">
            <h3>设备准备结果</h3>
            <p>
              {preparation?.ready === true || preparation?.ok === true
                ? '手机已唤醒。'
                : preparation?.reason || preparation?.message || '结果见下方详情。'}
            </p>
            <details>
              <summary>查看原始回执</summary>
              <pre>{JSON.stringify(preparation, null, 2)}</pre>
            </details>
          </div>
        )}
      </section>
      <section>
        <h2>长期打算</h2>
        <p className="muted">她根据自己的兴趣和经历定下、慢慢调整的打算。</p>
        <button disabled={busy} onClick={() => run(refreshPlans)}>
          刷新计划
        </button>
        <details>
          <summary>高级：人工补充或纠正计划（可选）</summary>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (busy || !planTitle.trim() || !planNextStep.trim()) return;
              void run(async () => {
                await rpc('save-life-plan', {
                  title: planTitle.trim(),
                  nextStep: planNextStep.trim(),
                  why: planWhy.trim() || undefined,
                  status: 'active',
                  source: 'human',
                });
                setPlanTitle('');
                setPlanNextStep('');
                setPlanWhy('');
                setNotice('计划已添加。');
                await refreshPlans();
              });
            }}
          >
            <div className="formgrid">
              <label>
                计划标题
                <input
                  disabled={busy}
                  required
                  maxLength={160}
                  value={planTitle}
                  onChange={(event) => setPlanTitle(event.target.value)}
                />
              </label>
              <label>
                下一步
                <input
                  disabled={busy}
                  required
                  maxLength={500}
                  value={planNextStep}
                  onChange={(event) => setPlanNextStep(event.target.value)}
                />
              </label>
            </div>
            <label>
              为什么（可选）
              <input
                disabled={busy}
                maxLength={500}
                value={planWhy}
                onChange={(event) => setPlanWhy(event.target.value)}
              />
            </label>
            <button
              type="submit"
              className="primary"
              disabled={busy || !planTitle.trim() || !planNextStep.trim()}
            >
              添加计划
            </button>
          </form>
        </details>
        {!(state.plans ?? []).length ? (
          <p className="empty">还没有长期打算。</p>
        ) : (
          (state.plans as LifePlan[]).map((plan) => (
            <article className="row" key={plan.id}>
              <h3>{plan.title}</h3>
              <p>
                {(
                  {
                    active: '进行中',
                    paused: '已暂停',
                    completed: '已标记完成',
                    cancelled: '已取消',
                  } as Record<string, string>
                )[plan.status] || plan.status}{' '}
                · {plan.source === 'human' ? '用户计划' : '自主计划'}
              </p>
              <p className="prose">下一步：{plan.nextStep}</p>
              {plan.why && <p className="prose">缘由：{plan.why}</p>}
              <small>
                到期：{plan.dueAt || '未指定'} · 更新：{plan.updatedAt}
              </small>
              {['active', 'paused'].includes(plan.status) && (
                <details>
                  <summary>高级：调整这项计划的记录</summary>
                  <div className="controls">
                    <button disabled={busy} onClick={() => finishPlan(plan, false)}>
                      标记完成
                    </button>
                    <button
                      disabled={busy}
                      onClick={() => {
                        void requestConfirm(`取消计划「${plan.title}」？`).then((ok) => {
                          if (ok) void finishPlan(plan, true);
                        });
                      }}
                    >
                      取消计划
                    </button>
                  </div>
                </details>
              )}
            </article>
          ))
        )}
      </section>
      <section>
        <h2>媒体观察 · 稀疏样本</h2>
        <p className="help">
          看视频时每隔一会儿截一张图，只是零散片段。声音需要单独授权才会采集。截图会发给模型服务商。
        </p>
        {!(state.mediaSessions ?? []).length ? (
          <p className="empty">暂无媒体观察记录。</p>
        ) : (
          state.mediaSessions.map((media: any) => (
            <article className="row" key={media.id}>
              <h3>{media.title || '未命名媒体'}</h3>
              <p>
                {media.package} ·{' '}
                {media.status === 'interrupted' ? '观察中断（局部样本）' : '已记录局部样本'}
              </p>
              <p>
                稀疏截图 {media.sampleCount ?? 0} 张 · 观察窗口 {media.observedSeconds ?? 0}{' '}
                秒
              </p>
              <small>
                {media.startedAt} — {media.endedAt || '未记录结束时间'} · 音轨证据：
                {media.audioEvidence === undefined && media.audio === undefined
                  ? '无'
                  : evidenceText(media.audioEvidence ?? media.audio)}
              </small>
              <p className="prose">局部摘要：{media.summary || '尚无摘要'}</p>
              <p className="prose">
                不确定性：
                {typeof media.uncertainty === 'string'
                  ? media.uncertainty
                  : media.uncertainty
                    ? JSON.stringify(media.uncertainty)
                    : '只截到零散画面。'}
              </p>
            </article>
          ))
        )}
      </section>
    </div>
  ) : null;
}
