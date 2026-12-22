import { randomUUID } from 'node:crypto';
import { Store, redact } from './store.js';

export interface LifePlan {
  id: string;
  title: string;
  why: string;
  nextStep: string;
  status: 'active' | 'paused' | 'completed' | 'cancelled';
  dueAt: string | null;
  source: 'human' | 'autonomous';
  createdAt: string;
  updatedAt: string;
}
export type PlanProposalResult =
  | { status: 'applied'; plan: LifePlan; created: boolean; normalizedUnknownId: boolean }
  | { status: 'rejected' | 'stale'; reason: string };
export interface PlanProposalOptions {
  expectedRevisions?: ReadonlyMap<string, string>;
}
/** Plans are intentions, never proof that an activity happened. Persist across goals/restarts. */
export class Continuity {
  constructor(private readonly store: Store) {}
  plans(): LifePlan[] {
    return this.store.get<LifePlan[]>('lifePlans') ?? [];
  }
  save(value: unknown, source: LifePlan['source'] = 'human'): LifePlan {
    const v = value as Partial<LifePlan>;
    if (!v || typeof v !== 'object') throw new Error('计划格式无效');
    const all = this.plans();
    const old = typeof v.id === 'string' ? all.find((p) => p.id === v.id) : undefined;
    if (v.id && !old) throw new Error('计划不存在，请刷新');
    const clean = (field: 'title' | 'why' | 'nextStep', max: number) => {
      const text = v[field] ?? old?.[field] ?? '';
      if (typeof text !== 'string' || text.length > max) throw new Error('计划文字超出范围');
      return redact(text).trim();
    };
    const title = clean('title', 240),
      why = clean('why', 600),
      nextStep = clean('nextStep', 1000);
    if (!title || !nextStep) throw new Error('计划需要标题和下一步');
    const status = v.status ?? old?.status ?? 'active';
    if (!['active', 'paused', 'completed', 'cancelled'].includes(status))
      throw new Error('计划状态无效');
    const due = v.dueAt === undefined ? (old?.dueAt ?? null) : v.dueAt;
    if (due !== null && (typeof due !== 'string' || !Number.isFinite(Date.parse(due))))
      throw new Error('计划时间须为有效日期或留空');
    const now = new Date().toISOString();
    const plan: LifePlan = {
      id: old?.id ?? randomUUID(),
      title,
      why,
      nextStep,
      status,
      dueAt: due ? new Date(due).toISOString() : null,
      source: old?.source ?? source,
      createdAt: old?.createdAt ?? now,
      updatedAt: now,
    };
    if (!old && all.filter((p) => p.status === 'active' || p.status === 'paused').length >= 40)
      throw new Error('待续计划已达40项，请先整理');
    const next = [plan, ...all.filter((p) => p.id !== plan.id)];
    const unfinished = next.filter((p) => p.status === 'active' || p.status === 'paused');
    this.store.set('lifePlans', [
      ...unfinished,
      ...next.filter((p) => p.status === 'completed' || p.status === 'cancelled').slice(0, 100),
    ]);
    this.store.event('life-plan-updated', { plan, intentionOnly: true });
    return plan;
  }
  /** Model proposals never turn validation mistakes into a life-loop failure.
   * Human save stays strict. Unknown model IDs are not identities: only a full
   * intention may become a new server-generated UUID. Compare the pre-model
   * snapshot here as well, so a concurrent human edit/cancellation always wins.
   */
  applyProposal(value: unknown, options: PlanProposalOptions = {}): PlanProposalResult {
    const reject = (
      reason: string,
      status: 'rejected' | 'stale' = 'rejected',
    ): PlanProposalResult => {
      this.store.event(
        status === 'stale' ? 'stale-life-plan-skipped' : 'life-plan-proposal-rejected',
        { reason },
      );
      return { status, reason };
    };
    if (!value || typeof value !== 'object' || Array.isArray(value)) return reject('计划格式无效');
    const v = value as Partial<LifePlan>;
    if (v.id !== undefined && typeof v.id !== 'string') return reject('计划ID格式无效');
    const id = v.id?.trim() || undefined;
    const old = id ? this.plans().find((p) => p.id === id) : undefined;
    if (
      id &&
      options.expectedRevisions &&
      options.expectedRevisions.get(id) !== (old ? JSON.stringify(old) : undefined)
    )
      return reject('计划在思考期间已改变', 'stale');
    if (
      old &&
      (old.status === 'cancelled' || old.status === 'completed') &&
      v.status !== undefined &&
      v.status !== old.status
    )
      return reject('已结束的计划不能被自主提案重新开启', 'stale');
    const unknown = !!id && !old;
    if (
      unknown &&
      (!(typeof v.title === 'string' && v.title.trim()) ||
        !(typeof v.nextStep === 'string' && v.nextStep.trim()))
    )
      return reject('未知计划ID且缺少完整标题和下一步');
    try {
      const plan = this.save({ ...v, id: old?.id }, 'autonomous');
      return { status: 'applied', plan, created: !old, normalizedUnknownId: unknown };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      // Only expected model/limit validation failures are recoverable. Disk/DB
      // errors still surface rather than silently pretending the plan was saved.
      if (
        /^(计划格式无效|计划不存在，请刷新|计划文字超出范围|计划需要标题和下一步|计划状态无效|计划时间须为有效日期或留空|待续计划已达40项，请先整理)$/.test(
          reason,
        )
      )
        return reject(reason);
      throw error;
    }
  }
  context(now = new Date()): LifePlan[] {
    const active = this.plans()
      .filter((p) => p.status === 'active')
      .sort((a, b) => {
        const overdue = (p: LifePlan) => (p.dueAt && Date.parse(p.dueAt) <= now.getTime() ? 0 : 1);
        return (
          overdue(a) - overdue(b) ||
          (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999') ||
          b.updatedAt.localeCompare(a.updatedAt)
        );
      })
      .slice(0, 12);
    const staleCutoff = now.getTime() - 14 * 86400_000;
    const pausedAll = this.plans()
      .filter((p) => p.status === 'paused')
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const freshPaused = pausedAll.filter((p) => Date.parse(p.updatedAt) >= staleCutoff).slice(0, 8);
    const stalePaused = pausedAll.filter((p) => Date.parse(p.updatedAt) < staleCutoff).slice(0, 3);
    const paused = [...freshPaused, ...stalePaused].slice(0, 10);
    return [...active, ...paused];
  }
}
