import { createHash, randomUUID } from 'node:crypto';
import type { MemoryEmbeddingPort } from './memory-embedding.js';
import { type Store, redact } from './store.js';

export type VisualMemoryKind = 'media' | 'scrapbook' | 'share' | 'scene' | 'copresence';

export interface VisualMemoryEntry {
  id: string;
  at: string;
  kind: VisualMemoryKind;
  package: string;
  title: string;
  caption: string;
  tags: string[];
  mood: string;
  imageDataUrl: string;
  imageSha256: string;
  hasVector: boolean;
}

export interface VisualMemoryInput {
  kind: VisualMemoryKind;
  package: string;
  title: string;
  caption: string;
  tags?: string[];
  mood?: string;
  screenshotBase64?: string;
  sensitive?: boolean;
  hasCredentialInput?: boolean;
}

export interface VisualMemoryHit extends VisualMemoryEntry {
  score: number;
}

const MAX_VISUAL_MEMORIES = 120;
const MAX_IMAGE_B64_CHARS = 900_000;

function extractTerms(text: string): string[] {
  const clean = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (!clean) return [];
  const out = new Set<string>();
  for (const part of clean.split(/\s+/)) {
    if (!part) continue;
    if (/^[\u4e00-\u9fff]+$/.test(part)) {
      if (part.length <= 2) out.add(part);
      else {
        for (let i = 0; i < part.length - 1; i++) out.add(part.slice(i, i + 2));
      }
    } else if (part.length >= 2) {
      out.add(part);
    }
  }
  return [...out].slice(0, 64);
}

function cosineSimilarity(a: number[], b: Float32Array): number {
  if (a.length !== b.length || !a.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

function normalizeImageDataUrl(raw?: string): { dataUrl: string; sha256: string } | null {
  if (typeof raw !== 'string' || raw.length < 100) return null;
  const mimeMatch = raw.match(/^data:(image\/(?:png|jpeg|webp));base64,/);
  const mime = mimeMatch ? mimeMatch[1] : 'image/png';
  const bare = raw.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim();
  if (!bare || bare.length > MAX_IMAGE_B64_CHARS || !/^[A-Za-z0-9+/]+={0,2}$/.test(bare)) {
    return null;
  }
  const sha256 = createHash('sha256').update(bare).digest('hex').slice(0, 24);
  return { dataUrl: `data:${mime};base64,${bare}`, sha256 };
}

/**
 * Local Visual Memory Vault with hybrid (embedding + visual tag/caption lexical) retrieval.
 * Strictly blocks sensitive/credential screens and bounds stored thumbnails via LRU eviction.
 */
export class VisualMemoryVault {
  private embeddingInstance?: MemoryEmbeddingPort;
  private embeddingFactory?: () => MemoryEmbeddingPort | undefined;

  constructor(
    private readonly store: Store,
    embedding?: MemoryEmbeddingPort | (() => MemoryEmbeddingPort | undefined),
    private readonly now: () => number = Date.now,
  ) {
    if (typeof embedding === 'function') this.embeddingFactory = embedding;
    else this.embeddingInstance = embedding;

    this.store.db.exec(`
      CREATE TABLE IF NOT EXISTS visual_memories(
        id TEXT PRIMARY KEY,
        at TEXT NOT NULL,
        kind TEXT NOT NULL,
        package TEXT NOT NULL,
        title TEXT NOT NULL,
        caption TEXT NOT NULL,
        tags TEXT NOT NULL,
        mood TEXT NOT NULL,
        imageDataUrl TEXT NOT NULL,
        imageSha256 TEXT NOT NULL,
        modelKey TEXT NOT NULL DEFAULT '',
        vector BLOB
      );
      CREATE INDEX IF NOT EXISTS idx_visual_memories_at ON visual_memories(at DESC);
      CREATE INDEX IF NOT EXISTS idx_visual_memories_sha ON visual_memories(imageSha256);
    `);
  }

  private get embedding(): MemoryEmbeddingPort | undefined {
    if (this.embeddingFactory) {
      return this.embeddingFactory();
    }
    return this.embeddingInstance;
  }

  private rowToEntry(r: Record<string, any>): VisualMemoryEntry {
    let tags: string[] = [];
    try {
      const parsed = JSON.parse(String(r.tags ?? '[]'));
      if (Array.isArray(parsed)) tags = parsed.map((t) => String(t)).filter(Boolean);
    } catch {}
    return {
      id: String(r.id),
      at: String(r.at),
      kind: (r.kind as VisualMemoryKind) || 'scene',
      package: String(r.package ?? ''),
      title: String(r.title ?? ''),
      caption: String(r.caption ?? ''),
      tags,
      mood: String(r.mood ?? ''),
      imageDataUrl: String(r.imageDataUrl ?? ''),
      imageSha256: String(r.imageSha256 ?? ''),
      hasVector: Boolean(r.vector && r.modelKey),
    };
  }

  private async tryEmbed(text: string, mode: 'passage' | 'query', signal?: AbortSignal): Promise<{ modelKey: string; vec: number[] } | null> {
    const emb = this.embedding;
    if (!emb || emb.status().state !== 'ready') return null;
    try {
      const res = await emb.embed([text.slice(0, 320)], signal, mode);
      const vec = res?.[0];
      if (!Array.isArray(vec) || vec.length !== emb.dimensions) return null;
      return { modelKey: emb.modelKey, vec };
    } catch {
      return null;
    }
  }

  async remember(input: VisualMemoryInput, signal?: AbortSignal): Promise<VisualMemoryEntry | null> {
    if (input.sensitive || input.hasCredentialInput) return null;
    const normalized = normalizeImageDataUrl(input.screenshotBase64);
    if (!normalized) return null;
    const title = redact(String(input.title ?? '')).replace(/\s+/g, ' ').trim().slice(0, 80);
    const caption = redact(String(input.caption ?? '')).replace(/\s+/g, ' ').trim().slice(0, 260);
    if (!caption || caption.length < 4) return null;
    const pkg = String(input.package ?? '').trim().slice(0, 160);
    const mood = redact(String(input.mood ?? '好奇')).trim().slice(0, 20) || '好奇';
    const tags = [...new Set((input.tags ?? []).map((t) => redact(String(t)).trim().slice(0, 24)).filter(Boolean))].slice(0, 8);
    const atIso = new Date(this.now()).toISOString();

    // Dedup identical screenshot within existing vault: refresh caption/tags/timestamp instead of duplicating
    const dup = this.store.db
      .prepare('SELECT id FROM visual_memories WHERE imageSha256=? LIMIT 1')
      .get(normalized.sha256) as { id: string } | undefined;

    const embedText = `${title} ${caption} ${tags.join(' ')} ${pkg}`.trim();
    const embedded = await this.tryEmbed(embedText, 'passage', signal);
    const vecBuf = embedded ? Buffer.from(Float32Array.from(embedded.vec).buffer) : null;
    const modelKey = embedded?.modelKey ?? '';

    const id = dup?.id ?? 'vmem:' + randomUUID().slice(0, 12);
    if (dup) {
      this.store.db
        .prepare(
          'UPDATE visual_memories SET at=?, title=?, caption=?, tags=?, mood=?, modelKey=?, vector=? WHERE id=?',
        )
        .run(atIso, title || '画面片段', caption, JSON.stringify(tags), mood, modelKey, vecBuf, id);
    } else {
      this.store.db
        .prepare(
          `INSERT INTO visual_memories(
             id, at, kind, package, title, caption, tags, mood, imageDataUrl, imageSha256, modelKey, vector
           ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          atIso,
          input.kind,
          pkg,
          title || '画面片段',
          caption,
          JSON.stringify(tags),
          mood,
          normalized.dataUrl,
          normalized.sha256,
          modelKey,
          vecBuf,
        );
      this.store.db
        .prepare(
          `DELETE FROM visual_memories WHERE id NOT IN (
             SELECT id FROM visual_memories ORDER BY at DESC LIMIT ?
           )`,
        )
        .run(MAX_VISUAL_MEMORIES);
    }
    this.store.event(
      'visual-memory-saved',
      { id, kind: input.kind, title: title || '画面片段', hasVector: Boolean(vecBuf) },
      null,
      pkg || null,
    );
    return {
      id,
      at: atIso,
      kind: input.kind,
      package: pkg,
      title: title || '画面片段',
      caption,
      tags,
      mood,
      imageDataUrl: normalized.dataUrl,
      imageSha256: normalized.sha256,
      hasVector: Boolean(vecBuf),
    };
  }

  list(limit = 24, includeImages = true): VisualMemoryEntry[] {
    const cap = Math.max(1, Math.min(MAX_VISUAL_MEMORIES, limit));
    const rows = this.store.db
      .prepare('SELECT * FROM visual_memories ORDER BY at DESC LIMIT ?')
      .all(cap) as Array<Record<string, any>>;
    return rows.map((r) => {
      const entry = this.rowToEntry(r);
      if (!includeImages) entry.imageDataUrl = '';
      return entry;
    });
  }

  delete(id: string): boolean {
    const res = this.store.db.prepare('DELETE FROM visual_memories WHERE id=?').run(id);
    return Number(res.changes ?? 0) > 0;
  }

  async backfillMissingVectors(
    batchLimit = 6,
    signal?: AbortSignal,
    allowWarm = false,
  ): Promise<number> {
    const emb = this.embedding;
    if (!emb) return 0;
    const state = emb.status().state;
    if (state === 'unavailable' || (!allowWarm && state !== 'ready')) return 0;
    const missing = this.store.db
      .prepare(
        'SELECT id, package, title, caption, tags FROM visual_memories WHERE vector IS NULL OR modelKey<>? ORDER BY at DESC LIMIT ?',
      )
      .all(emb.modelKey, Math.max(1, Math.min(24, batchLimit))) as Array<Record<string, any>>;
    if (!missing.length) return 0;
    const texts = missing.map((r) => {
      let tags = '';
      try {
        const parsed = JSON.parse(String(r.tags ?? '[]'));
        if (Array.isArray(parsed)) tags = parsed.join(' ');
      } catch {}
      return `${String(r.title ?? '')} ${String(r.caption ?? '')} ${tags} ${String(r.package ?? '')}`
        .trim()
        .slice(0, 320);
    });
    try {
      const vecs = await emb.embed(texts, signal, 'passage');
      if (!Array.isArray(vecs) || vecs.length !== missing.length) return 0;
      let updated = 0;
      for (let i = 0; i < missing.length; i++) {
        const vec = vecs[i];
        if (!Array.isArray(vec) || vec.length !== emb.dimensions) continue;
        const vecBuf = Buffer.from(Float32Array.from(vec).buffer);
        this.store.db
          .prepare('UPDATE visual_memories SET modelKey=?, vector=? WHERE id=?')
          .run(emb.modelKey, vecBuf, missing[i].id);
        updated++;
      }
      return updated;
    } catch {
      return 0;
    }
  }

  async search(
    query: string,
    options: { package?: string; limit?: number; signal?: AbortSignal } = {},
  ): Promise<VisualMemoryHit[]> {
    // Lazily vectorize any visual memories saved before the local embedding worker became ready.
    await this.backfillMissingVectors(8, options.signal, false).catch(() => {});
    const q = redact(String(query ?? '')).trim();
    const limit = Math.max(1, Math.min(12, options.limit ?? 4));
    const rows = this.store.db
      .prepare('SELECT * FROM visual_memories ORDER BY at DESC LIMIT ?')
      .all(MAX_VISUAL_MEMORIES) as Array<Record<string, any>>;
    if (!rows.length) return [];
    if (!q) {
      return rows.slice(0, limit).map((r) => ({ ...this.rowToEntry(r), score: 0.5 }));
    }

    const qTerms = extractTerms(q);
    const qEmb = await this.tryEmbed(q, 'query', options.signal);
    const scored: VisualMemoryHit[] = [];
    for (const r of rows) {
      const entry = this.rowToEntry(r);
      const haystack = `${entry.title} ${entry.caption} ${entry.tags.join(' ')} ${entry.mood} ${entry.package}`.toLowerCase();
      let lexicalHits = 0;
      for (const t of qTerms) {
        if (haystack.includes(t)) lexicalHits++;
      }
      const lexicalScore = qTerms.length ? lexicalHits / Math.min(qTerms.length, 8) : 0;

      let semanticScore = 0;
      if (qEmb && r.vector && String(r.modelKey ?? '') === qEmb.modelKey) {
        const rawBuf = r.vector as Uint8Array;
        const floatVec = new Float32Array(
          rawBuf.buffer,
          rawBuf.byteOffset,
          Math.floor(rawBuf.byteLength / 4),
        );
        semanticScore = Math.max(0, cosineSimilarity(qEmb.vec, floatVec));
      }

      const pkgBoost = options.package && entry.package === options.package ? 0.12 : 0;
      const total = lexicalScore * 0.55 + semanticScore * 0.55 + pkgBoost;
      if (lexicalHits > 0 || semanticScore >= 0.62) {
        scored.push({ ...entry, score: Math.round(total * 1000) / 1000 });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit);
  }
}
