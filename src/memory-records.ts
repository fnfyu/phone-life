import { createHash, randomUUID } from 'node:crypto';
import type { Store } from './store.js';
import { redact } from './store.js';
import type { Memory } from './types.js';

export type MemoryAction = 'ADD' | 'UPDATE' | 'CORRECT' | 'REINFORCE' | 'ARCHIVE' | 'RESTORE';
export type EvidenceKind = 'owner' | 'observation' | 'command' | 'inference' | 'summary' | 'legacy';
export interface MemoryEvidence {
  sourceId: string;
  kind: EvidenceKind;
  text: string;
  occurredAt?: string | null;
}
export interface MemoryUpdate {
  action: MemoryAction;
  id?: string;
  type?: Memory['type'];
  content?: string;
  importance?: number;
  confidence?: number;
  expectedRevision?: number;
  occurredAt?: string | null;
  subject?: string;
  predicate?: string;
  operationId: string;
  evidence: MemoryEvidence[];
}
export interface MemoryRecord extends Memory {
  revision: number;
  status: 'active' | 'archived';
  occurredAt: string | null;
  recordedAt: string;
  sourceKind: EvidenceKind;
  subject: string;
  predicate: string;
  lastEvidenceAt: string | null;
}
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const fingerprint = (type: string, content: string) =>
  digest(type + ':' + content.toLowerCase().replace(/\s+/g, ' '));
const independent = (kind: EvidenceKind) => ['owner', 'observation', 'command'].includes(kind);
export function supportedMemoryEvidence(evidence: MemoryEvidence[], content: string) {
  const normalized = content.normalize('NFKC').replace(/\s+/g, ' ').trim();
  return evidence
    .map((item) => ({
      ...item,
      kind:
        normalized && item.text.normalize('NFKC').replace(/\s+/g, ' ').includes(normalized)
          ? item.kind
          : ('inference' as const),
    }))
    .sort((a, b) => Number(independent(b.kind)) - Number(independent(a.kind)));
}
const bounded = (value: number) => Math.min(1, Math.max(0, value));

export function migrateMemoryRecords(store: Store) {
  const db = store.db,
    columns = new Set(
      (db.prepare('PRAGMA table_info(memories)').all() as { name: string }[]).map(
        (row) => row.name,
      ),
    );
  db.exec('SAVEPOINT memory_records_migration');
  try {
    for (const [name, type] of Object.entries({
      revision: 'INTEGER NOT NULL DEFAULT 1',
      status: "TEXT NOT NULL DEFAULT 'active'",
      occurredAt: 'TEXT',
      recordedAt: "TEXT NOT NULL DEFAULT ''",
      sourceKind: "TEXT NOT NULL DEFAULT 'legacy'",
      subject: "TEXT NOT NULL DEFAULT ''",
      predicate: "TEXT NOT NULL DEFAULT ''",
      lastEvidenceAt: 'TEXT',
    }))
      if (!columns.has(name)) db.exec(`ALTER TABLE memories ADD COLUMN ${name} ${type}`);
    db.exec(`CREATE TABLE IF NOT EXISTS memory_versions(memoryId TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,revision INTEGER NOT NULL,operation TEXT NOT NULL,actor TEXT NOT NULL,recordedAt TEXT NOT NULL,snapshot TEXT NOT NULL,PRIMARY KEY(memoryId,revision));
   CREATE TABLE IF NOT EXISTS memory_evidence(memoryId TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,sourceId TEXT NOT NULL,kind TEXT NOT NULL,text TEXT NOT NULL,occurredAt TEXT,recordedAt TEXT NOT NULL,PRIMARY KEY(memoryId,sourceId));
   CREATE TABLE IF NOT EXISTS memory_operations(id TEXT PRIMARY KEY,payloadHash TEXT NOT NULL,memoryId TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,resultRevision INTEGER NOT NULL,recordedAt TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS memory_metrics(id INTEGER PRIMARY KEY AUTOINCREMENT,at TEXT NOT NULL,phase TEXT NOT NULL,cold INTEGER NOT NULL,elapsedMs REAL NOT NULL,items INTEGER NOT NULL,chars INTEGER NOT NULL,inputTokens INTEGER,outputTokens INTEGER,usageKnown INTEGER);
   CREATE INDEX IF NOT EXISTS memory_evidence_source ON memory_evidence(sourceId);
   CREATE INDEX IF NOT EXISTS memory_records_subject ON memories(subject,predicate,status);`);
    if (!db.prepare('SELECT 1 FROM migrations WHERE version=8').get()) {
      db.exec(
        "UPDATE memories SET recordedAt=createdAt,sourceKind=CASE WHEN evidence LIKE 'model inference%' THEN 'inference' WHEN evidence LIKE 'lived-day:%' OR evidence LIKE 'compressed evidence:%' THEN 'summary' ELSE 'legacy' END WHERE recordedAt=''",
      );
      for (const row of db.prepare('SELECT * FROM memories').all() as unknown as MemoryRecord[]) {
        db.prepare('INSERT OR IGNORE INTO memory_versions VALUES(?,?,?,?,?,?)').run(
          row.id,
          row.revision,
          'ADD',
          'legacy',
          row.recordedAt,
          JSON.stringify(row),
        );
        db.prepare('INSERT OR IGNORE INTO memory_evidence VALUES(?,?,?,?,?,?)').run(
          row.id,
          'legacy:' + digest(row.evidence),
          row.sourceKind,
          row.evidence,
          null,
          row.recordedAt,
        );
      }
      db.prepare('INSERT INTO migrations VALUES(8,?)').run(new Date().toISOString());
    }
    db.exec('RELEASE memory_records_migration');
  } catch (error) {
    db.exec('ROLLBACK TO memory_records_migration; RELEASE memory_records_migration');
    throw error;
  }
}

export function readMemoryRecord(store: Store, id: string) {
  const record = store.db.prepare('SELECT * FROM memories WHERE id=?').get(id) as unknown as
    MemoryRecord | undefined;
  if (!record) throw Error('记忆不存在');
  return {
    record,
    evidence: store.db
      .prepare('SELECT * FROM memory_evidence WHERE memoryId=? ORDER BY recordedAt,sourceId')
      .all(id),
    history: store.db
      .prepare('SELECT * FROM memory_versions WHERE memoryId=? ORDER BY revision DESC')
      .all(id)
      .map((row: any) => ({ ...row, snapshot: JSON.parse(row.snapshot) })),
  };
}

/** The original memories table remains authoritative. Evidence and history commit with it. */
export function writeMemoryRecord(
  store: Store,
  input: MemoryUpdate,
  actor: 'owner' | 'model' | 'external' | 'system',
) {
  const db = store.db,
    now = new Date().toISOString(),
    payloadHash = digest(JSON.stringify([actor, input]));
  if (!input.operationId || input.operationId.length > 300)
    throw Error('记忆操作需要有界的幂等标识');
  if (!['ADD', 'UPDATE', 'CORRECT', 'REINFORCE', 'ARCHIVE', 'RESTORE'].includes(input.action))
    throw Error('记忆操作类型无效');
  if (
    !input.evidence.length ||
    input.evidence.length > 24 ||
    input.evidence.some(
      (e) =>
        !e.sourceId ||
        e.sourceId.length > 300 ||
        !['owner', 'observation', 'command', 'inference', 'summary', 'legacy'].includes(e.kind) ||
        typeof e.text !== 'string',
    )
  )
    throw Error('记忆操作需要真实来源');
  if (input.occurredAt != null && !Number.isFinite(Date.parse(input.occurredAt)))
    throw Error('发生时间无效');
  for (const value of [input.importance, input.confidence])
    if (value !== undefined && (!Number.isFinite(value) || value < 0 || value > 1))
      throw Error('重要性和置信度须在0到1之间');
  db.exec('SAVEPOINT memory_record_write');
  try {
    const previousOperation = db
      .prepare('SELECT * FROM memory_operations WHERE id=?')
      .get(input.operationId) as { payloadHash: string; memoryId: string } | undefined;
    if (previousOperation) {
      if (previousOperation.payloadHash !== payloadHash) throw Error('操作标识已用于其他内容');
      db.exec('RELEASE memory_record_write');
      return { ...readMemoryRecord(store, previousOperation.memoryId), duplicate: true };
    }
    const content =
      input.content === undefined ? undefined : redact(input.content).trim().slice(0, 3000);
    let old = input.id
      ? (db.prepare('SELECT * FROM memories WHERE id=?').get(input.id) as unknown as
          MemoryRecord | undefined)
      : undefined;
    if (input.id && !old) throw Error('目标记忆不存在');
    if (input.action !== 'ADD' && !old) throw Error('更新需要稳定的记忆ID');
    if (input.action !== 'ADD' && input.expectedRevision !== old!.revision)
      throw Error('记忆版本已变化；未覆盖原记录');
    const type = old?.type ?? input.type;
    if (!type || !['episodic', 'semantic', 'procedural', 'interest', 'goal'].includes(type))
      throw Error('长期记忆类型无效');
    if (!old && content)
      old = db
        .prepare('SELECT * FROM memories WHERE hash=?')
        .get(fingerprint(type, content)) as unknown as MemoryRecord | undefined;
    if (!old && !content) throw Error('记忆正文不能为空');
    const id = old?.id ?? randomUUID(),
      nextContent = content ?? old!.content;
    const existing = db
      .prepare('SELECT id FROM memories WHERE hash=? AND id<>?')
      .get(fingerprint(type, nextContent), id) as { id: string } | undefined;
    if (existing) throw Error('相同内容已有记忆：' + existing.id);
    if (
      input.action === 'REINFORCE' &&
      fingerprint(type, nextContent) !== fingerprint(type, old!.content)
    )
      throw Error('强化不能更改事实内容');
    const newEvidence = [...new Map(input.evidence.map((e) => [e.sourceId, e])).values()].filter(
      (e) =>
        !db
          .prepare('SELECT 1 FROM memory_evidence WHERE memoryId=? AND sourceId=?')
          .get(id, e.sourceId),
    );
    const statusOnly = input.action === 'ARCHIVE' || input.action === 'RESTORE';
    if (statusOnly && content !== undefined && content !== old?.content)
      throw Error('归档操作不能修改正文');
    if (
      old &&
      actor !== 'owner' &&
      actor !== 'system' &&
      old.sourceKind === 'owner' &&
      ['UPDATE', 'CORRECT'].includes(input.action) &&
      !input.evidence.some((e) => e.kind === 'owner')
    )
      throw Error('更改用户明确事实需要新的用户原始依据');
    if (
      old &&
      actor !== 'owner' &&
      actor !== 'system' &&
      independent(old.sourceKind) &&
      ['UPDATE', 'CORRECT'].includes(input.action) &&
      !input.evidence.some((e) => independent(e.kind))
    )
      throw Error('更改已确认事实需要新的原始依据');
    const freshIndependent = statusOnly
      ? []
      : newEvidence.filter((e) => {
          if (!independent(e.kind)) return false;
          const root = e.sourceId.replace(/@\d+$/, '');
          return (
            root !== 'memory:' + id &&
            !db
              .prepare(
                'SELECT 1 FROM memory_evidence WHERE memoryId=? AND (sourceId=? OR substr(sourceId,1,?)=?) LIMIT 1',
              )
              .get(id, root, root.length + 1, root + '@')
          );
        });
    if (
      old &&
      input.action === 'ADD' &&
      fingerprint(type, nextContent) !== fingerprint(type, old.content)
    )
      throw Error('已有记忆内容变化须使用UPDATE或CORRECT');
    const changed = !!old && ['UPDATE', 'CORRECT', 'ARCHIVE', 'RESTORE'].includes(input.action);
    const reinforced = !!old && freshIndependent.length > 0;
    const sourceKind = statusOnly
      ? old!.sourceKind
      : changed || !old
        ? input.evidence[0].kind
        : reinforced
          ? freshIndependent[0].kind
          : old.sourceKind;
    const confidenceLimit =
      sourceKind === 'inference' || sourceKind === 'summary'
        ? 0.65
        : sourceKind === 'observation'
          ? 0.85
          : sourceKind === 'command'
            ? 0.9
            : 1;
    const revision = (old?.revision ?? 0) + (!old || changed || reinforced ? 1 : 0);
    const record: MemoryRecord = {
      id,
      type,
      content: nextContent,
      importance: bounded(
        changed || !old
          ? (input.importance ?? old?.importance ?? 0.6)
          : reinforced
            ? Math.max(old.importance, Math.min(0.95, old.importance + 0.02))
            : old.importance,
      ),
      confidence: Math.min(
        confidenceLimit,
        bounded(
          changed || !old
            ? (input.confidence ?? old?.confidence ?? 0.65)
            : reinforced
              ? Math.min(0.95, old.confidence + 0.03)
              : old.confidence,
        ),
      ),
      evidence: old?.evidence ?? input.evidence[0].text,
      createdAt: old?.createdAt ?? now,
      updatedAt: !old || changed || reinforced ? now : old.updatedAt,
      count: old ? old.count + freshIndependent.length : 1,
      revision,
      status:
        input.action === 'ARCHIVE'
          ? 'archived'
          : input.action === 'RESTORE'
            ? 'active'
            : (old?.status ?? 'active'),
      occurredAt: changed || !old ? (input.occurredAt ?? old?.occurredAt ?? null) : old.occurredAt,
      recordedAt: old?.recordedAt ?? now,
      sourceKind,
      subject:
        changed || !old ? (input.subject?.trim().slice(0, 160) ?? old?.subject ?? '') : old.subject,
      predicate:
        changed || !old
          ? (input.predicate?.trim().slice(0, 160) ?? old?.predicate ?? '')
          : old.predicate,
      lastEvidenceAt: freshIndependent.length ? now : (old?.lastEvidenceAt ?? null),
    };
    db.prepare(
      `INSERT INTO memories(id,type,content,importance,confidence,evidence,createdAt,updatedAt,count,hash,revision,status,occurredAt,recordedAt,sourceKind,subject,predicate,lastEvidenceAt) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
   ON CONFLICT(id) DO UPDATE SET content=excluded.content,importance=excluded.importance,confidence=excluded.confidence,updatedAt=excluded.updatedAt,count=excluded.count,hash=excluded.hash,revision=excluded.revision,status=excluded.status,occurredAt=excluded.occurredAt,sourceKind=excluded.sourceKind,subject=excluded.subject,predicate=excluded.predicate,lastEvidenceAt=excluded.lastEvidenceAt`,
    ).run(
      ...[
        record.id,
        record.type,
        record.content,
        record.importance,
        record.confidence,
        record.evidence,
        record.createdAt,
        record.updatedAt,
        record.count,
        fingerprint(type, nextContent),
        record.revision,
        record.status,
        record.occurredAt,
        record.recordedAt,
        record.sourceKind,
        record.subject,
        record.predicate,
        record.lastEvidenceAt,
      ],
    );
    for (const evidence of newEvidence)
      db.prepare('INSERT INTO memory_evidence VALUES(?,?,?,?,?,?)').run(
        id,
        evidence.sourceId,
        evidence.kind,
        redact(evidence.text).slice(0, 5000),
        evidence.occurredAt ?? null,
        now,
      );
    if (!old || changed || reinforced)
      db.prepare('INSERT INTO memory_versions VALUES(?,?,?,?,?,?)').run(
        id,
        revision,
        old && input.action === 'ADD' ? 'REINFORCE' : input.action,
        actor,
        now,
        JSON.stringify(record),
      );
    db.prepare('INSERT INTO memory_operations VALUES(?,?,?,?,?)').run(
      input.operationId,
      payloadHash,
      id,
      revision,
      now,
    );
    if (!old || changed || reinforced) {
      store.set('memoryGeneration', (store.get<number>('memoryGeneration') ?? 0) + 1);
      store.set('memorySyncPending', true);
    }
    db.exec('RELEASE memory_record_write');
    return { ...readMemoryRecord(store, id), duplicate: !!old && !changed && !reinforced };
  } catch (error) {
    db.exec('ROLLBACK TO memory_record_write; RELEASE memory_record_write');
    throw error;
  }
}

export function memoryMetric(
  store: Store,
  phase: string,
  start: number,
  items = 0,
  chars = 0,
  cold = false,
  usage?: { inputTokens: number; outputTokens: number; usageKnown: boolean },
) {
  store.db
    .prepare(
      'INSERT INTO memory_metrics(at,phase,cold,elapsedMs,items,chars,inputTokens,outputTokens,usageKnown) VALUES(?,?,?,?,?,?,?,?,?)',
    )
    .run(
      new Date().toISOString(),
      phase,
      cold ? 1 : 0,
      Math.max(0, performance.now() - start),
      items,
      chars,
      usage?.usageKnown ? usage.inputTokens : null,
      usage?.usageKnown ? usage.outputTokens : null,
      usage ? Number(usage.usageKnown) : null,
    );
  store.db.exec(
    'DELETE FROM memory_metrics WHERE id < (SELECT coalesce(max(id),0)-2000 FROM memory_metrics)',
  );
}
