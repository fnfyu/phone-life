import { migrateMemoryRecords, writeMemoryRecord } from './memory-records.js';
import { executionTrace, traceStage } from './execution-trace.js';
import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync, existsSync, copyFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type {
  Approval,
  Config,
  Conversation,
  Goal,
  JournalEntry,
  LifeState,
  Memory,
} from './types.js';
import { defaultConfig, validateConfig } from './types.js';
export function redact(text: string): string {
  return text
    .replace(/(?:Bearer\s+)[\w.\-]+/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk-|api[_-]?key[=: ]+)[\w-]{8,}/gi, '[credential]')
    .replace(/\b\d{11,19}\b/g, '[private-number]')
    .slice(0, 12000);
}
export interface ModelUsageMeta {
  purpose?: string;
  provider?: string;
  model?: string;
}
export interface ModelUsageDetails {
  inputTokens?: number;
  outputTokens?: number;
  usageKnown?: boolean;
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
  reasoningOutputTokens?: number;
}
export interface ModelUsageRecord {
  id: string;
  at: string;
  settledAt: string | null;
  purpose: string;
  provider: string;
  model: string;
  status: 'pending' | 'known' | 'unknown';
  reservedInputTokens: number;
  reservedOutputTokens: number;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  cachedInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  reasoningOutputTokens: number | null;
}
export interface ModelUsageSummary {
  today: { day: string; requests: number; input: number; output: number; cost: number; unknown: number };
  recent: ModelUsageRecord[];
  last: ModelUsageRecord | null;
}
export class Store {
  readonly db: DatabaseSync;
  readonly directory: string;
  constructor(directory: string) {
    this.directory = directory;
    mkdirSync(directory, { recursive: true });
    const file = join(directory, 'phone-life.sqlite');
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    if ((this.db.prepare('PRAGMA quick_check').get() as any)?.quick_check !== 'ok') {
      this.db.close();
      throw new Error('数据库完整性检查失败；请使用诊断脚本恢复备份，原文件未覆盖');
    }
    this.db
      .exec(`CREATE TABLE IF NOT EXISTS migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY,value TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS goals(id TEXT PRIMARY KEY,source TEXT NOT NULL,title TEXT NOT NULL,reason TEXT NOT NULL,status TEXT NOT NULL,actions INTEGER NOT NULL,budget INTEGER NOT NULL,createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS memories(id TEXT PRIMARY KEY,type TEXT NOT NULL,content TEXT NOT NULL,importance REAL NOT NULL,confidence REAL NOT NULL,evidence TEXT NOT NULL,createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL,count INTEGER NOT NULL,hash TEXT UNIQUE NOT NULL);
    CREATE TABLE IF NOT EXISTS memory_archive(id TEXT PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,archivedAt TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS journal(id INTEGER PRIMARY KEY AUTOINCREMENT,day TEXT NOT NULL,createdAt TEXT NOT NULL,content TEXT NOT NULL,mood TEXT NOT NULL,package TEXT,goalId TEXT,hash TEXT UNIQUE NOT NULL);
   CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT,at TEXT NOT NULL,kind TEXT NOT NULL,goalId TEXT,package TEXT,data TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS idx_events_kind_id ON events(kind,id);
   CREATE TABLE IF NOT EXISTS approvals(id TEXT PRIMARY KEY,value TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS usage(day TEXT PRIMARY KEY,requests INTEGER NOT NULL DEFAULT 0,input INTEGER NOT NULL DEFAULT 0,output INTEGER NOT NULL DEFAULT 0,cost REAL NOT NULL DEFAULT 0,unknown INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE IF NOT EXISTS reservations(id TEXT PRIMARY KEY,day TEXT NOT NULL,input INTEGER NOT NULL,output INTEGER NOT NULL,cost REAL NOT NULL);
   CREATE TABLE IF NOT EXISTS request_usage(id TEXT PRIMARY KEY,day TEXT NOT NULL,at TEXT NOT NULL,settledAt TEXT,purpose TEXT NOT NULL,provider TEXT NOT NULL,model TEXT NOT NULL,reservedInput INTEGER NOT NULL,reservedOutput INTEGER NOT NULL,inputTokens INTEGER,outputTokens INTEGER,usageKnown INTEGER,cachedInputTokens INTEGER,cacheWriteInputTokens INTEGER,reasoningOutputTokens INTEGER);
   CREATE INDEX IF NOT EXISTS idx_request_usage_at ON request_usage(at DESC);
   INSERT OR IGNORE INTO migrations VALUES(1,strftime('%Y-%m-%dT%H:%M:%fZ','now'));`);
    // Interrupted calls may have incurred charges; retain full reservation on restart.
    this.db.exec('DELETE FROM reservations; DELETE FROM request_usage WHERE settledAt IS NULL;');
    if (!this.get('config')) this.set('config', defaultConfig);
    migrateMemoryRecords(this);
  }
  get<T>(key: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM kv WHERE key=?').get(key) as any;
    return row ? JSON.parse(row.value) : undefined;
  }
  set(key: string, value: unknown) {
    this.db
      .prepare('INSERT INTO kv VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(key, JSON.stringify(value));
  }
  config(): Config {
    const raw = this.get<Partial<Config>>('config') ?? {};
    return validateConfig({
      ...defaultConfig,
      ...raw,
      models: { ...defaultConfig.models, ...raw.models },
      budget: { ...defaultConfig.budget, ...raw.budget },
    });
  }
  saveConfig(c: unknown) {
    const raw = c as Partial<Config>;
    const value = validateConfig({
      ...defaultConfig,
      ...raw,
      models: { ...defaultConfig.models, ...raw.models },
      budget: { ...defaultConfig.budget, ...raw.budget },
    });
    this.set('config', value);
    return value;
  }
  event(
    kind: string,
    data: unknown,
    goalId: string | null = null,
    pkg: string | null = null,
  ): number {
    const context = executionTrace.getStore();
    if (context && data && typeof data === 'object') data = { ...data, traceId: context.id };
    const result = this.db
      .prepare('INSERT INTO events(at,kind,goalId,package,data) VALUES(?,?,?,?,?)')
      .run(
        new Date().toISOString(),
        kind,
        goalId,
        pkg,
        JSON.stringify(
          JSON.parse(JSON.stringify(data), (_key, value) =>
            typeof value === 'string' ? redact(value) : value,
          ),
        ),
      );
    return Number(result.lastInsertRowid);
  }
  events(limit = 100, before?: number) {
    return this.db
      .prepare('SELECT * FROM events WHERE id < ? ORDER BY id DESC LIMIT ?')
      .all(before ?? Number.MAX_SAFE_INTEGER, Math.min(500, Math.max(1, limit)))
      .map((r: any) => ({ ...r, data: JSON.parse(r.data) }));
  }
  timelineEvents(limit = 300, before?: number) {
    const keyKinds = [
      'diary-entry',
      'social-send-accepted',
      'goal-created',
      'life-plan-updated',
      'goal-budget-paused',
      'lived-day-consolidated',
      'experience-reviewed',
      'rest',
      'manual-wake',
      'runtime-control',
      'runtime-error',
      'action-error',
    ];
    const keyActionKinds = ['launch', 'send_chat', 'open_url', 'speak', 'listen'];
    const capped = Math.min(500, Math.max(1, Number.isFinite(limit) ? Math.floor(limit) : 300));
    const upperId = before ?? Number.MAX_SAFE_INTEGER;
    const keyRows = this.db
      .prepare(
        `SELECT * FROM events
         WHERE id < ?
           AND (
             kind IN (${keyKinds.map(() => '?').join(',')})
             OR (kind = 'media-sampled' AND COALESCE(json_extract(data, '$.trigger'), '') != 'preroll')
             OR (kind = 'action-start' AND json_extract(data, '$.action.kind') IN (${keyActionKinds.map(() => '?').join(',')}))
           )
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(upperId, ...keyKinds, ...keyActionKinds, capped)
      .map((r: any) => ({ ...r, data: JSON.parse(r.data) }));
    const minKeyId = keyRows.length >= capped ? (keyRows[keyRows.length - 1]?.id ?? 0) : 0;
    const decisionRows = this.db
      .prepare(
        `SELECT * FROM events
         WHERE id < ? AND id >= ? AND kind = 'decision'
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(upperId, minKeyId, Math.max(2000, capped * 8))
      .map((r: any) => ({ ...r, data: JSON.parse(r.data) }));

    const mergedChrono = [...keyRows, ...decisionRows].sort((a, b) => a.id - b.id);
    const combined: any[] = [];
    let run: {
      package: string;
      goalId: string | null;
      startAt: string;
      endAt: string;
      latestId: number;
      count: number;
      latestReason: string;
      latestEvaluation: string;
    } | null = null;
    const flushRun = (hasFollowingKey: boolean) => {
      if (!run) return;
      const durationMs = Date.parse(run.endAt) - Date.parse(run.startAt);
      const meaningful = run.count >= 2 || durationMs >= 2 * 60_000 || !hasFollowingKey;
      if (meaningful && (run.latestReason || run.latestEvaluation)) {
        combined.push({
          id: run.latestId,
          at: run.endAt,
          kind: 'activity-digest',
          goalId: run.goalId,
          package: run.package || null,
          data: {
            package: run.package || undefined,
            startedAt: run.startAt,
            endedAt: run.endAt,
            steps: run.count,
            reason: run.latestReason,
            evaluation: run.latestEvaluation,
          },
        });
      }
      run = null;
    };
    for (const item of mergedChrono) {
      if (item.kind === 'decision') {
        const pkg = typeof item.package === 'string' ? item.package : '';
        const t = Date.parse(item.at);
        if (
          run &&
          (run.package !== pkg ||
            t - Date.parse(run.endAt) > 10 * 60_000 ||
            t - Date.parse(run.startAt) >= 15 * 60_000)
        ) {
          flushRun(false);
        }
        const reason = typeof item.data?.reason === 'string' ? item.data.reason.trim() : '';
        const evaluation =
          typeof item.data?.evaluation === 'string' ? item.data.evaluation.trim() : '';
        if (!run) {
          run = {
            package: pkg,
            goalId: item.goalId ?? null,
            startAt: item.at,
            endAt: item.at,
            latestId: item.id,
            count: 1,
            latestReason: reason,
            latestEvaluation: evaluation,
          };
        } else {
          run.endAt = item.at;
          run.latestId = item.id;
          run.goalId = item.goalId ?? run.goalId;
          run.count += 1;
          if (reason) run.latestReason = reason;
          if (evaluation) run.latestEvaluation = evaluation;
        }
      } else {
        flushRun(true);
        combined.push(item);
      }
    }
    flushRun(false);

    const rows = combined.reverse().slice(0, capped);
    const sendStartIds = rows
      .filter((r) => r.kind === 'action-start' && r.data?.action?.kind === 'send_chat' && typeof r.id === 'number')
      .map((r) => r.id as number);
    if (!sendStartIds.length) return rows;
    const minId = Math.min(...sendStartIds);
    const idSet = new Set(sendStartIds);
    const followups = this.db
      .prepare(
        `SELECT kind, data FROM events
         WHERE id > ?
           AND kind IN ('command-not-dispatched', 'action-result')
           AND json_extract(data, '$.event') IN (${sendStartIds.map(() => '?').join(',')})`,
      )
      .all(minId, ...sendStartIds) as Array<{ kind: string; data: string }>;
    const notDispatched = new Set<number>();
    for (const f of followups) {
      const data = JSON.parse(f.data);
      const refId = typeof data?.event === 'number' ? data.event : undefined;
      if (refId === undefined || !idSet.has(refId)) continue;
      if (
        f.kind === 'command-not-dispatched' ||
        data?.commandStage === 'NOT_DISPATCHED' ||
        data?.stage === 'NOT_DISPATCHED' ||
        data?.dispatched === false ||
        data?.result?.execution?.phase === 'not-dispatched'
      ) {
        notDispatched.add(refId);
      }
    }
    if (!notDispatched.size) return rows;
    return rows.map((r) =>
      r.kind === 'action-start' && notDispatched.has(r.id) ? { ...r, _notDispatched: true } : r,
    );
  }
  activityHistory(pkg: string) {
    const crossCutoff = new Date(Date.now() - 15 * 60_000).toISOString();
    return this.db
      .prepare(
        "SELECT * FROM events WHERE kind IN ('action-result','action-error','action-verification-deferred','action-interrupted','action-position-missing','decision','rest','goal-created','goal-updated') AND (package IS NULL OR package='' OR package=? OR (at>=? AND kind IN ('decision','action-result'))) ORDER BY id DESC LIMIT 12",
      )
      .all(pkg, crossCutoff)
      .map((r: any) => ({ ...r, data: JSON.parse(r.data) }));
  }
  socialSendCount(since: string) {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM events WHERE kind IN ('social-send-accepted','social-send-attempted') AND at>=?",
      )
      .get(since) as { count: number };
    return Number(row?.count ?? 0);
  }
  writeDiary(
    content: string,
    mood = '',
    pkg: string | null = null,
    goalId: string | null = null,
  ): JournalEntry | undefined {
    content = redact(content).trim().slice(0, 1800);
    if (!content) return;
    mood = redact(mood).trim().slice(0, 80);
    const now = new Date().toISOString();
    const day = now.slice(0, 10);
    const hash = createHash('sha256')
      .update(day + ':' + content.toLowerCase().replace(/\s+/g, ' '))
      .digest('hex');
    this.db
      .prepare(
        "INSERT INTO journal(day,createdAt,content,mood,package,goalId,hash) VALUES(?,?,?,?,?,?,?) ON CONFLICT(hash) DO UPDATE SET mood=CASE WHEN excluded.mood<>'' THEN excluded.mood ELSE mood END,package=excluded.package,goalId=excluded.goalId",
      )
      .run(day, now, content, mood, pkg, goalId, hash);
    const entry = this.db
      .prepare('SELECT id,day,createdAt,content,mood,package,goalId FROM journal WHERE hash=?')
      .get(hash) as unknown as JournalEntry;
    this.event('diary-entry', { id: entry.id, day, mood }, goalId, pkg);
    this.set('memorySyncPending', true);
    return entry;
  }
  journalEntries(limit = 100): JournalEntry[] {
    return this.db
      .prepare(
        'SELECT id,day,createdAt,content,mood,package,goalId FROM journal ORDER BY id DESC LIMIT ?',
      )
      .all(Math.min(500, Math.max(1, limit))) as unknown as JournalEntry[];
  }
  deleteDiary(id: number) {
    if (!Number.isInteger(id)) return false;
    const r = this.db.prepare('DELETE FROM journal WHERE id=?').run(id);
    if (Number(r.changes)) {
      this.event('diary-entry-deleted', { id });
      this.set('memorySyncPending', true);
    }
    return Number(r.changes) > 0;
  }
  life(): LifeState {
    return (
      this.get<LifeState>('companionLife') ?? {
        activity: '还没开始今天的活动',
        thought: '',
        mood: '',
        updatedAt: '',
      }
    );
  }
  updateLife(update: Partial<Pick<LifeState, 'activity' | 'thought' | 'mood'>>) {
    const life = this.life();
    for (const k of ['activity', 'thought', 'mood'] as const)
      if (typeof update[k] === 'string')
        life[k] = redact(update[k]!).slice(0, k === 'thought' ? 1200 : 240);
    life.updatedAt = new Date().toISOString();
    this.set('companionLife', life);
    return life;
  }
  conversations(): Conversation[] {
    return (this.get<Conversation[]>('conversations') ?? []).sort((a, b) =>
      b.observedAt.localeCompare(a.observedAt),
    );
  }
  observeConversation(value: Omit<Conversation, 'handledIncoming' | 'personId'>): {
    conversation: Conversation;
    incomingChanged: boolean;
    visibleChanged: boolean;
    previousIncoming: string;
  } {
    const all = this.conversations();
    const old = all.find((x) => x.id === value.id);
    const conversation: Conversation = {
      ...value,
      personId: old?.personId ?? null,
      handledIncoming: old?.handledIncoming ?? '',
    };
    this.set(
      'conversations',
      [conversation, ...all.filter((x) => x.id !== value.id)].slice(0, 200),
    );
    return {
      conversation,
      incomingChanged: value.incoming !== old?.incoming,
      visibleChanged: value.visible !== old?.visible,
      previousIncoming: old?.incoming ?? '',
    };
  }
  bindConversation(id: string, personId: string | null) {
    const all = this.conversations();
    const conversation = all.find((x) => x.id === id);
    if (!conversation) throw new Error('会话尚未被观察');
    if (personId && !this.companionPeople(500).some((p) => p.id === personId))
      throw new Error('请先创建要关联的人物');
    conversation.personId = personId || null;
    this.set('conversations', all);
    this.event('conversation-person-bound', { id, personId });
    return conversation;
  }
  markConversationHandled(id: string, incoming: string) {
    const all = this.conversations();
    const conversation = all.find((x) => x.id === id);
    if (conversation) {
      conversation.handledIncoming = incoming;
      this.set('conversations', all);
    }
  }
  goals(): Goal[] {
    return this.db
      .prepare('SELECT * FROM goals ORDER BY createdAt DESC LIMIT 200')
      .all() as unknown as Goal[];
  }
  activeGoal(): Goal | undefined {
    return this.db
      .prepare(
        "SELECT * FROM goals WHERE status='active' ORDER BY CASE source WHEN 'human' THEN 0 ELSE 1 END,createdAt LIMIT 1",
      )
      .get() as unknown as Goal | undefined;
  }
  createGoal(title: string, reason: string, source: Goal['source'], budget: number): Goal {
    const now = new Date().toISOString();
    const g: Goal = {
      id: randomUUID(),
      source,
      title: redact(title).slice(0, 300),
      reason: redact(reason).slice(0, 1000),
      status: 'active',
      actions: 0,
      budget,
      createdAt: now,
      updatedAt: now,
    };
    this.db
      .prepare('INSERT INTO goals VALUES(?,?,?,?,?,?,?,?,?)')
      .run(
        g.id,
        g.source,
        g.title,
        g.reason,
        g.status,
        g.actions,
        g.budget,
        g.createdAt,
        g.updatedAt,
      );
    this.event('goal-created', g, g.id);
    this.remember('goal', g.title, 0.8, 1, g.id);
    return g;
  }
  updateGoal(id: string, patch: Partial<Pick<Goal, 'status' | 'actions'>>) {
    const g = this.goals().find((g) => g.id === id);
    if (!g) throw new Error('目标不存在');
    Object.assign(g, patch, { updatedAt: new Date().toISOString() });
    this.db
      .prepare('UPDATE goals SET status=?,actions=?,updatedAt=? WHERE id=?')
      .run(g.status, g.actions, g.updatedAt, id);
    return g;
  }
  memories(query = '', limit = 40): Memory[] {
    return this.db
      .prepare(
        "SELECT * FROM memories WHERE status='active' AND content LIKE ? ORDER BY importance DESC,updatedAt DESC LIMIT ?",
      )
      .all('%' + query.slice(0, 300) + '%', Math.min(200, limit)) as unknown as Memory[];
  }
  memoriesOfType(type: Memory['type'], limit = 20): Memory[] {
    return this.db
      .prepare(
        "SELECT * FROM memories WHERE status='active' AND type=? ORDER BY updatedAt DESC LIMIT ?",
      )
      .all(type, limit) as unknown as Memory[];
  }
  remember(
    type: Memory['type'],
    content: string,
    importance: number,
    confidence: number,
    evidence: string,
  ) {
    content = redact(content).trim().slice(0, 3000);
    if (!content) return;
    const kind = /^model inference/i.test(evidence)
      ? 'inference'
      : /^(lived-day:|compressed evidence:)/.test(evidence)
        ? 'summary'
        : 'legacy';
    const key = createHash('sha256')
      .update(JSON.stringify([type, content, importance, confidence, evidence]))
      .digest('hex');
    return writeMemoryRecord(
      this,
      {
        action: 'ADD',
        type,
        content,
        importance,
        confidence,
        operationId: 'legacy:' + key,
        evidence: [
          {
            sourceId: kind + ':' + createHash('sha256').update(evidence).digest('hex'),
            kind,
            text: evidence,
          },
        ],
      },
      'system',
    );
  }
  deleteMemory(id: string) {
    const result = this.db.prepare('DELETE FROM memories WHERE id=?').run(id);
    if (result.changes) {
      this.set('memoryGeneration', (this.get<number>('memoryGeneration') ?? 0) + 1);
      this.set('memorySyncPending', true);
    }
  }
  approval(a: Approval) {
    this.db
      .prepare(
        'INSERT INTO approvals VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value',
      )
      .run(a.id, JSON.stringify(a));
  }
  approvals(): Approval[] {
    return this.db
      .prepare('SELECT value FROM approvals ORDER BY rowid DESC LIMIT 100')
      .all()
      .map((r: any) => JSON.parse(r.value));
  }
  companionPeople(limit = 100) {
    return (this.get<any[]>('companionPeople') ?? [])
      .slice(-Math.min(500, Math.max(1, limit)))
      .reverse();
  }
  deleteCompanionPerson(id: string) {
    const people = this.get<any[]>('companionPeople') ?? [];
    if (id === 'owner') throw new Error('主人关系记忆不能整体删除，请逐条修正后删除');
    const next = people.filter((p) => p.id !== id);
    if (next.length === people.length) return false;
    this.set('companionPeople', next);
    this.event('companion-person-deleted', { id });
    return true;
  }
  companionContext(id: string) {
    const p = (this.get<any[]>('companionPeople') ?? []).find((x) => x.id === id);
    if (!p) return '';
    return [
      `性格/习惯：${(p.traits ?? []).slice(-8).join('；')}`,
      `事实：${(p.facts ?? []).slice(-8).join('；')}`,
      `聊过：${(p.topics ?? []).slice(-8).join('；')}`,
      `待续：${(p.pending ?? []).slice(-6).join('；')}`,
    ]
      .filter((x) => !x.endsWith('：'))
      .join('\n');
  }
  companionPerson(id: string, name?: string) {
    const all = this.get<any[]>('companionPeople') ?? [];
    let p = all.find((x) => x.id === id);
    const now = new Date().toISOString();
    if (!p) {
      p = {
        id,
        name: name ?? id,
        traits: [],
        facts: [],
        topics: [],
        pending: [],
        interactions: 0,
        firstSeenAt: now,
        lastSeenAt: now,
      };
      all.push(p);
    }
    if (
      name &&
      !/\b(?:\+?\d[\d -]{8,}\d|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|(?:Bearer\s+|sk-)[\w.-]{8,})\b/i.test(
        name,
      )
    )
      p.name = name;
    p.lastSeenAt = now;
    p.interactions = Number(p.interactions || 0) + 1;
    this.set('companionPeople', all.slice(-500));
    return p;
  }
  rememberCompanion(
    id: string,
    fields: {
      name?: string;
      trait?: string;
      fact?: string;
      topic?: string;
      pending?: string;
      resolvePending?: string;
    },
  ) {
    const p = this.companionPerson(id, fields.name);
    if (typeof fields.resolvePending === 'string')
      p.pending = (p.pending ?? []).filter((v: string) => v !== fields.resolvePending);
    for (const k of ['trait', 'fact', 'topic', 'pending'] as const) {
      const v = fields[k]?.replace(/\s+/g, ' ').trim().slice(0, 240) ?? '';
      if (
        v &&
        /\b(?:\+?\d[\d -]{8,}\d|[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|(?:Bearer\s+|sk-)[\w.-]{8,})\b/i.test(
          v,
        )
      )
        continue;
      if (v) {
        const key = k === 'pending' ? 'pending' : k + 's';
        const list = p[key] ?? (p[key] = []);
        const i = list.indexOf(v);
        if (i >= 0) list.splice(i, 1);
        list.push(v);
        while (list.length > (k === 'topic' ? 20 : k === 'pending' ? 12 : 40)) list.shift();
      }
    }
    const all = this.get<any[]>('companionPeople') ?? [];
    all[all.findIndex((x) => x.id === id)] = p;
    this.set('companionPeople', all);
    return p;
  }
  usage(day = new Date().toISOString().slice(0, 10)) {
    const r = this.db.prepare('SELECT * FROM usage WHERE day=?').get(day) as any;
    return r ?? { day, requests: 0, input: 0, output: 0, cost: 0, unknown: 0 };
  }
  budgetExhausted(c: Config): boolean {
    if (c.freeRoam) return false;
    const u = this.usage();
    return (
      u.requests >= c.budget.requests ||
      u.input >= c.budget.inputTokens ||
      u.output >= c.budget.outputTokens ||
      (c.budget.inputCnyPerMillion !== null &&
        c.budget.outputCnyPerMillion !== null &&
        u.cost >= c.budget.cny)
    );
  }
  reserve(input: number, output: number, c: Config, meta: ModelUsageMeta = {}): string {
    const day = new Date().toISOString().slice(0, 10);
    const u = this.usage(day);
    const cost =
      ((c.budget.inputCnyPerMillion ?? 0) * input) / 1e6 +
      ((c.budget.outputCnyPerMillion ?? 0) * output) / 1e6;
    if (
      !c.freeRoam &&
      (u.requests + 1 > c.budget.requests ||
        u.input + input > c.budget.inputTokens ||
        u.output + output > c.budget.outputTokens ||
        cost + u.cost > c.budget.cny)
    )
      throw new Error('BUDGET_EXHAUSTED');
    const id = randomUUID();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          'INSERT INTO usage(day,requests,input,output,cost) VALUES(?,1,?,?,?) ON CONFLICT(day) DO UPDATE SET requests=requests+1,input=input+excluded.input,output=output+excluded.output,cost=cost+excluded.cost',
        )
        .run(day, input, output, cost);
      this.db
        .prepare('INSERT INTO reservations VALUES(?,?,?,?,?)')
        .run(id, day, input, output, cost);
      const clean = (value: unknown) =>
        typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 160) : '';
      this.db
        .prepare(
          'INSERT INTO request_usage(id,day,at,purpose,provider,model,reservedInput,reservedOutput) VALUES(?,?,?,?,?,?,?,?)',
        )
        .run(
          id,
          day,
          new Date().toISOString(),
          clean(meta.purpose) || 'model',
          clean(meta.provider),
          clean(meta.model),
          input,
          output,
        );
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return id;
  }
  settle(
    id: string,
    input: number,
    output: number,
    known: boolean,
    c: Config,
    details: ModelUsageDetails = {},
  ) {
    const r = this.db.prepare('SELECT * FROM reservations WHERE id=?').get(id) as any;
    if (!r) return;
    const tokenCount = (value: unknown) =>
      known && typeof value === 'number' && Number.isFinite(value) && value >= 0
        ? Math.round(value)
        : null;
    this.db
      .prepare(
        'UPDATE request_usage SET settledAt=?,inputTokens=?,outputTokens=?,usageKnown=?,cachedInputTokens=?,cacheWriteInputTokens=?,reasoningOutputTokens=? WHERE id=?',
      )
      .run(
        new Date().toISOString(),
        known ? Math.round(input) : null,
        known ? Math.round(output) : null,
        known ? 1 : 0,
        tokenCount(details.cachedInputTokens),
        tokenCount(details.cacheWriteInputTokens),
        tokenCount(details.reasoningOutputTokens),
        id,
      );
    if (known) {
      const cost =
        ((c.budget.inputCnyPerMillion ?? 0) * input) / 1e6 +
        ((c.budget.outputCnyPerMillion ?? 0) * output) / 1e6;
      this.db
        .prepare('UPDATE usage SET input=input+?,output=output+?,cost=cost+? WHERE day=?')
        .run(input - r.input, output - r.output, cost - r.cost, r.day);
    } else this.db.prepare('UPDATE usage SET unknown=unknown+1 WHERE day=?').run(r.day);
    this.db.prepare('DELETE FROM reservations WHERE id=?').run(id);
    traceStage('model-usage', {
      ledgerDirectory: this.directory,
      reservationId: id,
      inputTokens: input,
      outputTokens: output,
      usageKnown: known,
      costCny:
        known && c.budget.inputCnyPerMillion !== null && c.budget.outputCnyPerMillion !== null
          ? (c.budget.inputCnyPerMillion * input + c.budget.outputCnyPerMillion * output) / 1e6
          : null,
    });
  }
  modelUsage(limit = 12): ModelUsageSummary {
    const count = Math.min(50, Math.max(1, Number.isFinite(limit) ? Math.floor(limit) : 12));
    const rows = this.db
      .prepare(
        'SELECT id,day,at,settledAt,purpose,provider,model,reservedInput,reservedOutput,inputTokens,outputTokens,usageKnown,cachedInputTokens,cacheWriteInputTokens,reasoningOutputTokens FROM request_usage ORDER BY at DESC, rowid DESC LIMIT ?',
      )
      .all(count) as any[];
    const recent: ModelUsageRecord[] = rows.map((row) => {
      const known = row.usageKnown === 1 && row.settledAt !== null;
      const inputTokens = known ? Number(row.inputTokens) : null;
      const outputTokens = known ? Number(row.outputTokens) : null;
      const nullable = (value: unknown) => (value === null || value === undefined ? null : Number(value));
      return {
        id: String(row.id),
        at: String(row.at),
        settledAt: row.settledAt === null ? null : String(row.settledAt),
        purpose: String(row.purpose),
        provider: String(row.provider),
        model: String(row.model),
        status: row.settledAt === null ? 'pending' : known ? 'known' : 'unknown',
        reservedInputTokens: Number(row.reservedInput),
        reservedOutputTokens: Number(row.reservedOutput),
        inputTokens,
        outputTokens,
        totalTokens: known ? inputTokens! + outputTokens! : null,
        cachedInputTokens: nullable(row.cachedInputTokens),
        cacheWriteInputTokens: nullable(row.cacheWriteInputTokens),
        reasoningOutputTokens: nullable(row.reasoningOutputTokens),
      };
    });
    return { today: this.usage(), recent, last: recent[0] ?? null };
  }
  async backup() {
    const folder = join(this.directory, 'backups');
    mkdirSync(folder, { recursive: true });
    const target = join(
      folder,
      `phone-life-${new Date().toISOString().replace(/[:.]/g, '-')}.sqlite`,
    );
    await backup(this.db, target);
    const files = readdirSync(folder)
      .filter((x) => /^phone-life-.*\.sqlite$/.test(x))
      .sort();
    for (const f of files.slice(0, -7)) {
      unlinkSync(join(folder, f));
      const notes = join(folder, f + '.notebook.json');
      if (existsSync(notes)) unlinkSync(notes);
    }
    this.set('lastBackup', new Date().toISOString());
    return target;
  }
  compactLocal() {
    this.db.exec(
      "DELETE FROM events WHERE id NOT IN (SELECT id FROM events ORDER BY id DESC LIMIT 20000) AND at < datetime('now','-30 days');",
    );
  }
  oldEpisodes(limit = 100): Memory[] {
    return this.db
      .prepare(
        "SELECT id,type,content,importance,confidence,evidence,createdAt,updatedAt,count FROM memories WHERE status='active' AND type='episodic' AND id NOT IN (SELECT id FROM memory_archive) AND evidence NOT LIKE 'lived-day:%' AND updatedAt < datetime('now','-1 day') ORDER BY createdAt LIMIT ?",
      )
      .all(limit) as unknown as Memory[];
  }
  mergeEpisodes(ids: string[], summary: string) {
    this.db.exec('SAVEPOINT episodes_merge');
    try {
      this.remember('episodic', summary, 0.7, 0.8, 'compressed evidence:' + ids.join(','));
      for (const id of ids)
        this.db
          .prepare(
            "INSERT OR IGNORE INTO memory_archive SELECT id,? FROM memories WHERE id=? AND type='episodic'",
          )
          .run(new Date().toISOString(), id);
      this.db.exec('RELEASE episodes_merge');
    } catch (e) {
      this.db.exec('ROLLBACK TO episodes_merge; RELEASE episodes_merge');
      throw e;
    }
  }
  close() {
    this.db.close();
  }
}
