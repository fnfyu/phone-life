import type { ActionExecutionOptions } from './action-executor.js';
import { type ExecutionProgress, semanticPage } from './execution-progress.js';
import type { ThreadCue } from './lived-memory.js';
import type { DevicePort } from './runtime-ports.js';
import type {
  TapPositionOrigin,
  prepareRuntimeScreenAction,
  previewRuntimeTap,
} from './runtime-screen.js';
import type { Safety } from './safety.js';
import { socialBlockReason } from './social-policy.js';
import type { Store } from './store.js';
import type { Action, Config, Conversation, Decision, Observation } from './types.js';

// 执行层只回报动作实际走到哪一步；目标状态、运行阶段、退避与学习反馈由编排层依据结果决定。
export type ActionOutcome =
  | { kind: 'superseded' }
  | { kind: 'refused'; reason: string; approval: boolean }
  | { kind: 'deferred'; reason: string; retryAfterMs: number }
  | { kind: 'not-dispatched'; reason: string; failure?: string }
  | { kind: 'method-rejected'; reason: string; stuck: boolean; alternatives: string[] }
  | { kind: 'executed' };

export interface ActDeps {
  store: Store;
  device: Pick<DevicePort, 'status' | 'semanticInput'>;
  safety: Pick<Safety, 'check' | 'canObserve'>;
  executionProgress: Pick<ExecutionProgress, 'assess'>;
  socialStatus: (c: Config) => { hourlyCount: number };
  screenObservation: (capture: boolean, c: Config, signal: AbortSignal) => Promise<Observation>;
  prepareScreenAction: (
    action: Action,
    o: Observation,
    signal: AbortSignal,
    basis: Observation,
    allowCoordinateFallback: boolean,
  ) => ReturnType<typeof prepareRuntimeScreenAction>;
  previewTap: (
    action: Action,
    o: Observation,
    signal: AbortSignal,
    tapOrigin?: TapPositionOrigin,
  ) => ReturnType<typeof previewRuntimeTap>;
  execute: (action: Action, signal: AbortSignal, options: ActionExecutionOptions) => Promise<unknown>;
  // 控制代次或模式变化后，本轮结果不再属于当前运行。
  isCurrent: () => boolean;
  setNextAction: (action: Action | null) => void;
}

export interface ActInput {
  action: Action;
  // 做出决策时的配置；派发前与最新配置比对。
  config: Config;
  observation: Observation;
  chat: Conversation | null;
  screenReading?: Decision['screenReading'];
  goalId: string | null;
  procedureIds: string[];
  signal: AbortSignal;
}

function socialDeferral(
  deps: ActDeps,
  current: Config,
  action: Action,
  pkg: string,
  goalId: string | null,
  extra: Record<string, unknown> = {},
) {
  const block = socialBlockReason(
    current,
    action,
    pkg,
    deps.store.get<string>('lastSocialActionAt') ?? null,
    deps.socialStatus(current).hourlyCount,
  );
  if (!block) return undefined;
  deps.store.event(
    'social-send-blocked',
    {
      actionKind: action.kind,
      kind: block.kind,
      reason: block.reason,
      retryAfterMs: block.retryAfterMs,
      ...extra,
    },
    goalId,
    pkg,
  );
  return block;
}

export async function actOnDecision(deps: ActDeps, input: ActInput): Promise<ActionOutcome> {
  const { action, config: c, observation: o, chat, goalId, procedureIds, signal } = input;
  const current = deps.store.config();
  if (action.kind === 'recall') {
    const v = deps.safety.check(action, o, current, goalId, false);
    if (!v.allowed) return { kind: 'refused', reason: v.reason, approval: false };
    await deps.execute(v.action!, signal, { goalId, procedureIds });
    return { kind: 'executed' };
  }
  const readingTitle = input.screenReading && o.screenshot ? input.screenReading.title.trim() : '';
  const memoryThread: ThreadCue | undefined = readingTitle
    ? { title: readingTitle, ...(chat?.title === readingTitle ? { id: chat.id } : {}) }
    : chat
      ? { id: chat.id, title: chat.title }
      : undefined;
  const socialBlock = socialDeferral(deps, current, action, o.package, goalId, {
    quietHours: current.socialQuietHours,
  });
  if (socialBlock) {
    if (socialBlock.kind !== 'quiet-hours')
      deps.store.event(
        'execution-repeat-prevented',
        {
          reason: socialBlock.reason,
          kind: socialBlock.kind,
          policy: 'social cooldown or hourly limit; no replay',
        },
        goalId,
        o.package,
      );
    deps.setNextAction(null);
    return { kind: 'deferred', reason: socialBlock.reason, retryAfterMs: socialBlock.retryAfterMs };
  }
  deps.setNextAction(action);
  if (
    current.serial !== c.serial ||
    !current.dataConsent ||
    (!current.everydayActions && !current.freeRoam)
  )
    return { kind: 'superseded' };
  const wantsVisual = [
    'tap',
    'double_tap',
    'multi_tap',
    'long_press',
    'voice_message',
    'swipe',
    'fling',
    'edge_swipe',
    'gesture',
    'multi_gesture',
    'two_finger_swipe',
    'rotate_gesture',
    'pinch_zoom',
    'drag_slider',
    'action_sequence',
    'compose_text',
    'send_chat',
  ].includes(action.kind);
  let fresh: Observation;
  if (current.freeRoam) fresh = o;
  else if (action.kind === 'tap') {
    const status = await deps.device.status(signal);
    signal.throwIfAborted();
    if (
      !status.connected ||
      status.serial !== o.serial ||
      status.width !== o.width ||
      status.height !== o.height
    ) {
      deps.setNextAction(null);
      return { kind: 'not-dispatched', reason: '设备状态变化，重新观察' };
    }
    fresh = o;
  } else
    fresh = await deps.screenObservation(
      wantsVisual && deps.safety.canObserve(o.package, current),
      current,
      signal,
    );
  const rawChanged = fresh.fingerprint !== o.fingerprint;
  const semanticChanged = semanticPage(fresh) !== semanticPage(o);
  if (rawChanged)
    deps.store.event(
      'transient-observation-change-ignored',
      {
        actionKind: action.kind,
        package: o.package,
        rawFingerprintChanged: true,
        semanticPageChanged: semanticChanged,
        policy: 'do-not-discard-action-on-screen-change',
      },
      goalId,
      o.package,
    );
  deps.store.set('lastActionPrecheck', null);
  // Never paste a historical model-view PNG onto a newly observed tree.
  const prepared = await deps.prepareScreenAction(action, fresh, signal, o, true);
  signal.throwIfAborted();
  if (!deps.isCurrent()) return { kind: 'superseded' };
  if (!prepared.action) {
    deps.setNextAction(null);
    deps.store.event(
      'action-position-missing',
      {
        action,
        observationId: o.screen?.observationId,
        ocrStatus: o.ocr?.status ?? null,
        ocrWords: o.ocr?.textTargets.length ?? 0,
      },
      goalId,
      o.package,
    );
    return {
      kind: 'not-dispatched',
      reason: '还没有选定点击位置，重新看一下',
      failure: 'action-position-missing',
    };
  }
  deps.setNextAction(prepared.action);
  const v = deps.safety.check(prepared.action, fresh, current, goalId, true, prepared.resolution);
  if (!v.allowed) {
    if (!v.approval) deps.store.event('action-blocked', { action, reason: v.reason }, goalId, o.package);
    return { kind: 'refused', reason: v.reason, approval: !!v.approval };
  }
  const latestSocialBlock = socialDeferral(deps, current, action, fresh.package, goalId);
  if (latestSocialBlock) {
    deps.setNextAction(null);
    return {
      kind: 'deferred',
      reason: latestSocialBlock.reason,
      retryAfterMs: latestSocialBlock.retryAfterMs,
    };
  }
  const previewed = await deps.previewTap(v.action!, fresh, signal, prepared.tapOrigin);
  signal.throwIfAborted();
  if (!deps.isCurrent()) return { kind: 'superseded' };
  if (!previewed.action) {
    deps.setNextAction(null);
    return { kind: 'not-dispatched', reason: '重新看看目标的位置' };
  }
  const finalAction = previewed.action;
  fresh = previewed.observation;
  deps.setNextAction(finalAction);
  const executionResolution = previewed.tapPlacement ? undefined : prepared.resolution;
  const assessmentFallback =
    typeof fresh.screenshot === 'string' &&
    fresh.screenshot.length > 0 &&
    (finalAction.kind === 'swipe' ||
      finalAction.kind === 'gesture' ||
      finalAction.kind === 'pinch_zoom' ||
      finalAction.kind === 'drag_slider' ||
      ((finalAction.kind === 'tap' || finalAction.kind === 'long_press') && 'x' in finalAction));
  const assessmentStrategy = executionResolution
    ? 'resolved-target'
    : assessmentFallback
      ? 'coordinate'
      : ['text', 'compose_text'].includes(finalAction.kind) &&
          deps.device.semanticInput &&
          ['com.tencent.mm', 'com.tencent.mobileqq'].includes(fresh.package)
        ? 'semantic-input'
        : 'legacy';
  const assessment = deps.executionProgress.assess(
    finalAction,
    fresh,
    assessmentStrategy,
    executionResolution,
  );
  if (!assessment.allowed) {
    deps.setNextAction(null);
    return {
      kind: 'method-rejected',
      reason: assessment.reason,
      stuck: assessment.kind === 'capability-gap' || assessment.halt,
      alternatives: assessment.alternatives,
    };
  }
  await deps.execute(finalAction, signal, {
    goalId,
    memoryThread,
    resolution: executionResolution,
    procedureIds,
    tapPlacement: previewed.tapPlacement,
  });
  return { kind: 'executed' };
}
