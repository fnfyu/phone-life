import type { Action, Observation, TransientNotice } from './types.js';
import type { UiVerification } from './screen-verification.js';

export interface ScreenDeltaSummary {
  actionKind: Action['kind'];
  recordedAt: string;
  dispatchElapsedMs?: number;
  postObserveElapsedMs?: number;
  packageChanged: boolean;
  fromPackage: string;
  toPackage: string;
  activityChanged: boolean;
  fromActivity?: string;
  toActivity?: string;
  uiChanged: boolean | null;
  visualChanged: boolean | null;
  addedTexts: string[];
  removedTexts: string[];
  focusChanged: boolean;
  transientNotices?: TransientNotice[];
  expectedMatched?: boolean;
  expectedDetail?: string;
  expectedScope?: UiVerification['scope'];
  expectedSource?: UiVerification['source'];
  summary: string;
}

export interface TimingContextFact {
  observationAgeMs: number | null;
  secondsSinceLastAction: number | null;
  lastThinkMs: number | null;
  lastActionDispatchMs: number | null;
  lastActionPostObserveMs: number | null;
  screenStableMs: number | null;
  screenChangesSinceLastDecision: number;
  recentTimelineFrames?: number;
  liveMotionDetected?: boolean;
}

const cleanText = (value: string | undefined) =>
  (value ?? '').replace(/\s+/g, ' ').trim();

function visibleTexts(o: Observation): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (raw: string | undefined) => {
    const text = cleanText(raw);
    if (!text || text.length > 60) return;
    const key = text.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(text);
  };
  for (const node of o.ui) {
    if (node.password || node.visible === false) continue;
    push(node.text);
    if (!node.text) push(node.description);
    if (out.length >= 80) break;
  }
  if (o.ocr?.status === 'ok' && out.length < 80) {
    for (const item of o.ocr.textTargets) {
      push(item.text);
      if (out.length >= 80) break;
    }
  }
  return out;
}

function focusedSignature(o: Observation): string {
  const focused = o.ui.find((n) => n.focused && !n.password);
  if (!focused) return '';
  return `${focused.package}:${focused.resourceId || focused.className}:${focused.editable ? '1' : '0'}`;
}

export function computeScreenDelta(params: {
  action: Action;
  before: Observation;
  after: Observation;
  uiChanged: boolean | null;
  visualChanged: boolean | null;
  dispatchElapsedMs?: number;
  postObserveElapsedMs?: number;
  dispatchStartedWallMs?: number;
  foregroundNotifications?: TransientNotice[];
  verification?: UiVerification;
}): ScreenDeltaSummary {
  const {
    action,
    before,
    after,
    uiChanged,
    visualChanged,
    dispatchElapsedMs,
    postObserveElapsedMs,
    dispatchStartedWallMs,
    foregroundNotifications,
    verification,
  } = params;
  const packageChanged = before.package !== after.package;
  const fromActivity = before.screen?.activity || undefined;
  const toActivity = after.screen?.activity || undefined;
  const activityChanged = Boolean(fromActivity && toActivity && fromActivity !== toActivity);

  const beforeTexts = visibleTexts(before);
  const afterTexts = visibleTexts(after);
  const beforeSet = new Set(beforeTexts.map((t) => t.toLowerCase()));
  const afterSet = new Set(afterTexts.map((t) => t.toLowerCase()));

  const addedTexts = afterTexts.filter((t) => !beforeSet.has(t.toLowerCase())).slice(0, 8);
  const removedTexts = beforeTexts.filter((t) => !afterSet.has(t.toLowerCase())).slice(0, 6);
  const focusChanged = focusedSignature(before) !== focusedSignature(after);

  // 汇总动作期间一闪而过的 Toast/Snackbar/横幅/前台自撤通知，过滤掉动作前就已存在的旧提示或原有草稿文本
  const beforeNoticeKeys = new Set(
    (before.transientNotices ?? []).map((n) => `${n.package}|${cleanText(n.text).toLowerCase()}`),
  );
  const beforeCompactTexts = new Set(
    beforeTexts.map((t) => t.replace(/\s+/g, '').toLowerCase()).filter((t) => t.length >= 2),
  );
  const freshNotices: TransientNotice[] = [];
  const seenFreshNotice = new Set<string>();
  const combinedCandidates: TransientNotice[] = [
    ...(after.transientNotices ?? []),
    ...(foregroundNotifications ?? []),
  ];
  for (const notice of combinedCandidates) {
    const cleaned = cleanText(notice.text).slice(0, 160);
    if (cleaned.length < 2) continue;
    const key = `${notice.package}|${cleaned.toLowerCase()}`;
    if (seenFreshNotice.has(key)) continue;
    const noticeMs = Date.parse(notice.at);
    const happenedDuringAction =
      typeof dispatchStartedWallMs === 'number' &&
      Number.isFinite(noticeMs) &&
      noticeMs >= dispatchStartedWallMs - 600;
    if (beforeNoticeKeys.has(key) && !happenedDuringAction) continue;
    if (notice.source === 'timeline-flash-ocr') {
      const compact = cleaned.replace(/\s+/g, '').toLowerCase();
      if (
        beforeCompactTexts.has(compact) ||
        [...beforeCompactTexts].some((b) => b.length >= 3 && (b.includes(compact) || compact.includes(b)))
      ) {
        continue;
      }
    }
    seenFreshNotice.add(key);
    freshNotices.push({ ...notice, text: cleaned });
    if (freshNotices.length >= 4) break;
  }

  const expectedRequested =
    action.kind === 'tap' && Boolean(action.target?.expected)
      ? true
      : action.kind === 'launch';
  const expectedMatched =
    verification !== undefined
      ? true
      : action.kind === 'launch'
        ? after.package === action.package
        : expectedRequested
          ? false
          : undefined;
  const expectedDetail =
    verification?.detail ??
    (action.kind === 'launch'
      ? after.package === action.package
        ? `前台已切至 ${action.package}`
        : `前台仍为 ${after.package}`
      : undefined);

  const parts: string[] = [];
  if (freshNotices.length)
    parts.push(`闪现提示：${freshNotices.slice(0, 2).map((n) => n.text).join(' / ')}`);
  if (packageChanged) parts.push(`应用从 ${before.package} 切到 ${after.package}`);
  else if (activityChanged) parts.push(`页面从 ${fromActivity} 切到 ${toActivity}`);
  if (addedTexts.length) parts.push(`新出现：${addedTexts.slice(0, 4).join(' / ')}`);
  if (removedTexts.length && parts.length < 3)
    parts.push(`消失：${removedTexts.slice(0, 3).join(' / ')}`);
  if (focusChanged) parts.push('焦点变化');
  if (expectedDetail) parts.push(expectedDetail);
  if (!parts.length) {
    if (uiChanged === false && visualChanged === false) parts.push('界面结构与像素均无明显变化');
    else if (visualChanged === true && uiChanged === false) parts.push('仅像素画面变化（控件树未变）');
    else if (uiChanged === true) parts.push('控件结构已更新');
    else parts.push('动作后观察已记录');
  }
  if (typeof postObserveElapsedMs === 'number' && Number.isFinite(postObserveElapsedMs)) {
    parts.push(`动作后 ${Math.round(postObserveElapsedMs)}ms 采样`);
  }

  return {
    actionKind: action.kind,
    recordedAt: after.observedAt,
    ...(dispatchElapsedMs !== undefined ? { dispatchElapsedMs: Math.round(dispatchElapsedMs) } : {}),
    ...(postObserveElapsedMs !== undefined
      ? { postObserveElapsedMs: Math.round(postObserveElapsedMs) }
      : {}),
    packageChanged,
    fromPackage: before.package,
    toPackage: after.package,
    activityChanged,
    ...(fromActivity ? { fromActivity } : {}),
    ...(toActivity ? { toActivity } : {}),
    uiChanged,
    visualChanged,
    addedTexts,
    removedTexts,
    focusChanged,
    ...(freshNotices.length ? { transientNotices: freshNotices } : {}),
    ...(expectedMatched !== undefined ? { expectedMatched } : {}),
    ...(expectedDetail ? { expectedDetail } : {}),
    ...(verification?.scope ? { expectedScope: verification.scope } : {}),
    ...(verification?.source ? { expectedSource: verification.source } : {}),
    summary: parts.join('；'),
  };
}

export function buildTimingContext(params: {
  nowMs: number;
  observation: Observation;
  lastActionSettledAtMs: number | null;
  lastThinkMs: number | null;
  lastActionDispatchMs: number | null;
  lastActionPostObserveMs: number | null;
  screenStableSinceMs: number | null;
  screenChangesSinceLastDecision: number;
}): TimingContextFact {
  const capturedMs = Date.parse(
    params.observation.capturedAt ?? params.observation.observedAt ?? '',
  );
  const observationAgeMs = Number.isFinite(capturedMs)
    ? Math.max(0, Math.round(params.nowMs - capturedMs))
    : null;
  const secondsSinceLastAction =
    params.lastActionSettledAtMs !== null
      ? Math.max(0, Math.round((params.nowMs - params.lastActionSettledAtMs) / 100) / 10)
      : null;
  const screenStableMs =
    params.screenStableSinceMs !== null
      ? Math.max(0, Math.round(params.nowMs - params.screenStableSinceMs))
      : null;
  const changes = Math.max(0, params.screenChangesSinceLastDecision);
  const timeline = params.observation.timing?.timeline;
  const recentTimelineFrames =
    timeline && Number.isFinite(timeline.timelineFrames) && timeline.timelineFrames >= 0
      ? Math.round(timeline.timelineFrames)
      : undefined;
  const timelineActive =
    timeline !== undefined &&
    Number.isFinite(timeline.stableMs) &&
    timeline.stableMs < 3000 &&
    ((recentTimelineFrames ?? 0) >= 4 || changes >= 4);
  const liveMotionDetected =
    timelineActive || (changes >= 4 && (screenStableMs === null || screenStableMs < 3000));
  return {
    observationAgeMs,
    secondsSinceLastAction,
    lastThinkMs: params.lastThinkMs !== null ? Math.round(params.lastThinkMs) : null,
    lastActionDispatchMs:
      params.lastActionDispatchMs !== null ? Math.round(params.lastActionDispatchMs) : null,
    lastActionPostObserveMs:
      params.lastActionPostObserveMs !== null ? Math.round(params.lastActionPostObserveMs) : null,
    screenStableMs,
    screenChangesSinceLastDecision: changes,
    ...(recentTimelineFrames !== undefined ? { recentTimelineFrames } : {}),
    ...(liveMotionDetected ? { liveMotionDetected: true } : {}),
  };
}
