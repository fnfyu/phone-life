import { createHash, randomUUID } from 'node:crypto';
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
const UNREAD_TTL_MS = 30 * 60_000;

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
    const title = redact(String(input.title ?? '')).replace(/\s+/g, ' ').trim().slice(0, 80);
    const message = polishShareMessage(input.message);
    if (!message || message.length < 4) return null;
    const pkg = String(input.package ?? '').trim().slice(0, 160);
    const mood = redact(String(input.mood ?? '好奇')).trim().slice(0, 20) || '好奇';
    const currentNow = this.now();
    const existing = this.list(MAX_SHARES);

    // Anti-spam cooldown check
    const newest = existing[0];
    if (newest && currentNow - Date.parse(newest.at) < this.cooldownMs()) return null;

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
      title: title || '刚发现的好东西',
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
