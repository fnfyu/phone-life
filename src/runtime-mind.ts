import type { AgiCognitionEngine } from './agi-cognition.js';
import type { AttentionInbox } from './attention.js';
import {
  type AttentionCue,
  type AttentionDynamics,
  extractVisibleScreenText,
} from './attention-state.js';
import type { CognitiveMemory } from './cognitive-memory.js';
import type { CognitiveHit, ReflectionBatch } from './cognitive-types.js';
import type { Continuity } from './continuity.js';
import { observeChat } from './conversation.js';
import type { ExecutionProgress } from './execution-progress.js';
import { traceStage } from './execution-trace.js';
import type { ExperienceMemory, TipContext } from './experience.js';
import type { LivedMemory } from './lived-memory.js';
import type { TimedFrame } from './media.js';
import {
  type MemoryAgent,
  type VerifiedRecallItem,
  buildRecentContextFromObservation,
} from './memory-agent.js';
import { ModelResponseFormatError, parseDecisionJson } from './model-response.js';
import { MAX_GENERATION_IMAGES } from './model.js';
import {
  type InputHintFact,
  type PendingAttachmentState,
  type PendingMediaState,
  buildMemoryContext,
  renderInputHint,
} from './runtime-prompt.js';
import { parseAction } from './safety.js';
import {
  type ScreenPerception,
  hasUnstructuredVisualContent,
  structuredTextSufficient,
} from './screen-perception.js';
import type { SemanticTarget } from './screen-types.js';
import type { Store } from './store.js';
import type { Config, Decision, Goal, Observation } from './types.js';

export interface PerceivedTick {
  config: Config;
  observation: Observation;
  chat: ReturnType<typeof observeChat>;
  goal: Goal | undefined;
  experience: ReturnType<ExperienceMemory['context']>;
  tipContext: TipContext;
  cognitiveContext: { hits: CognitiveHit[]; mode: string };
  inlineCognitionBatch: ReflectionBatch | null;
  verifiedRecalls: VerifiedRecallItem[];
  attentionCue: AttentionCue | null;
  livingSkills?: ReturnType<AgiCognitionEngine['skillsContextForPackage']>;
  decisionHasImage: boolean;
  sampled?: PendingMediaState;
  mediaFrames: TimedFrame[];
  feedbackFrame?: TimedFrame;
  frames?: TimedFrame[];
  attachmentPass?: PendingAttachmentState;
  attachmentImages?: { ref: string; label: string; png: string }[];
  planRevisions: Map<string, string>;
  attentionAtDecision: Set<string>;
}

export interface PerceiveDeps {
  store: Store;
  continuity: Continuity;
  attention: AttentionInbox;
  attentionDynamics: AttentionDynamics;
  experience: ExperienceMemory;
  executionProgress: ExecutionProgress;
  livedMemory: LivedMemory;
  cognition: CognitiveMemory;
  agiCognition?: AgiCognitionEngine;
  memoryAgent: MemoryAgent;
  askSummary: (prompt: string, c: Config, signal: AbortSignal) => Promise<string>;
}

export interface PerceiveInput {
  config: Config;
  observation: Observation;
  goal: Goal | undefined;
  canUseImage: boolean;
  pendingMedia?: PendingMediaState;
  pendingFeedback?: { serial: string; package: string; frame: TimedFrame };
  pendingAttachment?: PendingAttachmentState;
  pendingTextTargets: { at: number; targets: unknown[]; note: string } | null;
  signal: AbortSignal;
}

export interface ThinkDeps {
  store: Store;
  perception: Pick<ScreenPerception, 'intentForNode' | 'recordDecision'>;
  buildPrompt: (perceived: PerceivedTick) => string;
  ask: (
    prompt: string,
    c: Config,
    signal: AbortSignal,
    screenshot?: string,
    frames?: TimedFrame[],
    attachmentImages?: { ref: string; label: string; png: string }[],
  ) => Promise<string>;
}

export function parseTickDecision(
  text: string,
  freeRoam: boolean,
  observation: Observation | null,
  intentForNode: (o: Observation, nodeId: string) => SemanticTarget | undefined,
): Decision {
  let d: Decision;
  try {
    d = parseDecisionJson(text, freeRoam) as unknown as Decision;
    if (freeRoam) {
      if (d.action && !d.outcome) d.outcome = 'continue';
      if (
        typeof d.reason !== 'string' &&
        (d.action || ['continue', 'completed', 'failed', 'abandoned', 'rest'].includes(d.outcome))
      )
        d.reason = typeof d.evaluation === 'string' ? d.evaluation : '根据当前画面继续自己的活动';
    }
    if (
      !d ||
      typeof d.reason !== 'string' ||
      !['continue', 'completed', 'failed', 'abandoned', 'rest'].includes(d.outcome)
    )
      throw new ModelResponseFormatError('invalid-decision');
    if (d.action) {
      const a = d.action as any;
      if (
        a.kind === 'tap' &&
        typeof a.nodeId === 'string' &&
        a.target &&
        typeof a.target === 'object' &&
        !Array.isArray(a.target) &&
        Object.keys(a.target).length === 1 &&
        Object.hasOwn(a.target, 'expected') &&
        observation
      ) {
        const intent = intentForNode(observation, a.nodeId);
        if (intent) a.target = { ...intent, expected: a.target.expected };
      }
      try {
        d.action = parseAction(d.action, freeRoam);
      } catch {
        const rawKind =
          d.action && typeof d.action === 'object' && typeof (d.action as any).kind === 'string'
            ? String((d.action as any).kind)
            : undefined;
        throw new ModelResponseFormatError('invalid-action', rawKind);
      }
    }
    if (d.goal && (typeof d.goal.title !== 'string' || typeof d.goal.reason !== 'string'))
      throw new ModelResponseFormatError('invalid-goal');
    return d;
  } catch (error) {
    if (error instanceof ModelResponseFormatError) throw error;
    throw new ModelResponseFormatError();
  }
}

export async function perceiveTick(
  deps: PerceiveDeps,
  input: PerceiveInput,
): Promise<PerceivedTick> {
  const { config: c, observation: o, goal: g, canUseImage, signal } = input;
  const chat = observeChat(deps.store, o, { reuseStableContactByTitle: c.freeRoam });
  const sampled = input.pendingMedia;
  let inlineCognitionBatch: ReflectionBatch | null = null;
  let cognitiveContext: { hits: CognitiveHit[]; mode: string } = { hits: [], mode: 'disabled' };
  let verifiedRecalls: VerifiedRecallItem[] = [];
  const memoryContext = buildMemoryContext(deps.store, o, chat);
  const perceiveStarted = performance.now();
  let cognitionSearchMs = 0;
  let memoryAgentMs = 0;
  let sparkMs = 0;
  if (c.cognition.enabled) {
    const searchStart = performance.now();
    const cues = [
      g?.title ?? '',
      chat?.title ?? '',
      chat?.incoming ?? '',
      ...deps.livedMemory.recallCues(o, chat),
      ...(o.ocr?.status === 'ok' ? o.ocr.textTargets.slice(0, 40).map((t) => t.text) : []),
      ...o.ui
        .filter((n) => !n.editable && !n.password)
        .slice(-8)
        .map((n) => n.text || n.description),
    ]
      .join(' ')
      .slice(0, 1200);
    cognitiveContext = await deps.cognition.search(cues, memoryContext, signal, 6);
    inlineCognitionBatch = deps.cognition.reflectionSource(true, true, memoryContext);
    cognitionSearchMs = performance.now() - searchStart;
  }
  // Guarded async recall handoff: only promote late recalls when prior delivery is confirmed.
  const lastAttempt = deps.executionProgress.context().attempts.at(-1);
  const priorDeliveryConfirmed =
    !lastAttempt ||
    (lastAttempt.stage !== 'DISPATCH_OUTCOME_UNKNOWN' && lastAttempt.stage !== 'NOT_DISPATCHED');
  const asyncHandoff = deps.memoryAgent.consumeAsyncCorrection({
    package: o.package,
    conversation: chat,
    priorDeliveryConfirmed,
  });
  if (asyncHandoff.allowedForFollowUp && asyncHandoff.recalls.length) {
    verifiedRecalls = asyncHandoff.recalls;
  }
  const incomingCue = (chat?.incoming ?? '').trim();
  const visibleScreenText = extractVisibleScreenText(o);
  // Three-stage Memory Agent review: runs automatically when summary model is configured,
  // explicitly enabled, or when an incoming chat message arrives under enabled cognition.
  const autoMemoryAgentOn =
    c.dataConsent &&
    c.cognition.enabled &&
    (c.cognition.memoryAgentEnabled === true ||
      (c.cognition.memoryAgentEnabled !== false &&
        (c.models.summary !== null || incomingCue.length > 0)));
  const allowStrongScreenCue =
    Boolean(chat) ||
    g?.source === 'human' ||
    (c.freeRoam && ['com.tencent.mm', 'com.tencent.mobileqq'].includes(o.package));
  if (
    autoMemoryAgentOn &&
    verifiedRecalls.length === 0 &&
    (incomingCue.length > 0 ||
      (allowStrongScreenCue && deps.memoryAgent.isStrongCue(visibleScreenText)))
  ) {
    const maStart = performance.now();
    const reviewOutcome = await deps.memoryAgent.reviewWithBudget(
      {
        serial: o.serial,
        package: o.package,
        incomingText: incomingCue || visibleScreenText.slice(0, 240),
        screenText: visibleScreenText,
        goalTitle: g?.title,
        conversation: chat,
        recentContext: buildRecentContextFromObservation(o, chat),
        cognitionContext: memoryContext,
      },
      (promptText, sig) => deps.askSummary(promptText, c, sig),
      { allowLocalFastRecall: c.freeRoam },
      signal,
    );
    memoryAgentMs = performance.now() - maStart;
    if (reviewOutcome.recalls.length) {
      verifiedRecalls = reviewOutcome.recalls;
    }
  } else if (
    c.freeRoam &&
    c.dataConsent &&
    c.cognition.enabled &&
    verifiedRecalls.length === 0 &&
    ['com.tencent.mm', 'com.tencent.mobileqq'].includes(o.package) &&
    (incomingCue.length >= 4 || visibleScreenText.trim().length >= 8)
  ) {
    const maStart = performance.now();
    const localRecalls = await deps.memoryAgent.quickLocalRecall(
      {
        serial: o.serial,
        package: o.package,
        incomingText: incomingCue || visibleScreenText.slice(0, 200),
        screenText: visibleScreenText,
        goalTitle: g?.title,
        conversation: chat,
        recentContext: buildRecentContextFromObservation(o, chat),
        cognitionContext: memoryContext,
      },
      signal,
    );
    memoryAgentMs = performance.now() - maStart;
    if (localRecalls.length) {
      verifiedRecalls = localRecalls;
    }
  }
  const hasFreshInspect =
    !!input.pendingTextTargets && Date.now() - input.pendingTextTargets.at < 60000;
  const activeInputHint = renderInputHint(deps.store.get<InputHintFact>('lastInputHint'), c);
  const treeOnly =
    structuredTextSufficient(o) &&
    !hasUnstructuredVisualContent(o) &&
    !o.ui.some((n) => n.visible !== false && n.clickable && !n.text && !n.description) &&
    !sampled &&
    !activeInputHint &&
    !hasFreshInspect;
  const decisionHasImage = canUseImage && !treeOnly;
  const attachmentPass =
    c.dataConsent &&
    c.allowAttachmentReading &&
    input.pendingAttachment?.serial === c.serial &&
    input.pendingAttachment.expiresAt > Date.now()
      ? input.pendingAttachment
      : undefined;
  deps.attentionDynamics.recordObservation(o, g);
  let spark = null;
  if (
    deps.attentionDynamics.canAttemptSpark({
      o,
      goal: g,
      chat,
      pendingMedia: !!sampled,
      pendingAttachment: !!attachmentPass,
    })
  ) {
    const sparkStart = performance.now();
    const shownIds = new Set(cognitiveContext.hits.map((h) => h.id));
    if (c.cognition.enabled) {
      spark = await deps.cognition.serendipitousRecall(
        extractVisibleScreenText(o),
        buildMemoryContext(deps.store, o, chat),
        {
          currentPackage: o.package,
          goalTitle: g?.title,
          shownIds,
          recentSparkIds: deps.attentionDynamics.recentSparkIds(),
        },
        signal,
      );
    } else {
      spark = deps.attentionDynamics.fallbackMemorySpark(o, g, chat, shownIds);
    }
    sparkMs = performance.now() - sparkStart;
  }
  const attentionCue = deps.attentionDynamics.buildCue({
    o,
    goal: g,
    chat,
    pendingMedia: !!sampled,
    pendingAttachment: !!attachmentPass,
    spark,
  });
  if (attentionCue) {
    deps.store.event(
      'attention-cue',
      {
        focusDrift: !!attentionCue.focusDrift,
        restlessBoredom: !!attentionCue.restlessBoredom,
        sparkMemoryId: attentionCue.associationSpark?.memoryId ?? null,
        familiarSeen: !!attentionCue.familiarSeen,
        parkedGoalId: attentionCue.parkedThread?.goalId ?? null,
        ownerContact: !!attentionCue.ownerContact,
      },
      g?.id,
      o.package,
    );
  }
  const attachmentImages = attachmentPass?.images;
  const frameSlots = Math.max(
    0,
    MAX_GENERATION_IMAGES -
      (decisionHasImage && o.screenshot ? 1 : 0) -
      (attachmentImages?.length ?? 0),
  );
  const feedbackFrame =
    o.screenshot && !treeOnly && input.pendingFeedback?.package === o.package && frameSlots
      ? input.pendingFeedback.frame
      : undefined;
  // A captured clip is one temporal observation. Never interleave its pages with actions.
  const mediaFrames = sampled?.frames ?? [];
  const frames: TimedFrame[] | undefined = feedbackFrame
    ? [feedbackFrame, ...mediaFrames]
    : mediaFrames.length
      ? mediaFrames
      : undefined;
  const planRevisions = new Map(deps.continuity.plans().map((p) => [p.id, JSON.stringify(p)]));
  const attentionAtDecision = new Set(
    deps.attention.pending(c.notificationPackages).map((n) => n.id),
  );
  const experience = deps.experience.context({
    package: o.package,
    task: g?.title,
    title: chat?.title,
  });
  const tipContext = deps.experience.tipContext({
    package: o.package,
    task: g?.title,
    title: chat?.title,
  });
  const livingSkills = deps.agiCognition
    ? await deps.agiCognition.recallSkillsForContext(
        {
          package: o.package,
          screenText: visibleScreenText,
          goalTitle: g?.title,
          limit: 6,
          freeRoam: c.freeRoam,
          sharedQuery: deps.cognition.lastQueryVector?.() ?? null,
        },
        signal,
      )
    : undefined;
  traceStage('perceive-timing', {
    elapsedMs: Math.round(performance.now() - perceiveStarted),
    cognitionSearchMs: Math.round(cognitionSearchMs),
    memoryAgentMs: Math.round(memoryAgentMs),
    sparkMs: Math.round(sparkMs),
  });
  traceStage('experience-context', {
    procedureIds: experience.procedures.map((p) => p.id),
    tipIds: tipContext.tips.map((t) => t.id),
    trialEventIds: experience.recentTrials.map((t) => t.eventId),
    evidenceIds: experience.evidenceIds,
    tipEvidenceIds: tipContext.evidenceIds,
  });
  return {
    config: c,
    observation: o,
    chat,
    goal: g,
    experience,
    tipContext,
    cognitiveContext,
    inlineCognitionBatch,
    verifiedRecalls,
    attentionCue,
    ...(livingSkills ? { livingSkills } : {}),
    decisionHasImage,
    sampled,
    mediaFrames,
    feedbackFrame,
    frames,
    attachmentPass,
    attachmentImages,
    planRevisions,
    attentionAtDecision,
  };
}

export async function thinkTick(
  deps: ThinkDeps,
  perceived: PerceivedTick,
  observationCycleStarted: number,
  signal: AbortSignal,
): Promise<Decision> {
  const { config: c, observation: o, goal: g, decisionHasImage, frames, attachmentImages } =
    perceived;
  const decisionPrompt = deps.buildPrompt(perceived);
  const modelStarted = performance.now();
  let modelMs = 0;
  let parseMs = 0;
  let modelCompleted = false;
  let parsed = false;
  try {
    const text = await deps.ask(
      decisionPrompt,
      c,
      signal,
      decisionHasImage ? o.screenshot : undefined,
      frames,
      attachmentImages,
    );
    modelMs = performance.now() - modelStarted;
    modelCompleted = true;
    const parseStarted = performance.now();
    try {
      const d = parseTickDecision(text, c.freeRoam, o, (obs, nodeId) =>
        deps.perception.intentForNode(obs, nodeId),
      );
      parsed = true;
      return d;
    } finally {
      parseMs = performance.now() - parseStarted;
    }
  } finally {
    if (!modelCompleted) modelMs = performance.now() - modelStarted;
    const vision = !!(
      (decisionHasImage && o.screenshot) ||
      frames?.length ||
      attachmentImages?.length
    );
    deps.perception.recordDecision(modelMs, parseMs, vision);
    deps.store.event(
      'screen-observation-timing',
      {
        observationId: o.screen?.observationId,
        source: o.screen?.image?.source,
        observation: o.timing,
        observationAndContextMs: modelStarted - observationCycleStarted,
        modelMs,
        parseMs,
        totalMs: performance.now() - observationCycleStarted,
        vision,
        status: parsed ? 'ok' : modelCompleted ? 'parse-error' : 'model-error',
      },
      g?.id ?? null,
      o.package,
    );
  }
}
