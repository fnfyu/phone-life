import type { AttentionInbox } from './attention.js';
import type { AttentionCue, AttentionDynamics } from './attention-state.js';
import type { CognitiveMemory } from './cognitive-memory.js';
import type { CognitiveHit, ReflectionBatch } from './cognitive-types.js';
import type { Continuity } from './continuity.js';
import { observeChat, observeVisualChat } from './conversation.js';
import type { ExperienceMemory } from './experience.js';
import type { LivedMemory } from './lived-memory.js';
import type { MediaJournal, TimedFrame } from './media.js';
import { pickShareScreenTitle } from './proactive-share.js';
import { ModelResponseFormatError } from './model-response.js';
import type { PendingAttachmentState, PendingMediaState } from './runtime-prompt.js';
import type { SelfEvolution } from './self-evolution.js';
import type { SelfIterationPipeline } from './self-iteration.js';
import type { CompanionLifeStudio } from './life-rhythm.js';
import type { IntelligenceSubstrate } from './intelligence-substrate.js';
import type { AgiCognitionEngine } from './agi-cognition.js';
import { socialBlockReason } from './social-policy.js';
import { type Store, redact } from './store.js';
import type { TapPractice } from './tap-practice.js';
import type {
  Config,
  Decision,
  Goal,
  Mode,
  Observation,
  Phase,
} from './types.js';

export interface TickDecisionUpdateDeps {
  store: Store;
  continuity: Continuity;
  experience: ExperienceMemory;
  attention: AttentionInbox;
  attentionDynamics?: AttentionDynamics;
  attentionCue?: AttentionCue | null;
  media: MediaJournal;
  livedMemory: LivedMemory;
  cognition: CognitiveMemory;
  tapPractice: TapPractice;
  cognitiveContext: { hits: CognitiveHit[]; mode: string };
  inlineCognitionBatch: ReflectionBatch | null;
  clearInlineCognitionBatch: () => void;
  socialStatus: (c: Config) => { hourlyCount: number };
  clearPendingAttachment: (assetId: string) => void;
  clearPendingMedia: () => void;
  clearPendingFeedback: () => void;
  resetModelFormatFailures: () => void;
  setReason: (reason: string) => void;
  nextChatNavigationEpoch: (pkg: string, title: string) => number;
  recordVisualChat: (pkg: string, title: string) => void;
  selfEvolution?: SelfEvolution;
  selfIteration?: SelfIterationPipeline;
  lifeStudio?: CompanionLifeStudio;
  intelligence?: IntelligenceSubstrate;
  agiCognition?: AgiCognitionEngine;
  verifiedRecallIds?: readonly string[];
  onMemoryUsed?: (usedIds: string[]) => void;
}

export interface TickDecisionUpdateInput {
  decision: Decision;
  config: Config;
  observation: Observation;
  chat: ReturnType<typeof observeChat>;
  goal: Goal | undefined;
  experience: ReturnType<ExperienceMemory['context']>;
  tipEvidenceIds?: readonly number[];
  shownTipIds?: readonly string[];
  planRevisions: Map<string, string>;
  sampled?: PendingMediaState;
  mediaFrames: TimedFrame[];
  feedbackFrame?: TimedFrame;
  frames?: TimedFrame[];
  attachmentPass?: PendingAttachmentState;
}

export function applyTickDecisionUpdates(
  deps: TickDecisionUpdateDeps,
  input: TickDecisionUpdateInput,
) {
  const { decision: d, config: c, observation: o, experience, planRevisions, sampled, mediaFrames } =
    input;
  let { chat, goal: g } = input;

  if (input.attachmentPass) deps.clearPendingAttachment(input.attachmentPass.assetId);
  deps.tapPractice.feedback(d.tapFeedback, o, input.frames);
  deps.livedMemory.recordReading(o, d.evaluation);
  if (d.screenReading && o.screenshot) {
    deps.livedMemory.observeChat(o, chat, d.screenReading);
    const navEpoch = deps.nextChatNavigationEpoch(o.package, d.screenReading.title.trim());
    const visual = observeVisualChat(deps.store, o, d.screenReading, {
      navigationEpoch: navEpoch,
    });
    if (visual) {
      chat = visual;
      deps.recordVisualChat(o.package, visual.title);
    }
  }
  deps.resetModelFormatFailures();
  if (d.plan) deps.continuity.applyProposal(d.plan, { expectedRevisions: planRevisions });
  if (d.learning) {
    const learned = deps.experience.learn(d.learning, { evidenceIds: experience.evidenceIds });
    deps.store.set('lastLearningResult', {
      at: new Date().toISOString(),
      ...(learned.status === 'learned'
        ? {
            status: learned.status,
            procedureId: learned.procedure.id,
            outcome: learned.procedure.outcome,
          }
        : { status: learned.status, reason: learned.reason }),
    });
  }
  if (d.tip) {
    const tipResult = deps.experience.learnTip(d.tip, {
      evidenceIds: input.tipEvidenceIds,
      shownTipIds: input.shownTipIds,
    });
    deps.store.set('lastTipResult', {
      at: new Date().toISOString(),
      ...(tipResult.status === 'rejected'
        ? { status: tipResult.status, reason: tipResult.reason }
        : {
            status: tipResult.status,
            tipId: tipResult.tip.id,
            title: tipResult.tip.title,
          }),
    });
  }
  const attentionSocialConfig = deps.store.config();
  const attentionSocialStatus = deps.socialStatus(attentionSocialConfig);
  const attentionSocialBlock = d.action
    ? socialBlockReason(
        attentionSocialConfig,
        d.action,
        o.package,
        deps.store.get<string>('lastSocialActionAt') ?? null,
        attentionSocialStatus.hourlyCount,
      )
    : undefined;
  if (!attentionSocialBlock && Array.isArray(d.attentionHandled))
    deps.attention.handled(d.attentionHandled);
  if (mediaFrames.length && sampled) {
    const to = mediaFrames.length;
    deps.media.presented(sampled.sessionId, to);
    const uiNodes = Array.isArray(o.ui) ? o.ui : [];
    const screenTitle = uiNodes.length ? pickShareScreenTitle(uiNodes, '') : '';
    const visibleLabels = uiNodes
      .filter((n) => n.visible !== false && !n.password)
      .map((n) => `${n.text} ${n.description}`.trim());
    const hasSearchUi =
      uiNodes.some((n) => n.visible !== false && n.editable && n.focused) ||
      visibleLabels.some((t) => /搜索历史|大家都在搜|热门搜索|猜你想搜|综合\s*99\+?\s*第\s*1\s*个标签/.test(t));
    const hasFeedNavTabs =
      visibleLabels.some((t) => /^首页$/.test(t)) &&
      visibleLabels.some((t) => /^(?:动态|发现|朋友|消息)$/.test(t)) &&
      visibleLabels.some((t) => /^我的$/.test(t));
    const hasPlayerControls = visibleLabels.some((t) =>
      /发弹幕|倍速|全屏|进度条|暂停|清晰度|投币|小窗播放/.test(t),
    );
    const skipPrerollBrowse = hasSearchUi || (hasFeedNavTabs && !hasPlayerControls);
    if (d.mediaReflection?.sessionId === sampled.sessionId) {
      deps.media.reflect(
        sampled.sessionId,
        d.mediaReflection.summary,
        d.mediaReflection.uncertainty,
        { from: 0, to },
        { freeRoam: c.freeRoam, screenTitle },
      );
    } else if (c.freeRoam) {
      const reasonGist = typeof d.reason === 'string' ? d.reason.trim() : '';
      const evalGist = typeof d.evaluation === 'string' ? d.evaluation.trim() : '';
      const combinedGist =
        evalGist && !reasonGist.includes(evalGist)
          ? `${reasonGist}（${evalGist}）`
          : reasonGist || evalGist;
      if (combinedGist) {
        deps.media.recordWatchedGist(sampled.sessionId, combinedGist, screenTitle, {
          skipPrerollBrowse,
        });
      }
    }
    deps.clearPendingMedia();
  }
  if (input.feedbackFrame) deps.clearPendingFeedback();
  const shownProcedures = new Set(experience.procedures.map((p) => p.id));
  const shownTipIdSet = new Set(input.shownTipIds ?? []);
  const procedureIds = Array.isArray(d.procedureUsed)
    ? [
        ...new Set(
          d.procedureUsed.filter(
            (id): id is string => typeof id === 'string' && shownProcedures.has(id),
          ),
        ),
      ].slice(0, 6)
    : [];
  const tipIdsUsed = Array.isArray(d.procedureUsed)
    ? [
        ...new Set(
          d.procedureUsed.filter(
            (id): id is string => typeof id === 'string' && shownTipIdSet.has(id),
          ),
        ),
      ].slice(0, 6)
    : [];
  const strategyIdsUsed = Array.isArray(d.strategyUsed)
    ? [
        ...new Set(
          d.strategyUsed.filter(
            (id): id is string => typeof id === 'string' && id.startsWith('strat:'),
          ),
        ),
      ].slice(0, 6)
    : [];
  const reason = redact(d.reason);
  deps.setReason(reason);
  const decisionEvent = deps.store.event(
    'decision',
    {
      reason,
      outcome: d.outcome,
      evaluation: d.evaluation,
      ...(Array.isArray(d.memoryUsed)
        ? {
            memoryUsed: d.memoryUsed.filter((id) => typeof id === 'string').slice(0, 20),
            memoryUseSource: 'model-declared references; not proof of causality or success',
          }
        : {}),
    },
    g?.id,
    o.package,
  );
  if (procedureIds.length)
    deps.store.event(
      'decision-procedure-reference',
      { ids: procedureIds, source: 'model-declared; not causal or success proof' },
      g?.id,
      o.package,
    );
  if (
    d.goal &&
    (!g || (g.source === 'autonomous' && g.title.trim() !== d.goal.title.trim()))
  ) {
    const prevGoal = g;
    if (g) deps.store.updateGoal(g.id, { status: 'paused' });
    const prior = deps.store
      .goals()
      .find(
        (goal) =>
          goal.source === 'autonomous' &&
          goal.status === 'paused' &&
          goal.title.trim() === d.goal!.title.trim(),
      );
    g = prior
      ? deps.store.updateGoal(prior.id, { status: 'active' })
      : deps.store.createGoal(d.goal.title.trim(), d.goal.reason, 'autonomous', c.maxGoalActions);
    deps.attentionDynamics?.recordGoalSwitch(prevGoal, g, o.package);
  }
  if (d.life) deps.store.updateLife(d.life);
  else if (g) deps.store.updateLife({ activity: g.title });
  if (d.phoneJournalDone === true && o.package === c.phoneNotesPackage) {
    const pending = deps.store.get<{ day: string }>('phoneJournalPending');
    if (pending) {
      deps.store.set('phoneJournalPending', null);
      deps.store.event(
        'phone-journal-saved',
        { day: pending.day, package: o.package },
        g?.id,
        o.package,
      );
    }
  }
  if (typeof d.diary === 'string' && d.diary.trim()) {
    const target = c.dailyJournalTarget ?? 'both';
    const today = new Date().toISOString().slice(0, 10);
    const latest = deps.store.journalEntries(1)[0];
    const pending = deps.store.get<{
      day: string;
      content: string;
      mood: string;
      package: string | null;
      goalId: string | null;
    }>('phoneJournalPending');
    // 本地手账与日记永远不被旧天未写入的 phoneJournalPending 阻塞
    if (target !== 'off' && latest?.day !== today) {
      const mood = typeof d.mood === 'string' ? d.mood : '';
      const pkg = o.package;
      const goalId = g?.id ?? null;
      if (target === 'local' || target === 'both' || target === 'phone-notes')
        deps.store.writeDiary(d.diary, mood, pkg, goalId);
      try {
        deps.lifeStudio?.addScrapbookEntry({
          day: today,
          title: `${today} 的一页手账`,
          content: d.diary,
          mood,
          tags: ['日记'],
          package: pkg,
          source: 'diary-sync',
        });
      } catch {}
      if ((target === 'phone-notes' || target === 'both') && pending?.day !== today)
        deps.store.set('phoneJournalPending', {
          day: today,
          content: d.diary,
          mood,
          package: pkg,
          goalId,
        });
    }
  }
  if (d.curiosity && deps.lifeStudio) {
    deps.lifeStudio.applyCuriosityProposal(d.curiosity, o.package);
  }
  if (d.ownerNoteReply && deps.lifeStudio) {
    deps.lifeStudio.applyOwnerNoteReply(d.ownerNoteReply);
  }
  if (d.scrapbook && deps.lifeStudio) {
    try {
      deps.lifeStudio.addScrapbookEntry({
        ...d.scrapbook,
        package: o.package,
        source: 'autonomous',
      });
    } catch {}
  }
  if (deps.agiCognition) {
    if (d.skillProposal) {
      deps.agiCognition.applySkillProposal(d.skillProposal, o.package);
    }
    if (d.factUpdate) {
      deps.agiCognition.upsertFact(d.factUpdate, decisionEvent);
    }
    if (d.coreMemoryEdit) {
      deps.agiCognition.editCoreMemoryBlock(d.coreMemoryEdit, 'companion');
    }
    if (typeof d.skillUsed === 'string' && d.skillUsed.startsWith('skill:')) {
      const recentEvents = deps.store.events(6);
      const lastRes = recentEvents.find((e) => e.kind === 'action-result');
      const lastErr = recentEvents.find((e) => e.kind === 'action-error');
      const ok = Boolean(lastRes && (!lastErr || lastRes.id > lastErr.id));
      deps.agiCognition.recordSkillOutcome(d.skillUsed, ok);
    }
  }
  if (deps.intelligence) {
    if (typeof d.evaluation === 'string' && d.evaluation.trim()) {
      const recentEvents = deps.store.events(8);
      const lastRes = recentEvents.find((e) => e.kind === 'action-result');
      const lastErr = recentEvents.find((e) => e.kind === 'action-error');
      const errored = Boolean(lastErr && (!lastRes || lastErr.id > lastRes.id));
      deps.intelligence.resolveLatestExpectation({
        actualOutcome: d.evaluation,
        uiChanged: typeof lastRes?.data?.uiChanged === 'boolean' ? lastRes.data.uiChanged : null,
        visualChanged:
          typeof lastRes?.data?.visualChanged === 'boolean' ? lastRes.data.visualChanged : null,
        packageAfter: o.package,
        actionErrored: errored,
      });
    }
    if (typeof d.expectation === 'string' && d.expectation.trim()) {
      deps.intelligence.recordExpectation({
        expectation: d.expectation,
        package: o.package,
        goalId: g?.id ?? null,
        actionKind: d.action?.kind ?? d.outcome,
      });
    }
  }
  if (Array.isArray(d.personUpdates))
    for (const p of d.personUpdates.slice(0, 5))
      if (p && typeof p.id === 'string' && typeof p.name === 'string')
        deps.store.rememberCompanion(p.id, p);
  if (Array.isArray(d.memories))
    for (const m of d.memories.slice(0, 5))
      if (
        ['semantic', 'procedural', 'interest'].includes(m.type) &&
        typeof m.content === 'string' &&
        Number.isFinite(m.importance) &&
        Number.isFinite(m.confidence)
      )
        deps.store.remember(
          m.type,
          m.content,
          m.importance,
          Math.min(m.confidence, 0.8),
          `model inference from ${o.observedAt}`,
        );
  if (d.selfUpdate && deps.selfEvolution) {
    deps.selfEvolution.applySelfUpdate(d.selfUpdate, { freeRoam: c.freeRoam });
  }
  if (d.selfIterationRequest && deps.selfIteration) {
    if (c.freeRoam && c.cognition.autonomousSelfIteration) {
      deps.selfIteration.queueRequest(d.selfIterationRequest);
    } else {
      deps.selfIteration.queueOwnerWish(d.selfIterationRequest);
    }
  }
  if (Array.isArray(d.ownerFeedbackReported) && d.ownerFeedbackReported.length && deps.selfIteration) {
    const ids = d.ownerFeedbackReported
      .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      .slice(0, 10);
    if (ids.length) deps.selfIteration.markOwnerFeedbackReported(ids);
  }
  if (Array.isArray(d.memoryUsed) && d.memoryUsed.length) {
    const rawUsed = d.memoryUsed.filter((id): id is string => typeof id === 'string').slice(0, 20);
    deps.onMemoryUsed?.(rawUsed);
  }
  if (c.cognition.enabled) {
    if (Array.isArray(d.memoryUsed)) {
      const allowed = new Set(deps.cognitiveContext.hits.map((n) => n.id));
      for (const id of deps.verifiedRecallIds ?? []) allowed.add(id);
      if (deps.attentionCue?.associationSpark?.memoryId) {
        allowed.add(deps.attentionCue.associationSpark.memoryId);
      }
      const ids = d.memoryUsed
        .filter((id): id is string => typeof id === 'string' && allowed.has(id))
        .slice(0, 20);
      if (ids.length) {
        deps.store.set('lastCognitiveInfluence', {
          at: new Date().toISOString(),
          ids,
          source: 'model-declared; not causal proof',
        });
        deps.store.event(
          'decision-memory-reference',
          { ids, source: 'model-declared; not causal proof' },
          g?.id,
          o.package,
        );
      }
    }
    if (d.cognition && deps.inlineCognitionBatch) {
      const batch = deps.inlineCognitionBatch;
      deps.cognition.reserveReflection(batch, false);
      try {
        deps.cognition.applyReflection(batch, d.cognition, true);
      } catch (error) {
        deps.cognition.deferReflection(batch, true);
        deps.store.event('cognitive-proposal-rejected', {
          batchId: batch.id,
          reason: redact(String(error)).slice(0, 300),
        });
      }
    }
  }
  deps.clearInlineCognitionBatch();
  return { chat, goal: g, decisionEvent, procedureIds, tipIdsUsed, strategyIdsUsed };
}

export interface TickErrorHandlerDeps {
  store: Store;
  control: (mode: Mode) => void;
  setPhase: (phase: Phase) => void;
  setReason: (reason: string) => void;
  clearActionState: () => void;
  clearNextActionOnly: () => void;
  incrementModelFormatFailures: (detail: string) => number;
  incrementObservationChanges: () => number;
  incrementFailures: () => number;
}

export function handleRuntimeTickError(
  deps: TickErrorHandlerDeps,
  e: unknown,
): { delay: number; discardedObservation: boolean } {
  const code =
    e && typeof e === 'object' && 'code' in e && typeof e.code === 'string' ? e.code : '';
  if (code === 'QUOTA_EXCEEDED') {
    deps.clearActionState();
    const detail = redact(String(e)).slice(0, 600);
    deps.control('paused');
    deps.setPhase('paused');
    deps.setReason(
      `上游模型额度不足或已达上限，自主活动已自动暂停，不会继续自动重试。补充额度后再手动恢复：${detail}`,
    );
    deps.store.event('model-quota-paused', {
      code,
      reason: detail,
      policy: 'pause-without-auto-retry',
    });
    return { delay: 60000, discardedObservation: false };
  }
  if (
    ['MODEL_RESPONSE_FORMAT', 'EMPTY_RESPONSE', 'OUTPUT_TRUNCATED', 'UNEXPECTED_FINISH'].includes(
      code,
    )
  ) {
    const issue = e instanceof ModelResponseFormatError ? e.issue : code;
    const detail =
      e instanceof ModelResponseFormatError
        ? e.message
        : code === 'EMPTY_RESPONSE'
          ? '模型返回空文本'
          : code === 'OUTPUT_TRUNCATED'
            ? '模型输出被截断，请缩短回复并保证 JSON 完整'
            : code === 'UNEXPECTED_FINISH'
              ? '模型未正常结束回复'
              : '模型接口拒绝了回复格式，请只返回所需 JSON 正文，不调用工具';
    const attempt = deps.incrementModelFormatFailures(detail);
    deps.clearActionState();
    const freeRoam = deps.store.config().freeRoam;
    const paused = !freeRoam && attempt >= 3;
    // Repeated invalid replies back off while the next fresh decision receives the specific correction.
    const delay =
      attempt < 3 ? 1000 : Math.min(120000, 30000 * 2 ** (Math.min(attempt, 5) - 3));
    if (paused) {
      deps.control('paused');
      deps.setReason(
        '模型连续3次未返回合法决策JSON，已暂停以避免继续消耗预算；请检查模型或配置后再恢复',
      );
    } else {
      deps.setPhase('running');
      deps.setReason(
        (attempt < 3 ? '决策格式无效' : '连续' + attempt + '次决策格式无效') +
          '：' +
          detail +
          '；' +
          Math.round(delay / 1000) +
          '秒后重新观察决策',
      );
    }
    deps.store.event('model-response-format', {
      code: 'MODEL_RESPONSE_FORMAT',
      sourceCode: code,
      issue,
      detail,
      attempt,
      paused,
      backoffMs: paused ? null : delay,
      policy: freeRoam
        ? 'free-mode-never-pauses; escalating retry backoff; fresh observation before retry; no-protocol-execution; no-action-replay'
        : 'fresh-observation-before-new-decision; no-protocol-execution; no-action-replay',
    });
    return { delay, discardedObservation: false };
  }
  if (['SCREEN_CHANGED', 'SCREEN_STALE'].includes(code)) {
    // Mixed-time observations are discarded, never treated as failed input.
    const changes = deps.incrementObservationChanges();
    const delay = 250 * 2 ** (changes - 1);
    deps.clearActionState();
    deps.setPhase('running');
    deps.setReason('尚未取得可用的新画面，稍后重新查看；不重放上一动作');
    deps.store.event('observation-discarded', {
      code,
      backoffMs: delay,
      policy: 'fresh-observation-before-new-decision; no-action-replay',
    });
    return { delay, discardedObservation: true };
  }
  if (
    [
      'DEVICE_NOT_CONNECTED',
      'DEVICE_AMBIGUOUS',
      'DEVICE_IDENTITY_AMBIGUOUS',
      'DEVICE_IDENTITY_CHANGED',
      'DEVICE_RECOVERY_UNSUPPORTED',
    ].includes(code)
  ) {
    deps.clearActionState();
    deps.setPhase('waiting-device');
    const delay = 10000;
    deps.setReason('等待绑定手机的连接或唯一身份核验，确认后重新观察；不重放动作');
    deps.store.event('device-connection-wait', {
      code,
      backoffMs: delay,
      policy: 'bound-device-only; no-action-replay',
    });
    return { delay, discardedObservation: false };
  }
  if (code === 'SOCIAL_SEND_BLOCKED') {
    deps.clearNextActionOnly();
    deps.setPhase('running');
    deps.setReason(redact(String(e)));
    return { delay: 1000, discardedObservation: false };
  }
  if (
    [
      'INPUT_NOT_FOCUSED',
      'INPUT_FOCUS_REQUIRED',
      'INPUT_VISUAL_PROOF_REQUIRED',
      'IME_FOCUS_UNAVAILABLE',
      'CHAT_SCOPE_CHANGED',
      'CHAT_RECIPIENT_UNVERIFIED',
      'SEND_VISUAL_PROOF_REQUIRED',
    ].includes(code)
  ) {
    deps.clearActionState();
    deps.setPhase('running');
    const delay = 1000;
    const sendProof = [
      'CHAT_SCOPE_CHANGED',
      'CHAT_RECIPIENT_UNVERIFIED',
      'SEND_VISUAL_PROOF_REQUIRED',
    ].includes(code);
    deps.setReason(
      sendProof
        ? '聊天发送命令缺控件级证据（微信画布页常拿不到）；若截图明确看到当前聊天标题、草稿和发送按钮，就按人的办法坐标点一次发送，再回读聊天记录确认，不是重放命令'
        : '文字未派发：输入框焦点或编辑条件尚未确认，重新观察并先聚焦正确输入框；不重复输入或发送',
    );
    deps.store.event(
      sendProof ? 'send-needs-proof' : 'input-needs-focus',
      {
        code,
        stage: 'NOT_DISPATCHED',
        backoffMs: delay,
        policy: sendProof
          ? 'observe current chat and recipient; no send replay'
          : 'observe current editor; use a different focus strategy; no blind typing',
      },
      deps.store.activeGoal()?.id ?? null,
    );
    // 只持久化结构化事实；面向模型的白话提示由提示词层渲染。
    deps.store.set('lastInputHint', {
      at: new Date().toISOString(),
      until: new Date(Date.now() + 600_000).toISOString(),
      kind: sendProof ? 'send' : 'focus',
      code,
    });
    return { delay, discardedObservation: false };
  }
  if (String(e).includes('BUDGET_EXHAUSTED')) {
    deps.setPhase('budget-paused');
    deps.setReason('今日模型预算不足');
    return { delay: 60000, discardedObservation: false };
  }
  const failures = deps.incrementFailures();
  const reason = redact(String(e));
  const transientUpstream =
    /ECONNRESET|ETIMEDOUT|EPIPE|before secure TLS connection was established|模型请求超时|缺少 finish_reason|模型流提前中断|HTTP 50[0234]/i.test(
      reason,
    );
  const delay = transientUpstream
    ? Math.min(300000, 4000 * 2 ** Math.min(failures, 7))
    : Math.min(300000, 15000 * 2 ** Math.min(failures, 5));
  deps.setPhase('error');
  deps.setReason(reason);
  deps.store.event('runtime-error', { reason, backoffMs: delay });
  return { delay, discardedObservation: false };
}
