import { createHash } from 'node:crypto';
import type { Store } from './store.js';
import type { Action, Observation } from './types.js';
import type { ExperienceTrial } from './experience.js';
import { semanticPage } from './execution-progress.js';

export interface TapPreviewImage {
  png: string;
  detail: string;
  crop: [number, number, number, number];
  width: number;
  height: number;
  point: { x: number; y: number };
  layout: number[];
}
export interface TapPlacement {
  key: string;
  page: string;
  layout: number[];
  point: { x: number; y: number };
  target?: Extract<Action, { kind: 'tap' }>['target'];
  beforeObservationId: string;
  screenshotHash: string;
  previewed: boolean;
}
export interface TapFeedback {
  actionEventId: number;
  hit: boolean;
  evidence: string;
}
export interface TapOutcome {
  hit: boolean;
  evidence: string;
  observationId: string;
  source: 'same-brain-post-observation';
  at: string;
}
export const sameTapLayout = (a: number[], b: number[]) =>
  a.length === 256 &&
  b.length === 256 &&
  a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / 256 <= 6;
export class TapPractice {
  constructor(private store: Store) {}
  targetKey(action: Extract<Action, { kind: 'tap' }>, o: Observation): string {
    const page = semanticPage(o);
    const target = action.target?.resourceId || action.target?.text || action.target?.description || '';
    return createHash('sha256')
      .update(
        o.serial + '|' + page + '|' + target.normalize('NFKC').replace(/\s+/g, '').toLowerCase(),
      )
      .digest('hex')
      .slice(0, 24);
  }
  placement(
    action: Extract<Action, { kind: 'tap' }>,
    o: Observation,
    layout: number[],
    previewed: boolean,
  ): TapPlacement {
    const page = semanticPage(o);
    const key = this.targetKey(action, o);
    return {
      key,
      page,
      layout,
      target: action.target,
      point: { x: action.x! / o.width, y: action.y! / o.height },
      beforeObservationId: o.screen!.observationId,
      screenshotHash: createHash('sha256').update(o.screenshot!).digest('hex'),
      previewed,
    };
  }
  hasRecentMiss(action: Extract<Action, { kind: 'tap' }>, o: Observation): boolean {
    const key = this.targetKey(action, o);
    for (const trial of this.trials()) {
      if (trial.tapPlacement?.key !== key) continue;
      if (trial.tapOutcome?.hit === false) return true;
      if (trial.businessEvidence?.verified || trial.tapOutcome?.hit === true) return false;
    }
    return false;
  }
  private trials() {
    return this.store.get<ExperienceTrial[]>('experienceTrials') ?? [];
  }
  familiar(placement: TapPlacement) {
    let hits = 0;
    const required = this.store.config().perception.tapPreviewFamiliarHits;
    for (const trial of this.trials()) {
      const p = trial.tapPlacement;
      if (
        !p ||
        p.key !== placement.key ||
        !sameTapLayout(p.layout, placement.layout) ||
        Math.hypot(p.point.x - placement.point.x, p.point.y - placement.point.y) > 0.025
      )
        continue;
      if (trial.tapOutcome?.hit === false) return false;
      if (trial.businessEvidence?.verified || trial.tapOutcome?.hit === true) hits++;
      if (hits >= required) return true;
    }
    return false;
  }
  /**
   * Bottom-bar controls (e.g. chat Send button at y >= 0.78) stay anchored at the exact same
   * screen coordinates even as chat bubbles scroll above them and change full-screen layout.
   */
  familiarFixedBottomAnchor(placement: TapPlacement): boolean {
    if (placement.point.y < 0.78) return false;
    for (const trial of this.trials()) {
      const p = trial.tapPlacement;
      if (
        !p ||
        p.key !== placement.key ||
        Math.hypot(p.point.x - placement.point.x, p.point.y - placement.point.y) > 0.025
      )
        continue;
      if (trial.tapOutcome?.hit === false) return false;
      if (trial.businessEvidence?.verified || trial.tapOutcome?.hit === true) return true;
    }
    return false;
  }
  pending() {
    const trial = this.trials().find((t) => t.tapPlacement && t.resultEventId);
    if (!trial || trial.tapOutcome) return;
    const row = this.store.db
      .prepare("SELECT data FROM events WHERE id=? AND kind='action-result'")
      .get(trial.resultEventId!) as { data: string } | undefined;
    const result = row ? { data: JSON.parse(row.data) } : undefined,
      actionEventId = result?.data.event;
    const latest = this.store.db
      .prepare("SELECT id FROM events WHERE kind='action-start' ORDER BY id DESC LIMIT 1")
      .get() as { id: number } | undefined;
    if (latest?.id !== actionEventId) return;
    if (!Number.isInteger(actionEventId) || result?.data.commandAcknowledged !== true) return;
    return {
      trial,
      actionEventId: actionEventId as number,
      target: trial.tapPlacement!.target ?? trial.target,
      point: trial.tapPlacement!.point,
    };
  }
  feedback(value: TapFeedback | undefined, o: Observation, frames?: { screenshot: string }[]) {
    if (
      !value ||
      !Number.isInteger(value.actionEventId) ||
      typeof value.hit !== 'boolean' ||
      typeof value.evidence !== 'string' ||
      !value.evidence.trim() ||
      value.evidence.length > 160
    )
      return;
    const pending = this.pending(),
      p = pending?.trial.tapPlacement;
    if (
      !pending ||
      !p ||
      pending.actionEventId !== value.actionEventId ||
      pending.trial.tapOutcome ||
      !o.screenshot ||
      !o.screen?.image
    )
      return;
    const latest = this.store.db
      .prepare("SELECT id FROM events WHERE kind='action-start' ORDER BY id DESC LIMIT 1")
      .get() as { id: number } | undefined;
    if (
      latest?.id !== value.actionEventId ||
      p.beforeObservationId === o.screen.observationId ||
      !frames?.some(
        (f) => createHash('sha256').update(f.screenshot).digest('hex') === p.screenshotHash,
      )
    )
      return;
    if (value.hit && createHash('sha256').update(o.screenshot).digest('hex') === p.screenshotHash)
      return;
    const outcome: TapOutcome = {
      hit: value.hit,
      evidence: value.evidence,
      observationId: o.screen.observationId,
      source: 'same-brain-post-observation',
      at: new Date().toISOString(),
    };
    this.store.set(
      'experienceTrials',
      this.trials().map((t) =>
        t.eventId === pending.trial.eventId ? { ...t, tapOutcome: outcome } : t,
      ),
    );
    this.store.event(
      'tap-practice-feedback',
      {
        actionEventId: value.actionEventId,
        trialEventId: pending.trial.eventId,
        ...outcome,
        interpretation: '落点效果的同脑观察；不证明消息送达、业务成功或程序性经验已验证',
      },
      pending.trial.goalId,
      o.package,
    );
  }
}
