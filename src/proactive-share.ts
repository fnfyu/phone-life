import { createHash, randomUUID } from 'node:crypto';
import { computeTextOverlap } from './life-rhythm.js';
import { type Store, redact } from './store.js';

export type ProactiveShareKind =
  | 'media-highlight'
  | 'scrapbook'
  | 'curiosity'
  | 'surprise'
  | 'owner-contact';

export type ProactiveShareStatus = 'unread' | 'seen' | 'replied' | 'dismissed';

export interface ProactiveShareItem {
  id: string;
  at: string;
  kind: ProactiveShareKind;
  package: string;
  title: string;
  message: string;
  mood: string;
  thumbnailDataUrl?: string;
  status: ProactiveShareStatus;
  dedupKey: string;
}

export interface ProactiveShareProposal {
  kind: ProactiveShareKind;
  package: string;
  title: string;
  message: string;
  mood?: string;
  screenshotBase64?: string;
  sensitive?: boolean;
  hasCredentialInput?: boolean;
}

const STORAGE_KEY = 'proactiveSharesV1';
const MAX_SHARES = 12;
const MAX_THUMB_B64_CHARS = 900_000; // ~675 KB PNG data cap (covers 540px phone screenshots)
const DEFAULT_COOLDOWN_MS = 5 * 60_000;
const DEDUP_WINDOW_MS = 30 * 60_000;
const SAME_APP_MEDIA_WINDOW_MS = 20 * 60_000;
const UNREAD_TTL_MS = 30 * 60_000;

const INVISIBLE_BIDI_RE = /[\u200e\u200f\u202a-\u202e\ufeff]/g;

const CHROME_UI_TITLE_RE =
  /^(?:\d+[:.]\d+|\d+%|\d+%[,，\s]*进度条|已加载\s*\d+%|加载\s*\d+%|进度条|播放|暂停|重新播放|重播|继续播放|跳过片头|返回|关闭|登录|注册|取消|确定|完成|更多|分享|收藏|点赞|评论|投币|转发|关注|已关注|刷新|搜索|全屏|小窗播放|倍速|清晰度|弹幕设置|静音|取消静音|缓存|投屏|加载中|正在加载|正在缓冲|正在打开|正在跳转|页面加载中|网络异常|展开更多|收起|换一换|网页防护|安全网址|安全访问|隐私保护|无痕浏览|大家都在搜|搜索历史|热门搜索|猜你想搜|搜索或输入网址|请输入搜索内容|输入网址|更多选项|新建标签页|添加书签|复制链接|打开\s*App|打开客户端|立即下载|去下载|去打开|下载\s*App|刚看到的画面|刚发现的好东西|夸克[-—]?新生代智能搜索|搜我所想.*|默认排序|综合排序|按热度(?:排序)?|按时间(?:排序)?|最新发布|最多播放|最多弹幕|最多收藏|全部时长|全部分区|全部视频|[^\s]{1,16}\s+推荐|(?:未|已)(?:点赞|喜欢|收藏|关注|投币|转发)(?:[,，\s].*)?|\d{1,2}[-/.]\d{1,2}\s*[·•]\s*[\u4e00-\u9fa5]{2,8}|(?:点赞|评论|收藏|转发|分享|喜欢|弹幕|关注|合集)\s*\d*(?:\.\d+)?[万亿]?\s*(?:[,，]\s*按钮)?|(?:播放量?|观看量?|阅读量?)\s*\d+(?:\.\d+)?[万亿]?|\d+(?:\.\d+)?[万亿]?\s*(?:本场点赞|点赞|人气|在线|观看|热度|人看过|人在看))$/i;

const CHROME_UI_SUBSTR_RE =
  /第\s*\d+\s*个标签|共\s*\d+\s*个|进度条|网页防护|安全防护|搜索或输入网址|^(?:相关搜索|大家都在搜|作者声明|内容声明)\s*[：:]|该内容(?:属于|由)\s*AI\s*生成|含\s*AI\s*生成内容|新人专属红包|最终下发金额|登录后真实领取|[,，]\s*按钮$|让\s*Grok\s*解释|继续(?:下拉|上拉)加载|(?:隐藏答案|附带答案).*(?:复制文案|保存图片)|生成中[…\.]{1,3}|^\d{2,4}年\d{1,2}月\d{1,2}日.*次浏览|^在前面[一二两三四五六七八九十\d]+期给?大家/i;

const BARE_HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
const BARE_HANDLE_RE = /^@[a-z0-9_.-]{2,32}$/i;
const UNCLOSED_TRAIL_BRACKET_RE = /[（(【「《]\s*$/;

const LOW_VALUE_SHARE_MSG_RE =
  /(?:分享卡|结果框|领奖提示).*(?:又冒出来|又挡路|挡路|关掉|叉掉|继续薅)|(?:关掉|叉掉)继续薅|(?:字写进去了|字进框了|草稿还在|输入框也空了|键盘也收了).*(?:点准|点它|点发送|右下角)|(?:帖子未发送|你已经发过这条了|这句已经发过|已被判重复|不重试了|别再重发)|^(?:先关掉|先叉掉|再点一下|点准它|关掉再|叉掉再)/;

export function isLowValueShareMessage(raw: string): boolean {
  const text = redact(String(raw ?? '')).replace(/\s+/g, ' ').trim();
  if (text.length < 4) return true;
  return LOW_VALUE_SHARE_MSG_RE.test(text);
}

const CHANNEL_STAT_TAIL_RE =
  /\s+\d+(?:\.\d+)?[万亿]?粉丝(?:\s+\d+(?:\.\d+)?[万亿]?(?:视频|作品|投稿|动态))?$/;

const CARD_DURATION_PREFIX_RE = /^\d{1,2}:\d{2}(?::\d{2})?\s+/;
const CARD_PLAY_STAT_TAIL_RE =
  /\s+播放\s*\d+(?:\.\d+)?[万亿]?(?:\s+弹幕\s*\d+(?:\.\d+)?[万亿]?)?(?:\s+UP[：:].*)?$/i;

export function isChromeUiTitle(raw: string): boolean {
  const text = String(raw ?? '').replace(INVISIBLE_BIDI_RE, '').replace(/\s+/g, ' ').trim();
  if (text.length < 4 || text.length > 48) return true;
  if (CHROME_UI_TITLE_RE.test(text) || CHROME_UI_SUBSTR_RE.test(text)) return true;
  if (
    /^https?:\/\/\S+$/i.test(text) ||
    BARE_HOSTNAME_RE.test(text) ||
    BARE_HANDLE_RE.test(text) ||
    UNCLOSED_TRAIL_BRACKET_RE.test(text) ||
    /^[\d\s.,:%/+-]+$/.test(text)
  )
    return true;
  return false;
}

export function cleanShareTitle(raw: string): string {
  const cleaned = redact(String(raw ?? ''))
    .replace(INVISIBLE_BIDI_RE, '')
    .replace(/\s+/g, ' ')
    .replace(/^认证机构\s+/, '')
    .replace(CARD_DURATION_PREFIX_RE, '')
    .replace(CARD_PLAY_STAT_TAIL_RE, '')
    .replace(CHANNEL_STAT_TAIL_RE, '')
    .trim();
  if (!cleaned || isChromeUiTitle(cleaned)) return '';
  return cleaned.slice(0, 80);
}

export function pickShareScreenTitle(
  nodes: ReadonlyArray<{ text?: string; description?: string; visible?: boolean; password?: boolean; clickable?: boolean }>,
  fallbackLabel: string,
): string {
  const candidates: Array<{ text: string; score: number }> = [];
  for (const n of nodes) {
    if (n.visible === false || n.password) continue;
    const raw = (n.text || n.description || '').replace(/\s+/g, ' ').trim();
    const text = cleanShareTitle(raw);
    if (!text || text.length > 42) continue;
    const hadStatTail = CHANNEL_STAT_TAIL_RE.test(raw);
    // Prefer real page/article/video titles over short chrome buttons or uploader stat badges.
    let score = 0;
    if (text.length >= 8) score += 3;
    else if (text.length >= 6) score += 1;
    if (!n.clickable) score += 2;
    if (hadStatTail) score -= 3;
    candidates.push({ text, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  if (candidates[0]) return candidates[0].text;
  return redact(String(fallbackLabel ?? '')).trim().slice(0, 80) || '刚看到的画面';
}

function polishShareMessage(raw: string): string {
  return redact(String(raw ?? ''))
    .replace(/\s+/g, ' ')
    .replace(/(?:^\d+\s*(?:张保留画面|个采样画面)[^：:。]*[：:]\s*)/g, '')
    .replace(/^分镜\s*\d+(?:到\d+)?[^：:。]*[：:]\s*/g, '')
    .replace(/[；;，,]?\s*自动转写[^。；;]*[。；;]?/g, '')
    .replace(/[；;，,]?\s*内部音轨(?:也)?采到有效声音[。；;]?/g, '')
    .trim()
    .slice(0, 160);
}

/**
 * Bounded proactive sharing hub for the desktop pet overlay & companion studio.
 * Never captures screenshots from sensitive/credential screens and enforces anti-spam cooldowns.
 */
export class ProactiveShareHub {
  constructor(
    private readonly store: Store,
    private readonly options: { cooldownMs?: number; now?: () => number } = {},
  ) {}

  private now() {
    return this.options.now ? this.options.now() : Date.now();
  }

  private cooldownMs() {
    return this.options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  }

  list(limit = MAX_SHARES): ProactiveShareItem[] {
    const raw = this.store.get<ProactiveShareItem[]>(STORAGE_KEY);
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, Math.max(1, Math.min(MAX_SHARES, limit)));
  }

  get(id: string): ProactiveShareItem | undefined {
    return this.list(MAX_SHARES).find((item) => item.id === id);
  }

  latestUnread(): ProactiveShareItem | null {
    const cutoff = this.now() - UNREAD_TTL_MS;
    const hit = this.list(MAX_SHARES).find(
      (item) => item.status === 'unread' && Date.parse(item.at) >= cutoff,
    );
    return hit ?? null;
  }

  unreadCount(): number {
    const cutoff = this.now() - UNREAD_TTL_MS;
    return this.list(MAX_SHARES).filter(
      (item) => item.status === 'unread' && Date.parse(item.at) >= cutoff,
    ).length;
  }

  propose(input: ProactiveShareProposal): ProactiveShareItem | null {
    if (input.sensitive || input.hasCredentialInput) return null;
    const rawTitle = redact(String(input.title ?? '')).replace(/\s+/g, ' ').trim().slice(0, 80);
    const title = isChromeUiTitle(rawTitle) ? '' : cleanShareTitle(rawTitle) || rawTitle;
    const message = polishShareMessage(input.message);
    if (!message || message.length < 4) return null;
    if (input.kind === 'media-highlight' && isLowValueShareMessage(message)) return null;
    const pkg = String(input.package ?? '').trim().slice(0, 160);
    const mood = redact(String(input.mood ?? '好奇')).trim().slice(0, 20) || '好奇';
    const currentNow = this.now();
    const existing = this.list(MAX_SHARES);

    // Anti-spam cooldown check
    const newest = existing[0];
    if (newest && currentNow - Date.parse(newest.at) < this.cooldownMs()) return null;

    const resolvedTitle = title || '刚发现的好东西';
    if (input.kind === 'media-highlight' && this.cooldownMs() > 0 && pkg) {
      const normalizedTitle = resolvedTitle.toLowerCase();
      const recentSameAppMedia = existing.filter(
        (item) =>
          item.kind === 'media-highlight' &&
          item.package === pkg &&
          currentNow - Date.parse(item.at) < SAME_APP_MEDIA_WINDOW_MS,
      );
      if (
        recentSameAppMedia.some(
          (item) =>
            item.title.trim().toLowerCase() === normalizedTitle ||
            computeTextOverlap(item.message, message) >= 0.35,
        )
      ) {
        return null;
      }
    }

    const dedupKey = createHash('sha256')
      .update(`${pkg}|${title.toLowerCase()}|${message.slice(0, 48).toLowerCase()}`)
      .digest('hex')
      .slice(0, 16);
    if (
      existing.some(
        (item) => item.dedupKey === dedupKey && currentNow - Date.parse(item.at) < DEDUP_WINDOW_MS,
      )
    )
      return null;

    let thumbnailDataUrl: string | undefined;
    if (typeof input.screenshotBase64 === 'string' && input.screenshotBase64.length >= 100) {
      const mimeMatch = input.screenshotBase64.match(/^data:(image\/(?:png|jpeg|webp));base64,/);
      const mime = mimeMatch ? mimeMatch[1] : 'image/png';
      const bare = input.screenshotBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
      if (bare.length <= MAX_THUMB_B64_CHARS && /^[A-Za-z0-9+/]+={0,2}$/.test(bare)) {
        thumbnailDataUrl = `data:${mime};base64,${bare}`;
      }
    }

    const item: ProactiveShareItem = {
      id: randomUUID(),
      at: new Date(currentNow).toISOString(),
      kind: input.kind,
      package: pkg,
      title: resolvedTitle,
      message,
      mood,
      ...(thumbnailDataUrl ? { thumbnailDataUrl } : {}),
      status: 'unread',
      dedupKey,
    };
    this.store.set(STORAGE_KEY, [item, ...existing].slice(0, MAX_SHARES));
    this.store.event(
      'proactive-share-created',
      {
        id: item.id,
        kind: item.kind,
        title: item.title,
        message: item.message,
        hasThumbnail: Boolean(thumbnailDataUrl),
      },
      null,
      pkg || null,
    );
    return item;
  }

  ack(id: string, status: ProactiveShareStatus): ProactiveShareItem | null {
    if (!['unread', 'seen', 'replied', 'dismissed'].includes(status)) return null;
    const list = this.list(MAX_SHARES);
    const idx = list.findIndex((item) => item.id === id);
    if (idx < 0) return null;
    const updated: ProactiveShareItem = { ...list[idx], status };
    const next = [...list];
    next[idx] = updated;
    this.store.set(STORAGE_KEY, next);
    return updated;
  }
}
