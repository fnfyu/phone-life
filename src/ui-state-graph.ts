import { createHash } from 'node:crypto';
import { type Store, redact } from './store.js';
import type { Action, Observation } from './types.js';

export interface UiStateNode {
  stateId: string;
  package: string;
  label: string;
  signature: string;
  visitCount: number;
  lastSeenAt: string;
}

export interface UiStateEdge {
  edgeId: string;
  package: string;
  fromStateId: string;
  toStateId: string;
  fromLabel: string;
  toLabel: string;
  actionKind: string;
  actionSummary: string;
  attempts: number;
  changedCount: number;
  avgLatencyMs: number;
  lastAt: string;
}

export interface UiStateGraphContext {
  currentState: { stateId: string; label: string; visitCount: number };
  knownOutgoing: Array<{
    action: string;
    leadsTo: string;
    changedRate: number;
    attempts: number;
  }>;
  stuckLoops: Array<{
    action: string;
    attempts: number;
    changedRate: number;
  }>;
}

export interface UiStateGraphSummary {
  totalStates: number;
  totalEdges: number;
  packages: Array<{
    package: string;
    states: number;
    edges: number;
    deadEnds: number;
  }>;
  bottlenecks: Array<{
    package: string;
    stateLabel: string;
    action: string;
    attempts: number;
    changedRate: number;
  }>;
  recentTransitions: Array<{
    package: string;
    from: string;
    action: string;
    to: string;
    changedRate: number;
    attempts: number;
  }>;
}

const MAX_STATES = 260;
const MAX_EDGES = 600;

function cleanText(value: unknown, max = 36): string {
  return redact(String(value ?? ''))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

const VOLATILE_LANDMARK_RE =
  /^(?:\d+(?:[:.]\d+)?%?|\d+(?:\.\d+)?[万千亿kKmM+＋]?|\d+(?:\.\d+)?%[,，\s]*(?:进度条|progress)|(?:进度条|progress)[,，\s]*\d+(?:\.\d+)?%|BV[0-9A-Za-z]{8,}|av\d+)$/i;
const DYNAMIC_MEDIA_STATS_RE =
  /^(?:播放(?:量|数)?[\s:：]*\d|\d[\d.,]*(?:\s*[万千亿kKmM])?\s*(?:次)?播放|认证(?:个人|机构)\s)|position:\s*\d+:\d+|\b20\d{2}-\d{2}-\d{2}\b|\d+(?:\.\d+)?\s*[万千亿kKmM]?\s*(?:粉丝|获赞|次播放|次观看|弹幕)/i;

function normalizeLandmarkText(text: string): string {
  if (!text || text.length < 2) return '';
  if (VOLATILE_LANDMARK_RE.test(text) || DYNAMIC_MEDIA_STATS_RE.test(text)) return '';
  return text
    .replace(
      /(评论|回复|综合|动态|消息|通知|点赞|点踩|投币|收藏|分享|转发|在看|合集|选集)\s*\d+(?:\.\d+)?[万千亿kKmM+＋]*/g,
      '$1',
    )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 28);
}

/**
 * Derive a stable, noise-tolerant screen state identity from an Observation.
 * Ignores volatile timestamps, playback progress numbers, and ephemeral view counts so
 * the same functional screen maps to the same state node across visits.
 */
export function deriveUiStateSignature(o: Observation): {
  stateId: string;
  label: string;
  signature: string;
} {
  const pkg = cleanText(o.package || 'unknown', 120);
  const activity = cleanText(o.screen?.activity ?? '', 80).split('/').pop() ?? '';
  const visible = (o.ui ?? [])
    .filter((n) => n.visible !== false && !n.password)
    .map((n) => ({
      text: cleanText(n.text || n.description, 120),
      clickable: Boolean(n.clickable),
      editable: Boolean(n.editable),
      res: cleanText((n.resourceId || '').split('/').pop() ?? '', 28),
    }))
    .filter((n) => n.text || n.res);

  // Exclude volatile numeric/progress/stats strings and strip dynamic counters from tab labels
  const landmarks = visible
    .map((n) => ({ ...n, text: normalizeLandmarkText(n.text) }))
    .filter((n) => n.text.length >= 2)
    .slice(0, 8);

  const tabsOrButtons = [...new Set(landmarks.filter((n) => n.clickable).map((n) => n.text))].slice(
    0,
    5,
  );
  const topRes = [...new Set(visible.map((n) => n.res).filter(Boolean))].sort().slice(0, 6);
  const hasInput = visible.some((n) => n.editable);

  const signatureParts = [
    pkg,
    activity,
    hasInput ? 'input' : 'view',
    tabsOrButtons.join('|') || landmarks.slice(0, 4).map((l) => l.text).join('|'),
    topRes.join(','),
  ];
  const signature = signatureParts.join('::');
  const hash = createHash('sha256').update(signature).digest('hex').slice(0, 14);
  const label =
    landmarks[0]?.text ||
    (activity && !/^MainActivity$/i.test(activity) ? activity : '') ||
    pkg.split('.').pop() ||
    '页面';

  return {
    stateId: `uistate:${hash}`,
    label: cleanText(label, 42),
    signature: signature.slice(0, 240),
  };
}

export function summarizeActionForGraph(action: Action): string {
  switch (action.kind) {
    case 'launch':
      return `打开 ${cleanText(action.package, 40)}`;
    case 'tap':
      return action.target?.text
        ? `点「${cleanText(action.target.text, 24)}」`
        : action.target?.description
          ? `点「${cleanText(action.target.description, 24)}」`
          : action.nodeId
            ? `点控件(${cleanText(action.nodeId, 16)})`
            : '点画面位置';
    case 'tap_and_type':
      return `点并输入「${cleanText(action.text, 16)}」`;
    case 'scroll_until_text':
      return `滑找「${cleanText(action.query, 20)}」`;
    case 'swipe': {
      const dy = (action.y2 ?? 0) - (action.y1 ?? 0);
      const dx = (action.x2 ?? 0) - (action.x1 ?? 0);
      if (Math.abs(dy) >= Math.abs(dx)) return dy < 0 ? '向上滑动' : '向下滑动';
      return dx < 0 ? '向左滑动' : '向右滑动';
    }
    case 'key':
      return `按键 ${cleanText(action.key, 20)}`;
    case 'watch':
      return '观看动态画面';
    case 'drag_slider':
      return '拖动滑块';
    case 'pinch_zoom':
      return action.scale >= 1 ? '双指放大' : '双指缩小';
    case 'zoom_region':
      return '高清放大局部';
    case 'double_tap':
      return action.nodeId ? `双击控件(${cleanText(action.nodeId, 16)})` : '双击画面';
    case 'wait':
      return `等待${Math.round((action.duration ?? 3000) / 1000)}秒`;
    case 'scroll': {
      const dirMap = { down: '向下滚屏', up: '向上滚屏', left: '向左翻页', right: '向右翻页' } as const;
      return dirMap[action.direction] || '语义滚屏';
    }
    case 'clear_text':
      return '清空输入框';
    case 'replace_text':
      return `替换输入「${cleanText(action.text, 16)}」`;
    case 'hide_keyboard':
      return '收起软键盘';
    case 'relaunch':
      return `冷重启 ${cleanText(action.package || '当前应用', 36)}`;
    case 'close_app':
      return `关闭 ${cleanText(action.package || '当前应用', 36)}`;
    case 'multi_gesture':
      return `${action.strokes.length}指并发手势`;
    case 'two_finger_swipe': {
      const dirMap = { down: '双指下滑', up: '双指上滑', left: '双指左滑', right: '双指右滑' } as const;
      return dirMap[action.direction] || '双指滑动';
    }
    case 'rotate_gesture':
      return action.angle >= 0 ? `双指顺时针旋转${action.angle}°` : `双指逆时针旋转${Math.abs(action.angle)}°`;
    case 'multi_tap':
      return `连点${action.count ?? 3}次`;
    case 'fling': {
      const dirMap = { down: '快速下甩', up: '快速上甩', left: '快速左甩', right: '快速右甩' } as const;
      return dirMap[action.direction] || '快速甩动';
    }
    case 'edge_swipe': {
      const edgeMap = { left: '左缘侧滑', right: '右缘侧滑', top: '顶缘下滑', bottom: '底缘上滑' } as const;
      return edgeMap[action.edge] || '边缘手势';
    }
    case 'clipboard_set':
      return '写入剪贴板';
    case 'clipboard_get':
      return '读取剪贴板';
    case 'text_select': {
      const opMap = { select_all: '全选', copy: '复制', cut: '剪切', paste: '粘贴', undo: '撤销', redo: '重做' } as const;
      return `文本${opMap[action.op] || action.op}`;
    }
    case 'system_action': {
      const nameMap = {
        notifications: '下拉通知栏',
        quick_settings: '展开快捷面板',
        dismiss_notifications: '收起通知栏',
        split_screen: '切换分屏',
        lock_screen: '锁定屏幕',
        take_screenshot: '系统截屏',
        power_dialog: '打开电源菜单',
        app_switch: '切回上个应用',
      } as const;
      return nameMap[action.name] || action.name;
    }
    case 'set_orientation':
      return `切换方向(${action.orientation})`;
    case 'action_sequence':
      return `连招(${action.steps.length}步)`;
    case 'run_skill':
      return `技能(${cleanText(action.id, 18)})`;
    default:
      return cleanText(action.kind, 24);
  }
}

/**
 * Persistent App UI State Graph learned from real observations & action transitions.
 * Feeds navigable screen maps into live decisions and bottleneck summaries into Dream Cycles.
 */
export class AppUiStateGraph {
  constructor(
    private readonly store: Store,
    private readonly now: () => number = Date.now,
  ) {
    this.store.db.exec(`
      CREATE TABLE IF NOT EXISTS app_ui_states(
        stateId TEXT PRIMARY KEY,
        package TEXT NOT NULL,
        label TEXT NOT NULL,
        signature TEXT NOT NULL,
        visitCount INTEGER NOT NULL DEFAULT 1,
        lastSeenAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_app_ui_states_pkg ON app_ui_states(package, lastSeenAt DESC);
      CREATE TABLE IF NOT EXISTS app_ui_edges(
        edgeId TEXT PRIMARY KEY,
        package TEXT NOT NULL,
        fromStateId TEXT NOT NULL,
        toStateId TEXT NOT NULL,
        fromLabel TEXT NOT NULL,
        toLabel TEXT NOT NULL,
        actionKind TEXT NOT NULL,
        actionSummary TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 1,
        changedCount INTEGER NOT NULL DEFAULT 0,
        avgLatencyMs REAL NOT NULL DEFAULT 0,
        lastAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_app_ui_edges_from ON app_ui_edges(fromStateId, attempts DESC);
      CREATE INDEX IF NOT EXISTS idx_app_ui_edges_pkg ON app_ui_edges(package, lastAt DESC);
    `);
  }

  private upsertState(o: Observation, atIso: string): { stateId: string; label: string; signature: string } {
    const derived = deriveUiStateSignature(o);
    this.store.db
      .prepare(
        `INSERT INTO app_ui_states(stateId, package, label, signature, visitCount, lastSeenAt)
         VALUES(?, ?, ?, ?, 1, ?)
         ON CONFLICT(stateId) DO UPDATE SET
           label = CASE WHEN length(excluded.label) > 0 THEN excluded.label ELSE app_ui_states.label END,
           visitCount = app_ui_states.visitCount + 1,
           lastSeenAt = excluded.lastSeenAt`,
      )
      .run(derived.stateId, o.package, derived.label, derived.signature, atIso);
    return derived;
  }

  recordTransition(
    before: Observation | null,
    action: Action,
    after: Observation | null,
    latencyMs = 0,
  ): void {
    if (!before || !after || before.sensitive || after.sensitive) return;
    if (!before.package || !after.package) return;
    const atIso = new Date(this.now()).toISOString();
    const from = this.upsertState(before, atIso);
    const to = this.upsertState(after, atIso);
    const changed =
      from.stateId !== to.stateId ||
      before.package !== after.package ||
      (before.visualFingerprint && after.visualFingerprint && before.visualFingerprint !== after.visualFingerprint) ||
      before.uiFingerprint !== after.uiFingerprint;

    const actionSummary = summarizeActionForGraph(action);
    const edgeKey = `${from.stateId}|${action.kind}|${actionSummary}|${to.stateId}`;
    const edgeId = 'uiedge:' + createHash('sha256').update(edgeKey).digest('hex').slice(0, 14);
    const safeLatency = Number.isFinite(latencyMs) && latencyMs >= 0 ? Math.min(120_000, latencyMs) : 0;

    const existing = this.store.db
      .prepare('SELECT attempts, changedCount, avgLatencyMs FROM app_ui_edges WHERE edgeId=?')
      .get(edgeId) as { attempts: number; changedCount: number; avgLatencyMs: number } | undefined;

    if (existing) {
      const nextAttempts = existing.attempts + 1;
      const nextChanged = existing.changedCount + (changed ? 1 : 0);
      const nextAvg = Math.round(((existing.avgLatencyMs * existing.attempts + safeLatency) / nextAttempts) * 10) / 10;
      this.store.db
        .prepare(
          'UPDATE app_ui_edges SET attempts=?, changedCount=?, avgLatencyMs=?, toLabel=?, lastAt=? WHERE edgeId=?',
        )
        .run(nextAttempts, nextChanged, nextAvg, to.label, atIso, edgeId);
    } else {
      this.store.db
        .prepare(
          `INSERT INTO app_ui_edges(
             edgeId, package, fromStateId, toStateId, fromLabel, toLabel,
             actionKind, actionSummary, attempts, changedCount, avgLatencyMs, lastAt
           ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .run(
          edgeId,
          before.package,
          from.stateId,
          to.stateId,
          from.label,
          to.label,
          action.kind,
          actionSummary,
          changed ? 1 : 0,
          Math.round(safeLatency * 10) / 10,
          atIso,
        );
    }

    // Keep table bounded
    this.store.db
      .prepare(
        `DELETE FROM app_ui_states WHERE stateId NOT IN (
           SELECT stateId FROM app_ui_states ORDER BY lastSeenAt DESC LIMIT ?
         )`,
      )
      .run(MAX_STATES);
    this.store.db
      .prepare(
        `DELETE FROM app_ui_edges WHERE edgeId NOT IN (
           SELECT edgeId FROM app_ui_edges ORDER BY lastAt DESC LIMIT ?
         )`,
      )
      .run(MAX_EDGES);
  }

  contextForObservation(o: Observation | null): UiStateGraphContext | null {
    if (!o || o.sensitive || !o.package) return null;
    const derived = deriveUiStateSignature(o);
    const stateRow = this.store.db
      .prepare('SELECT stateId, label, visitCount FROM app_ui_states WHERE stateId=?')
      .get(derived.stateId) as { stateId: string; label: string; visitCount: number } | undefined;
    if (!stateRow) return null;

    const edges = this.store.db
      .prepare(
        `SELECT toStateId, toLabel, actionKind, actionSummary, attempts, changedCount
         FROM app_ui_edges
         WHERE fromStateId=?
         ORDER BY attempts DESC, lastAt DESC
         LIMIT 12`,
      )
      .all(derived.stateId) as Array<{
      toStateId: string;
      toLabel: string;
      actionKind: string;
      actionSummary: string;
      attempts: number;
      changedCount: number;
    }>;
    if (!edges.length) return null;

    const knownOutgoing = edges
      .filter((e) => e.toStateId !== derived.stateId && e.changedCount > 0)
      .slice(0, 5)
      .map((e) => ({
        action: e.actionSummary,
        leadsTo: e.toLabel,
        changedRate: Math.round((e.changedCount / Math.max(1, e.attempts)) * 100) / 100,
        attempts: e.attempts,
      }));

    const stuckLoops = edges
      .filter(
        (e) =>
          e.actionKind !== 'watch' &&
          e.attempts >= 2 &&
          e.changedCount / Math.max(1, e.attempts) <= 0.34,
      )
      .slice(0, 3)
      .map((e) => ({
        action: e.actionSummary,
        attempts: e.attempts,
        changedRate: Math.round((e.changedCount / Math.max(1, e.attempts)) * 100) / 100,
      }));

    if (!knownOutgoing.length && !stuckLoops.length) return null;
    return {
      currentState: {
        stateId: stateRow.stateId,
        label: stateRow.label,
        visitCount: stateRow.visitCount,
      },
      knownOutgoing,
      stuckLoops,
    };
  }

  summary(limitPackages = 8): UiStateGraphSummary {
    const totalStates = Number(
      (this.store.db.prepare('SELECT COUNT(*) n FROM app_ui_states').get() as { n: number }).n,
    );
    const totalEdges = Number(
      (this.store.db.prepare('SELECT COUNT(*) n FROM app_ui_edges').get() as { n: number }).n,
    );
    const pkgRows = this.store.db
      .prepare(
        `SELECT s.package,
                COUNT(DISTINCT s.stateId) states,
                (SELECT COUNT(*) FROM app_ui_edges e WHERE e.package = s.package) edges,
                (SELECT COUNT(*) FROM app_ui_edges e
                  WHERE e.package = s.package AND e.actionKind <> 'watch'
                    AND e.attempts >= 2 AND (CAST(e.changedCount AS REAL) / e.attempts) <= 0.34) deadEnds
         FROM app_ui_states s
         GROUP BY s.package
         ORDER BY states DESC, edges DESC
         LIMIT ?`,
      )
      .all(limitPackages) as Array<{
      package: string;
      states: number;
      edges: number;
      deadEnds: number;
    }>;

    const bottlenecks = (
      this.store.db
        .prepare(
          `SELECT package, fromLabel, actionSummary, attempts, changedCount
           FROM app_ui_edges
           WHERE actionKind <> 'watch' AND attempts >= 2 AND (CAST(changedCount AS REAL) / attempts) <= 0.4
           ORDER BY attempts DESC, lastAt DESC
           LIMIT 6`,
        )
        .all() as Array<{
        package: string;
        fromLabel: string;
        actionSummary: string;
        attempts: number;
        changedCount: number;
      }>
    ).map((r) => ({
      package: r.package,
      stateLabel: r.fromLabel,
      action: r.actionSummary,
      attempts: r.attempts,
      changedRate: Math.round((r.changedCount / Math.max(1, r.attempts)) * 100) / 100,
    }));

    const recentTransitions = (
      this.store.db
        .prepare(
          `SELECT package, fromLabel, actionSummary, toLabel, attempts, changedCount
           FROM app_ui_edges
           WHERE fromStateId <> toStateId AND changedCount > 0
           ORDER BY lastAt DESC
           LIMIT 10`,
        )
        .all() as Array<{
        package: string;
        fromLabel: string;
        actionSummary: string;
        toLabel: string;
        attempts: number;
        changedCount: number;
      }>
    ).map((r) => ({
      package: r.package,
      from: r.fromLabel,
      action: r.actionSummary,
      to: r.toLabel,
      changedRate: Math.round((r.changedCount / Math.max(1, r.attempts)) * 100) / 100,
      attempts: r.attempts,
    }));

    return {
      totalStates,
      totalEdges,
      packages: pkgRows,
      bottlenecks,
      recentTransitions,
    };
  }
}
