import { createHash, randomUUID } from 'node:crypto';
import type { Action, Observation, UiNode } from './types.js';
import { redact, type Store } from './store.js';
import type { TargetResolution } from './screen-types.js';
import type { UiVerification } from './screen-verification.js';
export type ExecutionStage =
  | 'NOT_DISPATCHED'
  | 'SUBMITTED'
  | 'ACKNOWLEDGED'
  | 'DISPATCH_OUTCOME_UNKNOWN'
  | 'ACKNOWLEDGED_OUTCOME_UNKNOWN'
  | 'VERIFIED';
export function commandReceipt(value: {
  dispatched?: boolean | null;
  commandAcknowledged?: boolean;
}): { stage: 'NOT_DISPATCHED' | 'SUBMITTED' | 'ACKNOWLEDGED'; note: string } {
  return value.commandAcknowledged
    ? { stage: 'ACKNOWLEDGED', note: '命令已返回，结合动作前后观察自行判断实际效果' }
    : value.dispatched === false
      ? { stage: 'NOT_DISPATCHED', note: '本轮动作未派发' }
      : { stage: 'SUBMITTED', note: '命令已提交，设备回执尚未收到' };
}
export interface MethodIdentity {
  package: string;
  page: string;
  scope?: string;
  family: string;
  target: string;
  point?: [number, number];
  strategy: string;
  key: string;
}
export interface ExecutionAttempt {
  transport?: string;
  resolution?: {
    id: string;
    observationId: string;
    windowFingerprint: string;
    screenshotId?: string;
    description: string;
    sources: string[];
    labels: string[];
    bounds: [number, number, number, number];
    effect: string;
    expected?: TargetResolution['intent']['expected'];
  };
  businessEvidence?: UiVerification;
  id: string;
  event: number;
  at: string;
  updatedAt: string;
  goalId: string | null;
  goalTitle: string;
  reason: string;
  actionKind: string;
  method: MethodIdentity;
  stage: ExecutionStage;
  commandAcknowledged: boolean;
  dispatched: boolean | null;
  goalAchieved: false;
  progress?: 'unknown' | 'navigation-changed' | 'business-verified';
  verification?: string;
  errorCode?: string;
  textHash?: string;
  targetResourceId?: string;
  targetNodeId?: string;
  targetPackage?: string;
  conversationId?: string;
  sensitiveRepeat: boolean;
  payloadHash?: string;
}
export interface BlockedMethod {
  key: string;
  method: MethodIdentity;
  reason: string;
  attempts: string[];
  triedStrategies: string[];
  alternatives: string[];
  createdAt: string;
  proposalCount: number;
  failCount?: number;
  retryAt?: string;
}
export type ExecutionAssessment =
  | { allowed: true }
  | {
      allowed: false;
      kind: 'capability-gap' | 'uncertain-repeat' | 'already-present';
      reason: string;
      halt: boolean;
      methodKey: string;
      alternatives: string[];
    };
export function isVerifiedExistingDraft(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>,
    e = r.execution as Record<string, unknown> | undefined;
  return (
    (r.source === 'phone-life-input-connection' || r.source === 'phone-life-visible-editor') &&
    r.status === 'already-present' &&
    r.dispatched === false &&
    r.acknowledged === false &&
    r.verified === true &&
    r.sent === false &&
    !!e &&
    e.phase === 'not-dispatched' &&
    e.inputAcknowledged === false &&
    e.textAttempted === false &&
    e.focusAttempted === false &&
    e.postObservationAvailable === true &&
    e.verified === true
  );
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export function semanticEffect(action: Action, resolution?: TargetResolution) {
  const labels =
    (resolution?.candidate?.labels ?? []).join(' ') +
    ' ' +
    (action.kind === 'tap' ? (action.target?.description ?? '') : '');
  return /发送|纸飞机|paper.?plane|(?:^|[^a-z])send(?:[^a-z]|$)|btn_send|send_btn/i.test(labels)
    ? 'send'
    : /支付|付款|转账|购买|pay|purchase|transfer/i.test(labels)
      ? 'pay'
      : /删除|卸载|清空|清除|垃圾桶|delete|trash|uninstall/i.test(labels)
        ? 'delete'
        : /分享|share/i.test(labels)
          ? 'share'
          : /安装|install/i.test(labels)
            ? 'install'
            : /授权|允许|permission|authorize/i.test(labels)
              ? 'authorize'
              : '';
}
const normalized = (s: string) =>
  redact(s).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const label = (node: UiNode) =>
  normalized(
    (node.editable ? '' : node.text) + ' ' + node.description + ' ' + node.resourceId,
  ).slice(0, 180);
const nodeFor = (action: Action, o: Observation) => {
  if (!['tap', 'long_press', 'text', 'compose_text'].includes(action.kind)) return undefined;
  const a = action as { nodeId?: string; x?: number; y?: number; focus?: { x: number; y: number } };
  const point =
    a.focus ?? (a.x !== undefined && a.y !== undefined ? { x: a.x, y: a.y } : undefined);
  return a.nodeId
    ? o.ui.find((n) => n.id === a.nodeId)
    : point
      ? o.ui
          .filter(
            (n) =>
              point.x >= n.bounds[0] &&
              point.x <= n.bounds[2] &&
              point.y >= n.bounds[1] &&
              point.y <= n.bounds[3],
          )
          .sort(
            (a, b) =>
              (a.bounds[2] - a.bounds[0]) * (a.bounds[3] - a.bounds[1]) -
              (b.bounds[2] - b.bounds[0]) * (b.bounds[3] - b.bounds[1]),
          )[0]
      : undefined;
};
function semanticScope(o: Observation) {
  let headers = o.ui
    .filter(
      (n) =>
        !n.editable &&
        n.bounds[1] < o.height * 0.16 &&
        /title|toolbar|header|nickname/i.test(n.resourceId) &&
        !/subtitle|caption|progress|timer/i.test(n.resourceId),
    )
    .map((n) => label(n));
  if (!headers.length && o.height > 0) {
    headers = o.ui
      .filter(
        (n) =>
          !n.editable &&
          n.bounds[1] >= 0 &&
          n.bounds[1] < o.height * 0.12 &&
          !/subtitle|caption|progress|timer|battery|clock|status/i.test(n.resourceId) &&
          n.text.trim().length > 0 &&
          n.text.trim().length <= 40 &&
          !/^\d{1,2}:\d{2}$/.test(n.text.trim()) &&
          !/^\d{1,3}%$/.test(n.text.trim()),
      )
      .slice(0, 4)
      .map((n) => normalized(n.text));
  }
  return hash(JSON.stringify({ package: o.package, headers })).slice(0, 24);
}
/** Page identity excludes raw image/UI hashes and passive captions/timers. */
export function semanticPage(o: Observation): string {
  const controls = o.ui
    .filter(
      (n) =>
        (n.clickable || n.editable) &&
        !/subtitle|caption|progress|timer|seekbar|danmaku|lyric/i.test(n.resourceId),
    )
    .map((n) => [
      n.resourceId,
      n.className,
      n.editable ? 'editor' : label(n).replace(/播放|暂停|play|pause/gi, 'playback-toggle'),
    ]);
  const headers = o.ui
    .filter(
      (n) =>
        !n.editable &&
        n.bounds[1] < o.height * 0.16 &&
        /title|toolbar|header|nickname/i.test(n.resourceId) &&
        !/subtitle|caption|progress|timer/i.test(n.resourceId),
    )
    .map((n) => label(n));
  return hash(
    JSON.stringify({
      package: o.package,
      controls,
      headers,
      ...(o.screen
        ? {
            geometry: o.screen.geometry,
            window: o.screen.windowFingerprint,
            activity: o.screen.activity,
          }
        : {}),
    }),
  ).slice(0, 24);
}
/** Durable command stages are independent of later screenshots and of goal completion. */
export class ExecutionProgress {
  constructor(private readonly store: Store) {}
  attempts(): ExecutionAttempt[] {
    return this.store.get<ExecutionAttempt[]>('executionAttempts') ?? [];
  }
  verifiedForGoal(goalId: string) {
    return this.attempts().some(
      (attempt) =>
        attempt.goalId === goalId &&
        (attempt.stage === 'VERIFIED' || attempt.businessEvidence?.verified === true),
    );
  }
  private put(attempt: ExecutionAttempt) {
    attempt.updatedAt = new Date().toISOString();
    this.store.set(
      'executionAttempts',
      [attempt, ...this.attempts().filter((a) => a.id !== attempt.id)].slice(0, 200),
    );
    return attempt;
  }
  private get(id: string) {
    const a = this.attempts().find((a) => a.id === id);
    if (!a) throw new Error('Execution attempt not found');
    return a;
  }
  describe(action: Action, o: Observation, strategy = 'legacy'): MethodIdentity {
    const node = nodeFor(action, o);
    const family = action.kind;
    let target =
      action.kind === 'tap' && action.target
        ? normalized(action.target.text ?? action.target.description)
        : node
          ? label(node)
          : action.kind === 'key'
            ? action.key
            : action.kind === 'launch'
              ? action.package
              : action.kind === 'relaunch' || action.kind === 'close_app'
                ? action.package || o.package
                : action.kind === 'open_url'
                  ? hash(action.url).slice(0, 16)
                  : action.kind;
    target = target.replace(/播放|暂停|play|pause/gi, 'playback-toggle');
    const point = node
      ? ([(node.bounds[0] + node.bounds[2]) / 2, (node.bounds[1] + node.bounds[3]) / 2] as [
          number,
          number,
        ])
      : 'x' in action && typeof action.x === 'number' && typeof action.y === 'number'
        ? ([action.x, action.y] as [number, number])
        : undefined;
    const page = semanticPage(o);
    const candidate = {
      package: o.package,
      page,
      scope: semanticScope(o),
      family,
      target,
      point,
      strategy,
    };
    const prior = this.attempts().find((a) => this.sameMethod(a.method, candidate));
    return { ...candidate, key: prior?.method.key ?? hash(JSON.stringify(candidate)).slice(0, 32) };
  }
  private sameTarget(a: Omit<MethodIdentity, 'key'>, b: Omit<MethodIdentity, 'key'>) {
    if (a.family !== b.family) return false;
    if (a.target === b.target) {
      if (
        ['tap', 'long_press'].includes(a.family) &&
        a.target !== a.family &&
        a.point &&
        b.point &&
        Math.hypot(a.point[0] - b.point[0], a.point[1] - b.point[1]) > 320
      )
        return false;
      return true;
    }
    return (
      a.target === a.family &&
      b.target === b.family &&
      !!a.point &&
      !!b.point &&
      Math.hypot(a.point[0] - b.point[0], a.point[1] - b.point[1]) <= 72
    );
  }
  private sameMethod(a: Omit<MethodIdentity, 'key'>, b: Omit<MethodIdentity, 'key'>) {
    return (
      a.package === b.package &&
      a.page === b.page &&
      a.strategy === b.strategy &&
      this.sameTarget(a, b)
    );
  }
  blockedMethods(): BlockedMethod[] {
    return this.store.get<BlockedMethod[]>('executionBlockedMethods') ?? [];
  }
  private payload(action: Action, o: Observation) {
    return action.kind === 'text' || action.kind === 'compose_text'
      ? hash(action.text)
      : action.kind === 'send_chat'
        ? hash((action.conversationId ?? '') + '|' + (action.expectedText ?? ''))
        : action.kind === 'asset_share'
          ? hash(action.id + '|' + action.target)
          : action.kind === 'voice_message'
            ? hash(action.id + '|' + (action.offsetMs ?? 0))
            : action.kind === 'asset_sing'
              ? hash(
                  action.title +
                    '|' +
                    (action.songQuery ?? action.sourceAssetId ?? action.lyrics ?? ''),
                )
              : action.kind === 'asset_synthesize'
                ? hash(action.title + '|' + action.text)
          : hash(
              o.ui
                .filter((n) => n.editable && !n.password)
                .map((n) => n.text)
                .join('\n'),
            );
  }
  private alternatives(action: Action): string[] {
    return action.kind === 'text' || action.kind === 'compose_text'
      ? [
          '先回读当前输入框是否已有目标文字；未知时不重复插入',
          '重新观察并聚焦当前编辑框，使用语义输入而非旧节点/固定坐标',
          '返回正确会话后重新定位，或暂放此目标',
        ]
      : action.kind === 'send_chat'
        ? [
            '先确认聊天记录是否已有同一条消息；未核实时不重发',
            '用当前会话ID、收件人、草稿的独立新证据核验',
            '不能核验就切换到不发送的其它活动或暂放目标',
          ]
        : [
            '使用实际控件标签/菜单，改用不同入口而非邻近旧坐标',
            '先观察可验证的目标状态；像素/字幕变化不是目标成功',
            '返回、切换路径或暂放当前目标，选择其它活动',
          ];
  }
  private refused(
    method: MethodIdentity,
    reason: string,
    kind: 'capability-gap' | 'uncertain-repeat' | 'already-present',
    alternatives: string[],
    intent = '',
  ): ExecutionAssessment {
    const last = this.store.get<{ key: string; attempt: string; kind?: string }>(
      'executionLastRefusal',
    );
    const revision = this.attempts()[0]?.id ?? '';
    const refusalKey = method.key + '|' + kind + '|' + intent;
    const halt =
      last?.attempt === revision &&
      (last.key === refusalKey || (kind === 'capability-gap' && last.kind === 'capability-gap'));
    this.store.set('executionLastRefusal', { key: refusalKey, attempt: revision, kind });
    this.store.event(
      kind === 'capability-gap' ? 'execution-capability-gap' : 'execution-repeat-prevented',
      {
        kind,
        methodKey: method.key,
        reason,
        halt,
        alternatives,
        stage: 'NOT_DISPATCHED',
        commandAcknowledged: false,
        noReplay: true,
      },
      null,
      method.package,
    );
    return { allowed: false, kind, reason, halt, methodKey: method.key, alternatives };
  }
  assess(
    action: Action,
    o: Observation,
    strategy = 'legacy',
    resolution?: TargetResolution,
  ): ExecutionAssessment {
    if (this.store.config().freeRoam) return { allowed: true };
    const effect = semanticEffect(action, resolution),
      method = this.describe(action, o, strategy),
      payload = this.payload(action, o);
    const actionPoint =
      action.kind === 'tap' || action.kind === 'long_press'
        ? typeof action.x === 'number' && typeof action.y === 'number'
          ? ([action.x, action.y] as [number, number])
          : method.point
        : undefined;
    const prior = this.attempts().find(
      (a) =>
        a.resolution?.effect &&
        a.method.package === o.package &&
        a.method.scope === method.scope &&
        (a.resolution.effect !== 'send' || a.payloadHash === payload) &&
        ['DISPATCH_OUTCOME_UNKNOWN', 'ACKNOWLEDGED_OUTCOME_UNKNOWN'].includes(a.stage) &&
        (effect === a.resolution.effect ||
          (!resolution &&
            actionPoint !== undefined &&
            actionPoint[0] >= a.resolution.bounds[0] &&
            actionPoint[0] < a.resolution.bounds[2] &&
            actionPoint[1] >= a.resolution.bounds[1] &&
            actionPoint[1] < a.resolution.bounds[3])),
    );
    if (prior)
      return this.refused(
        method,
        '同一语义目标的非幂等动作结果仍未知；先核验或由主人明确处理，不跨策略重放',
        'uncertain-repeat',
        [
          '重新观察业务结果，不重复派发',
          '通过原生页面检查来源和未知状态',
          '由主人明确接管本次操作',
        ],
      );

    if (['watch', 'listen', 'listen_media', 'asset_scan', 'read_attachment'].includes(action.kind))
      return { allowed: true };
    const payloadHash = payload,
      alternatives = this.alternatives(action);
    if (action.kind === 'text' || action.kind === 'compose_text') {
      const node = nodeFor(action, o);
      if (node?.editable && !node.password && hash(node.text) === payloadHash) {
        const prior = this.attempts().find(
          (a) =>
            ['text', 'compose_text'].includes(a.actionKind) &&
            a.textHash === payloadHash &&
            a.method.package === o.package &&
            (!a.method.scope || a.method.scope === method.scope) &&
            this.sameTarget(a.method, method),
        );
        if (prior && prior.commandAcknowledged) {
          prior.stage = 'VERIFIED';
          prior.progress = 'business-verified';
          prior.verification = '新观察回读到目标文字，不能再次插入';
          this.put(prior);
        }
        return this.refused(
          method,
          '目标文字已在当前输入框中，先核对后续步骤，不重复插入',
          'already-present',
          alternatives,
          payloadHash,
        );
      }
    }
    const pending = this.attempts().find(
      (a) =>
        a.sensitiveRepeat &&
        a.actionKind === action.kind &&
        ((action.kind === 'send_chat' &&
          a.conversationId !== undefined &&
          a.conversationId === action.conversationId) ||
          (action.kind === 'send_chat' &&
            a.conversationId === undefined &&
            a.payloadHash === payloadHash) ||
          (action.kind !== 'send_chat' && a.payloadHash === payloadHash)) &&
        a.method.package === o.package &&
        (!a.method.scope || a.method.scope === method.scope) &&
        this.sameTarget(a.method, method) &&
        ['DISPATCH_OUTCOME_UNKNOWN', 'ACKNOWLEDGED_OUTCOME_UNKNOWN'].includes(a.stage),
    );
    // Coordinate taps/long-presses are the human visual route: the brain re-reads the
    // chat log itself, and an unverified earlier tap on canvas chat cannot be proven
    // a duplicate by the machine (editor text is invisible there). Command replays
    // (text/compose_text/send_chat/asset_share) stay guarded below.
    if (pending && (action.kind === 'tap' || action.kind === 'long_press'))
      return { allowed: true };
    if (pending)
      return this.refused(
        method,
        '已确认派发或可能已派发的输入/发送结果尚未核对，禁止重复；请先检查当前输入框、收件人与记录',
        'uncertain-repeat',
        alternatives,
        payloadHash,
      );
    // Human-like shelving, not a permanent ban: shelved methods show their cumulative
    // failure count and expiry; once expired they get one fresh trial round, and each
    // repeated failure backs the next shelf off longer (30m→2h→8h→1.3d→5.3d→7d cap).
    const shelf =
      this.store.get<Record<string, { failCount: number; since?: string }>>('methodShelfState') ??
      {};
    const reopen = this.store.get<Record<string, string>>('methodReopen') ?? {};
    const blocked = this.blockedMethods().find((b) => this.sameMethod(b.method, method));
    let reopenedKey = method.key;
    if (blocked) {
      reopenedKey = blocked.key;
      const retryMs = Date.parse(blocked.retryAt ?? '');
      if (Number.isFinite(retryMs) && retryMs > Date.now()) {
        blocked.proposalCount++;
        this.store.set('executionBlockedMethods', [
          blocked,
          ...this.blockedMethods().filter((b) => b.key !== blocked.key),
        ]);
        return this.refused(blocked.method, blocked.reason, 'capability-gap', blocked.alternatives);
      }
      // Expired shelf (or a legacy hard block without expiry): reopen this method.
      const latestPriorMs = this.attempts()
        .filter((a) => this.sameMethod(a.method, method))
        .reduce((max, a) => Math.max(max, Date.parse(a.at) || 0), 0);
      const at = new Date(Math.max(Date.now(), latestPriorMs + 1)).toISOString();
      const nextReopen = { ...reopen, [blocked.key]: at, [method.key]: at };
      this.store.set('methodReopen', nextReopen);
      this.store.set(
        'executionBlockedMethods',
        this.blockedMethods().filter((b) => b.key !== blocked.key),
      );
      reopen[blocked.key] = at;
      reopen[method.key] = at;
    }
    const sinceCandidates = [reopen[method.key], reopen[reopenedKey]].filter(Boolean) as string[];
    const since = sinceCandidates.sort().at(-1);
    const previous = this.attempts().filter(
      (a) => this.sameMethod(a.method, method) && (!since || a.at >= since),
    );
    const noProgress: ExecutionAttempt[] = [];
    for (const a of previous) {
      if (a.stage === 'NOT_DISPATCHED') continue;
      if (a.progress !== 'unknown' || a.stage === 'VERIFIED') break;
      noProgress.push(a);
    }
    if (noProgress.length < 2) return { allowed: true };
    const tried = [...new Set(noProgress.slice(0, 4).map((a) => a.reason || a.actionKind))];
    const failCount = (shelf[method.key]?.failCount ?? 0) + noProgress.length;
    const minutes = Math.min(10080, 30 * Math.pow(4, Math.max(0, Math.floor(failCount / 2) - 1)));
    const retryAt = new Date(Date.now() + minutes * 60000).toISOString();
    const reason =
      '能力缺口（已尝试 ' +
      tried.join('；') +
      '，累计' +
      failCount +
      '次没有可测进展）：先搁到 ' +
      retryAt +
      '，不是永久封死；到期后可以再试一轮看看界面或权限变没变，现在先换真正不同的入口或其它活动，也可以开QQ把卡点讲给主人。';
    const block: BlockedMethod = {
      key: method.key,
      method,
      reason,
      attempts: noProgress.map((a) => a.id).slice(0, 8),
      triedStrategies: [
        ...new Set(noProgress.map((a) => a.method.strategy + ' / ' + a.actionKind)),
      ],
      alternatives,
      createdAt: new Date().toISOString(),
      proposalCount: 1,
      failCount,
      retryAt,
    };
    shelf[method.key] = { failCount };
    const shelfKeys = Object.keys(shelf);
    if (shelfKeys.length > 300)
      for (const stale of shelfKeys.slice(0, shelfKeys.length - 300)) delete shelf[stale];
    this.store.set('methodShelfState', shelf);
    this.store.set('executionBlockedMethods', [block, ...this.blockedMethods()].slice(0, 100));
    return this.refused(method, reason, 'capability-gap', alternatives);
  }
  begin(
    action: Action,
    o: Observation,
    event: number,
    goalId: string | null,
    reason: string,
    strategy = 'legacy',
    resolution?: TargetResolution,
  ) {
    const method = this.describe(action, o, strategy),
      node = nodeFor(action, o);
    const goal = this.store.goals().find((g) => g.id === goalId);
    const messaging = /^com\.tencent\.(mm|mobileqq)$/.test(o.package);
    const sensitiveRepeat =
      action.kind === 'text' ||
      action.kind === 'compose_text' ||
      action.kind === 'send_chat' ||
      action.kind === 'asset_share' ||
      action.kind === 'voice_message' ||
      (messaging &&
        ((action.kind === 'key' && ['enter', 'dpad_center'].includes(action.key)) ||
          (['tap', 'long_press'].includes(action.kind) &&
            (/发送|\bsend\b/i.test(node ? label(node) : '') ||
              (!node && method.point !== undefined && method.point[1] > o.height * 0.7)))));
    const a: ExecutionAttempt = {
      resolution: resolution?.candidate
        ? {
            id: resolution.id,
            observationId: resolution.observationId,
            windowFingerprint: resolution.windowFingerprint,
            screenshotId: resolution.screenshotId,
            description: redact(resolution.description).slice(0, 200),
            sources: resolution.candidate.sources,
            labels: resolution.candidate.labels.map((v) => redact(v).slice(0, 120)).slice(0, 12),
            bounds: resolution.candidate.boundsPx,
            effect: semanticEffect(action, resolution),
            expected: resolution.intent.expected,
          }
        : undefined,
      id: randomUUID(),
      event,
      at: new Date().toISOString(),
      updatedAt: '',
      goalId,
      goalTitle: redact(goal?.title ?? '自主活动').slice(0, 240),
      reason: redact(reason).slice(0, 500),
      actionKind: action.kind,
      method,
      stage: 'NOT_DISPATCHED',
      commandAcknowledged: false,
      dispatched: false,
      goalAchieved: false,
      progress: this.store.config().freeRoam ? undefined : 'unknown',
      textHash:
        action.kind === 'text' || action.kind === 'compose_text' ? hash(action.text) : undefined,
      targetResourceId: node?.resourceId || undefined,
      targetNodeId: node?.id,
      targetPackage: action.kind === 'launch' ? action.package : undefined,
      conversationId: action.kind === 'send_chat' ? action.conversationId : undefined,
      sensitiveRepeat,
      payloadHash: this.payload(action, o),
    };
    return this.put(a);
  }
  dispatch(id: string) {
    const a = this.get(id);
    a.stage = this.store.config().freeRoam ? 'SUBMITTED' : 'DISPATCH_OUTCOME_UNKNOWN';
    a.dispatched = null;
    return this.put(a);
  }
  acknowledge(id: string, result: unknown) {
    const a = this.get(id),
      r = result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
    const verifiedExistingDraft =
      ['text', 'compose_text'].includes(a.actionKind) && isVerifiedExistingDraft(r);
    if (verifiedExistingDraft) {
      a.stage = 'VERIFIED';
      a.dispatched = false;
      a.commandAcknowledged = false;
      a.progress = 'business-verified';
      a.verification = '当前草稿已存在且与请求一致；本轮未写入或发送';
    } else if (
      (r.dispatched === false || r.status === 'needs_focus' || r.status === 'not_focused') &&
      r.acknowledged === true
    ) {
      // Contradictory receipt: fail closed to unknown rather than falsely claiming not-dispatched.
      a.stage = 'DISPATCH_OUTCOME_UNKNOWN';
      a.dispatched = null;
      a.commandAcknowledged = false;
    } else if (r.dispatched === false || r.status === 'needs_focus' || r.status === 'not_focused') {
      a.stage = 'NOT_DISPATCHED';
      a.dispatched = false;
      a.commandAcknowledged = false;
      if (typeof r.status === 'string') a.verification = '未派发：' + r.status.slice(0, 120);
    } else if (r.acknowledged === false) {
      a.stage = 'DISPATCH_OUTCOME_UNKNOWN';
      a.dispatched = null;
      a.commandAcknowledged = false;
    } else {
      a.stage = 'ACKNOWLEDGED_OUTCOME_UNKNOWN';
      a.dispatched = true;
      a.commandAcknowledged = true;
    }
    if (typeof r.transport === 'string') a.transport = r.transport;
    if (this.store.config().freeRoam && !verifiedExistingDraft) {
      a.stage = commandReceipt(a).stage;
      a.progress = undefined;
      if (a.dispatched !== false) a.verification = undefined;
    }
    if (a.actionKind === 'asset_share' && r.sent === false) a.sensitiveRepeat = false;
    this.put(a);
    this.store.event(
      a.commandAcknowledged
        ? 'command-acknowledged'
        : a.dispatched === false
          ? 'command-not-dispatched'
          : 'command-dispatch-uncertain',
      {
        event: a.event,
        attemptId: a.id,
        stage: a.stage,
        transport: a.transport ?? null,
        localizationSources: a.resolution?.sources ?? null,
        commandAcknowledged: a.commandAcknowledged,
        dispatched: a.dispatched,
        outcomeVerified: a.stage === 'VERIFIED',
        goalAchieved: false,
      },
      a.goalId,
      a.method.package,
    );
    return a;
  }
  observe(
    id: string,
    before: Observation | undefined,
    after: Observation,
    result: unknown,
    businessEvidence?: UiVerification,
  ) {
    const a = this.get(id),
      r = result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
    if (this.store.config().freeRoam) {
      if (
        a.commandAcknowledged &&
        businessEvidence?.verified &&
        businessEvidence.observationId === after.screen?.observationId
      )
        a.businessEvidence = businessEvidence;
      this.store.event(
        'execution-observed',
        {
          event: a.event,
          attemptId: a.id,
          stage: a.stage,
          commandAcknowledged: a.commandAcknowledged,
          beforeObservationId: before?.screen?.observationId,
          afterObservationId: after.screen?.observationId,
          businessEvidence: a.businessEvidence,
        },
        a.goalId,
        after.package,
      );
      return this.put(a);
    }
    if (!a.commandAcknowledged) return a;
    if (
      !after.connected ||
      (before && after.serial !== before.serial) ||
      after.screen?.current === false
    ) {
      this.store.event(
        'execution-observed',
        {
          event: a.event,
          attemptId: a.id,
          stage: a.stage,
          progress: a.progress,
          verification: '动作后观察已断连、切换设备或过期，保持结果未知',
          goalAchieved: false,
        },
        a.goalId,
        after.package,
      );
      return this.put(a);
    }
    if (
      businessEvidence?.verified === true &&
      businessEvidence.observationId === after.screen?.observationId
    ) {
      a.stage = 'VERIFIED';
      a.progress =
        businessEvidence.scope === 'navigation-only' ? 'navigation-changed' : 'business-verified';
      a.verification = businessEvidence.detail;
      a.businessEvidence = businessEvidence;
      this.store.event(
        'execution-observed',
        {
          event: a.event,
          attemptId: a.id,
          stage: a.stage,
          progress: a.progress,
          businessEvidence,
          goalAchieved: false,
        },
        a.goalId,
        after.package,
      );
      return this.put(a);
    }
    const visible = after.ui
      .filter(
        (n) => !n.editable && !/subtitle|caption|danmaku|lyric|progress|timer/i.test(n.resourceId),
      )
      .map((n) => n.text || n.description);
    const previous = new Set(
      before?.ui.filter((n) => !n.editable).map((n) => n.text || n.description) ?? [],
    );
    const semanticSuccess = visible.find(
      (t) =>
        !previous.has(t) &&
        ((/保存/.test(a.method.target) && /已保存|保存成功/.test(t)) ||
          (/收藏/.test(a.method.target) && /已收藏|收藏成功/.test(t)) ||
          (/添加|加入/.test(a.method.target) && /已添加|添加成功|已加入|加入成功/.test(t))),
    );
    const echo =
      Boolean(a.textHash && (a.targetResourceId || a.targetNodeId)) &&
      after.ui.some(
        (n) =>
          n.editable &&
          !n.password &&
          ((Boolean(a.targetResourceId) && n.resourceId === a.targetResourceId) ||
            (Boolean(a.targetNodeId) && n.id === a.targetNodeId)) &&
          hash(n.text) === a.textHash,
      );
    const inputExecution =
      r.execution && typeof r.execution === 'object'
        ? (r.execution as Record<string, unknown>)
        : {};
    const sendUiVisible =
      a.actionKind === 'send_chat' &&
      (r.sendUiVisible === true || r.status === 'send-visible') &&
      inputExecution.sendAcknowledged === true &&
      inputExecution.verified === true;
    const controllerVerified =
      r.verified === true &&
      (a.actionKind === 'text' ||
        (a.actionKind === 'compose_text' &&
          inputExecution.inputAcknowledged === true &&
          inputExecution.verified === true) ||
        (r.sent === true && r.deliveryVerified === true));
    const ownCreation =
      a.actionKind === 'asset_create' && typeof r.id === 'string' && typeof r.sha256 === 'string';
    const voiceMetadata =
      r.metadata && typeof r.metadata === 'object' ? (r.metadata as Record<string, unknown>) : null;
    const voiceCreation =
      a.actionKind === 'voice_convert' &&
      r.status === 'converted' &&
      r.sent === false &&
      r.deliveryVerified === false &&
      typeof r.assetId === 'string' &&
      voiceMetadata?.engine === 'seed-vc' &&
      (voiceMetadata.localOnly === true ||
        (voiceMetadata.provider === 'huggingface' && voiceMetadata.remoteInput === true)) &&
      (this.store.get<any[]>('personalAssets') ?? []).some(
        (asset) => asset?.id === r.assetId && asset.kind === 'audio' && asset.shareable === false,
      );
    const characterVoiceCreation =
      (a.actionKind === 'asset_synthesize' || a.actionKind === 'asset_sing') &&
      r.ok === true &&
      typeof r.assetId === 'string' &&
      (r.status === 'generated' || r.status === 'cached');
    const launched = a.actionKind === 'launch' && after.package === a.targetPackage;
    if (
      !a.resolution &&
      (sendUiVisible ||
        controllerVerified ||
        semanticSuccess ||
        echo ||
        ownCreation ||
        voiceCreation ||
        characterVoiceCreation ||
        launched)
    ) {
      a.stage = 'VERIFIED';
      a.progress = 'business-verified';
      a.verification = sendUiVisible
        ? '当前会话出现新的发出气泡且编辑框已清空；仅证明界面可见，不证明网络送达或已读'
        : semanticSuccess
          ? redact(semanticSuccess).slice(0, 240)
          : echo
            ? '目标输入框内容已回读匹配'
            : voiceCreation
              ? '私有Seed-VC转换文件已持久保存；未发送'
              : characterVoiceCreation
                ? r.status === 'cached'
                  ? '命中已缓存的角色音频；未发送'
                  : '角色音频已生成并缓存；未发送'
                : ownCreation
                  ? '个人作品已持久保存'
                : launched
                  ? '目标应用前台已核验'
                  : '控制器提供明确业务结果证据';
    } else if (
      before &&
      (semanticPage(before) !== semanticPage(after) ||
        (['swipe', 'gesture'].includes(a.actionKind) &&
          this.readingContent(before) !== '' &&
          this.readingContent(after) !== '' &&
          this.readingContent(before) !== this.readingContent(after)) ||
        (['tap', 'long_press', 'key'].includes(a.actionKind) &&
          /^com\.tencent\.(mm|mobileqq)$/.test(after.package) &&
          after.ui.length <= 1 &&
          before.visualFingerprint !== undefined &&
          after.visualFingerprint !== undefined &&
          before.visualFingerprint !== after.visualFingerprint))
    )
      a.progress = 'navigation-changed';
    const noEffect =
      a.actionKind === 'tap' &&
      before !== undefined &&
      after.fingerprint === before.fingerprint &&
      after.visualFingerprint !== undefined &&
      after.visualFingerprint === before.visualFingerprint;
    if (noEffect && !a.verification)
      a.verification =
        '控件与像素在动作前后完全相同；这一次点击没有可观察效果，换入口或换目标，别在原地重复';
    this.put(a);
    this.store.event(
      'execution-observed',
      {
        event: a.event,
        attemptId: a.id,
        stage: a.stage,
        progress: a.progress,
        noEffect,
        verification: a.verification,
        goalAchieved: false,
      },
      a.goalId,
      after.package,
    );
    return a;
  }
  fail(id: string, error: unknown) {
    const a = this.get(id);
    if (a.stage === 'VERIFIED') return a;
    const code =
      error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
        ? error.code
        : '';
    a.errorCode = code.slice(0, 80);
    if (
      !a.commandAcknowledged &&
      ([
        'INPUT_NOT_FOCUSED',
        'INPUT_FOCUS_REQUIRED',
        'INPUT_VISUAL_PROOF_REQUIRED',
        'IME_FOCUS_UNAVAILABLE',
        'DEVICE_NOT_CONNECTED',
        'DEVICE_IDENTITY_CHANGED',
        'DEVICE_RECOVERY_UNSUPPORTED',
      ].includes(code) ||
        (error && typeof error === 'object' && 'dispatched' in error && error.dispatched === false))
    ) {
      a.stage = 'NOT_DISPATCHED';
      a.dispatched = false;
    }
    return this.put(a);
  }
  private readingContent(o: Observation) {
    const video = o.ui.some((n) => /player|video|seekbar/i.test(n.resourceId));
    const body = o.ui
      .filter(
        (n) =>
          !n.editable &&
          !n.clickable &&
          n.bounds[1] > o.height * 0.15 &&
          !/subtitle|caption|danmaku|lyric|progress|timer/i.test(n.resourceId) &&
          (!video || /article|body|paragraph|comment|message|reader/i.test(n.resourceId)),
      )
      .map((n) => normalized(n.text || n.description))
      .filter(Boolean)
      .join('\n');
    return body.length >= 12 ? hash(body) : '';
  }
  /** Evidence summaries for the same brain, never eligibility or retry policy. */
  reflection(o: Observation, goalId: string | null) {
    if (this.store.config().freeRoam)
      return {
        goalId,
        methods: [],
        lastAttempt: this.freeContext().attempts.find((a) => a.goalId === goalId) ?? null,
        interpretation: '结合真实动作回执、动作前后的页面与当前画面，自主判断实际效果和下一步',
      };
    const page = semanticPage(o),
      all = this.attempts();
    const relevant = all.filter(
      (a) => a.method.package === o.package && a.method.page === page && a.goalId === goalId,
    );
    const methods = [...new Set(relevant.map((a) => a.method.key))].slice(0, 3).map((key) => {
      const history = relevant.filter((a) => a.method.key === key),
        last = history[0];
      const sinceProgress: ExecutionAttempt[] = [];
      for (const a of history) {
        if (a.stage === 'VERIFIED' || a.progress !== 'unknown') break;
        sinceProgress.push(a);
      }
      return {
        methodKey: key,
        target: last.method.target,
        strategy: last.method.strategy,
        lastAttemptId: last.id,
        lastEvent: last.event,
        lastStage: last.stage,
        lastProgress: last.progress,
        verification: last.verification,
        errorCode: last.errorCode,
        attemptsSinceProgress: sinceProgress.length,
        notDispatchedCount: sinceProgress.filter((a) => a.stage === 'NOT_DISPATCHED').length,
        noObservableEffectCount: sinceProgress.filter((a) =>
          a.verification?.includes('没有可观察效果'),
        ).length,
        unknownOutcomeCount: sinceProgress.filter(
          (a) =>
            a.stage === 'DISPATCH_OUTCOME_UNKNOWN' || a.stage === 'ACKNOWLEDGED_OUTCOME_UNKNOWN',
        ).length,
      };
    });
    const last = all.find((a) => a.goalId === goalId);
    return {
      goalId,
      methods,
      lastAttempt: last
        ? {
            id: last.id,
            event: last.event,
            package: last.method.package,
            target: last.method.target,
            stage: last.stage,
            progress: last.progress,
            verification: last.verification,
            errorCode: last.errorCode,
          }
        : null,
      interpretation:
        '同一目标和当前页面的方法回顾；未知不是失败，未派发不是做过，导航进展不是目标完成。没有新证据的重复值得重新考虑，有新观察或条件变化仍可再试。这里只提供事实，不创建禁用、冷却或许可。',
    };
  }
  context() {
    return {
      attempts: this.attempts().slice(0, 12),
      blockedMethods: this.blockedMethods().slice(0, 8),
      interpretation:
        'blockedMethods是搁置清单：含failCount累计失败次数与retryAt到期时间，到期后允许再试一轮；NOT_DISPATCHED仅表示有未派发证据；DISPATCH_OUTCOME_UNKNOWN可能已执行；ACKNOWLEDGED_OUTCOME_UNKNOWN已确认命令返回但业务结果未知，不是没执行；VERIFIED仅验证所列操作结果，不等于整个目标达成。',
    };
  }
  freeContext() {
    return {
      attempts: this.attempts()
        .slice(0, 5)
        .map((a) => ({
          id: a.id,
          event: a.event,
          at: a.at,
          ...(a.updatedAt && a.updatedAt !== a.at ? { updatedAt: a.updatedAt } : {}),
          goalId: a.goalId,
          goalTitle: a.goalTitle,
          reason: a.reason.slice(0, 120),
          actionKind: a.actionKind,
          method: a.method,
          ...commandReceipt(a),
          dispatched: a.dispatched,
          commandAcknowledged: a.commandAcknowledged,
          ...(a.transport ? { transport: a.transport } : {}),
          ...(a.errorCode ? { errorCode: a.errorCode } : {}),
          ...(a.businessEvidence ? { businessEvidence: a.businessEvidence } : {}),
        })),
      blockedMethods: [],
      interpretation:
        '自由生活模式：只记录动作提交、回执和观察；实际效果与下一步由你结合画面自行判断',
    };
  }
}
