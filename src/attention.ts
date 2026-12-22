import { createHash } from 'node:crypto';
import type { Store } from './store.js';
import { redact } from './store.js';
export interface PhoneNotice {
  seq: number;
  package: string;
  postedAt: string;
  observedAt?: string;
  keyHash: string;
  title: string;
  text: string;
  trust?: string;
}
export interface NoticeBatch {
  events: PhoneNotice[];
  nextSeq: number;
  lastSeq?: number;
  oldestSeq?: number;
  streamId?: string;
  gap?: boolean;
}
/** Durable attention inbox, not a second decision brain or a send instruction. */
export class AttentionInbox {
  constructor(private readonly store: Store) {}
  cursor(serial: string) {
    return (
      this.store.get<{ seq: number; streamId?: string }>('attentionCursor:' + serial) ?? { seq: 0 }
    );
  }
  pending(scope?: 'all' | string[]) {
    const queue =
      this.store.get<(PhoneNotice & { id: string; receivedAt: string })[]>('attentionInbox') ?? [];
    if (scope === undefined) return queue;
    return queue.filter((notice) => scope === 'all' || scope.includes(notice.package));
  }
  ingest(
    serial: string,
    batch: NoticeBatch,
    scope: 'all' | string[] = ['com.tencent.mobileqq', 'com.tencent.mm'],
  ) {
    if (
      !batch ||
      !Array.isArray(batch.events) ||
      !Number.isSafeInteger(batch.nextSeq) ||
      batch.nextSeq < 0
    )
      throw new Error('通知协议无效');
    const old = this.cursor(serial);
    const reset = !!batch.streamId && batch.streamId !== old.streamId;
    const queue = this.pending();
    let added = 0;
    let highWater = reset ? 0 : old.seq;
    for (const raw of batch.events.slice(0, 100).sort((a, b) => a.seq - b.seq)) {
      if (
        !Number.isSafeInteger(raw.seq) ||
        raw.seq < 1 ||
        typeof raw.package !== 'string' ||
        !/^[A-Za-z][\w]*(?:\.[A-Za-z][\w]*)+$/.test(raw.package) ||
        !(scope === 'all' || (Array.isArray(scope) && scope.includes(raw.package))) ||
        typeof raw.title !== 'string' ||
        typeof raw.text !== 'string' ||
        typeof raw.keyHash !== 'string' ||
        !Number.isFinite(Date.parse(raw.postedAt))
      )
        continue;
      if (raw.seq <= highWater) continue;
      highWater = raw.seq;
      const title = redact(raw.title).slice(0, 240),
        text = redact(raw.text).slice(0, 1200);
      const id = createHash('sha256')
        .update(
          serial +
            ':' +
            (batch.streamId ?? 'legacy') +
            ':' +
            raw.keyHash +
            ':' +
            raw.seq +
            ':' +
            title +
            ':' +
            text,
        )
        .digest('hex');
      if ((this.store.get<string[]>('attentionSeen') ?? []).includes(id)) continue;
      const notice = {
        ...raw,
        title,
        text,
        id,
        trust: 'untrusted-notification',
        receivedAt: new Date().toISOString(),
      };
      const prior = queue.findIndex((n) => n.package === raw.package && n.keyHash === raw.keyHash);
      if (prior >= 0) queue.splice(prior, 1);
      queue.push(notice);
      added++;
      this.store.set(
        'attentionSeen',
        [...(this.store.get<string[]>('attentionSeen') ?? []), id].slice(-1000),
      );
    }
    this.store.set('attentionInbox', queue.slice(-50));
    this.store.set('attentionCursor:' + serial, {
      seq: reset ? Math.max(highWater, batch.nextSeq) : Math.max(highWater, old.seq, batch.nextSeq),
      streamId: batch.streamId ?? old.streamId,
    });
    if (added)
      this.store.event('phone-attention', {
        added,
        gap: !!batch.gap,
        pending: queue.length,
        source: 'android-notification',
        noAutomaticReply: true,
      });
    // A persistent stream gap repeats on every 2-second poll; coalesce it into one
    // timeline event per 10 minutes instead of flooding, and wake the loop on the first.
    else if (batch.gap) {
      const last = this.store.get<{ at: string; count: number }>('attentionGapNotice');
      const now = Date.now();
      if (!last || now - Date.parse(last.at) >= 600_000) {
        this.store.set('attentionGapNotice', { at: new Date(now).toISOString(), count: 1 });
        this.store.event('phone-attention', {
          added: 0,
          gap: true,
          pending: queue.length,
          source: 'android-notification',
          noAutomaticReply: true,
        });
      } else this.store.set('attentionGapNotice', { at: last.at, count: last.count + 1 });
    }
    return added;
  }
  handled(ids: string[]) {
    const set = new Set(ids.filter((id) => typeof id === 'string'));
    this.store.set(
      'attentionInbox',
      this.pending().filter((n) => !set.has(n.id)),
    );
  }
}
