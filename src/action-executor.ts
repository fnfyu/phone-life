import { observeChat } from './conversation.js';
import type { ExecutionAttempt,ExecutionProgress } from './execution-progress.js';
import type { ExperienceMemory } from './experience.js';
import type { LivedMemory,ThreadCue } from './lived-memory.js';
import type { TimedFrame } from './media.js';
import type { DevicePort,ModelPort } from './runtime-ports.js';
import type { ScreenPerception } from './screen-perception.js';
import type { SemanticTarget,TargetResolution } from './screen-types.js';
import { verifyScreenTarget } from './screen-verification.js';
import { computeScreenDelta, type ScreenDeltaSummary } from './screen-delta.js';
import { isSocialSendAction,socialBlockReason,socialPolicyStatus } from './social-policy.js';
import { Store,redact } from './store.js';
import type { TapPlacement } from './tap-practice.js';
import type { Action, Config, Observation, TransientNotice } from './types.js';

export interface ActionExecutionOptions {
  goalId: string | null;
  memoryThread?: ThreadCue;
  resolution?: TargetResolution;
  manualMode?: 'paused' | 'takeover';
  procedureIds?: string[];
  origin?: 'diagnostic-model';
  tapPlacement?: TapPlacement;
}

export interface ActionExecutionRequest extends ActionExecutionOptions {
  action: Action;
  signal: AbortSignal;
  before: Observation | null;
  // Live checks preserve cancellations and reason changes during asynchronous dispatch.
  isCurrent(): boolean;
  currentReason(): string;
}

interface ActionExecutionIO {
  prepare(action: Action, before: Observation, signal: AbortSignal): Promise<void>;
  dispatch(action: Action, signal: AbortSignal): Promise<unknown>;
  observe(
    capture: boolean,
    config: Config,
    signal: AbortSignal,
    options: {
      notBefore: number;
      expected?: SemanticTarget['expected'];
      ocr?: boolean;
      flashScanSinceMs?: number;
    },
  ): Promise<Observation>;
  recordAccessibilityOutcome(
    kind: Action['kind'],
    failed: boolean,
    signal: AbortSignal,
  ): Promise<unknown>;
  feedback(value: { serial: string; package: string; frame: TimedFrame }): void;
  lastObservation?(): Observation | null;
  postObservation?(
    observation: Observation,
    meta: {
      actionKind: Action['kind'];
      action?: Action;
      before?: Observation;
      uiChanged: boolean | null;
      visualChanged: boolean | null;
      delta?: ScreenDeltaSummary;
      dispatchElapsedMs?: number;
      postObserveElapsedMs?: number;
    },
  ): void;
}

interface ActionExecutorDependencies {
  store: Store;
  device: Pick<DevicePort, 'executeTarget' | 'semanticInput'>;
  model: Pick<ModelPort, 'visionReady'>;
  executionProgress: ExecutionProgress;
  livedMemory: LivedMemory;
  experience: ExperienceMemory;
  perception: Pick<ScreenPerception, 'recordNoDispatch' | 'recordExecution'>;
  io: ActionExecutionIO;
}

/** Owns the dispatch/acknowledgement/verification lifecycle, including durable failure evidence. */
export class ActionExecutor {
  constructor(private readonly dependencies: ActionExecutorDependencies) {}

  async execute(request: ActionExecutionRequest): Promise<unknown> {
    const { store, device, model, executionProgress, livedMemory, perception, io } =
      this.dependencies;
    const {
      action,
      signal,
      goalId,
      memoryThread,
      resolution,
      manualMode,
      isCurrent,
      currentReason,
    } = request;
    signal.throwIfAborted();
    if (!isCurrent()) throw new Error('控制状态已变化，取消动作');
    const before = request.before;
    if (!before) throw new Error('执行前缺少当前观察');
    if (!manualMode) {
      await io.prepare(action, before, signal);
      signal.throwIfAborted();
      if (!isCurrent()) throw new Error('控制状态已变化，取消动作');
    }
    const started = this.begin(request, before);
    const { event, attempt, strategy, resolutionEvidence } = started;
    let postObservationAvailable = false;
    let executionCounted = false;
    let serviceOutcomeRecorded = false;
    let failurePhase: 'dispatch' | 'post-observation' | 'recording' = 'dispatch';
    try {
      const priorConfig = store.config();
      const coordinateAction =
        (action.kind === 'tap' || action.kind === 'long_press') &&
        typeof action.nodeId !== 'string' &&
        typeof action.x === 'number' &&
        typeof action.y === 'number';
      const needsPostActionScreenshot =
        coordinateAction ||
        action.kind === 'swipe' ||
        action.kind === 'fling' ||
        action.kind === 'edge_swipe' ||
        action.kind === 'gesture' ||
        action.kind === 'multi_gesture' ||
        action.kind === 'two_finger_swipe' ||
        action.kind === 'rotate_gesture' ||
        action.kind === 'pinch_zoom' ||
        action.kind === 'drag_slider' ||
        action.kind === 'multi_tap' ||
        action.kind === 'system_action' ||
        action.kind === 'set_orientation' ||
        action.kind === 'action_sequence' ||
        action.kind === 'run_skill' ||
        action.kind === 'scroll_until_text' ||
        action.kind === 'tap_and_type' ||
        (action.kind === 'compose_text' && action.send === true) ||
        action.kind === 'send_chat' ||
        action.kind === 'voice_message';
      const nonVisualActions: ReadonlySet<Action['kind']> = new Set([
        'watch',
        'listen',
        'listen_media',
        'recall',
        'read_attachment',
        'zoom_region',
        'asset_create',
        'asset_synthesize',
        'asset_sing',
        'voice_convert',
        'clipboard_get',
      ]);
      const visionReady =
        priorConfig.dataConsent &&
        (await (model.visionReady?.(priorConfig.models.vision ?? priorConfig.models.planning) ??
          false));
      const capture = priorConfig.freeRoam
        ? priorConfig.dataConsent && visionReady && !nonVisualActions.has(action.kind)
        : needsPostActionScreenshot &&
          priorConfig.dataConsent &&
          (priorConfig.perception.ocrEnabled || visionReady);
      signal.throwIfAborted();
      const submitted = executionProgress.dispatch(attempt.id);
      livedMemory.recordAction(
        event,
        action,
        before,
        submitted.stage,
        currentReason(),
        memoryThread,
        { dispatched: null, commandAcknowledged: false },
      );
      store.set('inFlight', {
        event,
        action,
        attemptId: attempt.id,
        stage: submitted.stage,
        startedAt: attempt.at,
      });
      if (resolution && !device.executeTarget)
        throw Object.assign(new Error('控制器未接入统一目标执行；未派发'), {
          code: 'TARGET_TRANSPORT_UNAVAILABLE',
          dispatched: false,
        });
      const dispatchStarted = performance.now();
      const dispatchStartedWallMs = Date.now();
      const result = resolution
        ? await device.executeTarget!(resolution, attempt.id, signal)
        : await io.dispatch(action, signal);
      const dispatchElapsedMs = performance.now() - dispatchStarted;
      const actionSettledAt = Date.now();
      const acknowledged = executionProgress.acknowledge(attempt.id, result);
      failurePhase = 'recording';
      const content = result as any;
      const participation =
        acknowledged.commandAcknowledged &&
        acknowledged.dispatched !== false &&
        ((action.kind === 'watch' && content?.observed === true && content.sampleCount > 0) ||
          (action.kind === 'listen_media' &&
            content?.source === 'android-audio-playback-capture' &&
            content.completed === true &&
            content.signalDetected === true) ||
          (action.kind === 'read_attachment' &&
            (content?.units?.some((unit: any) => unit.text?.trim()) === true ||
              content?.frames?.length > 0)));
      livedMemory.recordAction(
        event,
        action,
        before,
        acknowledged.stage,
        currentReason(),
        memoryThread,
        { ...acknowledged, participation },
      );
      // 连发多条短消息时，将第 2..N 条实际发出的气泡也独立记入 livedMemory，确保自己说过的话与列表预览能准确识别
      if (
        action.kind === 'compose_text' &&
        Array.isArray(content?.sentMessages) &&
        content.sentMessages.length > 1
      ) {
        for (let i = 1; i < content.sentMessages.length; i++) {
          const extraMsg = content.sentMessages[i];
          if (typeof extraMsg !== 'string' || !extraMsg.trim()) continue;
          livedMemory.recordAction(
            event,
            { kind: 'compose_text', text: extraMsg, send: true },
            before,
            acknowledged.stage,
            currentReason(),
            memoryThread,
            { ...acknowledged, participation },
            'b' + i,
          );
        }
      }
      const composeSendMissed =
        action.kind === 'compose_text' &&
        (action.send === true || (Array.isArray(action.messages) && action.messages.length >= 2)) &&
        content?.sent === false;
      if (
        ['text', 'compose_text', 'send_chat'].includes(action.kind) &&
        acknowledged.commandAcknowledged &&
        !composeSendMissed
      )
        store.set('lastInputHint', null);
      if (acknowledged.commandAcknowledged && action.kind !== 'compose_text') {
        store.set('pendingChatDraftV1', null);
      }
      store.set('inFlight', {
        event,
        action,
        attemptId: attempt.id,
        stage: acknowledged.stage,
        startedAt: attempt.at,
      });
      if (
        resolution &&
        (result as any)?.dispatched === false &&
        (result as any)?.acknowledged !== true
      ) {
        serviceOutcomeRecorded = true;
        const recovery = await io.recordAccessibilityOutcome(action.kind, true, signal);
        if (recovery) Object.assign(result as object, { accessibilityRecovery: recovery });
        perception.recordNoDispatch();
        store.event(
          'action-result',
          {
            event,
            action,
            result,
            resolution: resolutionEvidence,
            commandStage: acknowledged.stage,
            commandAcknowledged: false,
            businessVerified: false,
            goalAchieved: false,
            changed: null,
            policy: 'not-dispatched; fresh-observation-required',
          },
          goalId,
          before.package,
        );
        return result;
      }
      if (acknowledged.commandAcknowledged) {
        const acknowledgedAt = new Date().toISOString();
        store.set('lastCompanionActionAt', acknowledgedAt);
        const goal = store.goals().find((g) => g.id === goalId);
        if (goal) store.updateGoal(goal.id, { actions: goal.actions + 1 });
      }
      if (isSocialSendAction(action, before.package) && acknowledged.dispatched === true && !composeSendMissed) {
        const socialAt = new Date().toISOString();
        store.set('lastSocialActionAt', socialAt);
        store.event(
          acknowledged.commandAcknowledged ? 'social-send-accepted' : 'social-send-attempted',
          {
            actionKind: action.kind,
            package: before.package,
            conversationId: action.kind === 'send_chat' ? action.conversationId : undefined,
            outcome: acknowledged.commandAcknowledged ? 'acknowledged' : 'unknown',
          },
          goalId,
          before.package,
        );
      }
      signal.throwIfAborted();
      failurePhase = 'post-observation';
      const c = store.config();
      const expected =
        resolution?.intent.expected ??
        (action.kind === 'tap' ? action.target?.expected : undefined);
      const postActionOcr =
        !c.freeRoam ||
        Boolean(expected && ['visible-text', 'text-absent'].includes(expected.kind));
      const postObserveStarted = performance.now();
      const reusableDispatchObs =
        action.kind === 'zoom_region' && before.connected && before.screen?.current !== false
          ? before
          : action.kind === 'scroll' && !expected && io.lastObservation
            ? (() => {
                const latest = io.lastObservation!();
                if (!latest || latest === before) return null;
                if (latest.serial !== before.serial || !latest.connected) return null;
                if (
                  before.screen?.observationId &&
                  latest.screen?.observationId === before.screen.observationId
                )
                  return null;
                if (latest.screen && !latest.screen.current) return null;
                const ts = Date.parse(latest.capturedAt ?? latest.observedAt);
                if (!Number.isFinite(ts) || ts < dispatchStartedWallMs) return null;
                if (capture && c.dataConsent && !latest.screenshot) return null;
                return latest;
              })()
            : null;
      const flashScanActions: ReadonlySet<Action['kind']> = new Set([
        'tap',
        'long_press',
        'double_tap',
        'multi_tap',
        'compose_text',
        'send_chat',
        'tap_and_type',
        'replace_text',
        'key',
        'action_sequence',
        'run_skill',
        'asset_share',
        'voice_message',
      ]);
      const o =
        reusableDispatchObs ??
        (await io.observe(capture && c.dataConsent, c, signal, {
          notBefore: actionSettledAt,
          expected,
          ocr: postActionOcr,
          ...(flashScanActions.has(action.kind) ? { flashScanSinceMs: dispatchStartedWallMs } : {}),
        }));
      const postObserveElapsedMs = performance.now() - postObserveStarted;
      postObservationAvailable = true;
      failurePhase = 'recording';
      const uiChanged = before ? before.fingerprint !== o.fingerprint : null;
      const visualChanged =
        before?.visualFingerprint && o.visualFingerprint
          ? before.visualFingerprint !== o.visualFingerprint
          : before?.screenshot && o.screenshot
            ? before.screenshot !== o.screenshot
            : null;
      const isFreeRoam = store.config().freeRoam;
      const isCanvasSurface =
        before.ui.some((n) => /canvas|glsurface|flutterview/i.test(n.className)) &&
        ['swipe', 'gesture', 'drag_slider', 'pinch_zoom', 'tap', 'long_press'].includes(action.kind);
      const needsFeedbackFrame =
        !isFreeRoam ||
        Boolean(request.tapPlacement) ||
        isCanvasSurface ||
        (uiChanged === false && visualChanged === false) ||
        ['compose_text', 'send_chat', 'voice_message'].includes(action.kind);
      const feedback = isFreeRoam ? before : o;
      if (feedback.screenshot && action.kind !== 'watch' && needsFeedbackFrame)
        io.feedback({
          serial: o.serial,
          package: o.package,
          frame: {
            at: `${isFreeRoam ? '上次动作前画面' : '动作后采样'} ${feedback.capturedAt ?? feedback.observedAt}`,
            screenshot: feedback.screenshot,
          },
        });
      const transcript =
        typeof (result as any)?.transcript === 'string' ? (result as any).transcript : '';
      if (action.kind === 'listen' && transcript && (result as any)?.completed !== false) {
        store.set('lastHeard', {
          text: redact(transcript),
          at: new Date().toISOString(),
          source: 'microphone-asr',
        });
        store.remember(
          'episodic',
          '麦克风自动转写（可能有误）：' + transcript,
          0.7,
          0.6,
          String(event),
        );
      }
      const businessEvidence = verifyScreenTarget(resolution, action, before, o, result);
      const foregroundNotifications: TransientNotice[] = [];
      if (!o.sensitive && c.allowNotificationAwareness) {
        const inbox =
          store.get<
            Array<{ package: string; postedAt: string; title?: string; text?: string }>
          >('attentionInbox') ?? [];
        const relevantPkgs = new Set([before.package, o.package].filter(Boolean));
        for (const item of inbox.slice(-12)) {
          if (!relevantPkgs.has(item.package)) continue;
          const postedMs = Date.parse(item.postedAt);
          if (!Number.isFinite(postedMs) || postedMs < dispatchStartedWallMs - 1000) continue;
          const title = (item.title ?? '').trim();
          const body = (item.text ?? '').trim();
          const combined =
            title && body && !body.includes(title) ? `${title}：${body}` : body || title;
          if (!combined || combined.length < 2) continue;
          foregroundNotifications.push({
            at: item.postedAt,
            package: item.package,
            kind: 'notification',
            text: redact(combined).slice(0, 160),
            source: 'notification',
          });
        }
      }
      const delta = computeScreenDelta({
        action,
        before,
        after: o,
        uiChanged,
        visualChanged,
        dispatchElapsedMs,
        postObserveElapsedMs,
        dispatchStartedWallMs,
        foregroundNotifications,
        verification: businessEvidence,
      });
      if (!manualMode) {
        io.postObservation?.(o, {
          actionKind: action.kind,
          action,
          before,
          uiChanged,
          visualChanged,
          delta,
          dispatchElapsedMs,
          postObserveElapsedMs,
        });
      }
      const execution = executionProgress.observe(attempt.id, before, o, result, businessEvidence);
      if (resolution) {
        perception.recordExecution(execution.commandAcknowledged, execution.stage === 'VERIFIED');
        executionCounted = true;
      }
      livedMemory.recordAction(
        event,
        action,
        before,
        execution.stage,
        currentReason(),
        memoryThread,
        { ...execution, afterObservation: o },
      );
      if (
        ![
          'already-present',
          'draft-conflict',
          'private-editor-refused',
          'package-mismatch',
          'stale-observation',
          'focus-outside-screen',
        ].includes(content?.status)
      ) {
        serviceOutcomeRecorded = true;
        const noEffect =
          ['tap', 'long_press', 'swipe', 'gesture'].includes(action.kind) &&
          uiChanged === false &&
          visualChanged === false;
        const recovery = await io.recordAccessibilityOutcome(
          action.kind,
          content?.acknowledged === false ||
            content?.completed === false ||
            execution.stage === 'NOT_DISPATCHED' ||
            noEffect,
          signal,
        );
        if (recovery && result && typeof result === 'object')
          Object.assign(result, { accessibilityRecovery: recovery });
      }
      return this.recordResult(started, o, result, execution, businessEvidence, {
        uiChanged,
        visualChanged,
        delta,
      });
    } catch (e) {
      const errorCode = (e as { code?: string })?.code ?? '';
      const interrupted = !isCurrent();
      if (
        failurePhase === 'dispatch' &&
        !interrupted &&
        !serviceOutcomeRecorded &&
        ![
          'INVALID_PARAMS',
          'SCREEN_CHANGED',
          'SCREEN_STALE',
          'SENSITIVE_SCREEN',
          'LOCKED_SCREEN',
          'LOCK_STATE_UNKNOWN',
        ].includes(errorCode)
      )
        await io.recordAccessibilityOutcome(action.kind, true, signal);
      const execution =
        failurePhase === 'dispatch'
          ? executionProgress.fail(attempt.id, e)
          : executionProgress.attempts().find((a) => a.id === attempt.id)!;
      if (resolution && !executionCounted) {
        if (execution.dispatched === false) perception.recordNoDispatch();
        else perception.recordExecution(execution.commandAcknowledged, false);
      }
      livedMemory.recordAction(
        event,
        action,
        before,
        execution.stage,
        currentReason(),
        memoryThread,
        execution,
      );
      const commandAcknowledged = execution.commandAcknowledged;
      const kind = interrupted
        ? 'action-interrupted'
        : failurePhase === 'post-observation'
          ? 'action-verification-deferred'
          : 'action-error';
      store.event(
        kind,
        {
          event,
          attemptId: attempt.id,
          action,
          error: redact(String(e)),
          errorCode,
          phase: failurePhase,
          stage: execution.stage,
          commandAcknowledged,
          commandFailed: commandAcknowledged ? false : undefined,
          postObservationAvailable,
          retry: store.config().freeRoam
            ? 'next decision uses command receipt and current observation'
            : commandAcknowledged
              ? 'verification only; command already acknowledged; no replay'
              : 'fresh observation before any new decision; dispatch may be unknown',
        },
        goalId,
        execution.method.package,
      );
      throw e;
    } finally {
      store.set('inFlight', null);
    }
  }
  private begin(request: ActionExecutionRequest, before: Observation) {
    const { store, device, executionProgress, livedMemory } = this.dependencies;
    const {
      action,
      goalId,
      resolution,
      manualMode,
      origin,
      procedureIds = [],
      memoryThread,
      currentReason,
    } = request;
    const executeConfig = store.config();
    const executeSocial = socialPolicyStatus(
      executeConfig,
      store.get<string>('lastSocialActionAt') ?? null,
      store.socialSendCount(new Date(Date.now() - 60 * 60 * 1000).toISOString()),
    );
    const executeSocialBlock = socialBlockReason(
      executeConfig,
      action,
      before.package,
      store.get<string>('lastSocialActionAt') ?? null,
      executeSocial.hourlyCount,
    );
    if (executeSocialBlock) {
      store.event(
        'social-send-blocked',
        {
          actionKind: action.kind,
          kind: executeSocialBlock.kind,
          reason: executeSocialBlock.reason,
          retryAfterMs: executeSocialBlock.retryAfterMs,
          finalGate: true,
        },
        goalId,
        before.package,
      );
      throw Object.assign(new Error(executeSocialBlock.reason), {
        code: 'SOCIAL_SEND_BLOCKED',
        dispatched: false,
      });
    }
    const resolutionEvidence = resolution
      ? {
          id: resolution.id,
          observationId: resolution.observationId,
          screenshotId: resolution.screenshotId,
          windowId: resolution.windowId,
          windowFingerprint: resolution.windowFingerprint,
          sources: resolution.candidate?.sources,
          expected: resolution.intent.expected,
        }
      : undefined;
    const event = store.event(
      'action-start',
      {
        action,
        fingerprint: before.fingerprint,
        resolution: resolutionEvidence,
        caller: origin ?? (manualMode ? 'manual-screen' : 'autonomous'),
        procedureIds,
      },
      goalId,
      before.package,
    );
    const coordinateFallback =
      typeof before.screenshot === 'string' &&
      before.screenshot.length > 0 &&
      (action.kind === 'swipe' ||
        action.kind === 'scroll' ||
        action.kind === 'gesture' ||
        action.kind === 'pinch_zoom' ||
        action.kind === 'drag_slider' ||
        ((action.kind === 'tap' || action.kind === 'double_tap' || action.kind === 'long_press') &&
          'x' in action));
    const strategy: 'resolved-target' | 'coordinate' | 'semantic-input' | 'legacy' = resolution
      ? 'resolved-target'
      : coordinateFallback
        ? 'coordinate'
        : ['text', 'compose_text'].includes(action.kind) &&
            device.semanticInput &&
            ['com.tencent.mm', 'com.tencent.mobileqq'].includes(before.package)
          ? 'semantic-input'
          : 'legacy';
    if (coordinateFallback && !resolution)
      store.event(
        'coordinate-action-selected',
        {
          event,
          actionKind: action.kind,
          package: before.package,
          screenshotFingerprint: before.visualFingerprint ?? null,
          capturedAt: before.capturedAt ?? before.observedAt,
          policy: 'coordinate-action; localization-source-recorded-separately',
        },
        goalId,
        before.package,
      );
    const attempt = executionProgress.begin(
      action,
      before,
      event,
      goalId,
      origin === 'diagnostic-model'
        ? '单次模型诊断；不是持续自主生活'
        : manualMode
          ? '人工授权定位测试；不是自主生活目标'
          : currentReason(),
      strategy,
      resolution,
    );
    livedMemory.recordAction(
      event,
      action,
      before,
      attempt.stage,
      currentReason(),
      memoryThread,
      attempt,
    );
    store.set('inFlight', {
      event,
      action,
      attemptId: attempt.id,
      stage: attempt.stage,
      startedAt: attempt.at,
    });
    return { request, before, event, attempt, strategy, resolutionEvidence };
  }

  private recordResult(
    started: ReturnType<ActionExecutor['begin']>,
    o: Observation,
    result: unknown,
    execution: ExecutionAttempt,
    businessEvidence: ReturnType<typeof verifyScreenTarget>,
    effect: {
      uiChanged: boolean | null;
      visualChanged: boolean | null;
      delta?: ScreenDeltaSummary;
    },
  ) {
    const { store, experience, livedMemory } = this.dependencies;
    const { request, before, event, strategy, resolutionEvidence } = started;
    const { action, goalId, resolution, manualMode, tapPlacement } = request;
    const { uiChanged, visualChanged, delta } = effect;
    const resultEvent = store.event(
      'action-result',
      {
        event,
        action,
        result,
        beforeObservationId: before.screen?.observationId,
        resolution: resolutionEvidence,
        businessEvidence,
        ...(delta ? { delta } : {}),
        commandStage: execution.stage,
        commandAcknowledged: execution.commandAcknowledged,
        businessVerified: store.config().freeRoam
          ? businessEvidence?.verified
          : execution.stage === 'VERIFIED',
        goalAchieved: false,
        changed: uiChanged === true || visualChanged === true ? true : null,
        effect: {
          uiChanged,
          visualChanged,
          capturedAt: o.capturedAt ?? null,
          observationElapsedMs: o.observationElapsedMs ?? null,
          conclusion: store.config().freeRoam
            ? 'observed'
            : uiChanged === true || visualChanged === true
              ? 'screen-changed'
              : 'unverified',
          note: store.config().freeRoam
            ? '动作前后的观察已记录，实际效果由下一轮结合画面判断'
            : '控件相同或单帧相同不等于播放/动作失败；先看动作后图像和当前画面，不盲目重试',
        },
        verification: store.config().freeRoam
          ? 'command receipt and post-action observation'
          : 'command acknowledgement plus timed post-action observation, not inferred playback success',
      },
      goalId,
      o.package,
    );
    const observedAfter = o.ui
      .filter((n) => !n.editable)
      .map((n) => n.text || n.description)
      .filter(Boolean)
      .slice(-40);
    const success =
      execution.stage === 'VERIFIED' &&
      execution.verification &&
      /已保存|保存成功|已收藏|收藏成功|已添加|添加成功|已加入|加入成功/i.test(
        execution.verification,
      )
        ? execution.verification
        : undefined;
    const visibleMenu =
      action.kind === 'long_press'
        ? observedAfter.filter((t) => /收藏|保存|表情|回复|转发|复制|撤回/.test(t))
        : [];
    experience.recordTrial({
      tapPlacement,
      ...(resolution
        ? {
            preconditions: {
              package: before.package,
              ...(before.screen?.activity ? { activity: before.screen.activity } : {}),
              ...(before.screen?.windowId ? { window: before.screen.windowId } : {}),
            },
            target: {
              description: resolution.intent.description,
              ...(resolution.intent.text ? { text: resolution.intent.text } : {}),
              ...(resolution.intent.role ? { role: resolution.intent.role } : {}),
              ...(resolution.intent.resourceId ? { resourceId: resolution.intent.resourceId } : {}),
              ...(resolution.intent.context ? { context: resolution.intent.context } : {}),
            },
            verificationSteps: resolution.intent.expected
              ? [
                  '重新观察当前界面，独立核验 ' +
                    resolution.intent.expected.kind +
                    '：' +
                    resolution.intent.expected.value,
                ]
              : ['重新观察当前界面；没有业务证据就保留未知'],
            businessEvidence,
            ...(!businessEvidence
              ? { failureReason: '命令结果与业务结果分别记录；当前无足够的后置条件证据' }
              : {}),
          }
        : {}),
      package: o.package,
      action: action.kind,
      beforeFingerprint: before?.fingerprint,
      afterFingerprint: o.fingerprint,
      strategy,
      observedAfter,
      visibleMenu,
      effect: {
        uiChanged,
        visualChanged,
        conclusion: store.config().freeRoam
          ? 'observed'
          : uiChanged === true || visualChanged === true
            ? 'screen-changed'
            : 'unverified',
      },
      goalId,
      resultEventId: resultEvent,
      verification: success
        ? { kind: 'success-indicator', detail: success }
        : visibleMenu.length
          ? { kind: 'observed-menu', detail: visibleMenu[0] }
          : undefined,
    });
    const observedChat = observeChat(store, o, {
      reuseStableContactByTitle: store.config().freeRoam,
    });
    livedMemory.observeChat(o, observedChat);
    const g = store.goals().find((x) => x.id === goalId);
    if (!manualMode)
      store.remember(
        'episodic',
        `${action.kind} · ${g?.title ?? o.package} · ${o.ui
          .filter((n) => n.text && !n.editable)
          .slice(-6)
          .map((n) => n.text)
          .join('；')
          .slice(0, 500)}`,
        0.4,
        1,
        String(event),
      );
    return result;
  }
}
