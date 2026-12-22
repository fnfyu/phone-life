import { createHash, randomUUID } from 'node:crypto';
import { redact, type Store } from './store.js';
import type { UiVerification } from './screen-verification.js';
import type { TapPlacement, TapOutcome } from './tap-practice.js';
export interface SemanticExperienceContext {
  preconditions?: { package: string; activity?: string; window?: string };
  target?: {
    description: string;
    text?: string;
    role?: string;
    resourceId?: string;
    context?: string;
  };
  verificationSteps?: string[];
  failureReason?: string;
}
export interface EvidenceStrength {
  level: 'verified-ui' | 'legacy-observation' | 'unverified';
  source: string;
  rationale: string;
}
export interface TrialInput extends SemanticExperienceContext {
  tapPlacement?: TapPlacement;
  package: string;
  action: string | { kind: string; [key: string]: unknown };
  beforeFingerprint?: string;
  afterFingerprint?: string;
  visibleMenu?: string[];
  observedAfter?: string[];
  effect?: {
    uiChanged?: boolean | null;
    visualChanged?: boolean | null;
    conclusion?: string;
    [key: string]: unknown;
  };
  goalId?: string | null;
  resultEventId?: number;
  strategy?:
    'legacy' | 'semantic-input' | 'screenshot-basic-fallback' | 'coordinate' | 'resolved-target';
  /** Legacy observation adapter proof; semantic trials use persisted businessEvidence instead. */
  verification?: {
    kind: 'observed-menu' | 'success-indicator' | 'destination-state';
    detail: string;
  };
  /** Optional exact copy of the persisted proof, never authoritative by itself. */
  businessEvidence?: UiVerification;
}
export interface ExperienceTrial extends SemanticExperienceContext {
  tapPlacement?: TapPlacement;
  tapOutcome?: TapOutcome;
  id: string;
  eventId: number;
  package: string;
  action: string;
  at: string;
  goalId: string | null;
  resultEventId?: number;
  strategy?: TrialInput['strategy'];
  beforeFingerprint?: string;
  afterFingerprint?: string;
  visibleMenu: string[];
  observedAfter: string[];
  effect: { uiChanged: boolean | null; visualChanged: boolean | null; conclusion: string };
  status: 'attempted' | 'verified' | 'recorded' | 'unknown';
  verification?: TrialInput['verification'];
  learnable: boolean;
  businessEvidence?: UiVerification;
  evidenceStrength?: EvidenceStrength;
}
export interface LearningProposal {
  package: string;
  title: string;
  steps: string[];
  evidence: number[];
  outcome: 'confirmed' | 'uncertain';
  notes?: string;
}
export interface ProceduralExperience extends SemanticExperienceContext {
  id: string;
  package: string;
  title: string;
  steps: string[];
  evidence: number[];
  outcome: 'confirmed' | 'uncertain';
  notes: string;
  createdAt: string;
  updatedAt: string;
  evidenceStrength?: EvidenceStrength;
  reusePolicy?: 'reobserve-and-verify-each-step';
  evidenceSummary?: Array<
    Pick<
      ExperienceTrial,
      | 'eventId'
      | 'resultEventId'
      | 'at'
      | 'action'
      | 'status'
      | 'verification'
      | 'businessEvidence'
      | 'preconditions'
      | 'target'
      | 'verificationSteps'
      | 'failureReason'
      | 'evidenceStrength'
    >
  >;
}
export type LearningResult =
  { status: 'learned'; procedure: ProceduralExperience } | { status: 'rejected'; reason: string };
export interface TipProposal {
  id?: string;
  package?: string;
  title?: string;
  when?: string;
  how?: string;
  evidence?: number[];
  status?: 'active' | 'retired';
  notes?: string;
}
export interface TipOutcomeStats {
  used: number;
  helped: number;
  failed: number;
  consecutiveFails: number;
  lastUsedAt?: string;
  lastOutcome?: 'helped' | 'failed';
}
export interface PracticalTip {
  id: string;
  package: string;
  title: string;
  when: string;
  how: string;
  evidence: number[];
  status: 'active' | 'stale' | 'retired';
  notes: string;
  createdAt: string;
  updatedAt: string;
  stats?: TipOutcomeStats;
  evidenceSummary?: Array<
    Pick<ExperienceTrial, 'eventId' | 'resultEventId' | 'at' | 'action' | 'status' | 'effect'>
  >;
}
export type TipLearningResult =
  | { status: 'learned'; tip: PracticalTip }
  | { status: 'retired'; tip: PracticalTip }
  | { status: 'rejected'; reason: string };
export interface TipContext {
  tips: PracticalTip[];
  evidenceIds: number[];
}
export interface ExperienceQuery {
  package?: string;
  task?: string;
  title?: string;
}
export interface ExperienceContext {
  procedures: ProceduralExperience[];
  recentTrials: ExperienceTrial[];
  evidenceIds: number[];
  learningState: {
    procedureCount: number;
    trialCount: number;
    learnableTrialCount: number;
    verifiedTrialCount: number;
  };
}
const text = (value: unknown, max = 1000) =>
  typeof value === 'string' ? redact(value).trim().slice(0, max) : '';
const strings = (value: unknown, maxItems = 40, maxLength = 300) =>
  Array.isArray(value)
    ? value
        .filter((v): v is string => typeof v === 'string')
        .slice(0, maxItems)
        .map((v) => text(v, maxLength))
        .filter(Boolean)
    : [];
const protectedStep =
  /(支付|付款|转账|输.{0,8}(密码|验证码)|验证码|密码|口令|银行账户|payment|password|passcode|\bpin\b|verification code)/i;
const absoluteCoordinates = /(\b[xy][12]?\s*[:=]\s*-?\d|\(\s*\d+\s*[,，]\s*\d+\s*\)|坐标\s*\d)/i;
const highEffect =
  /发送|分享|删除|卸载|安装|支付|付款|转账|购买|授权|允许|验证码|密码|\bsend\b|send_chat|asset_share|share|delete|uninstall|install|pay(?:ment)?|purchase|authorize|permission/i;
const positive =
  /(已保存|保存成功|已收藏|收藏成功|已添加|添加成功|已加入|加入成功|\bsaved\b|successfully (?:saved|added)|added to)/i;
const TIP_BOUNDARY_NOTE =
  '自己摸索出的界面/操作备忘，不是送达或业务成功证明，也不授予权限；下次先看当前画面再决定是否沿用。';
const unprovenDeliveryOrPayment = (value: string) =>
  value
    .split(/[。！？\n；，]/)
    .some(
      (s) =>
        /(?:已送达|对方已读|发送成功|已经付款|转账成功|delivery verified)/i.test(s) &&
        !/(?:未|未知|不能|不确定|尚|是否|不证明|确认)/.test(s),
    );
function queryTokens(value: string): Set<string> {
  const words = value.match(/[\p{L}\p{N}]+/gu) ?? [],
    tokens = new Set(words);
  for (const word of words)
    for (const run of word.match(/\p{Script=Han}+/gu) ?? [])
      for (let i = 0; i < run.length - 1 && tokens.size < 80; i++) tokens.add(run.slice(i, i + 2));
  return tokens;
}
function semanticContext(input: SemanticExperienceContext): SemanticExperienceContext {
  const result: SemanticExperienceContext = {};
  for (const key of ['preconditions', 'target'] as const) {
    const value = input[key];
    if (value === undefined) continue;
    const keys =
      key === 'preconditions'
        ? ['package', 'activity', 'window']
        : ['description', 'text', 'role', 'resourceId', 'context'];
    if (
      !value ||
      typeof value !== 'object' ||
      Object.keys(value).some((k) => !keys.includes(k)) ||
      Object.values(value).some(
        (v) => typeof v !== 'string' || v.length > 400 || absoluteCoordinates.test(v),
      )
    )
      throw new Error('Semantic context must contain bounded prose without coordinates');
    if (
      (key === 'preconditions' &&
        !/^\w+(?:\.\w+)+$/.test(
          (value as NonNullable<SemanticExperienceContext['preconditions']>).package,
        )) ||
      (key === 'target' &&
        !(value as NonNullable<SemanticExperienceContext['target']>).description?.trim())
    )
      throw new Error('Semantic context identity required');
    Object.assign(result, {
      [key]: Object.fromEntries(Object.entries(value).map(([k, v]) => [k, text(v, 400)])),
    });
  }
  if (input.verificationSteps !== undefined) {
    if (
      !Array.isArray(input.verificationSteps) ||
      input.verificationSteps.length > 12 ||
      input.verificationSteps.some(
        (v) => typeof v !== 'string' || !v.trim() || v.length > 400 || absoluteCoordinates.test(v),
      )
    )
      throw new Error('Semantic verification steps must be bounded and coordinate-free');
    result.verificationSteps = strings(input.verificationSteps, 12, 400);
  }
  if (input.failureReason !== undefined) {
    if (
      typeof input.failureReason !== 'string' ||
      input.failureReason.length > 600 ||
      absoluteCoordinates.test(input.failureReason)
    )
      throw new Error('Semantic failure reason invalid');
    result.failureReason = text(input.failureReason, 600);
  }
  return result;
}
function screenProof(data: any, input: TrialInput): UiVerification | undefined {
  const p = data?.businessEvidence,
    e = data?.resolution?.expected ?? data?.action?.target?.expected;
  if (
    !['VERIFIED', 'ACKNOWLEDGED'].includes(data?.commandStage) ||
    data.businessVerified !== true ||
    data.commandAcknowledged !== true ||
    data.action?.kind !== 'tap' ||
    !(data.resolution?.observationId ?? data.beforeObservationId) ||
    !e ||
    !p ||
    p.verified !== true ||
    p.deliveryVerified !== false ||
    p.goalAchieved !== false ||
    typeof p.detail !== 'string' ||
    !p.detail ||
    p.detail.length > 600 ||
    typeof p.observationId !== 'string' ||
    !p.observationId ||
    !['system', 'accessibility', 'uiautomator', 'portal', 'ocr'].includes(p.source)
  )
    return;
  if (
    (typeof input.action === 'string' ? input.action : input.action.kind) !== data.action.kind ||
    highEffect.test(
      JSON.stringify([
        data.action,
        data.resolution?.description,
        data.resolution?.labels,
        data.resolution?.effect,
        input.target,
        input.action,
      ]),
    )
  )
    return;
  const keys = [
    'verified',
    'kind',
    'scope',
    'detail',
    'observationId',
    'source',
    'deliveryVerified',
    'goalAchieved',
  ] as const;
  if (input.businessEvidence && keys.some((k) => input.businessEvidence![k] !== p[k])) return;
  const detail =
    e.kind === 'package'
      ? '目标应用前台已核验：' + e.value
      : e.kind === 'activity'
        ? '目标活动窗口已核验：' + e.value
        : e.kind === 'node-state'
          ? `目标控件 ${e.resourceId} 的 ${e.property} 已回读为 ${e.state}`
          : e.kind === 'visible-text'
            ? (p.source === 'ocr' ? '当前截图 OCR 新读到预期文字：' : '当前界面新出现预期文字：') +
              e.value
            : '';
  const navigation = e.kind === 'package' || e.kind === 'activity';
  if (
    !detail ||
    p.detail !== detail ||
    p.kind !== (navigation ? 'destination-state' : e.kind) ||
    p.scope !== (navigation ? 'navigation-only' : 'ui-only') ||
    (navigation && p.source !== 'system') ||
    (!navigation && p.source === 'system') ||
    (e.kind === 'package' && e.value !== input.package)
  )
    return;
  return Object.fromEntries(keys.map((k) => [k, p[k]])) as unknown as UiVerification;
}
/** Reference prose only: never executable macros, another decision brain, or permissions. */
export class ExperienceMemory {
  constructor(private readonly store: Store) {}
  recentTrials(pkg?: string, limit = 8): ExperienceTrial[] {
    return (this.store.get<ExperienceTrial[]>('experienceTrials') ?? [])
      .filter((t) => !pkg || t.package === pkg)
      .slice(0, Math.min(40, Math.max(0, limit)));
  }
  procedures(): ProceduralExperience[] {
    return this.store.get<ProceduralExperience[]>('proceduralExperiences') ?? [];
  }
  /** One reference snapshot for the prompt and its learning evidence scope; never an action permission. */
  context(query: ExperienceQuery): ExperienceContext {
    const trials = (this.store.get<ExperienceTrial[]>('experienceTrials') ?? []).filter(
        (t) => !query.package || t.package === query.package,
      ),
      procedures = this.procedures().filter((p) => !query.package || p.package === query.package);
    const recentTrials = trials.slice(0, 8),
      evidenceIds = [
        ...new Set(
          recentTrials
            .filter((t) => t.learnable && t.status === 'verified' && t.businessEvidence)
            .flatMap((t) =>
              t.resultEventId === undefined ? [t.eventId] : [t.eventId, t.resultEventId],
            ),
        ),
      ];
    return {
      procedures: this.recall(query),
      recentTrials,
      evidenceIds,
      learningState: {
        procedureCount: procedures.length,
        trialCount: trials.length,
        learnableTrialCount: trials.filter((t) => t.learnable).length,
        verifiedTrialCount: trials.filter((t) => t.status === 'verified').length,
      },
    };
  }
  reviewSource(since: string | undefined, limit = 60) {
    const all = this.store.get<ExperienceTrial[]>('experienceTrials') ?? [];
    const from = since && Number.isFinite(Date.parse(since)) ? Date.parse(since) : 0;
    return all
      .filter((t) => t.learnable && Date.parse(t.at) >= from)
      .slice(0, Math.max(0, Math.min(120, limit)))
      .map((t) => ({
        eventId: t.eventId,
        resultEventId: t.resultEventId,
        at: t.at,
        goalId: t.goalId,
        package: t.package,
        action: t.action,
        strategy: t.strategy,
        status: t.status,
        preconditions: t.preconditions,
        target: t.target,
        verificationSteps: t.verificationSteps,
        failureReason: t.failureReason,
        evidenceStrength: t.evidenceStrength,
        businessEvidence: t.businessEvidence,
        verificationKind: t.businessEvidence?.kind ?? t.verification?.kind ?? null,
        verificationDetail: t.businessEvidence?.detail ?? t.verification?.detail ?? null,
        menu: t.visibleMenu.slice(0, 4),
        after: t.observedAfter.slice(0, 4),
        effect: t.effect.conclusion.slice(0, 120),
      }));
  }
  recordTrial(input: TrialInput): ExperienceTrial {
    if (!input || typeof input.package !== 'string' || !/^\w+(?:\.\w+)+$/.test(input.package))
      throw new Error('Experience package invalid');
    const action = text(typeof input.action === 'string' ? input.action : input.action?.kind, 160);
    if (!action) throw new Error('Experience action required');
    const context = semanticContext(input),
      visibleMenu = strings(input.visibleMenu),
      observedAfter = strings(input.observedAfter);
    let data: any;
    if (input.resultEventId !== undefined) {
      if (!Number.isSafeInteger(input.resultEventId) || input.resultEventId <= 0)
        throw new Error('Experience result event invalid');
      const event = this.store.db
        .prepare('SELECT kind,package,data FROM events WHERE id=?')
        .get(input.resultEventId) as { kind: string; package: string; data: string } | undefined;
      if (!event || event.kind !== 'action-result' || event.package !== input.package)
        throw new Error('Experience result event must be a real same-application action result');
      data = JSON.parse(event.data);
      if (data.event) {
        const origin = this.store.db
          .prepare('SELECT kind,package FROM events WHERE id=?')
          .get(data.event) as { kind: string; package: string } | undefined;
        if (origin?.kind === 'action-start') {
          if (context.preconditions && context.preconditions.package !== origin.package)
            throw new Error('Experience precondition must match originating application');
          context.preconditions = { ...context.preconditions, package: origin.package };
        }
      }
    }
    const semantic = !!(
      input.businessEvidence ||
      input.target ||
      input.preconditions ||
      input.verificationSteps ||
      data?.resolution ||
      data?.businessEvidence
    );
    const businessEvidence = screenProof(data, input);
    const verification =
      input.verification &&
      ['observed-menu', 'success-indicator', 'destination-state'].includes(input.verification.kind)
        ? { kind: input.verification.kind, detail: text(input.verification.detail, 300) }
        : undefined;
    const verified = semantic
      ? !!businessEvidence
      : !!verification &&
        verification.kind !== 'observed-menu' &&
        observedAfter.some((s) => s === verification.detail) &&
        (verification.kind === 'destination-state' || positive.test(verification.detail));
    const learnable = !protectedStep.test(
      action +
        ' ' +
        visibleMenu.join(' ') +
        ' ' +
        observedAfter.join(' ') +
        ' ' +
        JSON.stringify(context),
    );
    const evidenceStrength: EvidenceStrength = businessEvidence
      ? {
          level: 'verified-ui',
          source: businessEvidence.source,
          rationale: `Persisted action-result ${input.resultEventId}: ${businessEvidence.scope}; ${businessEvidence.detail}; not delivery or goal completion`,
        }
      : {
          level: verified ? 'legacy-observation' : 'unverified',
          source: verified ? 'legacy-observation-adapter' : 'action-observation',
          rationale: verified
            ? 'Legacy observedAfter exactly matches adapter verification'
            : 'No matching persisted verified UI proof; screen changes are not success',
        };
    const trial: ExperienceTrial = {
      id: randomUUID(),
      eventId: 0,
      package: input.package,
      action,
      tapPlacement: input.tapPlacement,
      at: new Date().toISOString(),
      goalId: typeof input.goalId === 'string' ? text(input.goalId, 160) : null,
      resultEventId: input.resultEventId,
      beforeFingerprint: text(input.beforeFingerprint, 128) || undefined,
      afterFingerprint: text(input.afterFingerprint, 128) || undefined,
      strategy: input.strategy,
      visibleMenu: learnable ? visibleMenu : [],
      observedAfter: learnable ? observedAfter : [],
      effect: {
        uiChanged: typeof input.effect?.uiChanged === 'boolean' ? input.effect.uiChanged : null,
        visualChanged:
          typeof input.effect?.visualChanged === 'boolean' ? input.effect.visualChanged : null,
        conclusion: text(input.effect?.conclusion, 400),
      },
      status:
        verified && learnable
          ? 'verified'
          : visibleMenu.length && learnable
            ? 'attempted'
            : this.store.config().freeRoam
              ? 'recorded'
              : 'unknown',
      verification: learnable ? verification : undefined,
      learnable,
      ...(learnable ? context : {}),
      businessEvidence: learnable ? businessEvidence : undefined,
      evidenceStrength,
    };
    trial.eventId = this.store.event(
      'experience-trial',
      { ...trial, eventId: undefined },
      trial.goalId,
      trial.package,
    );
    this.store.set(
      'experienceTrials',
      [trial, ...(this.store.get<ExperienceTrial[]>('experienceTrials') ?? [])].slice(0, 500),
    );
    return trial;
  }
  learn(value: unknown, options?: { evidenceIds?: readonly number[] }): LearningResult {
    const reject = (reason: string): LearningResult => {
      this.store.event('experience-learning-rejected', { reason });
      return { status: 'rejected', reason };
    };
    if (!value || typeof value !== 'object' || Array.isArray(value))
      return reject('学习提案格式无效');
    const p = value as Partial<LearningProposal>;
    if (
      typeof p.title !== 'string' ||
      p.title.length > 240 ||
      !Array.isArray(p.steps) ||
      p.steps.length < 1 ||
      p.steps.length > 20 ||
      p.steps.some((s) => typeof s !== 'string' || !s.trim() || s.length > 600) ||
      (p.notes !== undefined && (typeof p.notes !== 'string' || p.notes.length > 1000))
    )
      return reject('学习文字格式或长度无效');
    const title = text(p.title, 240),
      steps = strings(p.steps, 20, 600);
    if (
      typeof p.package !== 'string' ||
      !/^\w+(?:\.\w+)+$/.test(p.package) ||
      !title ||
      !steps.length ||
      !['confirmed', 'uncertain'].includes(p.outcome ?? '')
    )
      return reject('学习提案缺少应用、标题、步骤或状态');
    if (protectedStep.test(title + ' ' + steps.join(' ') + ' ' + text(p.notes, 1000)))
      return reject('不学习支付、密码或验证步骤');
    if (
      steps.some((s) => absoluteCoordinates.test(s)) ||
      absoluteCoordinates.test(title + ' ' + text(p.notes, 1000))
    )
      return reject('固定坐标不是可迁移的软件规律');
    if (
      !Array.isArray(p.evidence) ||
      !p.evidence.length ||
      p.evidence.length > 40 ||
      p.evidence.some((id) => !Number.isSafeInteger(id) || id <= 0)
    )
      return reject('学习需要真实经验事件ID');
    if (options?.evidenceIds !== undefined) {
      const sourceIds = new Set(options.evidenceIds);
      if (p.evidence.some((id) => !sourceIds.has(id)))
        return reject('学习提案引用了来源之外的经验事件ID');
    }
    const evidence = [...new Set(p.evidence)],
      trials = this.store.get<ExperienceTrial[]>('experienceTrials') ?? [];
    const references = [
      ...new Set(
        evidence.map((id) => trials.find((t) => t.eventId === id || t.resultEventId === id)),
      ),
    ];
    if (references.some((t) => !t || t.package !== p.package || !t.learnable))
      return reject('经验事件不存在、跨应用或不可用于学习');
    const latest = references.reduce(
      (last, current) => (!last || current!.eventId > last.eventId ? current : last),
      undefined as ExperienceTrial | undefined,
    );
    const outcome =
      p.outcome === 'confirmed' &&
      latest?.status === 'verified' &&
      !(latest.businessEvidence && highEffect.test(title + ' ' + steps.join(' ')))
        ? 'confirmed'
        : 'uncertain';
    if (
      outcome !== 'confirmed' ||
      references.some((t) => t?.status !== 'verified' || !t.businessEvidence)
    )
      return reject('可复用程序需要每一步的持久化核验证据；未验证经历仅保留在试验记录');
    const notes = [
      text(p.notes, 1000),
      '仅在所列证据情境确认，软件界面变化后需重新观察。',
      latest?.businessEvidence
        ? '仅确认所列 UI/导航状态，不证明发送送达或目标完成；复用前重新观察，逐步核验，不授予动作权限。'
        : '',
    ]
      .filter(Boolean)
      .join('\n');
    const id = createHash('sha256')
      .update(p.package + '\n' + title.normalize('NFKC').toLowerCase())
      .digest('hex')
      .slice(0, 32);
    const old = this.procedures().find((r) => r.id === id),
      now = new Date().toISOString();
    const procedure: ProceduralExperience = {
      id,
      package: p.package,
      title,
      steps,
      evidence,
      outcome,
      notes,
      createdAt: old?.createdAt ?? now,
      updatedAt: now,
      preconditions: latest?.preconditions,
      target: latest?.target,
      verificationSteps: latest?.verificationSteps,
      failureReason: latest?.failureReason,
      evidenceStrength: latest?.evidenceStrength,
      reusePolicy: 'reobserve-and-verify-each-step',
      evidenceSummary: references.map((t) => ({
        eventId: t!.eventId,
        resultEventId: t!.resultEventId,
        at: t!.at,
        action: t!.action,
        status: t!.status,
        verification: t!.verification,
        businessEvidence: t!.businessEvidence,
        preconditions: t!.preconditions,
        target: t!.target,
        verificationSteps: t!.verificationSteps,
        failureReason: t!.failureReason,
        evidenceStrength: t!.evidenceStrength,
      })),
    };
    this.store.set(
      'proceduralExperiences',
      [procedure, ...this.procedures().filter((r) => r.id !== id)].slice(0, 1000),
    );
    this.store.event(
      'experience-learned',
      { id, package: p.package, outcome, evidence },
      null,
      p.package,
    );
    return { status: 'learned', procedure };
  }
  recall(query: ExperienceQuery, limit = 6): ProceduralExperience[] {
    const q = text([query.task, query.title].filter(Boolean).join(' '), 600)
      .normalize('NFKC')
      .toLowerCase();
    const tokens = queryTokens(q);
    return this.procedures()
      .filter(
        (p) =>
          p.outcome === 'confirmed' &&
          p.evidenceSummary?.every((e) => e.status === 'verified' && e.businessEvidence) &&
          (!query.package || p.package === query.package),
      )
      .map((p) => {
        const title = p.title.normalize('NFKC').toLowerCase(),
          body = [title, ...p.steps, p.notes].join(' ').normalize('NFKC').toLowerCase();
        return {
          p,
          score:
            [...tokens].reduce(
              (score, t) => score + (title.includes(t) ? 4 : body.includes(t) ? 1 : 0),
              0,
            ) + (p.outcome === 'confirmed' ? 0.2 : 0),
        };
      })
      .filter((hit) => !q || hit.score >= 1)
      .sort((a, b) => b.score - a.score || b.p.updatedAt.localeCompare(a.p.updatedAt))
      .slice(0, Math.min(20, Math.max(0, limit)))
      .map((hit) => hit.p);
  }
  tips(includeRetired = false): PracticalTip[] {
    const all = this.store.get<PracticalTip[]>('experienceTips') ?? [];
    return includeRetired ? all : all.filter((t) => t.status === 'active');
  }
  staleTips(): PracticalTip[] {
    const all = this.store.get<PracticalTip[]>('experienceTips') ?? [];
    return all.filter((t) => t.status === 'stale');
  }
  /** Records real execution outcomes for tips; 2 consecutive failures mark a tip stale for rewrite. */
  recordTipOutcome(
    tipIds: readonly string[],
    outcome: 'helped' | 'failed',
    detail?: string,
  ): { updated: string[]; becameStale: string[] } {
    if (!tipIds.length) return { updated: [], becameStale: [] };
    const idSet = new Set(tipIds);
    const all = this.tips(true);
    const now = new Date().toISOString();
    const updated: string[] = [];
    const becameStale: string[] = [];
    const next = all.map((tip) => {
      if (!idSet.has(tip.id) || tip.status === 'retired') return tip;
      const prev = tip.stats ?? { used: 0, helped: 0, failed: 0, consecutiveFails: 0 };
      const consecutiveFails = outcome === 'failed' ? prev.consecutiveFails + 1 : 0;
      const nextStatus: PracticalTip['status'] =
        outcome === 'failed' && consecutiveFails >= 2
          ? 'stale'
          : outcome === 'helped' && tip.status === 'stale'
            ? 'active'
            : tip.status;
      if (nextStatus === 'stale' && tip.status !== 'stale') {
        becameStale.push(tip.id);
        this.store.event(
          'experience-tip-stale',
          {
            id: tip.id,
            package: tip.package,
            title: tip.title,
            consecutiveFails,
            detail: detail ? text(detail, 200) : undefined,
          },
          null,
          tip.package === '*' ? null : tip.package,
        );
      }
      updated.push(tip.id);
      return {
        ...tip,
        status: nextStatus,
        updatedAt: now,
        stats: {
          used: prev.used + 1,
          helped: prev.helped + (outcome === 'helped' ? 1 : 0),
          failed: prev.failed + (outcome === 'failed' ? 1 : 0),
          consecutiveFails,
          lastUsedAt: now,
          lastOutcome: outcome,
        },
      };
    });
    if (updated.length) {
      this.store.set('experienceTips', next);
      if (becameStale.length) this.store.set('failureReviewPending', true);
    }
    return { updated, becameStale };
  }
  /** Collects recent frustrating trials and stale tips for immediate failure-to-lesson reflection. */
  failureReviewSource(since?: string, limit = 20) {
    const all = this.store.get<ExperienceTrial[]>('experienceTrials') ?? [];
    const from = since && Number.isFinite(Date.parse(since)) ? Date.parse(since) : 0;
    const failedTrials = all
      .filter(
        (t) =>
          t.learnable &&
          Date.parse(t.at) >= from &&
          (!!t.failureReason ||
            (t.effect.uiChanged === false && t.effect.visualChanged === false) ||
            t.status === 'attempted'),
      )
      .slice(0, Math.max(1, Math.min(40, limit)))
      .map((t) => ({
        eventId: t.eventId,
        resultEventId: t.resultEventId,
        at: t.at,
        package: t.package,
        action: t.action,
        status: t.status,
        failureReason: t.failureReason,
        effect: t.effect.conclusion.slice(0, 120),
        target: t.target,
      }));
    const stale = this.staleTips()
      .slice(0, 6)
      .map((t) => ({
        id: t.id,
        package: t.package,
        title: t.title,
        when: t.when,
        how: t.how,
        stats: t.stats,
      }));
    return { failedTrials, staleTips: stale };
  }
  tipEvidenceIds(pkg?: string): number[] {
    return [
      ...new Set(
        this.recentTrials(pkg, 8)
          .filter((t) => t.learnable)
          .flatMap((t) =>
            t.resultEventId === undefined ? [t.eventId] : [t.eventId, t.resultEventId],
          ),
      ),
    ];
  }
  tipContext(query: ExperienceQuery): TipContext {
    return {
      tips: this.recallTips(query),
      evidenceIds: this.tipEvidenceIds(query.package),
    };
  }
  learnTip(
    value: unknown,
    options?: { evidenceIds?: readonly number[]; shownTipIds?: readonly string[] },
  ): TipLearningResult {
    const reject = (reason: string): TipLearningResult => {
      this.store.event('experience-tip-rejected', { reason });
      return { status: 'rejected', reason };
    };
    if (!value || typeof value !== 'object' || Array.isArray(value))
      return reject('操作窍门格式无效');
    const p = value as Partial<TipProposal>;
    const status = p.status ?? 'active';
    if (!['active', 'retired'].includes(status)) return reject('操作窍门状态无效');
    const existingAll = this.tips(true);
    if (status === 'retired') {
      if (typeof p.id !== 'string' || !p.id.trim() || p.id.length > 80)
        return reject('撤回操作窍门需要有效的原窍门ID');
      const old = existingAll.find((t) => t.id === p.id!.trim());
      if (!old) return reject('要撤回的操作窍门不存在');
      if (options?.shownTipIds !== undefined && !options.shownTipIds.includes(old.id))
        return reject('要撤回的操作窍门不在本轮可见列表');
      if (p.notes !== undefined && (typeof p.notes !== 'string' || p.notes.length > 400))
        return reject('撤回说明格式或长度无效');
      const noteText = text(p.notes, 400);
      if (protectedStep.test(noteText)) return reject('不记录支付、密码或验证步骤');
      if (absoluteCoordinates.test(noteText)) return reject('固定坐标不是可迁移的操作方法');
      const retired: PracticalTip = {
        ...old,
        status: 'retired',
        notes: noteText ? [noteText, old.notes].filter(Boolean).join('\n') : old.notes,
        updatedAt: new Date().toISOString(),
      };
      this.store.set(
        'experienceTips',
        [retired, ...existingAll.filter((t) => t.id !== old.id)].slice(0, 500),
      );
      this.store.set('memorySyncPending', true);
      this.store.event(
        'experience-tip-retired',
        { id: retired.id, package: retired.package, title: retired.title },
        null,
        retired.package === '*' ? null : retired.package,
      );
      return { status: 'retired', tip: retired };
    }
    if (
      typeof p.package !== 'string' ||
      (p.package !== '*' && !/^\w+(?:\.\w+)+$/.test(p.package)) ||
      typeof p.title !== 'string' ||
      p.title.length > 120 ||
      typeof p.when !== 'string' ||
      p.when.length > 240 ||
      typeof p.how !== 'string' ||
      p.how.length > 400 ||
      (p.notes !== undefined && (typeof p.notes !== 'string' || p.notes.length > 400)) ||
      (p.id !== undefined && (typeof p.id !== 'string' || !p.id.trim() || p.id.length > 80))
    )
      return reject('操作窍门缺少有效应用、标题、场景或做法，或字数超出上限');
    const title = text(p.title, 120),
      when = text(p.when, 240),
      how = text(p.how, 400),
      rawNotes = text(p.notes, 400);
    if (!title || !when || !how) return reject('操作窍门的标题、场景和做法均不能为空');
    const combined = [title, when, how, rawNotes].join('\n');
    if (protectedStep.test(combined)) return reject('不学习支付、密码或验证步骤');
    if (absoluteCoordinates.test(combined)) return reject('固定坐标不是可迁移的操作方法');
    if (unprovenDeliveryOrPayment(combined))
      return reject('操作备忘不能把未证实的结果写成发送成功、已送达或支付成功');
    if (
      !Array.isArray(p.evidence) ||
      !p.evidence.length ||
      p.evidence.length > 12 ||
      p.evidence.some((id) => !Number.isSafeInteger(id) || id <= 0)
    )
      return reject('操作窍门需要引用真实的近期尝试编号');
    if (options?.evidenceIds !== undefined) {
      const sourceIds = new Set(options.evidenceIds);
      if (p.evidence.some((id) => !sourceIds.has(id)))
        return reject('操作窍门引用了本轮来源之外的尝试编号');
    }
    const evidence = [...new Set(p.evidence)],
      trials = this.store.get<ExperienceTrial[]>('experienceTrials') ?? [];
    const references = [
      ...new Set(
        evidence.map((id) => trials.find((t) => t.eventId === id || t.resultEventId === id)),
      ),
    ];
    if (
      references.some(
        (t) => !t || !t.learnable || (p.package !== '*' && t.package !== p.package),
      )
    )
      return reject('引用的尝试记录不存在、跨应用或不可用于学习');
    let id: string;
    let old: PracticalTip | undefined;
    if (p.id !== undefined) {
      old = existingAll.find((t) => t.id === p.id!.trim());
      if (!old) return reject('要更新的操作窍门ID不存在');
      if (options?.shownTipIds !== undefined && !options.shownTipIds.includes(old.id))
        return reject('要更新的操作窍门不在本轮可见列表');
      id = old.id;
    } else {
      id = createHash('sha256')
        .update(p.package + '\n' + title.normalize('NFKC').toLowerCase())
        .digest('hex')
        .slice(0, 32);
      old = existingAll.find((t) => t.id === id);
    }
    const notes = [rawNotes, rawNotes.includes(TIP_BOUNDARY_NOTE) ? '' : TIP_BOUNDARY_NOTE]
      .filter(Boolean)
      .join('\n');
    const now = new Date().toISOString();
    const tip: PracticalTip = {
      id,
      package: p.package,
      title,
      when,
      how,
      evidence,
      status: 'active',
      notes,
      createdAt: old?.createdAt ?? now,
      updatedAt: now,
      stats: old?.stats
        ? { ...old.stats, consecutiveFails: 0 }
        : { used: 0, helped: 0, failed: 0, consecutiveFails: 0 },
      evidenceSummary: references.map((t) => ({
        eventId: t!.eventId,
        resultEventId: t!.resultEventId,
        at: t!.at,
        action: t!.action,
        status: t!.status,
        effect: t!.effect,
      })),
    };
    this.store.set(
      'experienceTips',
      [tip, ...existingAll.filter((t) => t.id !== id)].slice(0, 500),
    );
    this.store.set('memorySyncPending', true);
    this.store.event(
      'experience-tip-learned',
      { id, package: tip.package, title: tip.title, evidence },
      null,
      tip.package === '*' ? null : tip.package,
    );
    return { status: 'learned', tip };
  }
  recallTips(query: ExperienceQuery, limit = 6): PracticalTip[] {
    const q = text([query.task, query.title].filter(Boolean).join(' '), 600)
      .normalize('NFKC')
      .toLowerCase();
    const tokens = queryTokens(q);
    return this.tips()
      .filter((t) => !query.package || t.package === query.package || t.package === '*')
      .map((t) => {
        const title = t.title.normalize('NFKC').toLowerCase(),
          body = [title, t.when, t.how, t.notes].join(' ').normalize('NFKC').toLowerCase();
        const lexicalScore = [...tokens].reduce(
          (score, tok) => score + (title.includes(tok) ? 4 : body.includes(tok) ? 1 : 0),
          0,
        );
        const scopeBonus =
          query.package && t.package === query.package ? 3 : t.package === '*' ? 0.5 : 0;
        const stats = t.stats;
        const trackBonus =
          stats && stats.used > 0
            ? Math.max(-1.5, Math.min(2, (stats.helped - stats.failed * 1.2) * 0.4))
            : 0;
        return { t, score: lexicalScore + scopeBonus + trackBonus, lexicalScore };
      })
      .filter((hit) => Boolean(query.package) || !q || hit.lexicalScore >= 1)
      .sort((a, b) => b.score - a.score || b.t.updatedAt.localeCompare(a.t.updatedAt))
      .slice(0, Math.min(20, Math.max(0, limit)))
      .map((hit) => hit.t);
  }
}
