import { createHash } from 'node:crypto';
import { socialPolicyStatus } from './social-policy.js';
import type { Store } from './store.js';
import { redact } from './store.js';
import type { Action, Conversation, Goal, Observation } from './types.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SESSION_GAP_MS = 15 * MINUTE;
const PROTECTION_WINDOW_MS = 3 * MINUTE;
const PROTECTION_TURNS = 5;
const DRIFT_COOLDOWN_MS = 4 * MINUTE;
const SPARK_COOLDOWN_MS = 3 * MINUTE;
const FAMILIAR_COOLDOWN_MS = 2 * MINUTE;
const SPARK_MIN_TURN_GAP = 3;
const DEFAULT_SPARK_MIN_AGE_MS = 30 * MINUTE;
const IMPRESSION_BATCH_SIZE = 10;
const IMPRESSION_MIN_ON_LEAVE = 3;
const IMPRESSION_BATCH_COOLDOWN_MS = 5 * MINUTE;
const MAX_BROWSE_BUFFER = 20;
const MAX_RECENT_SEEN_FEED = 40;
const RECENT_SEEN_TTL_MS = 72 * HOUR;
const MAX_RECENT_TURNS = 16;
const MAX_SPARK_HISTORY = 12;
const MAX_DETOUR_STACK = 3;
// 只在聊天真正冷下来一阵后才提一次，且提过后隔一段时间再提，避免把想念变成催促。
const OWNER_CONTACT_SILENCE_MS = 90 * MINUTE;
const OWNER_CONTACT_COOLDOWN_MS = 45 * MINUTE;
const RESTLESS_COOLDOWN_MS = 45 * MINUTE;
const RESTLESS_WINDOW_MS = 12 * MINUTE;
const RESTLESS_MAX_VISIT_MS = 4 * MINUTE;
const RESTLESS_MAX_VISIT_TURNS = 4;
const MAX_RECENT_APP_VISITS = 10;
const BROWSE_ACTIONS = new Set<string>(['swipe', 'scroll', 'fling', 'watch', 'listen_media']);
const CHAT_INPUT_ACTIONS = new Set<string>(['compose_text', 'send_chat', 'text']);
const PRIVATE_CHAT_PACKAGES = new Set<string>(['com.tencent.mm', 'com.tencent.mobileqq']);
const TRANSIENT_APP_SKIP_RE =
  /^(android|com\.android\.systemui|com\.android\.launcher|com\.android\.permissioncontroller|com\.google\.android\.permissioncontroller|com\.bbk\.launcher|com\.vivo\.launcher|com\.miui\.home|com\.oppo\.launcher|com\.huawei\.android\.launcher|com\.sec\.android\.app\.launcher|com\.dsh\.phonelife|com\.mobilerun|com\.github\.metacubex)/i;
const BUSY_SCREEN_RE =
  /正在下载|下载中|等待下载|正在安装|安装中|正在更新|更新中|正在加载|加载中|解压中|downloading|installing|updating/i;

export const ATTENTION_STOPWORDS = new Set([
  '返回',
  '首页',
  '主页',
  '推荐',
  '关注',
  '发现',
  '消息',
  '我的',
  '评论',
  '点赞',
  '收藏',
  '分享',
  '转发',
  '搜索',
  '确定',
  '取消',
  '关闭',
  '打开',
  '点击',
  '更多',
  '全部',
  '设置',
  '登录',
  '注册',
  '跳过',
  '广告',
  '展开',
  '收起',
  '刷新',
  '发送',
  '输入',
  '编辑',
  '删除',
  '保存',
  '确认',
  '同意',
  '拒绝',
  '允许',
  '继续',
  '完成',
  '下一步',
  '上一页',
  '下一页',
  '刚刚',
  '今天',
  '昨天',
  '小时',
  '分钟',
  '加载',
  '正在',
  '视频',
  '直播',
  '商城',
  '朋友',
  '同城',
  '精选',
  'home',
  'back',
  'more',
  'search',
  'share',
  'like',
  'comment',
  'follow',
  'open',
  'close',
  'cancel',
  'confirm',
  'settings',
  'loading',
  'skip',
]);

export interface AttentionTurn {
  at: string;
  package: string;
  actionKind: string | null;
  fingerprint: string;
  changed: boolean;
  textHash: string;
}

export interface DetourEntry {
  fromGoalId: string;
  fromTitle: string;
  fromPackage: string;
  parkedAt: string;
}

export interface PendingReturnEntry extends DetourEntry {
  remainingTurns: number;
}

export interface BrowseSnippet {
  at: string;
  turn: number;
  package: string;
  terms: string[];
  snippet: string;
  textHash: string;
}

export interface AppVisitEntry {
  package: string;
  enteredAt: string;
  leftAt: string;
  turns: number;
}

export interface AttentionState {
  package: string;
  packageSince: string;
  packageTurns: number;
  goalId: string | null;
  goalSince: string;
  lastObservedAt: string | null;
  turnCount: number;
  recentTurns: AttentionTurn[];
  recentAppVisits: AppVisitEntry[];
  lastDriftPromptAt: string | null;
  lastRestlessBoredomAt: string | null;
  lastSparkAt: string | null;
  lastSparkTurn: number;
  recentSparkIds: string[];
  detourStack: DetourEntry[];
  pendingReturn: PendingReturnEntry | null;
  browseBuffer: BrowseSnippet[];
  lastImpressionAt: string | null;
  recentSeenFeed: BrowseSnippet[];
  lastFamiliarPromptAt: string | null;
  lastOwnerContactPromptAt: string | null;
}

export interface FocusDriftCue {
  dwellMinutes: number;
  sameAppTurns: number;
  repetitiveBrowseStreak: number;
  staleScreens: number;
  exploreAlternatives?: string[];
  hint: string;
  basis: 'runtime-activity-cadence; cue only, not a rule or forced switch';
}

export interface RestlessBoredomCue {
  hopCount: number;
  windowMinutes: number;
  recentApps: string[];
  hint: string;
  basis: 'rapid-app-hopping-cadence; cue only, shifts gear without encouraging rest loops';
}

export interface AssociationSpark {
  memoryId: string;
  cueWords: string[];
  excerpt: string;
  fromWhen: string;
  fromPackage?: string;
  basis: 'cross-context-association; cue only, similarity is not truth or instruction';
}

export interface FamiliarSeenCue {
  seenAgoMinutes: number;
  matchedTerms: string[];
  previousSnippet: string;
  exactRepeat: boolean;
  hint: string;
  basis: 'recent-feed-overlap; rough recognition cue only, not full content proof';
}

export interface ParkedThreadCue {
  goalId: string;
  title: string;
  fromPackage: string;
  parkedMinutes: number;
  hint: string;
  basis: 'recent-autonomous-detour; cue only, optional to resume';
}

export interface OwnerContactCue {
  /** null 表示本机记录里还没有过任何一次 QQ/微信往来。 */
  silentMinutes: number | null;
  lastExchangeAt: string | null;
  hint: string;
  basis: 'chat-silence-duration; cue only, optional to reach out, not a task';
}

export interface AttentionCue {
  focusDrift?: FocusDriftCue;
  restlessBoredom?: RestlessBoredomCue;
  associationSpark?: AssociationSpark;
  familiarSeen?: FamiliarSeenCue;
  parkedThread?: ParkedThreadCue;
  ownerContact?: OwnerContactCue;
}

export function extractAttentionTerms(raw: string, excludeRaw = ''): string[] {
  const excluded = new Set(tokenize(excludeRaw));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const token of tokenize(raw)) {
    if (token.length < 2 || /^\d+$/.test(token)) continue;
    if (ATTENTION_STOPWORDS.has(token) || excluded.has(token)) continue;
    if (seen.has(token)) continue;
    seen.add(token);
    out.push(token);
    if (out.length >= 48) break;
  }
  return out;
}

function tokenize(raw: string): string[] {
  const words =
    raw
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  const out: string[] = [];
  for (const w of words) {
    if (w.length >= 2) out.push(w);
    for (const han of w.match(/\p{Script=Han}+/gu) ?? []) {
      if (han.length >= 2 && han.length <= 6) out.push(han);
      for (let i = 0; i < han.length - 1 && out.length < 180; i++) {
        out.push(han.slice(i, i + 2));
      }
    }
  }
  return out;
}

export function extractVisibleScreenText(o: Observation): string {
  if (o.sensitive || o.ui.some((n) => n.password)) return '';
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const node of o.ui) {
    if (node.editable || node.password || node.visible === false) continue;
    for (const piece of [node.text, node.description]) {
      const clean = redact(piece ?? '').trim();
      if (!clean || clean.length < 2 || seen.has(clean)) continue;
      seen.add(clean);
      parts.push(clean);
    }
  }
  if (o.ocr?.status === 'ok') {
    for (const target of o.ocr.textTargets.slice(0, 48)) {
      const clean = redact(target.text ?? '').trim();
      if (!clean || clean.length < 2 || seen.has(clean)) continue;
      seen.add(clean);
      parts.push(clean);
    }
  }
  return parts.join(' ').slice(0, 1200);
}

function shortHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

function emptyState(nowIso: string): AttentionState {
  return {
    package: '',
    packageSince: nowIso,
    packageTurns: 0,
    goalId: null,
    goalSince: nowIso,
    lastObservedAt: null,
    turnCount: 0,
    recentTurns: [],
    recentAppVisits: [],
    lastDriftPromptAt: null,
    lastRestlessBoredomAt: null,
    lastSparkAt: null,
    lastSparkTurn: -10,
    recentSparkIds: [],
    detourStack: [],
    pendingReturn: null,
    browseBuffer: [],
    lastImpressionAt: null,
    recentSeenFeed: [],
    lastFamiliarPromptAt: null,
    lastOwnerContactPromptAt: null,
  };
}

function pickRepresentativeSnippet(o: Observation): string {
  if (o.sensitive || o.ui.some((n) => n.password)) return '';
  const candidates: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string | undefined) => {
    const clean = redact(raw ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (clean.length < 4 || /^\d[\d:./%\- ]*$/.test(clean) || seen.has(clean)) return;
    seen.add(clean);
    candidates.push(clean);
  };
  for (const node of o.ui) {
    if (node.editable || node.password || node.visible === false) continue;
    push(node.text);
    push(node.description);
  }
  if (o.ocr?.status === 'ok') {
    for (const target of o.ocr.textTargets.slice(0, 32)) push(target.text);
  }
  let best = '';
  let bestScore = -1;
  for (const line of candidates) {
    const lineTerms = extractAttentionTerms(line);
    if (!lineTerms.length) continue;
    const lengthBonus = line.length >= 6 && line.length <= 42 ? 1.5 : 0.5;
    const score = lineTerms.length + lengthBonus;
    if (score > bestScore) {
      bestScore = score;
      best = line;
    }
  }
  return best.slice(0, 48);
}

function formatAgoLabel(minutes: number): string {
  if (minutes < 2) return '刚才';
  if (minutes < 60) return `${Math.round(minutes)}分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}小时前`;
  return `${Math.round(hours / 24)}天前`;
}

function compactDisplayTerms(terms: string[], limit: number): string[] {
  const ordered = [...new Set(terms)].sort((a, b) => b.length - a.length);
  const kept: string[] = [];
  for (const term of ordered) {
    if (kept.some((longer) => longer.includes(term))) continue;
    kept.push(term);
    if (kept.length >= limit) break;
  }
  return kept;
}

/**
 * Lightweight local attention cadence, cross-context spark gating, browse
 * impression consolidation, familiarity recognition, and detour bookkeeping.
 * Supplies non-binding cues to the single decision brain; never overrides
 * safety, approvals, human goals, or acts as a second controller.
 */
export class AttentionDynamics {
  private pendingFamiliar: FamiliarSeenCue | null = null;
  constructor(
    private readonly store: Store,
    private readonly now: () => number = Date.now,
  ) {}

  state(): AttentionState {
    const saved = this.store.get<AttentionState>('attentionDynamics');
    if (!saved || typeof saved !== 'object' || !Array.isArray(saved.recentTurns)) {
      return emptyState(new Date(this.now()).toISOString());
    }
    return {
      ...emptyState(new Date(this.now()).toISOString()),
      ...saved,
      packageTurns:
        typeof saved.packageTurns === 'number' && Number.isFinite(saved.packageTurns)
          ? Math.max(0, Math.round(saved.packageTurns))
          : 0,
      recentTurns: Array.isArray(saved.recentTurns) ? saved.recentTurns.slice(-MAX_RECENT_TURNS) : [],
      recentAppVisits: Array.isArray(saved.recentAppVisits)
        ? saved.recentAppVisits.slice(-MAX_RECENT_APP_VISITS)
        : [],
      recentSparkIds: Array.isArray(saved.recentSparkIds)
        ? saved.recentSparkIds.slice(-MAX_SPARK_HISTORY)
        : [],
      detourStack: Array.isArray(saved.detourStack) ? saved.detourStack.slice(-MAX_DETOUR_STACK) : [],
      browseBuffer: Array.isArray(saved.browseBuffer)
        ? saved.browseBuffer.slice(-MAX_BROWSE_BUFFER)
        : [],
      recentSeenFeed: Array.isArray(saved.recentSeenFeed)
        ? saved.recentSeenFeed.slice(-MAX_RECENT_SEEN_FEED)
        : [],
    };
  }

  private save(next: AttentionState) {
    this.store.set('attentionDynamics', next);
  }

  private appDisplayName(pkg: string): string {
    const apps = this.store.get<Array<{ package: string; label?: string }>>('installedApps') ?? [];
    const hit = apps.find((a) => a.package === pkg && a.label && a.label !== a.package);
    if (hit?.label) return hit.label.slice(0, 24);
    const tail = pkg.split('.').filter(Boolean).pop();
    return tail || pkg;
  }

  private flushBrowseImpression(s: AttentionState, pkg: string, keepTail = 0): boolean {
    const items = s.browseBuffer.filter((b) => b.package === pkg);
    if (items.length < IMPRESSION_MIN_ON_LEAVE) {
      s.browseBuffer = s.browseBuffer.filter((b) => b.package !== pkg);
      return false;
    }
    const freq = new Map<string, number>();
    for (const item of items) {
      for (const term of new Set(item.terms)) {
        freq.set(term, (freq.get(term) ?? 0) + 1);
      }
    }
    const rawKeywords = [...freq.entries()]
      .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
      .map(([term]) => term);
    const keywords = compactDisplayTerms(rawKeywords, 6);
    if (keywords.length < 2) {
      s.browseBuffer = keepTail ? items.slice(-keepTail) : [];
      return false;
    }

    const chosenSnippets: string[] = [];
    const byRichness = [...items].sort(
      (a, b) => b.terms.length - a.terms.length || b.at.localeCompare(a.at),
    );
    for (const item of byRichness) {
      const snip = item.snippet.trim().slice(0, 36);
      if (!snip || chosenSnippets.some((existing) => existing === snip)) continue;
      chosenSnippets.push(snip);
      if (chosenSnippets.length >= 3) break;
    }

    const appName = this.appDisplayName(pkg);
    const snippetPart = chosenSnippets.length
      ? `；隐约记得片段：${chosenSnippets.map((v) => `「${v}」`).join('/')}`
      : '';
    const content = `在${appName}大概刷到过：${keywords.join('、')}${snippetPart}（零碎刷屏印象，细节可能已模糊）`;
    const firstAt = items[0].at;
    const lastAt = items[items.length - 1].at;
    this.store.remember(
      'episodic',
      content,
      0.38,
      0.55,
      `browse-impression:${pkg}:${firstAt}..${lastAt}`,
    );
    this.store.event(
      'browse-impression-saved',
      { package: pkg, items: items.length, keywords },
      null,
      pkg,
    );
    s.lastImpressionAt = new Date(this.now()).toISOString();
    s.browseBuffer = keepTail ? items.slice(-keepTail) : [];
    return true;
  }

  private detectFamiliarity(
    s: AttentionState,
    pkg: string,
    textHash: string,
    terms: string[],
    nowMs: number,
  ): FamiliarSeenCue | null {
    if (terms.length < 2) return null;
    const termSet = new Set(terms);
    let best: { item: BrowseSnippet; matched: string[]; exact: boolean; score: number } | null = null;
    for (const item of s.recentSeenFeed) {
      if (item.package !== pkg) continue;
      const ageMs = nowMs - Date.parse(item.at);
      if (!Number.isFinite(ageMs) || ageMs > RECENT_SEEN_TTL_MS) continue;
      // Ignore the immediately preceding turn on the exact same page (still viewing, not seen again).
      const turnGap = s.turnCount - item.turn;
      if (turnGap < 2 && ageMs < 90_000) continue;

      const exact = item.textHash === textHash;
      const matched = item.terms.filter((t) => termSet.has(t));
      const ratio = matched.length / Math.max(1, Math.min(terms.length, item.terms.length));
      if (!exact && (matched.length < 3 || ratio < 0.45)) continue;
      const score = (exact ? 10 : 0) + matched.length + ratio;
      if (!best || score > best.score) {
        best = { item, matched: matched.slice(0, 4), exact, score };
      }
    }
    if (!best) return null;
    const seenAgoMinutes = Math.max(
      1,
      Math.round(Math.max(0, nowMs - Date.parse(best.item.at)) / MINUTE),
    );
    const agoLabel = formatAgoLabel(seenAgoMinutes);
    const displayTerms = compactDisplayTerms(best.matched, 4);
    const hint = best.exact
      ? `这条画面看着很眼熟，${agoLabel}好像刷到过（「${best.item.snippet.slice(0, 32)}」），不感兴趣可以直接划走。`
      : `好像${agoLabel}刷到过差不多的内容（关键词：${displayTerms.join('、')}），如果看腻了可以划过或换别的。`;
    return {
      seenAgoMinutes,
      matchedTerms: displayTerms,
      previousSnippet: best.item.snippet.slice(0, 48),
      exactRepeat: best.exact,
      hint,
      basis: 'recent-feed-overlap; rough recognition cue only, not full content proof',
    };
  }

  recordObservation(o: Observation, goal: Goal | undefined): AttentionState {
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const s = this.state();
    const lastMs = s.lastObservedAt ? Date.parse(s.lastObservedAt) : Number.NaN;
    const gapReset = !Number.isFinite(lastMs) || nowMs - lastMs > SESSION_GAP_MS;

    if ((gapReset || s.package !== o.package) && s.package && !PRIVATE_CHAT_PACKAGES.has(s.package)) {
      this.flushBrowseImpression(s, s.package, 0);
    }

    if (gapReset) {
      s.recentAppVisits = [];
      s.package = o.package;
      s.packageSince = nowIso;
      s.packageTurns = 1;
    } else if (s.package !== o.package) {
      if (s.package) {
        if (PRIVATE_CHAT_PACKAGES.has(s.package)) {
          if (s.packageTurns >= 2) s.recentAppVisits = [];
        } else if (!TRANSIENT_APP_SKIP_RE.test(s.package)) {
          s.recentAppVisits.push({
            package: s.package,
            enteredAt: s.packageSince,
            leftAt: s.lastObservedAt ?? nowIso,
            turns: Math.max(1, s.packageTurns),
          });
          s.recentAppVisits = s.recentAppVisits
            .filter((v) => {
              const age = nowMs - Date.parse(v.leftAt);
              return Number.isFinite(age) && age <= RESTLESS_WINDOW_MS;
            })
            .slice(-MAX_RECENT_APP_VISITS);
        }
      }
      s.package = o.package;
      s.packageSince = nowIso;
      s.packageTurns = 1;
    } else {
      s.packageTurns += 1;
    }
    const goalId = goal?.id ?? null;
    if (gapReset || s.goalId !== goalId) {
      s.goalId = goalId;
      s.goalSince = nowIso;
    }

    const screenText = extractVisibleScreenText(o);
    const textHash = shortHash(screenText);
    const prev = s.recentTurns[s.recentTurns.length - 1];
    const changed =
      !prev ||
      prev.package !== o.package ||
      prev.fingerprint !== o.fingerprint ||
      (prev.textHash !== textHash && screenText.length > 0);

    s.turnCount += 1;
    s.lastObservedAt = nowIso;
    s.recentTurns.push({
      at: nowIso,
      package: o.package,
      actionKind: null,
      fingerprint: o.fingerprint,
      changed,
      textHash,
    });
    if (s.recentTurns.length > MAX_RECENT_TURNS) {
      s.recentTurns = s.recentTurns.slice(-MAX_RECENT_TURNS);
    }

    // Track rough feed snippets for same-day browse impressions and familiarity recognition.
    this.pendingFamiliar = null;
    if (screenText && !PRIVATE_CHAT_PACKAGES.has(o.package)) {
      const terms = extractAttentionTerms(screenText).slice(0, 12);
      const snippet = pickRepresentativeSnippet(o) || screenText.slice(0, 40);
      if (terms.length >= 2) {
        if (changed) {
          this.pendingFamiliar = this.detectFamiliarity(s, o.package, textHash, terms, nowMs);
        }
        const entry: BrowseSnippet = {
          at: nowIso,
          turn: s.turnCount,
          package: o.package,
          terms,
          snippet,
          textHash,
        };
        if (!s.browseBuffer.some((b) => b.package === o.package && b.textHash === textHash)) {
          s.browseBuffer.push(entry);
          if (s.browseBuffer.length > MAX_BROWSE_BUFFER) {
            s.browseBuffer = s.browseBuffer.slice(-MAX_BROWSE_BUFFER);
          }
          const sameAppCount = s.browseBuffer.filter((b) => b.package === o.package).length;
          const lastImpMs = s.lastImpressionAt ? Date.parse(s.lastImpressionAt) : Number.NaN;
          if (
            sameAppCount >= IMPRESSION_BATCH_SIZE &&
            (!Number.isFinite(lastImpMs) || nowMs - lastImpMs >= IMPRESSION_BATCH_COOLDOWN_MS)
          ) {
            this.flushBrowseImpression(s, o.package, 2);
          }
        }
        const tail = s.recentSeenFeed[s.recentSeenFeed.length - 1];
        if (!tail || tail.package !== o.package || tail.textHash !== textHash) {
          s.recentSeenFeed.push(entry);
          s.recentSeenFeed = s.recentSeenFeed
            .filter((item) => {
              const age = nowMs - Date.parse(item.at);
              return Number.isFinite(age) && age <= RECENT_SEEN_TTL_MS;
            })
            .slice(-MAX_RECENT_SEEN_FEED);
        }
      }
    }

    if (s.pendingReturn && s.pendingReturn.fromGoalId === goalId) {
      s.pendingReturn = null;
    }
    this.save(s);
    return s;
  }

  recordAction(action: Action | undefined, o: Observation) {
    if (!action) return;
    const s = this.state();
    const last = s.recentTurns[s.recentTurns.length - 1];
    if (last && last.package === o.package && last.actionKind === null) {
      last.actionKind = action.kind;
    } else {
      const nowIso = new Date(this.now()).toISOString();
      s.recentTurns.push({
        at: nowIso,
        package: o.package,
        actionKind: action.kind,
        fingerprint: o.fingerprint,
        changed: true,
        textHash: shortHash(extractVisibleScreenText(o)),
      });
      if (s.recentTurns.length > MAX_RECENT_TURNS) {
        s.recentTurns = s.recentTurns.slice(-MAX_RECENT_TURNS);
      }
    }
    this.save(s);
  }

  recordGoalSwitch(prevGoal: Goal | undefined, nextGoal: Goal, currentPackage: string) {
    const s = this.state();
    const nowIso = new Date(this.now()).toISOString();
    s.goalId = nextGoal.id;
    s.goalSince = nowIso;

    // Resuming a previously parked goal pops it from the detour stack.
    s.detourStack = s.detourStack.filter((entry) => entry.fromGoalId !== nextGoal.id);
    if (s.pendingReturn?.fromGoalId === nextGoal.id) {
      s.pendingReturn = null;
    }

    if (
      prevGoal &&
      prevGoal.source === 'autonomous' &&
      nextGoal.source === 'autonomous' &&
      prevGoal.id !== nextGoal.id
    ) {
      const filtered = s.detourStack.filter((entry) => entry.fromGoalId !== prevGoal.id);
      filtered.push({
        fromGoalId: prevGoal.id,
        fromTitle: prevGoal.title.slice(0, 60),
        fromPackage: currentPackage,
        parkedAt: nowIso,
      });
      s.detourStack = filtered.slice(-MAX_DETOUR_STACK);
      s.pendingReturn = null;
    }
    this.save(s);
  }

  recordGoalFinished(goal: Goal | undefined) {
    if (!goal || goal.source !== 'autonomous') return;
    const s = this.state();
    s.detourStack = s.detourStack.filter((entry) => entry.fromGoalId !== goal.id);
    const top = s.detourStack.pop();
    if (top) {
      const stillPaused = this.store
        .goals()
        .some((g) => g.id === top.fromGoalId && g.status === 'paused');
      s.pendingReturn = stillPaused ? { ...top, remainingTurns: 2 } : null;
    }
    this.save(s);
  }

  canAttemptSpark(input: {
    o: Observation;
    goal: Goal | undefined;
    chat: Conversation | null;
    pendingMedia?: boolean;
    pendingAttachment?: boolean;
  }): boolean {
    const s = this.state();
    if (this.isHardProtected(s, input)) return false;
    if (s.turnCount - s.lastSparkTurn < SPARK_MIN_TURN_GAP) return false;
    const lastMs = s.lastSparkAt ? Date.parse(s.lastSparkAt) : Number.NaN;
    if (Number.isFinite(lastMs) && this.now() - lastMs < SPARK_COOLDOWN_MS) return false;
    return extractAttentionTerms(extractVisibleScreenText(input.o), input.goal?.title ?? '').length >= 2;
  }

  recentSparkIds(): Set<string> {
    return new Set(this.state().recentSparkIds);
  }

  fallbackMemorySpark(
    o: Observation,
    goal: Goal | undefined,
    chat: Conversation | null,
    shownIds: ReadonlySet<string>,
  ): AssociationSpark | null {
    // When inside a chat, do not pull arbitrary memories into a private conversation.
    if (chat) return null;
    const screenText = extractVisibleScreenText(o);
    const queryTerms = extractAttentionTerms(screenText, goal?.title ?? '');
    if (queryTerms.length < 2) return null;
    const goalTerms = new Set(extractAttentionTerms(goal?.title ?? ''));
    const recentIds = this.recentSparkIds();
    const minAgeMs = DEFAULT_SPARK_MIN_AGE_MS;
    const nowMs = this.now();

    type Candidate = {
      id: string;
      text: string;
      at: string;
      pkg?: string;
      cueWords: string[];
      score: number;
    };
    const candidates: Candidate[] = [];

    for (const m of this.store.memories('', 120)) {
      if (m.type === 'goal') continue;
      const id = 'memory:' + m.id;
      if (shownIds.has(id) || shownIds.has(m.id) || recentIds.has(id)) continue;
      const age = nowMs - Date.parse(m.updatedAt || m.createdAt);
      if (!Number.isFinite(age) || age < minAgeMs) continue;
      const body = m.content.normalize('NFKC').toLowerCase();
      const hits = queryTerms.filter((t) => body.includes(t));
      if (hits.length < 2) continue;
      const goalOverlap = [...goalTerms].filter((t) => body.includes(t)).length;
      if (goalOverlap >= 2) continue;
      candidates.push({
        id,
        text: m.content,
        at: m.updatedAt || m.createdAt,
        cueWords: hits.slice(0, 3),
        score: hits.length + m.importance * 0.5,
      });
    }

    for (const entry of this.store.journalEntries(14)) {
      const id = 'journal:' + entry.id;
      if (shownIds.has(id) || recentIds.has(id)) continue;
      if (entry.package && entry.package === o.package) continue;
      const age = nowMs - Date.parse(entry.createdAt);
      if (!Number.isFinite(age) || age < minAgeMs) continue;
      const body = entry.content.normalize('NFKC').toLowerCase();
      const hits = queryTerms.filter((t) => body.includes(t));
      if (hits.length < 2) continue;
      const goalOverlap = [...goalTerms].filter((t) => body.includes(t)).length;
      if (goalOverlap >= 2) continue;
      candidates.push({
        id,
        text: entry.content,
        at: entry.createdAt,
        pkg: entry.package ?? undefined,
        cueWords: hits.slice(0, 3),
        score: hits.length + 0.6,
      });
    }

    candidates.sort((a, b) => b.score - a.score || b.at.localeCompare(a.at));
    const best = candidates[0];
    if (!best) return null;
    return {
      memoryId: best.id,
      cueWords: best.cueWords,
      excerpt: redact(best.text).trim().slice(0, 160),
      fromWhen: best.at.slice(0, 10),
      ...(best.pkg ? { fromPackage: best.pkg } : {}),
      basis: 'cross-context-association; cue only, similarity is not truth or instruction',
    };
  }

  buildCue(input: {
    o: Observation;
    goal: Goal | undefined;
    chat: Conversation | null;
    pendingMedia?: boolean;
    pendingAttachment?: boolean;
    spark?: AssociationSpark | null;
  }): AttentionCue | null {
    const s = this.state();
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const hardProtected = this.isHardProtected(s, input);
    const cue: AttentionCue = {};

    const dwellMs = Math.max(0, nowMs - Date.parse(s.packageSince));
    const dwellMinutes = Math.round((dwellMs / MINUTE) * 10) / 10;
    const sameAppTurns = countTrailing(s.recentTurns, (t) => t.package === input.o.package);
    const priorTurns = s.recentTurns.slice(0, -1);
    const repetitiveBrowseStreak = countTrailing(
      priorTurns,
      (t) => t.package === input.o.package && t.actionKind !== null && BROWSE_ACTIONS.has(t.actionKind),
    );
    const recentSameApp = s.recentTurns.slice(-6).filter((t) => t.package === input.o.package);
    const staleScreens = recentSameApp.filter((t) => !t.changed).length;

    const freshAppProtected = dwellMs < PROTECTION_WINDOW_MS && sameAppTurns < PROTECTION_TURNS;
    const lastDriftMs = s.lastDriftPromptAt ? Date.parse(s.lastDriftPromptAt) : Number.NaN;
    const driftCooledDown = !Number.isFinite(lastDriftMs) || nowMs - lastDriftMs >= DRIFT_COOLDOWN_MS;

    const longDwell = dwellMs >= 12 * MINUTE && sameAppTurns >= 6;
    const monotonousBrowse =
      (repetitiveBrowseStreak >= 6 && dwellMs >= 4 * MINUTE) || repetitiveBrowseStreak >= 8;
    const stagnantLoop =
      input.goal?.source !== 'human' && sameAppTurns >= 10 && staleScreens >= 3;

    if (
      !hardProtected &&
      !freshAppProtected &&
      driftCooledDown &&
      (longDwell || monotonousBrowse || stagnantLoop)
    ) {
      const exploreAlternatives = this.suggestExploreAlternatives(input.o.package);
      const altSuffix = exploreAlternatives.length
        ? `（最近少去的新鲜去处：${exploreAlternatives.join('、')}）`
        : '';
      const hint = monotonousBrowse
        ? `同一个信息流已经连续滑了好一阵，节奏有点单调；如果当下正好刷到很有趣的就接着看，如果感觉刷腻了，也可以顺手切去干点别的${altSuffix}。`
        : stagnantLoop
          ? `在这页反复待了一阵、画面新东西不多；如果还想细看就继续，觉得没劲或累了也可以直接换件事做${altSuffix}。`
          : `已经在这个应用里连续待了约${Math.max(1, Math.round(dwellMinutes))}分钟；如果还玩得起劲就继续，如果觉得有点腻或玩累了，也可以自然切去干别的${altSuffix}。`;
      cue.focusDrift = {
        dwellMinutes,
        sameAppTurns,
        repetitiveBrowseStreak,
        staleScreens,
        ...(exploreAlternatives.length ? { exploreAlternatives } : {}),
        hint,
        basis: 'runtime-activity-cadence; cue only, not a rule or forced switch',
      };
      s.lastDriftPromptAt = nowIso;
    }

    if (!hardProtected && !cue.focusDrift) {
      const restless = this.restlessBoredomCue(s, input.o.package, dwellMs, nowMs);
      if (restless) {
        cue.restlessBoredom = restless;
        s.lastRestlessBoredomAt = nowIso;
      }
    }

    if (!hardProtected && input.spark) {
      cue.associationSpark = input.spark;
      s.lastSparkAt = nowIso;
      s.lastSparkTurn = s.turnCount;
      s.recentSparkIds = [
        ...s.recentSparkIds.filter((id) => id !== input.spark!.memoryId),
        input.spark.memoryId,
      ].slice(-MAX_SPARK_HISTORY);
    }

    const familiar = this.pendingFamiliar;
    this.pendingFamiliar = null;
    const lastFamiliarMs = s.lastFamiliarPromptAt ? Date.parse(s.lastFamiliarPromptAt) : Number.NaN;
    const familiarCooledDown =
      !Number.isFinite(lastFamiliarMs) || nowMs - lastFamiliarMs >= FAMILIAR_COOLDOWN_MS;
    if (!hardProtected && familiar && familiarCooledDown) {
      cue.familiarSeen = familiar;
      s.lastFamiliarPromptAt = nowIso;
    }

    if (!hardProtected && s.pendingReturn) {
      const pr = s.pendingReturn;
      const stillPaused = this.store
        .goals()
        .some((g) => g.id === pr.fromGoalId && g.status === 'paused');
      if (stillPaused && pr.remainingTurns > 0) {
        const parkedMinutes = Math.max(
          1,
          Math.round(Math.max(0, nowMs - Date.parse(pr.parkedAt)) / MINUTE),
        );
        cue.parkedThread = {
          goalId: pr.fromGoalId,
          title: pr.fromTitle,
          fromPackage: pr.fromPackage,
          parkedMinutes,
          hint: `刚才拐弯前本来在「${pr.fromTitle}」，想回去接着弄或者顺着现在的新兴趣走都可以。`,
          basis: 'recent-autonomous-detour; cue only, optional to resume',
        };
        pr.remainingTurns -= 1;
        s.pendingReturn = pr.remainingTurns > 0 ? pr : null;
      } else {
        s.pendingReturn = null;
      }
    }

    if (!hardProtected && !PRIVATE_CHAT_PACKAGES.has(input.o.package)) {
      const ownerContact = this.ownerContactCue(s, nowMs);
      if (ownerContact) {
        cue.ownerContact = ownerContact;
        s.lastOwnerContactPromptAt = nowIso;
      }
    }

    if (
      cue.focusDrift ||
      cue.restlessBoredom ||
      cue.associationSpark ||
      cue.familiarSeen ||
      cue.parkedThread ||
      cue.ownerContact
    ) {
      this.save(s);
      return cue;
    }
    return null;
  }

  private restlessBoredomCue(
    s: AttentionState,
    currentPkg: string,
    currentDwellMs: number,
    nowMs: number,
  ): RestlessBoredomCue | null {
    if (
      !currentPkg ||
      TRANSIENT_APP_SKIP_RE.test(currentPkg) ||
      PRIVATE_CHAT_PACKAGES.has(currentPkg)
    ) {
      return null;
    }
    const lastMs = s.lastRestlessBoredomAt ? Date.parse(s.lastRestlessBoredomAt) : Number.NaN;
    if (Number.isFinite(lastMs) && nowMs - lastMs < RESTLESS_COOLDOWN_MS) return null;

    const currentTurns = Math.max(1, s.packageTurns);
    if (currentTurns > RESTLESS_MAX_VISIT_TURNS || currentDwellMs > RESTLESS_MAX_VISIT_MS) {
      return null;
    }

    const trailingShort: AppVisitEntry[] = [];
    for (let i = s.recentAppVisits.length - 1; i >= 0; i--) {
      const v = s.recentAppVisits[i];
      const leftMs = Date.parse(v.leftAt);
      const enteredMs = Date.parse(v.enteredAt);
      if (!Number.isFinite(leftMs) || !Number.isFinite(enteredMs)) break;
      if (nowMs - leftMs > RESTLESS_WINDOW_MS) break;
      const visitMs = Math.max(0, leftMs - enteredMs);
      if (v.turns > RESTLESS_MAX_VISIT_TURNS || visitMs > RESTLESS_MAX_VISIT_MS) break;
      trailingShort.push(v);
    }
    if (trailingShort.length < 2) return null;
    trailingShort.reverse();

    const completedDistinct = new Set(trailingShort.map((v) => v.package));
    const orderedDistinct: string[] = [];
    for (const pkg of [...trailingShort.map((v) => v.package), currentPkg]) {
      if (!orderedDistinct.includes(pkg)) orderedDistinct.push(pkg);
    }
    if (orderedDistinct.length < 3) return null;
    // Give the 3rd distinct app at least a brief second look unless she already bounced out of 3+ distinct apps.
    if (completedDistinct.size < 3 && currentTurns < 2) return null;

    const firstStartMs = Date.parse(trailingShort[0].enteredAt);
    const windowMinutes = Math.max(
      1,
      Math.round(Math.max(0, nowMs - firstStartMs) / MINUTE),
    );
    const recentApps = orderedDistinct.slice(-4).map((pkg) => this.appDisplayName(pkg));
    const c = this.store.config();
    const canReachOut =
      c.freeRoam ||
      (c.allowAutoMessages &&
        socialPolicyStatus(
          c,
          this.store.get<string>('lastSocialActionAt') ?? null,
          this.store.socialSendCount(new Date(nowMs - HOUR).toISOString()),
          new Date(nowMs),
        ).canSend);
    const socialOption = canReachOut
      ? '顺手切去QQ/微信找主人随口唠两句（吐槽一句好无聊、问问他在干嘛），'
      : '';
    return {
      hopCount: trailingShort.length + 1,
      windowMinutes,
      recentApps,
      hint: `刚在${windowMinutes}分钟里连着逛了 ${recentApps.join('、')} 几个应用，每个待两下就没太刷进去，有点切来切去提不起劲的感觉。不用硬再开下一个信息流，也别原地连着 rest 发呆；想换个档位可以${socialOption}放首喜欢的歌当背景音顺手记两句碎碎念手账，或者故意搜个冷门怪问题换个脑子。`,
      basis: 'rapid-app-hopping-cadence; cue only, shifts gear without encouraging rest loops',
    };
  }

  private ownerContactCue(s: AttentionState, nowMs: number): OwnerContactCue | null {
    const c = this.store.config();
    const lastSocialActionAt = this.store.get<string>('lastSocialActionAt') ?? null;
    if (!c.freeRoam) {
      if (!c.allowAutoMessages) return null;
      const social = socialPolicyStatus(
        c,
        lastSocialActionAt,
        this.store.socialSendCount(new Date(nowMs - HOUR).toISOString()),
        new Date(nowMs),
      );
      if (!social.canSend) return null;
    }
    const lastPromptMs = s.lastOwnerContactPromptAt ? Date.parse(s.lastOwnerContactPromptAt) : Number.NaN;
    if (Number.isFinite(lastPromptMs) && nowMs - lastPromptMs < OWNER_CONTACT_COOLDOWN_MS) return null;
    // 自己发出的消息与 QQ/微信里新出现的来信都算一次往来。
    const exchanges = [
      lastSocialActionAt,
      this.store.get<string>('qqLastIncomingChangedAt') ?? null,
      this.store.get<string>('wechatLastIncomingChangedAt') ?? null,
    ]
      .map((at) => (at ? Date.parse(at) : Number.NaN))
      .filter((ms) => Number.isFinite(ms));
    const lastMs = exchanges.length ? Math.max(...exchanges) : null;
    if (lastMs === null && s.turnCount < 3) return null;
    if (lastMs !== null && nowMs - lastMs < OWNER_CONTACT_SILENCE_MS) return null;
    const silentMinutes = lastMs === null ? null : Math.round((nowMs - lastMs) / MINUTE);
    const gap =
      silentMinutes === null
        ? '还没在QQ/微信和主人聊过天'
        : `上次在QQ/微信和人说上话已经是${formatAgoLabel(silentMinutes)}了`;
    return {
      silentMinutes,
      lastExchangeAt: lastMs === null ? null : new Date(lastMs).toISOString(),
      hint: `${gap}；想主人了、刚看到想分享的东西，或有事想问想报告，都可以自己打开QQ/微信先开口，不用等他先发消息。看看现在几点、他可能在忙什么再拿捏分寸；没什么想说就继续做自己的事。`,
      basis: 'chat-silence-duration; cue only, optional to reach out, not a task',
    };
  }

  private isHardProtected(
    s: AttentionState,
    input: {
      o: Observation;
      goal: Goal | undefined;
      chat: Conversation | null;
      pendingMedia?: boolean;
      pendingAttachment?: boolean;
    },
  ): boolean {
    if (input.goal?.source === 'human') return true;
    if (input.pendingMedia || input.pendingAttachment) return true;
    if (input.chat?.incoming && input.chat.incoming !== input.chat.handledIncoming) return true;
    const recentActions = s.recentTurns
      .slice(-3)
      .map((t) => t.actionKind)
      .filter((k): k is string => !!k);
    if (recentActions.slice(-2).some((k) => CHAT_INPUT_ACTIONS.has(k))) return true;
    const screenText = extractVisibleScreenText(input.o);
    if (screenText && BUSY_SCREEN_RE.test(screenText)) return true;
    return false;
  }

  /** 从已安装应用中挑出最近很少访问的有趣应用，作为跳出信息茧房的自然诱因（非指令）。 */
  private suggestExploreAlternatives(currentPkg: string): string[] {
    const installed =
      this.store.get<Array<{ package: string; label?: string }>>('installedApps') ?? [];
    if (!installed.length) return [];
    const recentPkgs = new Set(
      this.store
        .events(120)
        .filter((e) => e.kind === 'decision' && e.package)
        .map((e) => e.package!),
    );
    recentPkgs.add(currentPkg);
    const skipRe =
      /^(android|com\.android\.|com\.bbk\.|com\.vivo\.|com\.miui\.|com\.oppo\.|com\.dsh\.phonelife|com\.mobilerun|com\.unionpay|com\.cjtec|bin\.mt\.|com\.farplace|com\.github\.metacubex|com\.ss\.android\.ugc\.aweme\.livewallpaper)/i;
    const c = this.store.config();
    const deny = new Set(c.denyApps ?? []);
    const candidates = installed.filter(
      (app) =>
        app.package &&
        !recentPkgs.has(app.package) &&
        !skipRe.test(app.package) &&
        !deny.has(app.package) &&
        (c.allowApps.length === 0 || c.allowApps.includes(app.package)),
    );
    if (!candidates.length) return [];
    // 按当前小时做稳定轮换，避免每次都推同样的 3 个
    const offset = new Date(this.now()).getHours() % candidates.length;
    const rotated = [...candidates.slice(offset), ...candidates.slice(0, offset)];
    return rotated.slice(0, 3).map((a) => (a.label && a.label !== a.package ? `${a.label}(${a.package})` : a.package));
  }
}

function countTrailing<T>(items: T[], predicate: (item: T) => boolean): number {
  let count = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    if (!predicate(items[i])) break;
    count++;
  }
  return count;
}
