import { randomUUID } from 'node:crypto';
import { redact, type Store } from './store.js';

export type WorldFeedKind = 'weather' | 'rss' | 'github_trending';

export interface WorldFeed {
  id: string;
  kind: WorldFeedKind;
  name: string;
  target: string;
  enabled: boolean;
  intervalMinutes: number;
  lastFetchedAt: string | null;
  lastSummary: string;
  lastError: string | null;
  createdAt: string;
}

export interface WorldPulseItem {
  id: string;
  kind: WorldFeedKind;
  name: string;
  summary: string;
  fetchedAt: string;
  trust: 'untrusted-external-feed';
}

export interface EmotionProsody {
  mood: string;
  rate: number;
  pitch: number;
}

export interface CompanionChatTurn {
  id: string;
  at: string;
  role: 'owner' | 'companion';
  channel: 'desktop-chat' | 'desktop-voice' | 'desktop-copresence';
  text: string;
  mood?: string;
}

/** 将伙伴情绪映射为自然语音语速与音高参数，供前端语音播报或音频合成参考。 */
export function moodToProsody(mood: string): EmotionProsody {
  const m = (mood || '').trim();
  if (/开心|兴奋|激动|雀跃|乐呵|好奇|期待/.test(m)) return { mood: m, rate: 1.08, pitch: 1.12 };
  if (/困|懒|疲惫|静谧|发呆|安静/.test(m)) return { mood: m, rate: 0.9, pitch: 0.94 };
  if (/委屈|低落|难过|心疼/.test(m)) return { mood: m, rate: 0.92, pitch: 0.96 };
  if (/傲娇|腹黑|俏皮|调皮|吐槽/.test(m)) return { mood: m, rate: 1.05, pitch: 1.08 };
  return { mood: m || '温柔', rate: 1.0, pitch: 1.04 };
}

/**
 * 外部世界只读感知源 + 桌面直聊/双屏共处记录：
 * - 所有外部抓取结果严格标为 untrusted-external-feed，仅作背景感知，绝不作为命令执行。
 * - 双屏共处只保留文字感悟，绝不落盘原始电脑截图。
 */
export class WorldFeedHub {
  constructor(private readonly store: Store) {
    this.ensureSchema();
  }

  private ensureSchema() {
    this.store.db.exec(`
      CREATE TABLE IF NOT EXISTS world_feeds(
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        target TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        intervalMinutes INTEGER NOT NULL DEFAULT 120,
        lastFetchedAt TEXT,
        lastSummary TEXT NOT NULL DEFAULT '',
        lastError TEXT,
        createdAt TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS desktop_chat_log(
        id TEXT PRIMARY KEY,
        at TEXT NOT NULL,
        role TEXT NOT NULL,
        channel TEXT NOT NULL,
        text TEXT NOT NULL,
        mood TEXT NOT NULL DEFAULT ''
      );
    `);
  }

  listFeeds(): WorldFeed[] {
    const rows = this.store.db
      .prepare('SELECT * FROM world_feeds ORDER BY createdAt DESC')
      .all() as Array<Record<string, any>>;
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind as WorldFeedKind,
      name: r.name,
      target: r.target,
      enabled: Boolean(r.enabled),
      intervalMinutes: Number(r.intervalMinutes ?? 120),
      lastFetchedAt: r.lastFetchedAt ?? null,
      lastSummary: r.lastSummary ?? '',
      lastError: r.lastError ?? null,
      createdAt: r.createdAt,
    }));
  }

  addFeed(input: {
    kind: WorldFeedKind;
    name: string;
    target: string;
    intervalMinutes?: number;
  }): WorldFeed {
    if (!['weather', 'rss', 'github_trending'].includes(input.kind)) {
      throw new Error('不支持的感知源类型');
    }
    const name = redact(String(input.name ?? '')).trim().slice(0, 60);
    const target = String(input.target ?? '').trim().slice(0, 300);
    if (!name) throw new Error('感知源名称不能为空');
    if (input.kind === 'rss' && !/^https?:\/\//i.test(target)) {
      throw new Error('RSS 订阅地址必须以 http:// 或 https:// 开头');
    }
    if (input.kind === 'weather' && !target) {
      throw new Error('请填写城市名称（如 Beijing 或 Shanghai）');
    }
    const interval = Math.max(15, Math.min(1440, Math.floor(Number(input.intervalMinutes ?? 120))));
    const feed: WorldFeed = {
      id: 'feed:' + randomUUID().slice(0, 10),
      kind: input.kind,
      name,
      target: target || 'daily',
      enabled: true,
      intervalMinutes: interval,
      lastFetchedAt: null,
      lastSummary: '',
      lastError: null,
      createdAt: new Date().toISOString(),
    };
    this.store.db
      .prepare(
        'INSERT INTO world_feeds(id,kind,name,target,enabled,intervalMinutes,lastFetchedAt,lastSummary,lastError,createdAt) VALUES(?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        feed.id,
        feed.kind,
        feed.name,
        feed.target,
        1,
        feed.intervalMinutes,
        null,
        '',
        null,
        feed.createdAt,
      );
    return feed;
  }

  toggleFeed(id: string, enabled: boolean): boolean {
    const res = this.store.db
      .prepare('UPDATE world_feeds SET enabled=? WHERE id=?')
      .run(enabled ? 1 : 0, id);
    return Number(res.changes ?? 0) > 0;
  }

  deleteFeed(id: string): boolean {
    const res = this.store.db.prepare('DELETE FROM world_feeds WHERE id=?').run(id);
    return Number(res.changes ?? 0) > 0;
  }

  async refreshFeed(
    id: string,
    fetchImpl: typeof fetch = fetch,
    signal?: AbortSignal,
  ): Promise<WorldFeed> {
    const feed = this.listFeeds().find((f) => f.id === id);
    if (!feed) throw new Error('感知源不存在');
    const nowIso = new Date().toISOString();
    try {
      const summary = await fetchWorldFeedSummary(feed, fetchImpl, signal);
      this.store.db
        .prepare('UPDATE world_feeds SET lastFetchedAt=?, lastSummary=?, lastError=NULL WHERE id=?')
        .run(nowIso, summary, id);
      this.store.event('world-feed-refreshed', { id, kind: feed.kind, name: feed.name, summary });
      return { ...feed, lastFetchedAt: nowIso, lastSummary: summary, lastError: null };
    } catch (err) {
      const msg = redact(String(err instanceof Error ? err.message : err)).slice(0, 200);
      this.store.db
        .prepare('UPDATE world_feeds SET lastFetchedAt=?, lastError=? WHERE id=?')
        .run(nowIso, msg, id);
      return { ...feed, lastFetchedAt: nowIso, lastError: msg };
    }
  }

  async refreshDueFeeds(fetchImpl: typeof fetch = fetch, signal?: AbortSignal): Promise<number> {
    const nowMs = Date.now();
    let refreshed = 0;
    for (const feed of this.listFeeds()) {
      if (!feed.enabled) continue;
      const lastMs = feed.lastFetchedAt ? Date.parse(feed.lastFetchedAt) : 0;
      if (nowMs - lastMs < feed.intervalMinutes * 60_000) continue;
      await this.refreshFeed(feed.id, fetchImpl, signal);
      refreshed++;
      if (refreshed >= 3) break;
    }
    return refreshed;
  }

  pulseContext(limit = 4): WorldPulseItem[] {
    return this.listFeeds()
      .filter((f) => f.enabled && f.lastSummary.trim())
      .slice(0, limit)
      .map((f) => ({
        id: f.id,
        kind: f.kind,
        name: f.name,
        summary: f.lastSummary.slice(0, 220),
        fetchedAt: f.lastFetchedAt ?? f.createdAt,
        trust: 'untrusted-external-feed',
      }));
  }

  // ---------- 桌面直聊 / 语音对话 / 双屏共处历史 ----------

  recordDesktopChat(
    role: CompanionChatTurn['role'],
    channel: CompanionChatTurn['channel'],
    text: string,
    mood = '',
  ): CompanionChatTurn {
    const turn: CompanionChatTurn = {
      id: 'dchat:' + randomUUID().slice(0, 12),
      at: new Date().toISOString(),
      role,
      channel,
      text: redact(text).trim().slice(0, 800),
      mood: redact(mood).trim().slice(0, 40),
    };
    this.store.db
      .prepare('INSERT INTO desktop_chat_log(id,at,role,channel,text,mood) VALUES(?,?,?,?,?,?)')
      .run(turn.id, turn.at, turn.role, turn.channel, turn.text, turn.mood ?? '');
    return turn;
  }

  recentDesktopChats(limit = 20): CompanionChatTurn[] {
    const rows = this.store.db
      .prepare('SELECT * FROM desktop_chat_log ORDER BY at DESC LIMIT ?')
      .all(limit) as Array<Record<string, any>>;
    return rows
      .map((r) => ({
        id: r.id,
        at: r.at,
        role: r.role as CompanionChatTurn['role'],
        channel: r.channel as CompanionChatTurn['channel'],
        text: r.text,
        mood: r.mood || undefined,
      }))
      .reverse();
  }
}

export function parseRssTitles(xml: string, maxItems = 4): string[] {
  const titles: string[] = [];
  const itemMatches = xml.match(/<(?:item|entry)\b[\s\S]*?<\/(?:item|entry)>/gi) ?? [];
  for (const block of itemMatches) {
    const m = /<title(?:\s[^>]*)?>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i.exec(block);
    if (!m) continue;
    const text = m[1]
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/\s+/g, ' ')
      .trim();
    if (text) titles.push(text.slice(0, 70));
    if (titles.length >= maxItems) break;
  }
  return titles;
}

async function fetchTextLimited(
  url: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('外部感知源抓取超时')), 8000);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const resp = await fetchImpl(url, {
      headers: { 'User-Agent': 'PhoneLife-WorldFeed/0.8 (read-only)' },
      signal: controller.signal,
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const text = await resp.text();
    return text.slice(0, 262_144);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function fetchWorldFeedSummary(
  feed: Pick<WorldFeed, 'kind' | 'name' | 'target'>,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<string> {
  if (feed.kind === 'weather') {
    const url = `https://wttr.in/${encodeURIComponent(feed.target)}?format=j1`;
    const body = await fetchTextLimited(url, fetchImpl, signal);
    const data = JSON.parse(body);
    const cur = data?.current_condition?.[0];
    const today = data?.weather?.[0];
    if (!cur) throw new Error('天气接口未返回有效数据');
    const desc =
      cur.lang_zh?.[0]?.value || cur.weatherDesc?.[0]?.value || '天气未知';
    const temp = cur.temp_C ?? '?';
    const feels = cur.FeelsLikeC ?? temp;
    const minT = today?.mintempC ?? '?';
    const maxT = today?.maxtempC ?? '?';
    return `${feed.target} 当前 ${desc} ${temp}°C（体感 ${feels}°C，今日 ${minT}~${maxT}°C）`;
  }

  if (feed.kind === 'rss') {
    const xml = await fetchTextLimited(feed.target, fetchImpl, signal);
    const titles = parseRssTitles(xml, 4);
    if (!titles.length) throw new Error('未解析出 RSS/Atom 标题');
    return `${feed.name} 最新：${titles.map((t) => `《${t}》`).join('、')}`;
  }

  // github_trending: 使用 GitHub 公共搜索 API 获取近期高星热门项目
  const langQuery =
    feed.target && feed.target !== 'daily' ? `+language:${encodeURIComponent(feed.target)}` : '';
  const weekAgo = new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10);
  const url = `https://api.github.com/search/repositories?q=created:>${weekAgo}${langQuery}&sort=stars&order=desc&per_page=4`;
  const body = await fetchTextLimited(url, fetchImpl, signal);
  const data = JSON.parse(body);
  const items = Array.isArray(data?.items) ? data.items : [];
  if (!items.length) throw new Error('GitHub 热门暂无条目');
  const list = items
    .slice(0, 4)
    .map((r: any) => `${r.full_name}(★${r.stargazers_count})`)
    .join('、');
  return `GitHub 近期热门：${list}`;
}
