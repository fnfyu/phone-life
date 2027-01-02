import { createHash, randomUUID } from 'node:crypto';
import { extractAttentionTerms, type AssociationSpark } from './attention-state.js';
import { readCognitiveGraph } from './cognitive-graph.js';
import {
  cognitionDefaults,
  type CognitionConfig,
  type CognitionContext,
  type CognitiveHit,
  type CognitiveNode,
  type CognitiveProposal,
  type Grounding,
  type MemoryGraphData,
  type MemoryGraphQuery,
  type ReflectionBatch,
} from './cognitive-types.js';
import { localMemoryDay, type LivedMoment } from './lived-memory.js';
import type { MemoryEmbeddingPort } from './memory-embedding.js';
import {
  memoryMetric,
  supportedMemoryEvidence,
  writeMemoryRecord,
  type MemoryEvidence,
} from './memory-records.js';
import { redact, type Store } from './store.js';

const DAY = 86400000;
const text = (v: unknown, n = 2400) => (typeof v === 'string' ? redact(v).trim().slice(0, n) : '');
const hash = (v: string) => createHash('sha256').update(v).digest('hex');
const bounded = (n: unknown, fallback = 0.5) =>
  typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : fallback;
const terms = (v: string) => {
  const words =
      v
        .normalize('NFKC')
        .toLowerCase()
        .match(/[\p{L}\p{N}]+/gu) ?? [],
    out = new Set(words);
  for (const w of words)
    for (const h of w.match(/\p{Script=Han}+/gu) ?? [])
      for (let i = 0; i < h.length - 1 && out.size < 128; i++) out.add(h.slice(i, i + 2));
  return [...out];
};
const lexicalPrepared = (t: readonly string[], lowerBody: string) => {
  if (!t.length) return 0;
  let hits = 0;
  for (let i = 0; i < t.length; i++) if (lowerBody.includes(t[i])) hits++;
  return hits / Math.sqrt(t.length);
};
const lexical = (a: string, b: string) =>
  lexicalPrepared(terms(a), b.normalize('NFKC').toLowerCase());
const json = (v: unknown) => JSON.stringify(v);
const table = (s: Store, name: string) =>
  !!s.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
const explicitInterestExpression = (content: string, stance: string) => {
  const normalized = content.normalize('NFKC');
  if (stance === 'negative')
    return /(?:不喜欢|讨厌|不感兴趣|没(?:有)?兴趣|不想继续|厌倦|dislike|hate|not\s+interested|don['’]?t\s+like)/i.test(
      normalized,
    );
  if (stance !== 'positive') return false;
  const stripped = normalized.replace(
    /(?:不怎么|并不怎么|并不|根本不|不太|毫不|毫无|决不|绝不|不|没(?:有)?)(?:喜欢|感兴趣|有兴趣|兴趣|好奇|想继续|热爱)|讨厌|厌倦|(?:don['’]?t|do\s+not|never|hardly)\s+(?:like|enjoy)|not\s+interested/gi,
    ' ',
  );
  return /(?:喜欢|感兴趣|有兴趣|好奇|想继续|热爱|enjoy|interested|\blike\b)/i.test(stripped);
};
const claimsUnverifiedDeliveryOrPayment = (content: string) =>
  content
    .split(/[。！？\n；，]|(?:但是|不过|然而|只是|却|但)/)
    .some((clause) => {
      const cleaned = clause.replace(/(?:不管|无论|不论)是否/g, '');
      return (
        /(?:已送达|对方已读|发送成功|已经付款|转账成功|delivery verified)/i.test(cleaned) &&
        !/(?:未|未知|不能|不确定|尚|是否|不证明|并非|没(?:有)?)/.test(cleaned)
      );
    });
interface NodeInput {
  id: string;
  kind: CognitiveNode['kind'];
  sourceType: string;
  sourceId: string;
  content: string;
  sourceKind: string;
  grounding: Grounding;
  confidence: number;
  importance: number;
  at: string;
  meta?: Record<string, any>;
  protected?: boolean;
}
interface InterestEvidence {
  day: string;
  stance: string;
  explicit: number;
  engaged: number;
  sourceId: string;
}

/** One cognitive memory module: provenance, semantic associations, revisable
 * beliefs and experience-shaped interests. It returns reference data, never
 * phone actions or permission grants; the existing single Runtime brain chooses. */
export class CognitiveMemory {
  private indexing = false;
  private lastError = '';
  private lastSync = 0;
  private queryCache = new Map<string, number[]>();
  private lastSemanticQuery?: {
    at: number;
    package: string;
    modelKey: string;
    terms: Set<string>;
    vector: number[];
  };
  private recalledIds: string[] = [];
  private indexWork = { items: 0, chars: 0 };
  private nodeById: ReturnType<Store['db']['prepare']>;
  private readonly sourcesByNodeStmt: ReturnType<Store['db']['prepare']>;
  private readonly sourcesBySourceStmt: ReturnType<Store['db']['prepare']>;
  private readonly linksByNodeStmt: ReturnType<Store['db']['prepare']>;
  private readonly dataVersionStmt: ReturnType<Store['db']['prepare']>;
  private readonly cogVerStmt: ReturnType<Store['db']['prepare']>;
  private readonly kvSyncStmt: ReturnType<Store['db']['prepare']>;
  private readonly attachedSyncTriggers = new Set<string>();
  private lastSyncSourceSig = '';
  private lastSyncForce = false;
  private syncedOnce = false;
  private syncCacheValid = false;
  private lastSyncDataVer = -1;
  private lastMemoriesInsVer = -1;
  private lastMemoriesMutVer = -1;
  private lastJournalVer = -1;
  private lastLivedMomentsVer = -1;
  private lastNotebookVer = -1;
  private lastLinksVer = -1;
  private lastKvDigest = '';
  private lastMemoryRowId = 0;
  private cachedExisting = new Map<
    string,
    { hash: string; status: string; revision: number; sourceType: string }
  >();
  private cachedTombstones = new Set<string>();
  private memoryDigestCache = new Map<
    string,
    { sig: string; content: string; evidence: string; digest: string }
  >();
  private linkedSummaryRevs = new Set<string>();
  private pendingSummaryMissing = new Map<string, Set<string>>();
  private cachedNodesLoaded = false;
  private cachedNodesDataVer = -1;
  private expectedNodeVer = 1;
  private dirtyNodeIds = new Set<string>();
  private dirtyNodesOverflow = true;
  private cachedNodesAll: Array<{
    node: CognitiveNode;
    lowerText: string;
    rawMeta: string;
    baseAtMs: number;
  }> = [];
  private cachedNodesActive: Array<{
    node: CognitiveNode;
    lowerText: string;
    rawMeta: string;
    baseAtMs: number;
  }> = [];
  private cachedNodesById = new Map<
    string,
    { node: CognitiveNode; lowerText: string; rawMeta: string; baseAtMs: number }
  >();
  private cachedVectorsKey = '';
  private cachedVectorsDataVer = -1;
  private expectedVectorVer = 1;
  private dirtyVectorsOverflow = true;
  private cachedVectors: {
    ids: string[];
    hashes: string[];
    indexById: Map<string, number>;
    count: number;
    capacity: number;
    dim: number;
    data: Float32Array;
  } | null = null;
  private cachedAccessLoaded = false;
  private cachedAccessDataVer = -1;
  private expectedAccessVer = 1;
  private dirtyAccessOverflow = true;
  private cachedAccess = new Map<string, { at: string; atMs: number; count: number }>();
  private embeddingInstance?: MemoryEmbeddingPort;
  private embeddingFactory?: () => MemoryEmbeddingPort | undefined;
  private get embedding() {
    if (!this.embeddingInstance && this.embeddingFactory)
      this.embeddingInstance = this.embeddingFactory();
    return this.embeddingInstance;
  }
  constructor(
    private readonly store: Store,
    embedding?: MemoryEmbeddingPort | (() => MemoryEmbeddingPort | undefined),
    private readonly configuration: () => CognitionConfig = () => cognitionDefaults,
    private readonly now: () => number = Date.now,
  ) {
    if (typeof embedding === 'function') this.embeddingFactory = embedding;
    else this.embeddingInstance = embedding;
    store.db
      .exec(`CREATE TABLE IF NOT EXISTS cognitive_nodes(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,kind TEXT NOT NULL,sourceType TEXT NOT NULL,sourceId TEXT NOT NULL,text TEXT NOT NULL,sourceKind TEXT NOT NULL,grounding TEXT NOT NULL,confidence REAL NOT NULL,importance REAL NOT NULL,status TEXT NOT NULL,revision INTEGER NOT NULL,at TEXT NOT NULL,updatedAt TEXT NOT NULL,hash TEXT NOT NULL,meta TEXT NOT NULL,protected INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS cognitive_nodes_kind ON cognitive_nodes(status,kind,updatedAt);
   CREATE INDEX IF NOT EXISTS cognitive_nodes_source_type ON cognitive_nodes(sourceType,grounding);
   CREATE TABLE IF NOT EXISTS cognitive_sources(nodeId TEXT NOT NULL REFERENCES cognitive_nodes(id) ON DELETE CASCADE,revision INTEGER NOT NULL,sourceId TEXT NOT NULL REFERENCES cognitive_nodes(id) ON DELETE CASCADE,sourceHash TEXT NOT NULL DEFAULT '',sourceRevision INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(nodeId,revision,sourceId));
   CREATE INDEX IF NOT EXISTS cognitive_sources_by_source ON cognitive_sources(sourceId,nodeId);
   CREATE TABLE IF NOT EXISTS cognitive_links(a TEXT NOT NULL REFERENCES cognitive_nodes(id) ON DELETE CASCADE,b TEXT NOT NULL REFERENCES cognitive_nodes(id) ON DELETE CASCADE,kind TEXT NOT NULL,weight REAL NOT NULL,reason TEXT NOT NULL,sources TEXT NOT NULL,PRIMARY KEY(a,b,kind));
   CREATE INDEX IF NOT EXISTS cognitive_links_by_b ON cognitive_links(b,weight);
   CREATE TABLE IF NOT EXISTS cognitive_vectors(nodeId TEXT NOT NULL REFERENCES cognitive_nodes(id) ON DELETE CASCADE,modelKey TEXT NOT NULL,hash TEXT NOT NULL,dimensions INTEGER NOT NULL,vector BLOB NOT NULL,PRIMARY KEY(nodeId,modelKey));
   CREATE TABLE IF NOT EXISTS cognitive_versions(nodeId TEXT NOT NULL REFERENCES cognitive_nodes(id) ON DELETE CASCADE,revision INTEGER NOT NULL,text TEXT NOT NULL,at TEXT NOT NULL,actor TEXT NOT NULL,reason TEXT NOT NULL,sources TEXT NOT NULL,snapshot TEXT NOT NULL DEFAULT '{}',PRIMARY KEY(nodeId,revision));
   CREATE TABLE IF NOT EXISTS cognitive_access(nodeId TEXT PRIMARY KEY REFERENCES cognitive_nodes(id) ON DELETE CASCADE,at TEXT NOT NULL,count INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS cognitive_queue(nodeId TEXT PRIMARY KEY REFERENCES cognitive_nodes(id) ON DELETE CASCADE,hash TEXT NOT NULL,salience REAL NOT NULL,at TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS cognitive_queue_salience ON cognitive_queue(salience DESC,at);
   CREATE TABLE IF NOT EXISTS cognitive_interest_evidence(topic TEXT NOT NULL,sourceId TEXT NOT NULL REFERENCES cognitive_nodes(id) ON DELETE CASCADE,day TEXT NOT NULL,stance TEXT NOT NULL,explicit INTEGER NOT NULL,engaged INTEGER NOT NULL,sourceHash TEXT NOT NULL DEFAULT '',PRIMARY KEY(topic,sourceId));
   CREATE TABLE IF NOT EXISTS cognitive_tombstones(id TEXT PRIMARY KEY,at TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS cognitive_reflections(id TEXT PRIMARY KEY,at TEXT NOT NULL,status TEXT NOT NULL,sourceIds TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS cognitive_suggestions(id TEXT PRIMARY KEY,title TEXT NOT NULL,reason TEXT NOT NULL,sources TEXT NOT NULL,at TEXT NOT NULL);`);
    for (const [tableName, column, sql] of [
      ['cognitive_sources', 'sourceHash', "TEXT NOT NULL DEFAULT ''"],
      ['cognitive_sources', 'sourceRevision', 'INTEGER NOT NULL DEFAULT 0'],
      ['cognitive_interest_evidence', 'sourceHash', "TEXT NOT NULL DEFAULT ''"],
    ] as const)
      if (
        !(
          store.db.prepare('PRAGMA table_info(' + tableName + ')').all() as { name: string }[]
        ).some((c) => c.name === column)
      )
        store.db.exec('ALTER TABLE ' + tableName + ' ADD COLUMN ' + column + ' ' + sql);
    if (
      !(store.db.prepare('PRAGMA table_info(cognitive_versions)').all() as { name: string }[]).some(
        (c) => c.name === 'snapshot',
      )
    )
      store.db.exec(
        "ALTER TABLE cognitive_versions ADD COLUMN snapshot TEXT NOT NULL DEFAULT '{}'",
      );
    this.nodeById = store.db.prepare('SELECT * FROM cognitive_nodes WHERE id=?');
    this.sourcesByNodeStmt = store.db.prepare(
      'SELECT DISTINCT sourceId FROM cognitive_sources WHERE nodeId=? ORDER BY sourceId LIMIT 32',
    );
    this.sourcesBySourceStmt = store.db.prepare(
      "SELECT DISTINCT n.id,n.revision,n.status FROM cognitive_sources s JOIN cognitive_nodes n ON n.id=s.nodeId WHERE s.sourceId=? ORDER BY CASE n.status WHEN 'active' THEN 0 WHEN 'contested' THEN 1 ELSE 2 END,n.revision DESC LIMIT 8",
    );
    this.linksByNodeStmt = store.db.prepare(
      "SELECT a,b,weight FROM (SELECT a,b,weight FROM cognitive_links WHERE a=? AND weight>0 AND kind IN ('related','causal','about-person','about-topic','supersedes') UNION ALL SELECT a,b,weight FROM cognitive_links WHERE b=? AND weight>0 AND kind IN ('related','causal','about-person','about-topic','supersedes')) ORDER BY weight DESC LIMIT 8",
    );
    store.db.exec(`CREATE TEMP TABLE IF NOT EXISTS _cog_ver(k TEXT PRIMARY KEY,v INTEGER NOT NULL);
    INSERT OR IGNORE INTO temp._cog_ver VALUES('nodes',1),('vectors',1),('sources',1),('memories_ins',1),('memories_mut',1),('journal',1),('lived_moments',1),('notebook_documents',1),('access',1),('links',1);
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_nodes_ins AFTER INSERT ON cognitive_nodes BEGIN UPDATE _cog_ver SET v=v+1 WHERE k='nodes'; END;
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_nodes_upd AFTER UPDATE ON cognitive_nodes BEGIN UPDATE _cog_ver SET v=v+1 WHERE k='nodes'; END;
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_nodes_del AFTER DELETE ON cognitive_nodes BEGIN UPDATE _cog_ver SET v=v+1 WHERE k='nodes'; END;
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_vectors_ins AFTER INSERT ON cognitive_vectors BEGIN UPDATE _cog_ver SET v=v+1 WHERE k='vectors'; END;
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_vectors_upd AFTER UPDATE ON cognitive_vectors BEGIN UPDATE _cog_ver SET v=v+1 WHERE k='vectors'; END;
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_vectors_del AFTER DELETE ON cognitive_vectors BEGIN UPDATE _cog_ver SET v=v+1 WHERE k='vectors'; END;
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_mem_ins AFTER INSERT ON memories BEGIN UPDATE _cog_ver SET v=v+1 WHERE k IN ('sources','memories_ins'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_mem_upd AFTER UPDATE ON memories BEGIN UPDATE _cog_ver SET v=v+1 WHERE k IN ('sources','memories_mut'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_mem_del AFTER DELETE ON memories BEGIN UPDATE _cog_ver SET v=v+1 WHERE k IN ('sources','memories_mut'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_jrn_ins AFTER INSERT ON journal BEGIN UPDATE _cog_ver SET v=v+1 WHERE k IN ('sources','journal'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_jrn_upd AFTER UPDATE ON journal BEGIN UPDATE _cog_ver SET v=v+1 WHERE k IN ('sources','journal'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_jrn_del AFTER DELETE ON journal BEGIN UPDATE _cog_ver SET v=v+1 WHERE k IN ('sources','journal'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_tmb_ins AFTER INSERT ON cognitive_tombstones BEGIN UPDATE _cog_ver SET v=v+1 WHERE k='sources'; END;
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_tmb_del AFTER DELETE ON cognitive_tombstones BEGIN UPDATE _cog_ver SET v=v+1 WHERE k='sources'; END;
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_lnk_ins AFTER INSERT ON cognitive_links BEGIN UPDATE _cog_ver SET v=v+1 WHERE k IN ('sources','links'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_lnk_upd AFTER UPDATE ON cognitive_links BEGIN UPDATE _cog_ver SET v=v+1 WHERE k IN ('sources','links'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_lnk_del AFTER DELETE ON cognitive_links BEGIN UPDATE _cog_ver SET v=v+1 WHERE k IN ('sources','links'); END;
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_acc_ins AFTER INSERT ON cognitive_access BEGIN UPDATE _cog_ver SET v=v+1 WHERE k='access'; END;
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_acc_upd AFTER UPDATE ON cognitive_access BEGIN UPDATE _cog_ver SET v=v+1 WHERE k='access'; END;
    CREATE TEMP TRIGGER IF NOT EXISTS _cog_acc_del AFTER DELETE ON cognitive_access BEGIN UPDATE _cog_ver SET v=v+1 WHERE k='access'; END;`);
    this.dataVersionStmt = store.db.prepare('PRAGMA data_version');
    this.cogVerStmt = store.db.prepare('SELECT v FROM temp._cog_ver WHERE k=?');
    this.kvSyncStmt = store.db.prepare(
      "SELECT key,value FROM kv WHERE key IN ('companionPeople','proceduralExperiences','experienceTips','conversations') ORDER BY key",
    );
    this.expectedNodeVer = this.cogVer('nodes');
    this.expectedVectorVer = this.cogVer('vectors');
    this.expectedAccessVer = this.cogVer('access');
    for (const r of store.db
      .prepare(
        "SELECT DISTINCT s.sourceId FROM cognitive_sources s JOIN cognitive_nodes n ON n.id=s.nodeId WHERE s.revision=n.revision AND n.sourceType='derived' AND s.sourceHash=''",
      )
      .all() as { sourceId: string }[]) {
      const source = this.get(r.sourceId);
      if (source) this.invalidateDependents(source.id, source.hash);
    }
    for (const [column, type] of Object.entries({
      payload: 'TEXT',
      result: 'TEXT',
      checkpoint: 'TEXT',
      kind: "TEXT NOT NULL DEFAULT 'cognition'",
      attempts: 'INTEGER NOT NULL DEFAULT 0',
      leaseUntil: 'INTEGER NOT NULL DEFAULT 0',
    }))
      if (
        !(
          store.db.prepare('PRAGMA table_info(cognitive_reflections)').all() as { name: string }[]
        ).some((row) => row.name === column)
      )
        store.db.exec('ALTER TABLE cognitive_reflections ADD COLUMN ' + column + ' ' + type);
    store.db.exec(
      "UPDATE cognitive_reflections SET status=CASE WHEN result IS NULL THEN 'deferred' ELSE 'prepared' END,leaseUntil=0,checkpoint='interrupted' WHERE status='running'; UPDATE cognitive_reflections SET status='superseded',checkpoint='legacy-sources-retained' WHERE status='deferred' AND payload IS NULL",
    );
    this.recoverPrepared();
  }
  enabled() {
    return this.configuration().enabled;
  }
  private cogVer(key: string): number {
    return (this.cogVerStmt.get(key) as { v: number } | undefined)?.v ?? 0;
  }
  private dataVersion(): number {
    return (this.dataVersionStmt.get() as { data_version: number }).data_version;
  }
  private noteNodeWrite(id: string, changes: number | bigint) {
    const count = Number(changes);
    if (count > 0) this.expectedNodeVer += count;
    if (this.cachedNodesLoaded && !this.dirtyNodesOverflow) {
      if (this.dirtyNodeIds.size < 64) this.dirtyNodeIds.add(id);
      else this.dirtyNodesOverflow = true;
    }
  }
  private invalidateNodeCache() {
    this.dirtyNodesOverflow = true;
    this.dirtyNodeIds.clear();
  }
  private invalidateVectorCache() {
    this.dirtyVectorsOverflow = true;
  }
  private invalidateSyncCache() {
    this.syncCacheValid = false;
    this.syncedOnce = false;
    this.lastSyncSourceSig = '';
    this.cachedExisting.clear();
    this.cachedTombstones.clear();
    this.invalidateNodeCache();
    this.invalidateVectorCache();
    this.dirtyAccessOverflow = true;
  }
  private patchVectorHash(nodeId: string, oldHash: string, newHash: string, changes: number) {
    this.expectedVectorVer += changes;
    if (!this.cachedVectors || this.dirtyVectorsOverflow) return;
    const idx = this.cachedVectors.indexById.get(nodeId);
    if (idx !== undefined && this.cachedVectors.hashes[idx] === oldHash) {
      this.cachedVectors.hashes[idx] = newHash;
    }
  }
  private upsertCachedVector(nodeId: string, nodeHash: string, vec: Float32Array) {
    const cache = this.cachedVectors;
    if (!cache || this.dirtyVectorsOverflow || vec.length !== cache.dim) return;
    const existingIdx = cache.indexById.get(nodeId);
    if (existingIdx !== undefined) {
      cache.hashes[existingIdx] = nodeHash;
      cache.data.set(vec, existingIdx * cache.dim);
      return;
    }
    if (cache.count >= cache.capacity) {
      const nextCap = Math.max(cache.capacity + 64, Math.ceil(cache.capacity * 1.25));
      const nextData = new Float32Array(nextCap * cache.dim);
      nextData.set(cache.data.subarray(0, cache.count * cache.dim));
      cache.data = nextData;
      cache.capacity = nextCap;
    }
    const idx = cache.count++;
    cache.ids[idx] = nodeId;
    cache.hashes[idx] = nodeHash;
    cache.indexById.set(nodeId, idx);
    cache.data.set(vec, idx * cache.dim);
  }
  private loadAccessMap(): Map<string, { at: string; atMs: number; count: number }> {
    const ver = this.cogVer('access');
    const dv = this.dataVersion();
    if (
      this.cachedAccessLoaded &&
      !this.dirtyAccessOverflow &&
      dv === this.cachedAccessDataVer &&
      ver === this.expectedAccessVer
    ) {
      return this.cachedAccess;
    }
    const rows = this.store.db
      .prepare('SELECT nodeId,at,count FROM cognitive_access')
      .all() as Array<{ nodeId: string; at: string; count: number }>;
    this.cachedAccess = new Map(
      rows.map((r) => [r.nodeId, { at: r.at, atMs: Date.parse(r.at), count: r.count }]),
    );
    this.cachedAccessLoaded = true;
    this.cachedAccessDataVer = dv;
    this.expectedAccessVer = ver;
    this.dirtyAccessOverflow = false;
    return this.cachedAccess;
  }
  lastQueryVector(): {
    package: string;
    terms: ReadonlySet<string>;
    vector: readonly number[];
    at: number;
  } | null {
    const q = this.lastSemanticQuery;
    if (!q) return null;
    return { package: q.package, terms: q.terms, vector: q.vector, at: q.at };
  }
  private ensureOptionalSyncTriggers() {
    for (const tbl of ['lived_moments', 'notebook_documents'] as const) {
      if (this.attachedSyncTriggers.has(tbl)) continue;
      if (!table(this.store, tbl)) continue;
      this.store.db.exec(
        `CREATE TEMP TRIGGER IF NOT EXISTS _cog_${tbl}_ins AFTER INSERT ON ${tbl} BEGIN UPDATE _cog_ver SET v=v+1 WHERE k IN ('sources','${tbl}'); END;
         CREATE TEMP TRIGGER IF NOT EXISTS _cog_${tbl}_upd AFTER UPDATE ON ${tbl} BEGIN UPDATE _cog_ver SET v=v+1 WHERE k IN ('sources','${tbl}'); END;
         CREATE TEMP TRIGGER IF NOT EXISTS _cog_${tbl}_del AFTER DELETE ON ${tbl} BEGIN UPDATE _cog_ver SET v=v+1 WHERE k IN ('sources','${tbl}'); END;`,
      );
      this.attachedSyncTriggers.add(tbl);
      // Table just appeared; force a resync this turn.
      this.lastSyncSourceSig = '';
      this.syncCacheValid = false;
    }
  }
  private syncSourceSig(kvDigestOverride?: string): string {
    this.ensureOptionalSyncTriggers();
    const srcVer = this.cogVer('sources');
    const nodeVer = this.cogVer('nodes');
    const dv = this.dataVersion();
    const kvDigest = kvDigestOverride ?? this.computeKvDigest();
    return `${srcVer}:${nodeVer}:${dv}:${this.attachedSyncTriggers.size}:${kvDigest}`;
  }
  private computeKvDigest(): string {
    const kvRows = this.kvSyncStmt.all() as Array<{ key: string; value: string }>;
    return kvRows.length ? hash(kvRows.map((r) => `${r.key}:${r.value}`).join('\0')) : 'empty';
  }
  private loadActiveNodes() {
    const ver = this.cogVer('nodes');
    const dv = this.dataVersion();
    if (
      this.cachedNodesLoaded &&
      !this.dirtyNodesOverflow &&
      dv === this.cachedNodesDataVer &&
      ver === this.expectedNodeVer
    ) {
      if (this.dirtyNodeIds.size === 0) {
        return {
          all: this.cachedNodesAll,
          active: this.cachedNodesActive,
          byId: this.cachedNodesById,
        };
      }
      if (this.dirtyNodeIds.size <= 64) {
        for (const id of this.dirtyNodeIds) {
          const r = this.nodeById.get(id) as any;
          if (!r || (r.status !== 'active' && r.status !== 'contested')) {
            this.cachedNodesById.delete(id);
          } else {
            const node = { ...r, meta: JSON.parse(r.meta), protected: !!r.protected } as CognitiveNode;
            this.cachedNodesById.set(id, {
              node,
              lowerText: node.text.normalize('NFKC').toLowerCase(),
              rawMeta: r.meta,
              baseAtMs: Date.parse(
                node.sourceType === 'derived' ? node.updatedAt : (node.meta.sourceUpdatedAt ?? node.at),
              ),
            });
          }
        }
        const all: Array<{
          node: CognitiveNode;
          lowerText: string;
          rawMeta: string;
          baseAtMs: number;
        }> = [];
        const active: Array<{
          node: CognitiveNode;
          lowerText: string;
          rawMeta: string;
          baseAtMs: number;
        }> = [];
        for (const entry of this.cachedNodesById.values()) {
          all.push(entry);
          if (entry.node.status === 'active') active.push(entry);
        }
        this.cachedNodesAll = all;
        this.cachedNodesActive = active;
        this.dirtyNodeIds.clear();
        return { all, active, byId: this.cachedNodesById };
      }
    }
    const prevById = this.cachedNodesById;
    const rows = this.store.db
      .prepare("SELECT * FROM cognitive_nodes WHERE status IN ('active','contested')")
      .all() as any[];
    const all: Array<{
      node: CognitiveNode;
      lowerText: string;
      rawMeta: string;
      baseAtMs: number;
    }> = [];
    const active: Array<{
      node: CognitiveNode;
      lowerText: string;
      rawMeta: string;
      baseAtMs: number;
    }> = [];
    const byId = new Map<
      string,
      { node: CognitiveNode; lowerText: string; rawMeta: string; baseAtMs: number }
    >();
    for (const r of rows) {
      const prev = prevById.get(r.id);
      let entry: { node: CognitiveNode; lowerText: string; rawMeta: string; baseAtMs: number };
      if (
        prev &&
        prev.node.hash === r.hash &&
        prev.node.text === r.text &&
        prev.node.status === r.status &&
        prev.node.updatedAt === r.updatedAt &&
        prev.node.at === r.at &&
        prev.node.importance === r.importance &&
        prev.node.confidence === r.confidence &&
        prev.rawMeta === r.meta
      ) {
        entry = prev;
      } else {
        const node = { ...r, meta: JSON.parse(r.meta), protected: !!r.protected } as CognitiveNode;
        entry = {
          node,
          lowerText: node.text.normalize('NFKC').toLowerCase(),
          rawMeta: r.meta,
          baseAtMs: Date.parse(
            node.sourceType === 'derived' ? node.updatedAt : (node.meta.sourceUpdatedAt ?? node.at),
          ),
        };
      }
      all.push(entry);
      if (entry.node.status === 'active') active.push(entry);
      byId.set(entry.node.id, entry);
    }
    this.cachedNodesLoaded = true;
    this.cachedNodesDataVer = dv;
    this.expectedNodeVer = ver;
    this.dirtyNodeIds.clear();
    this.dirtyNodesOverflow = false;
    this.cachedNodesAll = all;
    this.cachedNodesActive = active;
    this.cachedNodesById = byId;
    return { all, active, byId };
  }
  private scoreSemantic(
    modelKey: string,
    queryVec: readonly number[],
    activeOnly: boolean,
  ): { scores: Map<string, number>; totalRows: number } {
    // Key vector cache strictly on cognitive_vectors version + data_version so incremental
    // node/vector appends avoid re-copying 20k+ BLOB embeddings from SQLite on every turn.
    const ver = this.cogVer('vectors');
    const dv = this.dataVersion();
    const cacheFresh =
      this.cachedVectors !== null &&
      this.cachedVectorsKey === modelKey &&
      !this.dirtyVectorsOverflow &&
      dv === this.cachedVectorsDataVer &&
      ver === this.expectedVectorVer;
    if (!cacheFresh) {
      const rows = this.store.db
        .prepare(
          'SELECT nodeId,hash,vector,dimensions FROM cognitive_vectors WHERE modelKey=?',
        )
        .all(modelKey) as Array<{
        nodeId: string;
        hash: string;
        vector: Uint8Array;
        dimensions: number;
      }>;
      const dim = rows.length ? rows[0].dimensions : 0;
      const validRows = dim > 0 ? rows.filter((r) => r.dimensions === dim) : [];
      const count = validRows.length;
      const capacity = count > 0 ? Math.max(count + 64, Math.ceil(count * 1.25)) : 0;
      const ids: string[] = new Array(count);
      const hashes: string[] = new Array(count);
      const indexById = new Map<string, number>();
      const data = new Float32Array(capacity * dim);
      const dataBytes = new Uint8Array(data.buffer);
      const rowByteLen = dim * 4;
      for (let i = 0; i < count; i++) {
        const r = validRows[i];
        ids[i] = r.nodeId;
        hashes[i] = r.hash;
        indexById.set(r.nodeId, i);
        const src = r.vector;
        if (src.byteLength >= rowByteLen) {
          dataBytes.set(src.subarray(0, rowByteLen), i * rowByteLen);
        }
      }
      this.cachedVectorsKey = modelKey;
      this.cachedVectorsDataVer = dv;
      this.expectedVectorVer = ver;
      this.dirtyVectorsOverflow = false;
      this.cachedVectors = { ids, hashes, indexById, count, capacity, dim, data };
    }
    const cache = this.cachedVectors!;
    const scores = new Map<string, number>();
    if (!cache.count || cache.dim !== queryVec.length) {
      return { scores, totalRows: 0 };
    }
    const { byId } = this.loadActiveNodes();
    const { ids, hashes, count, dim, data } = cache;
    const qVec = Float32Array.from(queryVec);
    let totalRows = 0;
    for (let idx = 0; idx < count; idx++) {
      const id = ids[idx];
      const nodeEntry = byId.get(id);
      if (!nodeEntry || nodeEntry.node.hash !== hashes[idx]) continue;
      if (activeOnly && nodeEntry.node.status !== 'active') continue;
      totalRows++;
      const base = idx * dim;
      let dot = 0;
      for (let j = 0; j < dim; j++) dot += data[base + j] * qVec[j];
      if (Number.isFinite(dot) && dot > 0) scores.set(id, dot > 1 ? 1 : dot);
    }
    return { scores, totalRows };
  }
  private get(id: string): CognitiveNode | undefined {
    const r = this.nodeById.get(id) as any;
    return r ? { ...r, meta: JSON.parse(r.meta), protected: !!r.protected } : undefined;
  }
  private putSource(
    v: NodeInput,
    syncState?: {
      tombstones: Set<string>;
      existing: Map<string, { hash: string; status: string; revision: number; sourceType: string }>;
      mutated: boolean;
    },
  ): string | undefined {
    if (
      syncState
        ? syncState.tombstones.has(v.id)
        : this.store.db.prepare('SELECT 1 FROM cognitive_tombstones WHERE id=?').get(v.id)
    )
      return undefined;
    const content = text(v.content, 5000);
    if (!content) return undefined;
    const meta = v.meta ?? {},
      digest = hash(json([content, v.sourceKind, v.grounding, v.confidence, meta]));
    if (syncState) {
      const existing = syncState.existing.get(v.id);
      if (existing?.hash === digest) return digest;
    }
    const old = this.get(v.id);
    if (old?.hash === digest) return digest;
    if (syncState) syncState.mutated = true;
    const revision = (old?.revision ?? 0) + 1,
      at = new Date(this.now()).toISOString();
    const nodeWrite = this.store.db
      .prepare(
        `INSERT INTO cognitive_nodes(id,kind,sourceType,sourceId,text,sourceKind,grounding,confidence,importance,status,revision,at,updatedAt,hash,meta,protected) VALUES(?,?,?,?,?,?,?,?,?,'active',?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET text=excluded.text,sourceKind=excluded.sourceKind,grounding=excluded.grounding,confidence=excluded.confidence,importance=excluded.importance,revision=excluded.revision,updatedAt=excluded.updatedAt,hash=excluded.hash,meta=excluded.meta,protected=excluded.protected,status='active'`,
      )
      .run(
        v.id,
        v.kind,
        v.sourceType,
        v.sourceId,
        content,
        v.sourceKind,
        v.grounding,
        bounded(v.confidence),
        bounded(v.importance),
        revision,
        v.at || at,
        at,
        digest,
        json(meta),
        v.protected ? 1 : 0,
      );
    this.noteNodeWrite(v.id, nodeWrite.changes);
    const novelty = old?.text === content.trim() ? 0.15 : 0.55;
    const goal = this.store.activeGoal()?.title ?? '';
    const relevant = goal ? Math.min(0.25, lexical(goal, content) * 0.05) : 0;
    const affect = /感动|好奇|开心|难过|喜欢|不喜欢|有趣|在意/.test(content) ? 0.1 : 0;
    const salient = Math.min(
      1,
      novelty + v.importance * 0.3 + relevant + affect + (meta.engaged ? 0.15 : 0),
    );
    this.store.db
      .prepare(
        'INSERT INTO cognitive_versions(nodeId,revision,text,at,actor,reason,sources,snapshot) VALUES(?,?,?,?,?,?,?,?)',
      )
      .run(
        v.id,
        revision,
        content,
        at,
        'source',
        `选择性编码：新颖性 ${novelty}，目标关联 ${relevant.toFixed(2)}，情绪/评价文字线索 ${affect}；不是情绪体验或事实证明`,
        json(meta.sourceRefs ?? []),
        json({
          kind: v.kind,
          sourceKind: v.sourceKind,
          sourceType: v.sourceType,
          sourceId: v.sourceId,
          grounding: v.grounding,
          confidence: bounded(v.confidence),
          importance: bounded(v.importance),
          meta: { ...this.metaView(meta), originalEvidence: text(meta.originalEvidence, 2000) },
        }),
      );
    this.store.db
      .prepare(
        'INSERT INTO cognitive_queue VALUES(?,?,?,?) ON CONFLICT(nodeId) DO UPDATE SET hash=excluded.hash,salience=excluded.salience,at=excluded.at',
      )
      .run(v.id, digest, salient, at);
    if (old) {
      if (
        old.text !== content ||
        old.grounding !== v.grounding ||
        old.sourceKind !== v.sourceKind ||
        bounded(v.confidence) < old.confidence
      )
        this.invalidateDependents(v.id, digest);
      else {
        const vecUpd = this.store.db
          .prepare('UPDATE cognitive_vectors SET hash=? WHERE nodeId=? AND hash=?')
          .run(digest, v.id, old.hash);
        if (Number(vecUpd.changes) > 0) {
          this.patchVectorHash(v.id, old.hash, digest, Number(vecUpd.changes));
        }
        this.store.db
          .prepare(
            'UPDATE cognitive_interest_evidence SET sourceHash=? WHERE sourceId=? AND sourceHash=?',
          )
          .run(digest, v.id, old.hash);
        this.store.db
          .prepare(
            'UPDATE cognitive_sources SET sourceHash=?,sourceRevision=? WHERE sourceId=? AND sourceHash=?',
          )
          .run(digest, revision, v.id, old.hash);
      }
    }
    const entryMeta = { hash: digest, status: 'active', revision, sourceType: v.sourceType };
    if (syncState) syncState.existing.set(v.id, entryMeta);
    else if (this.syncCacheValid) this.cachedExisting.set(v.id, entryMeta);
    return digest;
  }
  private invalidateDependents(sourceId: string, sourceHash: string, force = false) {
    const queue = [{ id: sourceId, hash: sourceHash, force }],
      seen = new Set<string>();
    while (queue.length) {
      const source = queue.shift()!;
      if (seen.has(source.id)) continue;
      seen.add(source.id);
      const children = this.store.db
        .prepare(
          "SELECT DISTINCT n.id FROM cognitive_sources s JOIN cognitive_nodes n ON n.id=s.nodeId WHERE s.sourceId=? AND s.revision=n.revision AND n.sourceType='derived' AND (?=1 OR s.sourceHash<>?)",
        )
        .all(source.id, source.force ? 1 : 0, source.hash) as { id: string }[];
      for (const r of children) {
        if (r.id === source.id) continue;
        const n = this.get(r.id)!;
        const marker = source.force ? source.hash + ':status' : source.hash;
        if (n.meta.changedSources?.[source.id] === marker) continue;
        const meta = {
            ...n.meta,
            sourceChanged: true,
            changedSources: { ...n.meta.changedSources, [source.id]: marker },
          },
          revision = n.revision + 1,
          at = new Date(this.now()).toISOString(),
          digest = hash(json([n.text, meta, revision]));
        const archUpd = this.store.db
          .prepare(
            "UPDATE cognitive_nodes SET status='archived',revision=?,hash=?,meta=? WHERE id=?",
          )
          .run(revision, digest, json(meta), n.id);
        this.noteNodeWrite(n.id, archUpd.changes);
        if (this.syncCacheValid) {
          this.cachedExisting.set(n.id, {
            hash: digest,
            status: 'archived',
            revision,
            sourceType: n.sourceType,
          });
        }
        this.store.db
          .prepare(
            'INSERT OR IGNORE INTO cognitive_sources(nodeId,revision,sourceId,sourceHash,sourceRevision) SELECT nodeId,?,sourceId,sourceHash,sourceRevision FROM cognitive_sources WHERE nodeId=? AND revision=?',
          )
          .run(revision, n.id, n.revision);
        this.store.db
          .prepare(
            'INSERT INTO cognitive_versions(nodeId,revision,text,at,actor,reason,sources,snapshot) VALUES(?,?,?,?,?,?,?,?)',
          )
          .run(
            n.id,
            revision,
            n.text,
            at,
            'source-change',
            '来源版本已变化或原绑定未记录；旧理解撤出当前召回，等待重新核对',
            json(this.sources(n.id)),
            json({
              status: 'archived',
              grounding: n.grounding,
              confidence: n.confidence,
              meta: this.metaView(meta),
            }),
          );
        this.store.db
          .prepare('INSERT OR REPLACE INTO cognitive_queue VALUES(?,?,?,?)')
          .run(n.id, digest, 1, at);
        queue.push({ id: n.id, hash: digest, force: false });
      }
    }
    for (const l of this.store.db
      .prepare('SELECT a,b,kind,reason,sources FROM cognitive_links WHERE weight>0')
      .all() as any[])
      if ((JSON.parse(l.sources) as string[]).some((id) => seen.has(id)))
        this.store.db
          .prepare('UPDATE cognitive_links SET weight=0,reason=? WHERE a=? AND b=? AND kind=?')
          .run('来源已变化；历史关联待重看：' + text(l.reason, 160), l.a, l.b, l.kind);
    for (const s of this.store.db
      .prepare('SELECT id,sources FROM cognitive_suggestions')
      .all() as any[])
      if ((JSON.parse(s.sources) as string[]).some((id) => seen.has(id)))
        this.store.db.prepare('DELETE FROM cognitive_suggestions WHERE id=?').run(s.id);
  }
  synchronize(force = false) {
    if (!this.enabled() && !force) return;
    const kvDigest = this.computeKvDigest();
    const currentSourceSig = this.syncSourceSig(kvDigest);
    if (
      this.syncedOnce &&
      this.lastSyncSourceSig === currentSourceSig &&
      (!force || this.lastSyncForce)
    ) {
      this.lastSync = this.now();
      return;
    }
    const dv = this.dataVersion();
    const nodeVer = this.cogVer('nodes');
    const memoriesInsVer = this.cogVer('memories_ins');
    const memoriesMutVer = this.cogVer('memories_mut');
    const journalVer = this.cogVer('journal');
    const livedMomentsVer = this.cogVer('lived_moments');
    const notebookVer = this.cogVer('notebook_documents');
    const linksVer = this.cogVer('links');
    const hasNotebookTable = table(this.store, 'notebook_documents');
    const hasLivedTable = table(this.store, 'lived_moments');
    const fullScan =
      force ||
      !this.syncCacheValid ||
      dv !== this.lastSyncDataVer ||
      nodeVer !== this.expectedNodeVer;
    const memFullScan = fullScan || memoriesMutVer !== this.lastMemoriesMutVer;
    const memIncScan = !memFullScan && memoriesInsVer !== this.lastMemoriesInsVer;
    const journalScan = fullScan || journalVer !== this.lastJournalVer;
    const kvScan = fullScan || kvDigest !== this.lastKvDigest;
    const notebookScan = hasNotebookTable && (fullScan || notebookVer !== this.lastNotebookVer);
    const livedScan = hasLivedTable && (fullScan || livedMomentsVer !== this.lastLivedMomentsVer);
    const linksChanged = fullScan || linksVer !== this.lastLinksVer;
    this.store.db.exec('SAVEPOINT cog_sync');
    try {
      let existing: Map<
        string,
        { hash: string; status: string; revision: number; sourceType: string }
      >;
      let tombstones: Set<string>;
      const existingByType = new Map<string, string[]>();
      if (fullScan) {
        const existingRows = this.store.db
          .prepare('SELECT id,hash,status,revision,sourceType FROM cognitive_nodes')
          .all() as Array<{
          id: string;
          hash: string;
          status: string;
          revision: number;
          sourceType: string;
        }>;
        existing = new Map();
        for (const r of existingRows) {
          existing.set(r.id, {
            hash: r.hash,
            status: r.status,
            revision: r.revision,
            sourceType: r.sourceType,
          });
        }
        tombstones = new Set(
          (this.store.db.prepare('SELECT id FROM cognitive_tombstones').all() as { id: string }[]).map(
            (r) => r.id,
          ),
        );
        this.cachedExisting = existing;
        this.cachedTombstones = tombstones;
      } else {
        existing = this.cachedExisting;
        tombstones = this.cachedTombstones;
      }
      const needDeletionMap = memFullScan || journalScan || kvScan || notebookScan;
      if (needDeletionMap) {
        for (const [id, meta] of existing) {
          const list = existingByType.get(meta.sourceType);
          if (list) list.push(id);
          else existingByType.set(meta.sourceType, [id]);
        }
      }
      const syncState = { tombstones, existing, mutated: false };
      const seen = new Map<string, Set<string>>();
      const scannedTypes = new Set<string>();
      const rememberSource = (v: NodeInput) => {
        const group = seen.get(v.sourceType) ?? new Set<string>();
        group.add(v.id);
        seen.set(v.sourceType, group);
        const before = existing.get(v.id);
        const digest = this.putSource(v, syncState);
        if (v.meta?.memoryStatus === 'archived') {
          const after = existing.get(v.id);
          if (after && after.status !== 'archived') {
            const arch = this.store.db
              .prepare("UPDATE cognitive_nodes SET status='archived' WHERE id=?")
              .run(v.id);
            this.noteNodeWrite(v.id, arch.changes);
            after.status = 'archived';
            syncState.mutated = true;
            if (!before || before.status !== 'archived')
              this.invalidateDependents(v.id, after.hash, true);
          }
        }
        return digest;
      };
      let newSummaryInserted = false;
      if (memFullScan || memIncScan) {
        if (memFullScan) scannedTypes.add('memory');
        const memSeen = new Set<string>();
        const memRows = memFullScan
          ? (this.store.db.prepare('SELECT rowid AS _rowid, * FROM memories').all() as any[])
          : (this.store.db
              .prepare('SELECT rowid AS _rowid, * FROM memories WHERE rowid>? ORDER BY rowid')
              .all(this.lastMemoryRowId) as any[]);
        let maxRowId = memFullScan ? 0 : this.lastMemoryRowId;
        for (const m of memRows) {
          if (typeof m._rowid === 'number' && m._rowid > maxRowId) maxRowId = m._rowid;
          const id = 'memory:' + m.id;
          memSeen.add(id);
          const sig = `${m.updatedAt}|${m.revision}|${m.status}|${m.confidence}|${m.importance}|${m.type}|${m.sourceKind ?? ''}|${m.occurredAt ?? ''}|${m.createdAt ?? ''}|${m.recordedAt ?? ''}`;
          const cached = this.memoryDigestCache.get(id);
          const existingNode = existing.get(id);
          if (
            cached &&
            cached.sig === sig &&
            cached.content === m.content &&
            cached.evidence === m.evidence &&
            existingNode?.hash === cached.digest &&
            (m.status !== 'archived' || existingNode.status === 'archived')
          ) {
            continue;
          }
          const inference =
              m.sourceKind === 'inference' ||
              ((!m.sourceKind || m.sourceKind === 'legacy') && /model inference/i.test(m.evidence)),
            browseImpression = m.evidence.startsWith('browse-impression:'),
            browsePackage = browseImpression ? m.evidence.split(':')[1] || undefined : undefined,
            summary =
              m.sourceKind === 'summary' ||
              browseImpression ||
              ((!m.sourceKind || m.sourceKind === 'legacy') &&
                /^(lived-day:|compressed evidence:)/.test(m.evidence));
          if (memIncScan && summary) newSummaryInserted = true;
          const grounding: Grounding =
            m.sourceKind === 'owner' || m.type === 'goal'
              ? 'reported'
              : m.sourceKind === 'observation'
                ? 'observed'
                : m.sourceKind === 'command'
                  ? 'command'
                  : summary
                    ? 'summary'
                    : inference
                      ? 'inferred'
                      : 'legacy';
          const digest = rememberSource({
            id,
            kind:
              m.type === 'episodic'
                ? 'episode'
                : m.type === 'procedural'
                  ? 'procedure'
                  : m.type === 'semantic'
                    ? 'note'
                    : m.type,
            sourceType: 'memory',
            sourceId: m.id,
            content: m.content,
            sourceKind:
              m.sourceKind === 'owner'
                ? 'owner-statement'
                : browseImpression
                  ? 'browse-impression'
                  : summary
                    ? 'consolidated-summary'
                    : inference
                      ? 'model-inference'
                      : 'legacy-memory',
            grounding,
            confidence: Math.min(
              m.confidence,
              m.type === 'goal' ? 1 : browseImpression ? 0.55 : summary || inference ? 0.65 : 0.75,
            ),
            importance: m.importance,
            at: m.occurredAt ?? m.createdAt,
            meta: {
              sourceUpdatedAt: m.updatedAt,
              memoryRevision: m.revision,
              memoryStatus: m.status,
              occurredAt: m.occurredAt,
              recordedAt: m.recordedAt,
              ...(browsePackage ? { package: browsePackage } : {}),
              originalEvidence: text(m.evidence, 2000),
              selfReport: m.type === 'interest' && inference,
            },
            protected: true,
          });
          if (digest) {
            this.memoryDigestCache.set(id, {
              sig,
              content: m.content,
              evidence: m.evidence,
              digest,
            });
          }
        }
        this.lastMemoryRowId = maxRowId;
        if (memFullScan && memSeen.size) seen.set('memory', memSeen);
      }
      if (journalScan) {
        scannedTypes.add('journal');
        for (const j of this.store.db.prepare('SELECT * FROM journal').all() as any[])
          rememberSource({
            id: 'journal:' + j.id,
            kind: 'episode',
            sourceType: 'journal',
            sourceId: String(j.id),
            content: j.content,
            sourceKind: 'journal-report',
            grounding: 'reported',
            confidence: 0.6,
            importance: 0.65,
            at: j.createdAt,
            meta: {
              sourceUpdatedAt: j.createdAt,
              package: j.package,
              mood: j.mood,
              goalId: j.goalId,
              selfReport: true,
            },
            protected: true,
          });
      }
      let people: ReturnType<Store['companionPeople']> | null = null;
      if (kvScan || livedScan) {
        people = this.store.companionPeople(500);
      }
      if (kvScan) {
        scannedTypes.add('person');
        scannedTypes.add('procedure');
        scannedTypes.add('tip');
        for (const p of people!)
          rememberSource({
            id: 'person:' + p.id,
            kind: 'person',
            sourceType: 'person',
            sourceId: p.id,
            content: [
              p.name,
              ...(p.traits ?? []),
              ...(p.facts ?? []),
              ...(p.topics ?? []),
              ...(p.pending ?? []),
            ].join('；'),
            sourceKind: 'person-ledger',
            grounding: 'reported',
            confidence: 0.65,
            importance: 0.85,
            at: p.firstSeenAt,
            meta: { personIds: [p.id], sourceUpdatedAt: p.lastSeenAt, selfReport: false },
            protected: true,
          });
        for (const p of this.store.get<any[]>('proceduralExperiences') ?? []) {
          const verified =
            p.outcome === 'confirmed' && p.evidenceSummary?.some((e: any) => e.status === 'verified');
          rememberSource({
            id: 'procedure:' + p.id,
            kind: 'procedure',
            sourceType: 'procedure',
            sourceId: p.id,
            content: [p.title, ...(p.steps ?? []), p.notes].join('\n'),
            sourceKind: 'verified-procedure',
            grounding: verified ? 'observed' : 'inferred',
            confidence: verified ? 0.85 : 0.5,
            importance: 0.8,
            at: p.createdAt,
            meta: {
              sourceUpdatedAt: p.updatedAt,
              package: p.package,
              verifiedProcedure: !!verified,
              evidence: p.evidenceSummary ?? [],
            },
            protected: true,
          });
        }
        for (const tip of this.store.get<any[]>('experienceTips') ?? []) {
          if (!tip || tip.status === 'retired') continue;
          rememberSource({
            id: 'tip:' + tip.id,
            kind: 'note',
            sourceType: 'tip',
            sourceId: tip.id,
            content: [tip.title, `适用情况：${tip.when}`, `做法：${tip.how}`, tip.notes]
              .filter(Boolean)
              .join('\n'),
            sourceKind: 'practical-tip',
            grounding: 'inferred',
            confidence: 0.65,
            importance: 0.75,
            at: tip.createdAt,
            meta: {
              sourceUpdatedAt: tip.updatedAt,
              ...(tip.package && tip.package !== '*' ? { package: tip.package } : {}),
              verifiedProcedure: false,
              evidence: tip.evidenceSummary ?? [],
            },
            protected: false,
          });
        }
      }
      if (notebookScan) {
        scannedTypes.add('notebook');
        for (const n of this.store.db
          .prepare(
            'SELECT * FROM notebook_documents WHERE deleted=0 AND (managed=0 OR revision<>generatedRevision)',
          )
          .all() as any[]) {
          let content = n.content,
            sourceKind = n.editor === 'external' ? 'agent-notebook' : 'owner-notebook';
          if (n.managed) {
            if (n.path.startsWith('topics/'))
              content = content.replace(
                /<!-- phone-life:links:start -->[\s\S]*?<!-- phone-life:links:end -->/g,
                '',
              );
            else if (n.generatedContent) {
              const generated = new Set(
                n.generatedContent.split(/\r?\n/).map((line: string) => line.trim()),
              );
              content = content
                .split(/\r?\n/)
                .filter((line: string) => !generated.has(line.trim()))
                .join('\n');
            } else if (sourceKind === 'owner-notebook') sourceKind = 'mixed-notebook';
          }
          const owner = sourceKind === 'owner-notebook';
          rememberSource({
            id: 'note:' + hash(n.pathKey),
            kind: 'note',
            sourceType: 'notebook',
            sourceId: n.pathKey,
            content: n.title + '\n' + content,
            sourceKind,
            grounding: owner ? 'reported' : 'inferred',
            confidence: owner ? 0.85 : 0.65,
            importance: 0.8,
            at: n.updatedAt,
            meta: {
              sourceUpdatedAt: n.updatedAt,
              path: n.path,
              sourceRevision: n.revision,
              ownerEdited: owner,
            },
            protected: true,
          });
        }
      }
      // Only bounded new + recent archive rows are decoded each turn, including
      // updates to an in-flight command whose stable sequence did not change.
      if (livedScan) {
        const cursor = this.store.get<number>('cognitiveMomentCursorV1') ?? 0;
        const old = this.store.db
          .prepare('SELECT seq,value FROM lived_moments WHERE seq>? ORDER BY seq LIMIT 128')
          .all(cursor) as any[];
        const recent = this.store.db
          .prepare('SELECT seq,value FROM lived_moments ORDER BY seq DESC LIMIT 128')
          .all() as any[];
        const convPersonById = new Map(
          this.store.conversations().map((c) => [c.id, c.personId] as const),
        );
        const peopleSet = new Set((people ?? []).map((p) => p.id));
        const recentSeqs = new Set(recent.map((r) => r.seq));
        const recentPersonLinks: Array<[string, string]> = [];
        for (const r of new Map([...old, ...recent].map((r) => [r.seq, r])).values()) {
          const m = JSON.parse(r.value) as LivedMoment,
            isAction = m.kind === 'action',
            candidate = m.threadId ? convPersonById.get(m.threadId) : undefined,
            personId = candidate && peopleSet.has(candidate) ? candidate : undefined;
          const engaged =
            isAction &&
            m.commandAcknowledged === true &&
            m.dispatched !== false &&
            m.participation === true &&
            ['watch', 'listen_media', 'read_attachment'].includes(m.actionKind ?? '');
          const engagement = engaged
            ? 'participation'
            : isAction && m.commandAcknowledged && m.dispatched !== false
              ? 'choice'
              : isAction
                ? 'attempt'
                : 'exposure';
          const passiveSwipe = isAction && m.actionKind === 'swipe' && !engaged;
          const sceneExcerpt =
            !m.messages?.length && m.kind !== 'chat-reading' && m.scene?.text
              ? text(m.scene.text, 240)
              : '';
          this.putSource(
            {
              id: 'moment:' + m.id,
              kind: 'episode',
              sourceType: 'moment',
              sourceId: m.id,
              content: json({
                at: m.at,
                title: m.title,
                action: m.actionKind,
                text: m.text,
                ...(sceneExcerpt ? { seen: sceneExcerpt } : {}),
                intent: m.reason,
                stage: m.stage,
                dispatched: m.dispatched,
                commandAcknowledged: m.commandAcknowledged,
                messages: m.messages,
                outcome: m.outcome,
                goal: m.goal,
                rest: m.rest,
                note: m.note,
              }),
              sourceKind: isAction ? 'command-record' : m.source,
              grounding: isAction
                ? 'command'
                : ['same-brain-vision', 'model-decision'].includes(m.source)
                  ? 'inferred'
                  : 'observed',
              confidence:
                isAction || m.source === 'runtime-record'
                  ? 1
                  : ['same-brain-vision', 'model-decision'].includes(m.source)
                    ? 0.6
                    : 0.75,
              importance: engaged ? 0.7 : passiveSwipe ? 0.25 : m.text ? 0.6 : 0.4,
              at: m.at,
              meta: {
                ...(m.rest ? { sourceUpdatedAt: m.rest.resumedAt ?? m.at } : {}),
                personIds: personId ? [personId] : [],
                package: m.package,
                threadId: m.threadId,
                title: m.title,
                stage: m.stage,
                dispatched: m.dispatched,
                commandAcknowledged: m.commandAcknowledged,
                actionKind: m.actionKind,
                engaged,
                participation: engaged,
                engagement,
                networkDeliveryVerified: false,
              },
              protected: true,
            },
            syncState,
          );
          if (personId && recentSeqs.has(r.seq)) {
            recentPersonLinks.push(['moment:' + m.id, 'person:' + personId]);
          }
        }
        if (old.length) this.store.set('cognitiveMomentCursorV1', Math.max(...old.map((r) => r.seq)));
        for (const [momentId, personNodeId] of recentPersonLinks) {
          if (existing.has(momentId) && existing.has(personNodeId)) {
            this.link(
              momentId,
              personNodeId,
              'about-person',
              0.8,
              '已有会话账本的人物关联，不是新的账号证明',
              [momentId, personNodeId],
            );
          }
        }
      }
      if (
        fullScan ||
        memFullScan ||
        livedScan ||
        newSummaryInserted ||
        this.pendingSummaryMissing.size > 0 ||
        (syncState.mutated && !memIncScan)
      ) {
        for (const row of this.store.db
          .prepare(
            "SELECT id,revision FROM cognitive_nodes WHERE sourceType='memory' AND grounding='summary'",
          )
          .all() as { id: string; revision: number }[]) {
          const linkKey = `${row.id}:${row.revision}`;
          if (this.linkedSummaryRevs.has(linkKey)) continue;
          const prevMissing = this.pendingSummaryMissing.get(linkKey);
          if (prevMissing) {
            let hasNew = false;
            for (const mid of prevMissing) {
              if (existing.has(mid)) {
                hasNew = true;
                break;
              }
            }
            if (!hasNew) continue;
          }
          const n = this.get(row.id)!;
          const evidence = String(n.meta.originalEvidence ?? '');
          const refs = evidence.startsWith('lived-day:')
            ? (evidence.split('sources:')[1] ?? '').split(',').map((id) => 'moment:' + id.trim())
            : evidence.startsWith('compressed evidence:')
              ? evidence
                  .slice('compressed evidence:'.length)
                  .split(',')
                  .map((id) => 'memory:' + id.trim())
              : [];
          const alreadyLinked = new Set(
            (
              this.store.db
                .prepare('SELECT sourceId FROM cognitive_sources WHERE nodeId=? AND revision=?')
                .all(row.id, row.revision) as Array<{ sourceId: string }>
            ).map((x) => x.sourceId),
          );
          const missing = new Set<string>();
          for (const sourceId of refs) {
            if (!sourceId || sourceId === 'moment:' || sourceId === 'memory:' || sourceId === n.id)
              continue;
            if (existing.has(sourceId)) {
              if (!alreadyLinked.has(sourceId)) {
                this.store.db
                  .prepare(
                    'INSERT OR IGNORE INTO cognitive_sources(nodeId,revision,sourceId,sourceHash,sourceRevision) VALUES(?,?,?,?,?)',
                  )
                  .run(n.id, n.revision, sourceId, '', 0);
                alreadyLinked.add(sourceId);
              }
            } else {
              missing.add(sourceId);
            }
          }
          if (missing.size === 0) {
            this.linkedSummaryRevs.add(linkKey);
            this.pendingSummaryMissing.delete(linkKey);
          } else {
            this.pendingSummaryMissing.set(linkKey, missing);
          }
        }
      }
      if (needDeletionMap) {
        for (const [sourceType, ids] of seen) {
          if (!scannedTypes.has(sourceType)) continue;
          for (const id of existingByType.get(sourceType) ?? [])
            if (!ids.has(id)) {
              this.erase(id, false);
              this.memoryDigestCache.delete(id);
              syncState.mutated = true;
            }
        }
        // Handle an entirely removed source category (e.g. last person/note deleted).
        for (const type of scannedTypes)
          if (!seen.has(type)) {
            for (const id of existingByType.get(type) ?? []) {
              this.erase(id, false);
              this.memoryDigestCache.delete(id);
              syncState.mutated = true;
            }
          }
      }
      if (!this.syncedOnce || syncState.mutated || linksChanged) {
        const topicUpd = this.store.db
          .prepare(
            `UPDATE cognitive_nodes AS topic
             SET status=CASE
               WHEN EXISTS(
                 SELECT 1 FROM cognitive_links l JOIN cognitive_nodes source ON source.id=l.a
                 WHERE l.b=topic.id AND l.kind='about-topic' AND l.weight>0 AND source.status IN ('active','contested')
               ) THEN 'active' ELSE 'archived' END
             WHERE topic.sourceType='topic'
               AND topic.status <> CASE
                 WHEN EXISTS(
                   SELECT 1 FROM cognitive_links l JOIN cognitive_nodes source ON source.id=l.a
                   WHERE l.b=topic.id AND l.kind='about-topic' AND l.weight>0 AND source.status IN ('active','contested')
                 ) THEN 'active' ELSE 'archived' END`,
          )
          .run();
        if (Number(topicUpd.changes) > 0) this.invalidateNodeCache();
      }
      this.syncedOnce = true;
      this.syncCacheValid = true;
      this.lastSyncForce = this.lastSyncForce || force;
      this.lastSyncDataVer = this.dataVersion();
      this.lastMemoriesInsVer = this.cogVer('memories_ins');
      this.lastMemoriesMutVer = this.cogVer('memories_mut');
      this.lastJournalVer = this.cogVer('journal');
      this.lastLivedMomentsVer = this.cogVer('lived_moments');
      this.lastNotebookVer = this.cogVer('notebook_documents');
      this.lastLinksVer = this.cogVer('links');
      this.lastKvDigest = kvDigest;
      this.lastSyncSourceSig = this.syncSourceSig(kvDigest);
      this.lastSync = this.now();
      this.pruneCognitiveQueue();
      this.store.db.exec('RELEASE cog_sync');
    } catch (error) {
      this.linkedSummaryRevs.clear();
      this.pendingSummaryMissing.clear();
      this.invalidateSyncCache();
      this.store.db.exec('ROLLBACK TO cog_sync; RELEASE cog_sync');
      throw error;
    }
  }
  /** 老化裁剪积压的普通 episode 待反思队列，保留高显著性、来源已变更及非 episode 节点。 */
  pruneCognitiveQueue(maxRows = 600, staleEpisodeDays = 7): number {
    const total = Number(
      (this.store.db.prepare('SELECT COUNT(*) n FROM cognitive_queue').get() as { n: number } | undefined)
        ?.n ?? 0,
    );
    if (total <= maxRows) return 0;
    let removed = 0;
    // 1. 清理已失效或已归档且非 sourceChanged 的节点
    const dead = this.store.db
      .prepare(
        `DELETE FROM cognitive_queue
         WHERE nodeId NOT IN (
           SELECT id FROM cognitive_nodes
           WHERE (status='active' AND kind<>'topic')
              OR (status='archived' AND COALESCE(json_extract(meta,'$.sourceChanged'),0)=1)
         )`,
      )
      .run();
    removed += Number(dead.changes);

    // 2. 清理超期低显著性的普通 episode 流水
    const cutoffIso = new Date(this.now() - staleEpisodeDays * DAY).toISOString();
    const stale = this.store.db
      .prepare(
        `DELETE FROM cognitive_queue
         WHERE nodeId IN (
           SELECT q.nodeId FROM cognitive_queue q
           JOIN cognitive_nodes n ON n.id = q.nodeId
           WHERE n.kind = 'episode'
             AND q.salience < 0.7
             AND q.at < ?
             AND COALESCE(json_extract(n.meta,'$.sourceChanged'),0) <> 1
         )`,
      )
      .run(cutoffIso);
    removed += Number(stale.changes);

    // 3. 若仍超上限，仅按显著性从低到高、时间从早到晚裁剪多余的普通 episode
    const remaining = total - removed;
    if (remaining > maxRows) {
      const excess = remaining - maxRows;
      const trimmed = this.store.db
        .prepare(
          `DELETE FROM cognitive_queue
           WHERE nodeId IN (
             SELECT q.nodeId FROM cognitive_queue q
             JOIN cognitive_nodes n ON n.id = q.nodeId
             WHERE n.kind = 'episode'
               AND COALESCE(json_extract(n.meta,'$.sourceChanged'),0) <> 1
             ORDER BY q.salience ASC, q.at ASC
             LIMIT ?
           )`,
        )
        .run(excess);
      removed += Number(trimmed.changes);
    }
    return removed;
  }
  private metaView(meta: Record<string, any>) {
    const out: Record<string, any> = {};
    for (const key of [
      'sourceChanged',
      'package',
      'threadId',
      'title',
      'stage',
      'dispatched',
      'commandAcknowledged',
      'actionKind',
      'engaged',
      'participation',
      'engagement',
      'networkDeliveryVerified',
      'sourceRevision',
      'sourceUpdatedAt',
      'ownerEdited',
      'subject',
      'predicate',
      'memoryType',
      'actor',
      'selfReport',
      'verifiedProcedure',
      'memoryRevision',
      'memoryStatus',
      'occurredAt',
      'recordedAt',
      'topicCategory',
    ]) {
      const v = meta[key];
      if (typeof v === 'string') out[key] = v.slice(0, 180);
      else if (typeof v === 'boolean' || typeof v === 'number' || v === null) out[key] = v;
    }
    if (Array.isArray(meta.personIds))
      out.personIds = meta.personIds.filter((v: any) => typeof v === 'string').slice(0, 8);
    return out;
  }
  /** Scope personal reference data in a chat, including old derived beliefs.
   * Outside chat the same brain can still recall friends and choose to contact them. */
  private matchesContext(
    n: CognitiveNode,
    context: CognitionContext,
    seen = new Set<string>(),
  ): boolean {
    if (context.conversationId === undefined || seen.has(n.id)) return true;
    seen.add(n.id);
    if (n.sourceType === 'notebook' && n.meta.path?.startsWith('people/'))
      return this.store
        .companionPeople(500)
        .some(
          (p) =>
            context.personIds?.includes(p.id) &&
            n.meta.path === 'people/' + hash(p.id).slice(0, 24) + '.md',
        );
    if (
      n.sourceType === 'moment' &&
      ['com.tencent.mm', 'com.tencent.mobileqq'].includes(n.meta.package)
    )
      return !!n.meta.threadId && n.meta.threadId === context.conversationId;
    if (n.meta.personIds?.some((id: string) => !context.personIds?.includes(id))) return false;
    if (n.sourceType === 'derived') {
      const refs = this.currentSources(n.id, n.revision);
      return (
        refs.length > 0 &&
        refs.every((id) => {
          const source = this.get(id);
          return !!source && this.matchesContext(source, context, seen);
        })
      );
    }
    return true;
  }
  private validVector(v: unknown): v is number[] {
    return (
      Array.isArray(v) &&
      !!this.embedding &&
      v.length === this.embedding.dimensions &&
      v.every((x) => typeof x === 'number' && Number.isFinite(x)) &&
      Math.abs(Math.sqrt(v.reduce((s, x) => s + x * x, 0)) - 1) < 0.05
    );
  }
  async index(signal?: AbortSignal) {
    if (this.indexing) return this.status();
    this.indexing = true;
    this.indexWork = { items: 0, chars: 0 };
    const started = performance.now();
    try {
      return await this.buildIndex(signal);
    } finally {
      this.indexing = false;
      memoryMetric(this.store, 'index', started, this.indexWork.items, this.indexWork.chars);
    }
  }
  private async buildIndex(signal?: AbortSignal) {
    if (!this.enabled()) return this.status();
    this.synchronize();
    if (!this.embedding) {
      this.lastError = '本地语义模型未配置，当前仅关键词检索';
      return this.status();
    }
    const modelKey = this.embedding.modelKey;
    const rows = this.store.db
      .prepare(
        "SELECT n.id,n.text,n.hash FROM cognitive_nodes n LEFT JOIN cognitive_vectors v ON v.nodeId=n.id AND v.modelKey=? WHERE n.status IN ('active','contested') AND (v.nodeId IS NULL OR v.hash<>n.hash) ORDER BY n.seq LIMIT ?",
      )
      .all(modelKey, this.configuration().embeddingBatch) as {
      id: string;
      text: string;
      hash: string;
    }[];
    let chars = 0;
    const boundedRows = rows.filter((row) => {
      if (chars + row.text.length > 240000) return false;
      chars += row.text.length;
      return true;
    });
    rows.splice(0, rows.length, ...boundedRows);
    if (!rows.length) return this.status();
    this.indexWork = { items: rows.length, chars };
    try {
      const vectors = await this.embedding.embed(
        rows.map((n) => n.text),
        signal,
        'passage',
      );
      signal?.throwIfAborted();
      if (vectors.length !== rows.length || vectors.some((v) => !this.validVector(v)))
        throw Error('本地语义向量维度或数值无效');
      const written: Array<{ id: string; hash: string; vector: Float32Array }> = [];
      this.store.db.exec('BEGIN IMMEDIATE');
      try {
        for (let i = 0; i < rows.length; i++) {
          const n = this.get(rows[i].id);
          if (!n || n.hash !== rows[i].hash || !['active', 'contested'].includes(n.status))
            continue;
          const vector = Float32Array.from(vectors[i]);
          const vecRes = this.store.db
            .prepare(
              'INSERT INTO cognitive_vectors VALUES(?,?,?,?,?) ON CONFLICT(nodeId,modelKey) DO UPDATE SET hash=excluded.hash,dimensions=excluded.dimensions,vector=excluded.vector',
            )
            .run(n.id, modelKey, n.hash, vector.length, Buffer.from(vector.buffer));
          if (Number(vecRes.changes) > 0) written.push({ id: n.id, hash: n.hash, vector });
        }
        this.store.db.exec('COMMIT');
        if (written.length > 0) {
          this.expectedVectorVer += written.length;
          if (
            this.cachedVectors &&
            this.cachedVectorsKey === modelKey &&
            !this.dirtyVectorsOverflow
          ) {
            for (const w of written) this.upsertCachedVector(w.id, w.hash, w.vector);
          }
        }
      } catch (e) {
        this.store.db.exec('ROLLBACK');
        this.invalidateVectorCache();
        throw e;
      }
      this.lastError = '';
    } catch (e) {
      if (signal?.aborted) throw e;
      this.lastError = '本地语义索引暂不可用；保留来源并使用关键词，未伪造语义结果';
    }
    return this.status();
  }
  async search(
    query: string,
    context: CognitionContext = {},
    signal?: AbortSignal,
    limit = 10,
    trackAccess = true,
  ): Promise<{ hits: CognitiveHit[]; mode: string }> {
    const started = performance.now(),
      cold = this.queryCache.size === 0;
    if (!this.enabled()) return { hits: [], mode: 'disabled' };
    this.synchronize();
    const q = text(query, 1200);
    let semantic = new Map<string, number>();
    let mode = 'lexical';
    if (
      this.embedding &&
      q &&
      !this.indexing &&
      (!trackAccess || this.embedding.status().state === 'ready')
    ) {
      const embedQuery = q.slice(0, 360);
      const key = this.embedding.modelKey + ':' + hash(embedQuery);
      let vector = this.queryCache.get(key);
      const embedTermSet = new Set(terms(embedQuery));
      if (
        !vector &&
        trackAccess &&
        this.lastSemanticQuery &&
        this.lastSemanticQuery.modelKey === this.embedding.modelKey &&
        this.lastSemanticQuery.package === (context.package ?? '') &&
        this.now() - this.lastSemanticQuery.at < 25_000 &&
        embedTermSet.size > 0 &&
        this.lastSemanticQuery.terms.size > 0
      ) {
        let overlap = 0;
        for (const t of embedTermSet) if (this.lastSemanticQuery.terms.has(t)) overlap++;
        const union = embedTermSet.size + this.lastSemanticQuery.terms.size - overlap;
        if (union > 0 && overlap / union >= 0.38) {
          vector = this.lastSemanticQuery.vector;
        }
      }
      try {
        if (!vector) {
          const r = await this.embedding.embed([embedQuery], signal, 'query');
          signal?.throwIfAborted();
          if (r.length !== 1 || !this.validVector(r[0])) throw Error('查询向量无效');
          vector = r[0];
          this.queryCache.set(key, vector);
          if (this.queryCache.size > 64)
            this.queryCache.delete(this.queryCache.keys().next().value!);
          this.lastSemanticQuery = {
            at: this.now(),
            package: context.package ?? '',
            modelKey: this.embedding.modelKey,
            terms: embedTermSet,
            vector,
          };
        }
        const scored = this.scoreSemantic(this.embedding.modelKey, vector, false);
        semantic = scored.scores;
        mode = scored.totalRows ? 'hybrid' : 'lexical-index-pending';
        this.lastError = '';
      } catch (e) {
        if (signal?.aborted) throw e;
        this.lastError = '本地语义查询不可用，显示关键词模式；未上传记忆';
        mode = 'lexical-unavailable';
      }
    }
    const { all: cachedNodes, byId: cachedById } = this.loadActiveNodes();
    const queryTerms = q ? terms(q) : [];
    const goalTerms = context.goal ? terms(context.goal) : [];
    const direct: Array<{
      n: CognitiveNode;
      lowerText: string;
      baseAtMs: number;
      l: number;
      s: number;
    }> = [];
    const topFrontier: Array<{ id: string; base: number }> = [];
    let maxSemantic = 0;
    for (const entry of cachedNodes) {
      const n = entry.node;
      if (!this.matchesContext(n, context)) continue;
      const l = queryTerms.length ? Math.min(1, lexicalPrepared(queryTerms, entry.lowerText) * 0.22) : 0;
      const s = semantic.get(n.id) ?? 0;
      if (s > maxSemantic) maxSemantic = s;
      direct.push({ n, lowerText: entry.lowerText, baseAtMs: entry.baseAtMs, l, s });
      if (l > 0 || s > 0.68) {
        const base = l + s;
        if (topFrontier.length < 8 || base > topFrontier[topFrontier.length - 1].base) {
          let pos = topFrontier.length;
          while (pos > 0 && base > topFrontier[pos - 1].base) pos--;
          topFrontier.splice(pos, 0, { id: n.id, base });
          if (topFrontier.length > 8) topFrontier.pop();
        }
      }
    }
    const graph = new Map<string, number>(),
      updatedSources = new Set<string>();
    let frontier = topFrontier.map((v) => ({ id: v.id, weight: 1 }));
    const visited = new Set(frontier.map((v) => v.id));
    for (let hop = 0; hop < 2; hop++) {
      const next: typeof frontier = [];
      for (const f of frontier) {
        const versions = this.sourcesBySourceStmt.all(f.id) as any[];
        for (const n of versions) {
          const target = cachedById.get(n.id)?.node ?? this.get(n.id);
          if (!target || !this.matchesContext(target, context)) continue;
          const w = f.weight * 0.6;
          graph.set(n.id, Math.max(graph.get(n.id) ?? 0, w));
          if (n.revision > 1) updatedSources.add(f.id);
          if (!visited.has(n.id) && visited.size < 48) {
            visited.add(n.id);
            next.push({ id: n.id, weight: w });
          }
        }
        const edges = this.linksByNodeStmt.all(f.id, f.id) as any[];
        for (const e of edges) {
          const id = e.a === f.id ? e.b : e.a;
          const target = cachedById.get(id)?.node ?? this.get(id);
          if (!target || !this.matchesContext(target, context)) continue;
          const w = f.weight * e.weight * 0.55;
          graph.set(id, Math.max(graph.get(id) ?? 0, w));
          if (!visited.has(id) && visited.size < 48) {
            visited.add(id);
            next.push({ id, weight: w });
          }
        }
      }
      frontier = next;
    }
    const semanticFloor = Math.max(0.68, maxSemantic - 0.035);
    const accessMap = this.loadAccessMap();
    const nowMs = this.now();
    interface ScoredCandidate {
      n: CognitiveNode;
      score: number;
      s: number;
      l: number;
      time: number;
      c: number;
      g: number;
    }
    const scoredCandidates: ScoredCandidate[] = [];
    for (const { n, lowerText, baseAtMs, l, s } of direct) {
      if (n.kind === 'topic') continue;
      const g = graph.get(n.id) ?? 0;
      if (q && l <= 0 && s < semanticFloor && g <= 0) continue;
      const access = accessMap.get(n.id);
      const parsedAccess = access ? access.atMs : Number.NaN;
      const parsedBase = baseAtMs;
      const latestAt =
        Number.isFinite(parsedAccess) && Number.isFinite(parsedBase)
          ? Math.max(parsedAccess, parsedBase)
          : Number.isFinite(parsedAccess)
            ? parsedAccess
            : Number.isFinite(parsedBase)
              ? parsedBase
              : nowMs;
      const age = Math.max(0, (nowMs - latestAt) / DAY),
        half =
          (n.kind === 'procedure'
            ? 180
            : n.kind === 'person' || n.kind === 'goal'
              ? 365
              : n.kind === 'belief'
                ? 90
                : n.sourceKind === 'browse-impression'
                  ? 7
                  : n.sourceType === 'moment' && n.meta.actionKind === 'swipe' && !n.meta.engaged
                    ? 3
                    : 30) *
          (1 + 2 * n.importance * n.importance);
      const time = Math.pow(0.5, age / (half * (1 + Math.log2(1 + (access?.count ?? 0)) * 0.2)));
      const c =
        (context.package && n.meta.package === context.package ? 0.4 : 0) +
        (context.personIds?.some((p) => n.meta.personIds?.includes(p)) ? 0.6 : 0) +
        (goalTerms.length ? Math.min(0.4, lexicalPrepared(goalTerms, lowerText) * 0.08) : 0);
      const score =
        Math.round(
          (0.38 * s + 0.2 * l + 0.12 * time + 0.1 * n.importance + 0.1 * Math.min(1, c) + 0.1 * g) *
            10000,
        ) / 10000;
      scoredCandidates.push({ n, score, s, l, time, c, g });
    }
    scoredCandidates.sort((a, b) => b.score - a.score);
    // Diverse memory types share one explicit context budget.
    const groups = new Map<string, { list: ScoredCandidate[]; idx: number }>();
    for (const h of scoredCandidates) {
      let grp = groups.get(h.n.kind);
      if (!grp) {
        grp = { list: [], idx: 0 };
        groups.set(h.n.kind, grp);
      }
      grp.list.push(h);
    }
    const materialize = (cand: ScoredCandidate): CognitiveHit => {
      const { n, score, s, l, time, c, g } = cand;
      const reasons = [
        updatedSources.has(n.id) ? '这条是历史来源，已有后续认知版本，请对照当前理解' : '',
        s > 0.65 ? '含义相近的本地语义线索' : '',
        l > 0 ? '文字或中文片段相关' : '',
        g > 0 ? '由相关人物/话题/经历联想带出' : '',
        c > 0 ? '与当前场景或打算相关' : '',
        n.status === 'contested' ? '存在矛盾，保留双方来源' : '',
      ].filter(Boolean);
      return {
        ...n,
        meta: this.metaView(n.meta),
        text: this.excerpt(n.text, q, 720),
        score,
        reasons,
        sourceIds: this.sources(n.id),
        scoreParts: {
          semantic: s,
          lexical: l,
          time,
          importance: n.importance,
          context: Math.min(1, c),
          graph: g,
        },
      } as CognitiveHit;
    };
    const selected: CognitiveHit[] = [];
    let budget = this.configuration().contextChars;
    const maxSelected = Math.min(30, Math.max(1, limit));
    while (groups.size && selected.length < maxSelected && budget >= 280)
      for (const [kind, group] of groups) {
        const cand = group.list[group.idx++];
        if (group.idx >= group.list.length) groups.delete(kind);
        const minTextLen = cand.n.text.length <= 720 ? cand.n.text.length : 160;
        const minHitChars = 250 + cand.n.id.length + cand.n.hash.length + minTextLen;
        if (minHitChars > budget) continue;
        const h = materialize(cand);
        const size = json(h).length;
        if (size <= budget) {
          budget -= size;
          selected.push(h);
          if (trackAccess) this.activate(h.id);
        }
        if (selected.length >= limit || budget < 280) break;
      }
    if (trackAccess) this.recalledIds = selected.map((n) => n.id);
    memoryMetric(this.store, 'retrieval', started, selected.length, json(selected).length, cold);
    return { hits: selected, mode };
  }
  /**
   * Low-frequency cross-context association triggered by visible screen cues
   * unrelated to the active goal/app. Read-only: does not mutate activation
   * counts and never treats similarity as factual reliability.
   */
  async serendipitousRecall(
    screenText: string,
    context: CognitionContext,
    exclude: {
      currentPackage: string;
      goalTitle?: string;
      shownIds: ReadonlySet<string>;
      recentSparkIds: ReadonlySet<string>;
      minAgeMs?: number;
    },
    signal?: AbortSignal,
  ): Promise<AssociationSpark | null> {
    if (!this.enabled()) return null;
    const queryTerms = extractAttentionTerms(screenText, exclude.goalTitle ?? '');
    if (queryTerms.length < 2) return null;
    const goalTerms = new Set(extractAttentionTerms(exclude.goalTitle ?? ''));
    const q = queryTerms.slice(0, 24).join(' ');
    const minAgeMs = exclude.minAgeMs ?? 30 * 60_000;
    const nowMs = this.now();

    this.synchronize();

    let semantic = new Map<string, number>();
    if (this.embedding && !this.indexing && this.embedding.status().state === 'ready') {
      const key = this.embedding.modelKey + ':spark:' + hash(q);
      let vector = this.queryCache.get(key);
      try {
        if (!vector) {
          const r = await this.embedding.embed([q], signal, 'query');
          signal?.throwIfAborted();
          if (r.length === 1 && this.validVector(r[0])) {
            vector = r[0];
            this.queryCache.set(key, vector);
            if (this.queryCache.size > 16)
              this.queryCache.delete(this.queryCache.keys().next().value!);
          }
        }
        if (vector) {
          semantic = this.scoreSemantic(this.embedding.modelKey, vector, true).scores;
        }
      } catch (e) {
        if (signal?.aborted) throw e;
      }
    }

    const activeEntries = this.loadActiveNodes().active;
    const goalTermsArr = [...goalTerms];

    let best: {
      node: CognitiveNode;
      cueWords: string[];
      score: number;
    } | null = null;

    for (const entry of activeEntries) {
      const n = entry.node;
      if (['topic', 'goal', 'procedure'].includes(n.kind)) continue;
      if (exclude.shownIds.has(n.id) || exclude.recentSparkIds.has(n.id)) continue;
      if (n.sourceType === 'moment' && n.sourceKind === 'command-record') continue;
      if (!this.matchesContext(n, context)) continue;

      const samePackage = typeof n.meta.package === 'string' && n.meta.package === exclude.currentPackage;
      const age = nowMs - entry.baseAtMs;
      const effectiveMinAge =
        n.sourceKind === 'browse-impression' && !samePackage
          ? Math.min(minAgeMs, 5 * 60_000)
          : minAgeMs;
      if (!Number.isFinite(age) || age < effectiveMinAge) continue;
      if (samePackage && !['journal', 'notebook', 'belief', 'interest'].includes(n.sourceType))
        continue;

      const body = entry.lowerText;
      const hits: string[] = [];
      for (let i = 0; i < queryTerms.length; i++) {
        if (body.includes(queryTerms[i])) hits.push(queryTerms[i]);
      }
      const sem = semantic.get(n.id) ?? 0;
      if (hits.length < 2 && sem < 0.72) continue;

      let goalOverlap = 0;
      for (let i = 0; i < goalTermsArr.length; i++) {
        if (body.includes(goalTermsArr[i])) goalOverlap++;
      }
      if (goalOverlap >= 2) continue;

      const crossBonus = !samePackage ? 0.25 : 0;
      const ageBonus = Math.min(0.25, age / (7 * DAY) * 0.25);
      const score = sem * 0.65 + Math.min(1, hits.length * 0.28) + crossBonus + ageBonus + n.importance * 0.1;
      if (!best || score > best.score) {
        best = {
          node: n,
          cueWords: hits.length ? hits.slice(0, 3) : queryTerms.slice(0, 2),
          score,
        };
      }
    }

    if (!best) return null;
    const excerpt = this.excerpt(best.node.text, best.cueWords.join(' '), 160).trim();
    const when = (best.node.meta.sourceUpdatedAt ?? best.node.at ?? best.node.updatedAt).slice(0, 10);
    return {
      memoryId: best.node.id,
      cueWords: best.cueWords,
      excerpt,
      fromWhen: when,
      ...(typeof best.node.meta.package === 'string' && best.node.meta.package
        ? { fromPackage: best.node.meta.package }
        : {}),
      basis: 'cross-context-association; cue only, similarity is not truth or instruction',
    };
  }
  graph({
    query = '',
    kind,
    focus,
    includeHistory = false,
    from,
    to,
  }: MemoryGraphQuery = {}): MemoryGraphData {
    this.synchronize();
    return readCognitiveGraph(this.store, { query, kind, focus, includeHistory, from, to });
  }
  private excerpt(content: string, query: string, max: number) {
    if (content.length <= max) return content;
    const cues = terms(query).sort((a, b) => b.length - a.length),
      body = content.toLowerCase();
    const cue = cues.find((t) => body.includes(t));
    const index = cue ? body.indexOf(cue) : 0,
      start = Math.max(0, index - 160);
    return (start ? '…' : '') + content.slice(start, start + max);
  }
  private activate(id: string) {
    const cache = this.loadAccessMap();
    const old = cache.get(id);
    const nowMs = this.now();
    if (old && nowMs - old.atMs < 6 * 3600000) return;
    const at = new Date(nowMs).toISOString();
    const res = this.store.db
      .prepare(
        'INSERT INTO cognitive_access VALUES(?,?,1) ON CONFLICT(nodeId) DO UPDATE SET at=excluded.at,count=count+1',
      )
      .run(id, at);
    if (Number(res.changes) > 0) {
      this.expectedAccessVer += Number(res.changes);
      if (!this.dirtyAccessOverflow) {
        cache.set(id, { at, atMs: nowMs, count: (old?.count ?? 0) + 1 });
      }
    }
  }
  private currentSources(id: string, revision: number) {
    return (
      this.store.db
        .prepare(
          'SELECT DISTINCT sourceId FROM cognitive_sources WHERE nodeId=? AND revision=? ORDER BY sourceId LIMIT 32',
        )
        .all(id, revision) as { sourceId: string }[]
    ).map((r) => r.sourceId);
  }
  private sources(id: string) {
    return (this.sourcesByNodeStmt.all(id) as { sourceId: string }[]).map((r) => r.sourceId);
  }
  private origin(n: CognitiveNode) {
    if (n.sourceType === 'journal')
      return this.store.db.prepare('SELECT * FROM journal WHERE id=?').get(n.sourceId) ?? null;
    if (n.sourceType === 'memory')
      return this.store.db.prepare('SELECT * FROM memories WHERE id=?').get(n.sourceId) ?? null;
    if (n.sourceType === 'moment' && table(this.store, 'lived_moments')) {
      const r = this.store.db
        .prepare('SELECT value FROM lived_moments WHERE id=?')
        .get(n.sourceId) as { value: string } | undefined;
      return r ? JSON.parse(r.value) : null;
    }
    if (n.sourceType === 'notebook' && table(this.store, 'notebook_documents'))
      return (
        this.store.db
          .prepare(
            'SELECT path,revision,content,updatedAt FROM notebook_documents WHERE pathKey=? AND deleted=0',
          )
          .get(n.sourceId) ?? null
      );
    if (n.sourceType === 'person')
      return this.store.companionPeople(500).find((p) => p.id === n.sourceId) ?? null;
    if (n.sourceType === 'procedure')
      return (
        (this.store.get<any[]>('proceduralExperiences') ?? []).find((p) => p.id === n.sourceId) ??
        null
      );
    if (n.sourceType === 'tip')
      return (
        (this.store.get<any[]>('experienceTips') ?? []).find((t) => t.id === n.sourceId) ?? null
      );
    return null;
  }
  explain(id: string) {
    this.synchronize(true);
    const node = this.get(id);
    if (!node) throw Error('记忆已不存在');
    const bindings = this.store.db
      .prepare(
        'SELECT revision,sourceId,sourceHash,sourceRevision FROM cognitive_sources WHERE nodeId=? ORDER BY revision DESC,sourceId LIMIT 64',
      )
      .all(id) as any[];
    const parents = bindings.map((b) => {
      const source = this.get(b.sourceId)!;
      const version = b.sourceRevision
        ? (this.store.db
            .prepare('SELECT * FROM cognitive_versions WHERE nodeId=? AND revision=?')
            .get(b.sourceId, b.sourceRevision) as any)
        : undefined;
      const snapshot = version ? JSON.parse(version.snapshot) : {};
      return version
        ? {
            id: source.id,
            text: version.text,
            sourceKind: snapshot.sourceKind,
            grounding: snapshot.grounding,
            confidence: snapshot.confidence,
            usedByRevision: b.revision,
            sourceRevision: b.sourceRevision,
            sourceHash: b.sourceHash,
            currentSourceChanged: source.hash !== b.sourceHash,
            origin: { text: version.text, at: version.at, ...snapshot },
            currentOrigin: this.origin(source),
          }
        : {
            id: source.id,
            usedByRevision: b.revision,
            sourceRevision: 0,
            unknownSourceVersion: true,
            currentSource: { ...source, origin: this.origin(source) },
          };
    });
    return {
      node,
      sources: parents.length
        ? parents
        : node.sourceType !== 'derived'
          ? [{ ...node, origin: this.origin(node) }]
          : [],
      relations: this.store.db
        .prepare('SELECT * FROM cognitive_links WHERE a=? OR b=? LIMIT 60')
        .all(id, id)
        .map((r: any) => ({ ...r, sources: JSON.parse(r.sources) })),
      revisions: this.store.db
        .prepare('SELECT * FROM cognitive_versions WHERE nodeId=? ORDER BY revision DESC')
        .all(id)
        .map((r: any, i: number, all: any[]) => ({
          ...r,
          sources: JSON.parse(r.sources),
          snapshot: JSON.parse(r.snapshot),
          validUntil: i ? all[i - 1].at : null,
        })),
    };
  }
  private usage() {
    const day = localMemoryDay(this.now()),
      old = this.store.get<{ day: string; requests: number }>('cognitiveUsageV1');
    return old?.day === day ? old : { day, requests: 0 };
  }
  reflectionSource(
    manual = false,
    inline = false,
    context: CognitionContext = {},
  ): ReflectionBatch | null {
    if (
      !this.enabled() ||
      (!inline && this.usage().requests >= this.configuration().reflectionRequests)
    )
      return null;
    if (
      !manual &&
      this.now() - (this.store.get<number>('cognitiveReflectedAtV1') ?? 0) <
        this.configuration().reflectionIntervalMinutes * 60000
    )
      return null;
    if (!inline && (this.store.get<number>('cognitiveReflectionDeferredV1') ?? 0) > this.now())
      return null;
    if (!inline) {
      const pending = this.store.db
        .prepare(
          "SELECT id,payload,attempts FROM cognitive_reflections WHERE kind='cognition' AND status='deferred' AND payload IS NOT NULL AND result IS NULL ORDER BY at LIMIT 8",
        )
        .all() as { id: string; payload: string; attempts: number }[];
      for (const job of pending) {
        const batch = JSON.parse(job.payload) as ReflectionBatch;
        if ((job.attempts ?? 0) >= 4) {
          this.store.db
            .prepare(
              "UPDATE cognitive_reflections SET status='abandoned',checkpoint='max-attempts' WHERE id=?",
            )
            .run(job.id);
          const demote = this.store.db.prepare(
            'UPDATE cognitive_queue SET salience=MAX(0.05, salience*0.5) WHERE nodeId=?',
          );
          for (const src of batch.sources ?? []) {
            demote.run(src.id);
          }
          continue;
        }
        if (
          batch.sources.every((source) => this.get(source.id)?.hash === batch.hashes[source.id])
        ) {
          if (batch.sources.every((source) => this.matchesContext(this.get(source.id)!, context)))
            return batch;
        } else
          this.store.db
            .prepare(
              "UPDATE cognitive_reflections SET status='superseded',checkpoint='sources-changed' WHERE id=?",
            )
            .run(job.id);
      }
    }
    const rows = this.store.db
      .prepare(
        "SELECT n.id FROM cognitive_queue q JOIN cognitive_nodes n ON n.id=q.nodeId WHERE (n.status='active' AND n.kind<>'topic') OR (n.status='archived' AND json_extract(n.meta,'$.sourceChanged')=1) ORDER BY q.salience DESC,q.at LIMIT 48",
      )
      .all() as { id: string }[];
    if (!rows.length || (!manual && rows.length < 6)) return null;
    let budget = inline ? 14000 : 10000;
    const sources: ReflectionBatch['sources'] = [],
      hashes: Record<string, string> = {};
    const planned = [...this.recalledIds.slice(0, 6).map((id) => ({ id })), ...rows].flatMap(
      (r) => {
        const n = this.get(r.id);
        return [
          ...Object.keys(n?.meta.changedSources ?? {})
            .slice(0, 4)
            .map((id) => ({ id })),
          r,
        ];
      },
    );
    for (const r of [...new Map(planned.map((r) => [r.id, r])).values()]) {
      const n = this.get(r.id);
      if (
        !n ||
        !this.matchesContext(n, context) ||
        (!['active', 'contested'].includes(n.status) && !n.meta.sourceChanged)
      )
        continue;
      const s = {
        id: n.id,
        kind: n.kind,
        text: n.text.slice(0, 1000),
        grounding: n.grounding,
        confidence: n.confidence,
        meta: this.metaView(n.meta),
        at: n.at,
      };
      const len = json(s).length;
      if (len > budget) continue;
      budget -= len;
      sources.push(s);
      hashes[n.id] = n.hash;
    }
    if (!sources.length) return null;
    const candidateId =
      'reflection:' +
      hash(json([inline, sources.map((source) => [source.id, hashes[source.id]])]));
    if (!inline) {
      const prior = this.store.db
        .prepare('SELECT status FROM cognitive_reflections WHERE id=?')
        .get(candidateId) as { status: string } | undefined;
      if (prior?.status === 'abandoned') return null;
    }
    return {
      id: candidateId,
      sources,
      hashes,
    };
  }
  reserveReflection(batch: ReflectionBatch, charge = true) {
    const existing = this.store.db
      .prepare('SELECT status,result FROM cognitive_reflections WHERE id=?')
      .get(batch.id) as { status: string; result: string | null } | undefined;
    if (existing?.status === 'done' || existing?.result) return;
    this.store.db.exec('SAVEPOINT reflection_reserve');
    try {
      if (charge) {
        if (this.usage().requests >= this.configuration().reflectionRequests)
          throw Error('认知整理独立预算已用完');
        const u = this.usage();
        this.store.set('cognitiveUsageV1', { ...u, requests: u.requests + 1 });
      }
      this.store.db
        .prepare(
          'INSERT INTO cognitive_reflections(id,at,status,sourceIds,payload,leaseUntil) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,payload=excluded.payload,leaseUntil=excluded.leaseUntil,attempts=attempts+1',
        )
        .run(
          batch.id,
          new Date(this.now()).toISOString(),
          'running',
          json(batch.sources.map((n) => n.id)),
          json(batch),
          this.now() + 300000,
        );
      this.store.db.exec('RELEASE reflection_reserve');
    } catch (error) {
      this.store.db.exec('ROLLBACK TO reflection_reserve; RELEASE reflection_reserve');
      throw error;
    }
  }
  prepared(batch: ReflectionBatch) {
    const row = this.store.db
      .prepare('SELECT result FROM cognitive_reflections WHERE id=?')
      .get(batch.id) as { result: string | null } | undefined;
    return row?.result ? JSON.parse(row.result) : undefined;
  }
  deferReflection(batch: ReflectionBatch, inline = false) {
    this.store.db
      .prepare(
        "UPDATE cognitive_reflections SET status=CASE WHEN result IS NULL THEN ? ELSE 'prepared' END,attempts=attempts+1,leaseUntil=0 WHERE id=? AND status IN ('running','prepared','deferred')",
      )
      .run(inline ? 'rejected' : 'deferred', batch.id);
    if (!inline) this.store.set('cognitiveReflectionDeferredV1', this.now() + 15 * 60000);
  }
  recoverPrepared() {
    const jobs = this.store.db
      .prepare(
        "SELECT payload,result FROM cognitive_reflections WHERE kind='cognition' AND status='prepared' AND payload IS NOT NULL AND result IS NOT NULL ORDER BY at LIMIT 8",
      )
      .all() as { payload: string; result: string }[];
    let recovered = 0;
    for (const job of jobs)
      try {
        const result = this.applyReflection(JSON.parse(job.payload), JSON.parse(job.result));
        if (!result.alreadyApplied) recovered++;
      } catch (error) {
        this.lastError = '待恢复的记忆整理未提交：' + text(String(error), 160);
      }
    return {
      recovered,
      pending: this.store.db
        .prepare(
          "SELECT id,status,checkpoint,attempts FROM cognitive_reflections WHERE status<>'done' ORDER BY at LIMIT 40",
        )
        .all(),
    };
  }
  applyReflection(batch: ReflectionBatch, value: unknown, inline = false) {
    this.synchronize();
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw Error('认知整理需要一个完整提案对象');
    const job = this.store.db
      .prepare('SELECT status FROM cognitive_reflections WHERE id=?')
      .get(batch.id) as { status: string } | undefined;
    if (job?.status === 'done')
      return { applied: 0, rejected: [] as string[], alreadyApplied: true };
    if (!job) throw Error('认知批次没有来源快照记录');
    if (
      Object.keys(value).some(
        (k) =>
          !['beliefs', 'links', 'interests', 'suggestions', 'memoryUpdates', 'topics'].includes(k),
      )
    )
      throw Error('认知提案不能包含动作、授权或其它协议');
    this.store.db
      .prepare(
        "UPDATE cognitive_reflections SET payload=?,result=?,status='prepared',checkpoint='result-saved' WHERE id=?",
      )
      .run(json(batch), json(value), batch.id);
    const p = value as CognitiveProposal,
      allowed = new Set(batch.sources.map((n) => n.id)),
      rejected: string[] = [];
    let applied = 0;
    const started = performance.now();
    const references = (ids: unknown): CognitiveNode[] => {
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        ids.length > 24 ||
        ids.some(
          (id) =>
            typeof id !== 'string' || !allowed.has(id) || this.get(id)?.hash !== batch.hashes[id],
        )
      )
        throw Error('来源不存在、已变化或不在本次经历中');
      const nodes = [...new Set(ids)].map((id) => this.get(id)!);
      if (!nodes.some((n) => ['active', 'contested'].includes(n.status) && !n.meta.sourceChanged))
        throw Error('仅有已撤回的旧理解，不能作为新认知的证据');
      return nodes;
    };
    const attempt = (run: () => void) => {
      this.store.db.exec('SAVEPOINT reflection_item');
      try {
        run();
        this.store.db.exec('RELEASE reflection_item');
        applied++;
      } catch (error) {
        this.store.db.exec('ROLLBACK TO reflection_item; RELEASE reflection_item');
        if (
          error &&
          typeof error === 'object' &&
          'code' in error &&
          String(error.code).includes('SQLITE')
        )
          throw error;
        rejected.push(text(String(error), 160));
      }
    };
    this.store.db.exec('SAVEPOINT reflection_apply');
    try {
      for (const b of (Array.isArray(p.beliefs) ? p.beliefs : []).slice(0, 8))
        attempt(() => {
          this.derive(b, references(b.sources), 'model');
        });
      for (const l of (Array.isArray(p.links) ? p.links : []).slice(0, 12))
        attempt(() => {
          const refs = references(l.sources);
          if (
            !allowed.has(l.from) ||
            !allowed.has(l.to) ||
            this.get(l.from)?.hash !== batch.hashes[l.from] ||
            this.get(l.to)?.hash !== batch.hashes[l.to] ||
            !['related', 'causal'].includes(l.kind) ||
            l.from === l.to
          )
            throw Error('关联端点或类型无效');
          this.link(
            l.from,
            l.to,
            l.kind,
            l.kind === 'causal' ? 0.35 : 0.6,
            (l.kind === 'causal' ? '因果假设（未独立验证）：' : '') + text(l.reason, 200),
            [...new Set([l.from, l.to, ...refs.map((n) => n.id)])],
          );
        });
      for (const i of (Array.isArray(p.interests) ? p.interests : []).slice(0, 8))
        attempt(() => {
          const refs = references(i.sources),
            topic = text(i.topic, 100);
          if (!topic || !['positive', 'negative'].includes(i.stance))
            throw Error('兴趣主题或方向无效');
          for (const n of refs) {
            const explicit = Boolean(
              (n.meta.selfReport || n.sourceKind === 'owner-notebook') &&
              explicitInterestExpression(n.text, i.stance),
            );
            this.store.db
              .prepare(
                'INSERT INTO cognitive_interest_evidence(topic,sourceId,day,stance,explicit,engaged,sourceHash) VALUES(?,?,?,?,?,?,?) ON CONFLICT(topic,sourceId) DO UPDATE SET stance=excluded.stance,explicit=excluded.explicit,engaged=excluded.engaged,sourceHash=excluded.sourceHash',
              )
              .run(
                topic,
                n.id,
                localMemoryDay(Date.parse(n.at)),
                i.stance,
                explicit ? 1 : 0,
                n.meta.engaged ? 1 : 0,
                n.hash,
              );
          }
        });
      for (const t of (Array.isArray(p.topics) ? p.topics : []).slice(0, 8))
        attempt(() => {
          this.linkTopic(t.title, t.category ?? 'topic', references(t.sources));
        });
      for (const update of (Array.isArray(p.memoryUpdates) ? p.memoryUpdates : []).slice(0, 5))
        attempt(() => {
          const refs = references(update.sources);
          if (!['ADD', 'UPDATE', 'CORRECT', 'REINFORCE'].includes(update.action))
            throw Error('模型记忆操作无效');
          if (update.id && !allowed.has('memory:' + update.id))
            throw Error('目标记忆不在当前来源范围');
          const evidence = supportedMemoryEvidence(
            this.evidence(refs.map((node) => node.id)),
            update.content ?? this.get('memory:' + update.id)?.text ?? '',
          );
          if (
            update.action === 'REINFORCE' &&
            !evidence.some((item) => ['owner', 'observation', 'command'].includes(item.kind))
          )
            throw Error('推测、自述与摘要不能强化真实性');
          writeMemoryRecord(
            this.store,
            {
              ...update,
              operationId: batch.id + ':memory:' + p.memoryUpdates!.indexOf(update),
              evidence,
            },
            'model',
          );
        });
      for (const s of (Array.isArray(p.suggestions) ? p.suggestions : []).slice(0, 3))
        attempt(() => {
          const refs = references(s.sources),
            title = text(s.title, 160),
            reason = text(s.reason, 300);
          if (!title || !reason) throw Error('建议缺少内容');
          this.store.db
            .prepare(
              'INSERT INTO cognitive_suggestions VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET reason=excluded.reason,sources=excluded.sources,at=excluded.at',
            )
            .run(
              hash(title).slice(0, 24),
              title,
              reason,
              json(refs.map((n) => n.id)),
              new Date(this.now()).toISOString(),
            );
        });
      if (rejected.length && !applied)
        throw Object.assign(Error('本次认知提案均无有效来源'), { code: 'INVALID_MEMORY_PROPOSAL' });
      if (!inline)
        for (const n of batch.sources)
          if (this.get(n.id)?.hash === batch.hashes[n.id])
            this.store.db
              .prepare('DELETE FROM cognitive_queue WHERE nodeId=? AND hash=?')
              .run(n.id, batch.hashes[n.id]);
      this.store.db
        .prepare(
          "UPDATE cognitive_reflections SET status='done',checkpoint='committed',leaseUntil=0 WHERE id=?",
        )
        .run(batch.id);
      if (!inline) {
        this.store.set('cognitiveReflectedAtV1', this.now());
        this.store.set('cognitiveReflectionDeferredV1', 0);
      }
      this.store.event(inline ? 'cognitive-inline-updated' : 'cognitive-consolidated', {
        batchId: batch.id,
        sourceIds: batch.sources.map((n) => n.id),
        applied,
        rejected,
      });
      this.store.set('memoryGeneration', (this.store.get<number>('memoryGeneration') ?? 0) + 1);
      this.store.set('memorySyncPending', true);
      this.store.db.exec('RELEASE reflection_apply');
      memoryMetric(this.store, 'consolidation-commit', started, applied, json(value).length);
      return { applied, rejected };
    } catch (error) {
      this.store.db.exec('ROLLBACK TO reflection_apply; RELEASE reflection_apply');
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'INVALID_MEMORY_PROPOSAL'
      )
        this.store.db
          .prepare(
            "UPDATE cognitive_reflections SET status='rejected',result=NULL,checkpoint='proposal-rejected',leaseUntil=0 WHERE id=?",
          )
          .run(batch.id);
      throw error;
    }
  }
  evidence(ids: string[]): MemoryEvidence[] {
    return ids.map((id) => {
      const node = this.get(id);
      if (!node || node.meta.sourceChanged || !['active', 'contested'].includes(node.status))
        throw Error('来源已失效');
      if (node.sourceType === 'memory') {
        const original = this.store.db
          .prepare(
            "SELECT sourceId,kind,text,occurredAt FROM memory_evidence WHERE memoryId=? AND kind IN ('owner','observation','command') ORDER BY recordedAt DESC,rowid DESC LIMIT 1",
          )
          .get(node.sourceId) as MemoryEvidence | undefined;
        if (original && ['owner-statement', 'legacy-memory'].includes(node.sourceKind))
          return { ...original, text: node.text + '\n原始依据：' + original.text };
      }
      const kind =
        node.sourceType === 'manual' || node.sourceKind === 'owner-notebook'
          ? 'owner'
          : node.grounding === 'observed' && node.sourceType === 'moment'
            ? 'observation'
            : node.grounding === 'command' && node.meta.stage === 'VERIFIED'
              ? 'command'
              : 'inference';
      return {
        sourceId: node.id + '@' + node.revision,
        kind,
        text: node.text,
        occurredAt: node.at,
      };
    });
  }
  linkTopic(title: string, category: string, refs: CognitiveNode[]) {
    const name = text(title, 80),
      canonical = name
        .normalize('NFKC')
        .replace(/[^\p{L}\p{N}]/gu, '')
        .toLowerCase();
    if (
      !canonical ||
      !['topic', 'place', 'activity', 'knowledge'].includes(category) ||
      !refs.length ||
      refs.some((node) => node.kind === 'topic')
    )
      throw Error('主题需要标题、分类与原始来源');
    const id = 'topic:' + hash(category + ':' + canonical).slice(0, 32);
    if (!this.get(id))
      this.putSource({
        id,
        kind: 'topic',
        sourceType: 'topic',
        sourceId: id.slice(6),
        content: name,
        sourceKind: 'topic-index',
        grounding: 'reported',
        confidence: 0.5,
        importance: 0.6,
        at: new Date(this.now()).toISOString(),
        meta: { topicCategory: category },
        protected: true,
      });
    for (const source of refs)
      this.link(source.id, id, 'about-topic', 0.7, '有来源的主题归类，不表示人物身份相同', [
        source.id,
      ]);
    return this.get(id)!;
  }
  topics() {
    return (
      this.store.db
        .prepare(
          "SELECT n.id,n.text AS title,n.meta,count(l.a) AS count FROM cognitive_nodes n JOIN cognitive_links l ON l.b=n.id AND l.kind='about-topic' AND l.weight>0 JOIN cognitive_nodes source ON source.id=l.a AND source.status IN ('active','contested') WHERE n.kind='topic' AND n.status='active' GROUP BY n.id ORDER BY n.text",
        )
        .all() as { id: string; title: string; meta: string; count: number }[]
    ).map(({ meta, ...topic }) => ({ ...topic, category: JSON.parse(meta).topicCategory }));
  }
  archive(id: string, expectedRevision: number, archived: boolean) {
    const node = this.get(id);
    if (!node || node.sourceType !== 'derived') throw Error('原始来源请在对应记录中归档');
    if (node.revision !== expectedRevision) throw Error('记忆版本已变化');
    if (
      !archived &&
      this.store.db
        .prepare(
          'SELECT 1 FROM cognitive_sources s JOIN cognitive_nodes n ON n.id=s.sourceId WHERE s.nodeId=? AND s.revision=? AND (s.sourceHash<>n.hash OR s.sourceRevision<>n.revision) LIMIT 1',
        )
        .get(id, node.revision)
    )
      throw Error('来源已变化，需先重新核对，不能直接恢复旧理解');
    const revision = node.revision + 1,
      meta = { ...node.meta, actor: 'owner', ownerArchived: archived },
      at = new Date(this.now()).toISOString(),
      digest = hash(json([node.text, meta, revision]));
    this.store.db.exec('SAVEPOINT cognitive_archive');
    try {
      const archUpd = this.store.db
        .prepare(
          'UPDATE cognitive_nodes SET status=?,revision=?,hash=?,meta=?,updatedAt=? WHERE id=?',
        )
        .run(archived ? 'archived' : 'active', revision, digest, json(meta), at, id);
      this.noteNodeWrite(id, archUpd.changes);
      if (this.syncCacheValid) {
        this.cachedExisting.set(id, {
          hash: digest,
          status: archived ? 'archived' : 'active',
          revision,
          sourceType: node.sourceType,
        });
      }
      this.store.db
        .prepare(
          'INSERT INTO cognitive_sources SELECT nodeId,?,sourceId,sourceHash,sourceRevision FROM cognitive_sources WHERE nodeId=? AND revision=?',
        )
        .run(revision, id, node.revision);
      this.store.db
        .prepare('INSERT INTO cognitive_versions VALUES(?,?,?,?,?,?,?,?)')
        .run(
          id,
          revision,
          node.text,
          at,
          'owner',
          archived ? '人工归档' : '人工恢复',
          json(this.sources(id)),
          json({ ...node, status: archived ? 'archived' : 'active', meta }),
        );
      this.invalidateDependents(id, digest);
      this.store.db.exec('RELEASE cognitive_archive');
      return { node: this.get(id) };
    } catch (error) {
      this.invalidateSyncCache();
      this.store.db.exec('ROLLBACK TO cognitive_archive; RELEASE cognitive_archive');
      throw error;
    }
  }
  private derive(
    b: NonNullable<CognitiveProposal['beliefs']>[number],
    refs: CognitiveNode[],
    actor: 'model' | 'owner',
    reason = '经历巩固',
  ) {
    if (!b.replaces && actor === 'model') {
      const candidates = this.store.db
        .prepare(
          "SELECT id FROM cognitive_nodes WHERE sourceType='derived' AND text=? AND status IN ('active','contested')",
        )
        .all(text(b.text)) as { id: string }[];
      for (const candidate of candidates) {
        const existing = this.get(candidate.id)!;
        const sources = this.store.db
          .prepare(
            'SELECT sourceId,sourceHash FROM cognitive_sources WHERE nodeId=? AND revision=?',
          )
          .all(existing.id, existing.revision) as { sourceId: string; sourceHash: string }[];
        if (
          sources.length === refs.length &&
          sources.every((source) =>
            refs.some((ref) => ref.id === source.sourceId && ref.hash === source.sourceHash),
          )
        )
          return existing;
      }
    }
    const content = text(b.text, 2400);
    if (!content) throw Error('认知内容为空');
    const signature =
      'claim-signature:' +
      hash(
        json([
          content,
          refs.map((n) => [n.id, hash(n.text)]).sort((a, b) => a[0].localeCompare(b[0])),
        ]),
      );
    if (
      actor === 'model' &&
      this.store.db.prepare('SELECT 1 FROM cognitive_tombstones WHERE id=?').get(signature)
    )
      throw Error('这条同来源认知已被人工遗忘，需有新证据才能重新建立');
    if (
      actor === 'model' &&
      claimsUnverifiedDeliveryOrPayment(content) &&
      !refs.some((n) => n.meta.networkDeliveryVerified === true)
    )
      throw Error('来源不能证明送达、已读或支付成功');
    if (
      b.kind === 'procedural' &&
      !refs.some(
        (n) =>
          n.meta.verifiedProcedure || (n.meta.stage === 'VERIFIED' && n.meta.dispatched !== false),
      )
    )
      throw Error('程序性认知需要实际核验来源');
    const old = b.replaces ? this.get(b.replaces) : undefined;
    if (b.replaces && (!old || old.sourceType !== 'derived')) throw Error('不能改写原始来源');
    if (actor === 'model' && old?.meta.actor === 'owner')
      throw Error('人工认知需人工决定更正，不能静默覆盖');
    if (
      old &&
      ((b.subject && b.subject !== old.meta.subject) ||
        (b.predicate && b.predicate !== old.meta.predicate))
    )
      throw Error('不能用另一个对象或属性覆盖旧认知');
    const id = old?.id ?? 'belief:' + randomUUID(),
      revision = (old?.revision ?? 0) + 1,
      at = new Date(this.now()).toISOString();
    const sourceIds = refs.map((n) => n.id),
      confidence = Math.min(
        bounded(b.confidence, 0.6),
        ...refs.map((n) => n.confidence),
        actor === 'owner' ? 0.95 : 0.75,
      );
    const meta = {
      subject: text(b.subject ?? old?.meta.subject, 120),
      predicate: text(b.predicate ?? old?.meta.predicate, 120),
      memoryType: b.kind ?? old?.meta.memoryType ?? 'semantic',
      actor,
    };
    const digest = hash(json([content, sourceIds, meta, revision]));
    const deriveWrite = this.store.db
      .prepare(
        `INSERT INTO cognitive_nodes(id,kind,sourceType,sourceId,text,sourceKind,grounding,confidence,importance,status,revision,at,updatedAt,hash,meta,protected) VALUES(?,'belief','derived',? ,? ,?,?,?,?,'active',?,?,?,?,?,0) ON CONFLICT(id) DO UPDATE SET text=excluded.text,sourceKind=excluded.sourceKind,grounding=excluded.grounding,confidence=excluded.confidence,importance=excluded.importance,revision=excluded.revision,updatedAt=excluded.updatedAt,hash=excluded.hash,meta=excluded.meta,status='active'`,
      )
      .run(
        id,
        id,
        content,
        actor === 'owner' ? 'owner-correction' : 'consolidated-inference',
        actor === 'owner' ? 'reported' : 'inferred',
        confidence,
        bounded(b.importance, 0.65),
        revision,
        old?.at ?? at,
        at,
        digest,
        json(meta),
      );
    this.noteNodeWrite(id, deriveWrite.changes);
    if (this.syncCacheValid) {
      this.cachedExisting.set(id, { hash: digest, status: 'active', revision, sourceType: 'derived' });
    }
    for (const sourceId of sourceIds)
      this.store.db
        .prepare(
          'INSERT OR IGNORE INTO cognitive_sources(nodeId,revision,sourceId,sourceHash,sourceRevision) VALUES(?,?,?,?,?)',
        )
        .run(
          id,
          revision,
          sourceId,
          refs.find((n) => n.id === sourceId)!.hash,
          refs.find((n) => n.id === sourceId)!.revision,
        );
    this.store.db
      .prepare(
        'INSERT INTO cognitive_versions(nodeId,revision,text,at,actor,reason,sources,snapshot) VALUES(?,?,?,?,?,?,?,?)',
      )
      .run(
        id,
        revision,
        content,
        at,
        actor,
        text(reason, 500),
        json(sourceIds),
        json({
          grounding: actor === 'owner' ? 'reported' : 'inferred',
          confidence,
          importance: bounded(b.importance, 0.65),
          meta,
        }),
      );
    if (old?.meta.sourceChanged)
      this.store.db.prepare('DELETE FROM cognitive_queue WHERE nodeId=?').run(id);
    if (old) this.invalidateDependents(id, digest);
    if (meta.subject && meta.predicate) {
      for (const row of this.store.db
        .prepare(
          "SELECT id FROM cognitive_nodes WHERE sourceType='derived' AND id<>? AND status IN ('active','contested')",
        )
        .all(id) as { id: string }[]) {
        const other = this.get(row.id)!;
        if (
          other.meta.subject === meta.subject &&
          other.meta.predicate === meta.predicate &&
          other.text !== content
        ) {
          if (actor === 'owner') {
            const supUpd = this.store.db
              .prepare("UPDATE cognitive_nodes SET status='superseded' WHERE id=?")
              .run(other.id);
            this.noteNodeWrite(other.id, supUpd.changes);
            if (this.syncCacheValid) {
              this.cachedExisting.set(other.id, {
                hash: other.hash,
                status: 'superseded',
                revision: other.revision,
                sourceType: other.sourceType,
              });
            }
            this.invalidateDependents(other.id, other.hash, true);
            this.link(
              id,
              other.id,
              'supersedes',
              1,
              '主人明确更正；旧理解保留为历史，不再作为当前认知',
              sourceIds,
            );
            this.store.db
              .prepare(
                "UPDATE cognitive_links SET weight=0,reason='历史矛盾，已由主人更正' WHERE kind='contradicts' AND ((a=? AND b=?) OR (a=? AND b=?))",
              )
              .run(id, other.id, other.id, id);
          } else {
            const conUpd = this.store.db
              .prepare("UPDATE cognitive_nodes SET status='contested' WHERE id IN (?,?)")
              .run(id, other.id);
            if (Number(conUpd.changes) > 0) this.invalidateNodeCache();
            if (this.syncCacheValid) {
              const curEntry = this.cachedExisting.get(id);
              if (curEntry) curEntry.status = 'contested';
              const othEntry = this.cachedExisting.get(other.id);
              if (othEntry) othEntry.status = 'contested';
            }
            this.link(
              id,
              other.id,
              'contradicts',
              1,
              '同一对象/属性存在不同理解，待更多证据',
              sourceIds,
            );
          }
        }
      }
    }
    return this.get(id)!;
  }
  private link(
    a: string,
    b: string,
    kind: string,
    weight: number,
    reason: string,
    sources: string[],
  ) {
    this.store.db
      .prepare(
        'INSERT INTO cognitive_links VALUES(?,?,?,?,?,?) ON CONFLICT(a,b,kind) DO UPDATE SET weight=excluded.weight,reason=excluded.reason,sources=excluded.sources',
      )
      .run(a, b, kind, weight, reason, json(sources));
  }
  revise(id: string, content: string, reason: string, expectedRevision: number) {
    this.synchronize();
    const old = this.get(id);
    if (!old || old.sourceType !== 'derived') throw Error('原始记录请在对应笔记/来源处修改');
    if (old.revision !== expectedRevision) throw Error('认知版本已变化，草稿未覆盖');
    if (!text(content)) throw Error('认知内容为空');
    if (!text(reason)) throw Error('更正需要说明原因');
    const manual = 'manual:' + randomUUID(),
      at = new Date(this.now()).toISOString();
    this.store.db.exec('SAVEPOINT cognitive_revise');
    try {
      this.putSource({
        id: manual,
        kind: 'note',
        sourceType: 'manual',
        sourceId: manual,
        content: text(content),
        sourceKind: 'owner-correction',
        grounding: 'reported',
        confidence: 0.95,
        importance: 0.85,
        at,
        meta: { reason: text(reason) },
        protected: true,
      });
      const node = this.derive(
        {
          text: content,
          replaces: id,
          sources: [manual],
          subject: old.meta.subject,
          predicate: old.meta.predicate,
          confidence: 0.9,
          importance: old.importance,
        },
        [this.get(manual)!],
        'owner',
        reason,
      );
      this.store.db.exec('RELEASE cognitive_revise');
      return { node };
    } catch (error) {
      this.invalidateSyncCache();
      this.store.db.exec('ROLLBACK TO cognitive_revise; RELEASE cognitive_revise');
      throw error;
    }
  }
  private erase(id: string, tombstone = true) {
    const ids = new Set([id]),
      queue = [id];
    while (queue.length) {
      const source = queue.shift()!;
      for (const r of this.store.db
        .prepare('SELECT DISTINCT nodeId FROM cognitive_sources WHERE sourceId=?')
        .all(source) as { nodeId: string }[])
        if (!ids.has(r.nodeId)) {
          ids.add(r.nodeId);
          queue.push(r.nodeId);
        }
    }
    if (tombstone && this.get(id)?.sourceType === 'derived') {
      for (const nodeId of [...ids])
        for (const parent of this.sources(nodeId)) {
          const p = this.get(parent);
          if (
            p?.sourceType === 'manual' &&
            (
              this.store.db
                .prepare('SELECT DISTINCT nodeId FROM cognitive_sources WHERE sourceId=?')
                .all(parent) as { nodeId: string }[]
            ).every((r) => ids.has(r.nodeId))
          )
            ids.add(parent);
        }
    }
    const erased = [...ids]
      .flatMap((id) => {
        const node = this.get(id);
        return node ? [node.id, node.sourceId, node.text] : [id];
      })
      .filter(Boolean)
      .map((value) => JSON.stringify(value));
    // Prepared results are derived data too: a recovery must not recreate erased material.
    const erasedJobs = (
      this.store.db
        .prepare('SELECT id,sourceIds,payload,result FROM cognitive_reflections')
        .all() as any[]
    )
      .filter((job) =>
        erased.some((value) =>
          [job.sourceIds, job.payload, job.result].some(
            (body) => typeof body === 'string' && body.includes(value),
          ),
        ),
      )
      .map((job) => job.id);
    // Compute claim-signature tombstones before deleting any node so ON DELETE CASCADE
    // cannot strip parent rows from cognitive_sources or cognitive_versions mid-loop.
    const claimTombstones: string[] = [];
    const memorySourceIds: string[] = [];
    for (const nodeId of ids) {
      const n = this.get(nodeId);
      if (n?.sourceType === 'memory') memorySourceIds.push(n.sourceId);
      if (tombstone && n?.sourceType === 'derived') {
        const refs = (
          this.store.db
            .prepare(
              'SELECT sourceId,sourceRevision FROM cognitive_sources WHERE nodeId=? AND revision=?',
            )
            .all(nodeId, n.revision) as { sourceId: string; sourceRevision: number }[]
        )
          .map((r) => {
            const source = this.get(r.sourceId);
            const version = this.store.db
              .prepare('SELECT text FROM cognitive_versions WHERE nodeId=? AND revision=?')
              .get(r.sourceId, r.sourceRevision) as { text: string } | undefined;
            return source ? { ...source, text: version?.text ?? source.text } : undefined;
          })
          .filter((v): v is CognitiveNode => !!v);
        claimTombstones.push(
          'claim-signature:' +
            hash(
              json([
                n.text,
                refs.map((v) => [v.id, hash(v.text)]).sort((a, b) => a[0].localeCompare(b[0])),
              ]),
            ),
        );
      }
    }
    const erasedAt = new Date(this.now()).toISOString();
    this.store.db.exec('BEGIN IMMEDIATE');
    try {
      for (const jobId of erasedJobs)
        this.store.db.prepare('DELETE FROM cognitive_reflections WHERE id=?').run(jobId);
      for (const signature of claimTombstones)
        this.store.db
          .prepare('INSERT OR REPLACE INTO cognitive_tombstones VALUES(?,?)')
          .run(signature, erasedAt);
      for (const rawId of memorySourceIds) this.store.deleteMemory(rawId);
      for (const nodeId of ids) {
        if (tombstone)
          this.store.db
            .prepare('INSERT OR REPLACE INTO cognitive_tombstones VALUES(?,?)')
            .run(nodeId, erasedAt);
        const delRes = this.store.db.prepare('DELETE FROM cognitive_nodes WHERE id=?').run(nodeId);
        this.noteNodeWrite(nodeId, delRes.changes);
        if (this.syncCacheValid) {
          this.cachedExisting.delete(nodeId);
          if (tombstone) this.cachedTombstones.add(nodeId);
        }
      }
      this.invalidateVectorCache();
      this.dirtyAccessOverflow = true;
      for (const l of this.store.db
        .prepare('SELECT a,b,kind,sources FROM cognitive_links')
        .all() as any[])
        if ((JSON.parse(l.sources) as string[]).some((v) => ids.has(v)))
          this.store.db
            .prepare('DELETE FROM cognitive_links WHERE a=? AND b=? AND kind=?')
            .run(l.a, l.b, l.kind);
      for (const s of this.store.db
        .prepare('SELECT id,sources FROM cognitive_suggestions')
        .all() as any[])
        if ((JSON.parse(s.sources) as string[]).some((v) => ids.has(v)))
          this.store.db.prepare('DELETE FROM cognitive_suggestions WHERE id=?').run(s.id);
      this.store.db.exec('COMMIT');
    } catch (e) {
      this.store.db.exec('ROLLBACK');
      this.invalidateSyncCache();
      throw e;
    }
    this.queryCache.clear();
    const generation = (this.store.get<number>('memoryGeneration') ?? 0) + 1;
    this.store.set('memoryGeneration', generation);
    this.store.set('memoryErasure', { generation, ids: [...ids] });
    this.store.set('memorySyncPending', true);
    return [...ids];
  }
  forgetMemory(id: string) {
    this.synchronize(true);
    const nodeId = 'memory:' + id;
    if (this.get(nodeId)) return this.forget(nodeId, true);
    this.store.deleteMemory(id);
    this.store.db
      .prepare('INSERT OR REPLACE INTO cognitive_tombstones VALUES(?,?)')
      .run(nodeId, new Date(this.now()).toISOString());
    this.close();
    return {
      deletedIds: [nodeId],
      sourceDeleted: true,
      scope:
        '原记忆及认知派生已清理；人工编辑的独立笔记原件、其他独立来源和历史备份不在本次删除范围',
    };
  }
  sourceRemoved(id: string) {
    const ids = this.get(id) ? this.erase(id, false) : [];
    this.close();
    return ids;
  }
  forget(id: string, synchronized = false) {
    if (!synchronized) this.synchronize(true);
    const n = this.get(id);
    if (!n) throw Error('记忆已不存在');
    if (n.protected && n.sourceType !== 'memory')
      throw Error('此来源受保护，请在原始笔记或人物资料中删除；不会伪装成已经擦除原文');
    const deletedIds = this.erase(id);
    let sourceDeleted = false;
    if (n.sourceType === 'memory') {
      this.store.deleteMemory(n.sourceId);
      sourceDeleted = true;
    } else if (n.sourceType === 'tip') {
      const tips = this.store.get<any[]>('experienceTips') ?? [];
      this.store.set(
        'experienceTips',
        tips.filter((t) => t.id !== n.sourceId),
      );
      this.store.set('memorySyncPending', true);
      sourceDeleted = true;
    }
    this.close();
    return {
      deletedIds,
      sourceDeleted,
      scope: sourceDeleted
        ? '原记忆及认知派生已清理；人工编辑的独立笔记原件、其他独立来源和历史备份不在本次删除范围'
        : '该认知及依赖它的派生；原始经历仍保留',
    };
  }
  interests(context: CognitionContext = {}) {
    const rows = this.store.db
      .prepare(
        "SELECT e.* FROM cognitive_interest_evidence e JOIN cognitive_nodes n ON n.id=e.sourceId WHERE e.sourceHash=n.hash AND n.status IN ('active','contested') ORDER BY e.day,e.sourceId",
      )
      .all() as unknown as Array<InterestEvidence & { topic: string }>;
    const topics = new Map<string, typeof rows>();
    for (const r of rows) {
      const n = this.get(r.sourceId)!;
      if (!this.matchesContext(n, context)) continue;
      // Re-evaluate old evidence too: a legacy launch ACK or explicit:true on an
      // action is not participation or an independently expressed preference.
      const engaged = n.meta.participation === true && n.meta.engaged === true;
      const explicit = Boolean(
        (n.meta.selfReport || n.sourceKind === 'owner-notebook') &&
        explicitInterestExpression(n.text, r.stance),
      );
      const group = topics.get(r.topic) ?? [];
      group.push({ ...r, engaged: engaged ? 1 : 0, explicit: explicit ? 1 : 0 });
      topics.set(r.topic, group);
    }
    return [...topics]
      .map(([topic, items]) => {
        const positive = new Set(
          items.filter((r) => r.engaged && r.stance === 'positive').map((r) => r.day),
        );
        const negative = new Set(
          items
            .filter((r) => (r.engaged || r.explicit) && r.stance === 'negative')
            .map((r) => r.day),
        );
        const explicit = items.some((r) => r.explicit && r.stance === 'positive');
        const strength = (days: Set<string>) =>
          [...days].reduce((sum, day) => {
            const parsed = Date.parse(day);
            if (!Number.isFinite(parsed)) return sum;
            return sum + Math.pow(0.5, Math.max(0, (this.now() - parsed) / DAY) / 90);
          }, 0);
        const p = strength(positive),
          n = strength(negative),
          score = Math.max(0, (p - n * 1.3) / (p + n + 2));
        return {
          topic,
          score: Math.round(score * 1000) / 1000,
          days: positive.size,
          state:
            positive.size >= 3 && explicit && score >= 0.5
              ? ('stable' as const)
              : ('emerging' as const),
          sourceIds: items.slice(-80).map((r) => r.sourceId),
          explicit,
        };
      })
      .sort((a, b) => b.score - a.score);
  }
  suggestions(context: CognitionContext = {}) {
    const stored = (
      this.store.db
        .prepare(
          'SELECT title,reason,sources,at FROM cognitive_suggestions ORDER BY at DESC LIMIT 8',
        )
        .all() as any[]
    )
      .filter((s) => {
        const parsedAt = Date.parse(s.at);
        const refs = JSON.parse(s.sources) as string[];
        return (
          Number.isFinite(parsedAt) &&
          this.now() - parsedAt < 7 * DAY &&
          refs.length > 0 &&
          refs.every((id) => {
            const n = this.get(id);
            return (
              !!n &&
              ['active', 'contested'].includes(n.status) &&
              this.matchesContext(n, context)
            );
          })
        );
      })
      .map((s) => ({ title: s.title, reason: s.reason, sourceIds: JSON.parse(s.sources) }));
    const interests = this.interests(context)
      .filter((t) => t.state === 'stable')
      .slice(0, 2)
      .map((t) => ({
        title: '继续探索' + t.topic,
        reason: `有${t.days}天独立参与与明确表达支持的兴趣，可继续或换别的，由你决定`,
        sourceIds: t.sourceIds.slice(-8),
      }));
    return [...stored, ...interests].slice(0, 5);
  }
  status() {
    const model = this.embedding?.modelKey ?? '',
      counts = {
        nodes: Number(
          (this.store.db.prepare('SELECT count(*) n FROM cognitive_nodes').get() as any).n,
        ),
        vectors: Number(
          (
            this.store.db
              .prepare('SELECT count(*) n FROM cognitive_vectors WHERE modelKey=?')
              .get(model) as any
          ).n,
        ),
        pending: Number(
          (
            this.store.db
              .prepare(
                "SELECT count(*) n FROM cognitive_nodes n LEFT JOIN cognitive_vectors v ON v.nodeId=n.id AND v.modelKey=? WHERE n.status IN ('active','contested') AND (v.nodeId IS NULL OR v.hash<>n.hash)",
              )
              .get(model) as any
          ).n,
        ),
        links: Number(
          (this.store.db.prepare('SELECT count(*) n FROM cognitive_links').get() as any).n,
        ),
      };
    const reviewNeeded = (
      this.store.db
        .prepare(
          "SELECT id,text,kind,sourceType,protected,revision,status FROM cognitive_nodes WHERE status='archived' AND json_extract(meta,'$.sourceChanged')=1 ORDER BY revision DESC,seq DESC LIMIT 20",
        )
        .all() as any[]
    ).map((n) => ({ ...n, text: n.text.slice(0, 240), protected: !!n.protected }));
    return {
      enabled: this.enabled(),
      reviewNeeded,
      lastInfluence: this.store.get('lastCognitiveInfluence') ?? null,
      embedding: this.embedding?.status() ?? {
        state: 'unavailable',
        modelKey: '',
        dimensions: 0,
        localOnly: true as const,
      },
      counts,
      interests: this.enabled() ? this.interests() : [],
      suggestions: this.enabled() ? this.suggestions() : [],
      usage: { requests: this.usage().requests, limit: this.configuration().reflectionRequests },
      lastSync: this.lastSync,
      lastError: this.lastError,
    };
  }
  close() {
    this.queryCache.clear();
    this.pendingSummaryMissing.clear();
    this.recalledIds = [];
    this.invalidateVectorCache();
    this.invalidateNodeCache();
    this.dirtyAccessOverflow = true;
    this.syncCacheValid = false;
    this.embeddingInstance?.close();
    if (this.embeddingFactory) this.embeddingInstance = undefined;
  }
}
