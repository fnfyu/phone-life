import { createHash } from 'node:crypto';
import { refineVisualMessages } from './chat-bubble.js';
import { redact, type Store } from './store.js';
import { commandReceipt } from './execution-progress.js';
import { recallReading } from './reading-recall.js';
import type {
  Action,
  Conversation,
  Decision,
  Memory,
  Observation,
  VisualChatReading,
} from './types.js';
const DAY = 86400000;
const clean = (v: unknown, n = 800) => (typeof v === 'string' ? redact(v).trim().slice(0, n) : '');
const norm = (v: string) => v.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
export function localMemoryDay(at: number): string {
  const d = new Date(Number.isFinite(at) ? at : Date.now());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function tokens(v: string): Set<string> {
  const words =
      v
        .normalize('NFKC')
        .toLowerCase()
        .match(/[\p{L}\p{N}]+/gu) ?? [],
    out = new Set(words);
  for (const w of words)
    for (const h of w.match(/\p{Script=Han}+/gu) ?? [])
      for (let i = 0; i < h.length - 1 && out.size < 160; i++) out.add(h.slice(i, i + 2));
  return out;
}
function overlapTokens(t: ReadonlySet<string>, b: string): number {
  if (!t.size || !b) return 0;
  const u = tokens(b);
  let hits = 0;
  for (const v of t) if (u.has(v)) hits++;
  return hits;
}
function overlap(a: string, b: string): number {
  return overlapTokens(tokens(a), b);
}
export interface ThreadCue {
  id?: string;
  title: string;
}
export interface CommandFacts {
  dispatched: boolean | null;
  commandAcknowledged: boolean;
  verification?: string;
  participation?: boolean;
  afterObservation?: Observation;
}
export interface RememberedScene {
  at: string;
  package: string;
  activity?: string;
  text: string;
  imageFingerprint?: string;
}
export interface LivedMoment {
  id: string;
  at: string;
  day: string;
  serial: string;
  package: string;
  kind: 'action' | 'chat-reading' | 'screen-reading' | 'decision' | 'rest';
  eventId?: number;
  actionKind?: Action['kind'];
  text?: string;
  reason?: string;
  stage?: string;
  dispatched?: boolean | null;
  commandAcknowledged?: boolean;
  verification?: string;
  participation?: boolean;
  point?: [number, number];
  key?: string;
  scene?: RememberedScene;
  after?: RememberedScene;
  outcome?: Decision['outcome'];
  goal?: { id: string; title: string };
  rest?: { wakeAt: string; resumedAt?: string };
  threadId?: string;
  title?: string;
  source:
    'command-record' | 'ui-reading' | 'same-brain-vision' | 'model-decision' | 'runtime-record';
  messages?: Array<{
    text: string;
    direction: 'incoming' | 'outgoing' | 'unknown' | 'self';
    selfBasis?: 'own-acknowledged-command' | 'own-words-and-tinted-bubble';
    lastSeenAt?: string;
  }>;
  lastSeenAt?: string;
  note: string;
}
interface Access {
  at: number;
  count: number;
}
export interface DaySource {
  day: string;
  ids: string[];
  moments: LivedMoment[];
  total: number;
  omitted: number;
  fromSeq: number;
  endSeq: number;
  part: number;
  complete: boolean;
}
const columns = 'id,type,content,importance,confidence,evidence,createdAt,updatedAt,count';

/** Persisted recollection, never a permission gate. Raw source moments are archived
 * separately from bounded prompt excerpts; commands and visual interpretations
 * cannot silently turn into delivery/account proof. */
export class LivedMemory {
  private readonly momentVerStmt: ReturnType<Store['db']['prepare']>;
  private readonly dataVersionStmt: ReturnType<Store['db']['prepare']>;
  private cachedMomentsVer = '';
  private cachedMoments: LivedMoment[] = [];
  constructor(
    private readonly store: Store,
    private readonly now: () => number = Date.now,
  ) {
    store.db
      .exec(`CREATE TABLE IF NOT EXISTS lived_moments(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,at TEXT NOT NULL,day TEXT NOT NULL,serial TEXT NOT NULL,package TEXT NOT NULL,value TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS lived_moments_day ON lived_moments(day,seq);
   CREATE INDEX IF NOT EXISTS lived_moments_device_app_time ON lived_moments(serial,package,at);
   CREATE TABLE IF NOT EXISTS lived_days(day TEXT PRIMARY KEY,cursor INTEGER NOT NULL,part INTEGER NOT NULL,complete INTEGER NOT NULL,updatedAt TEXT NOT NULL);
   CREATE TEMP TABLE IF NOT EXISTS _lived_ver(k TEXT PRIMARY KEY,v INTEGER NOT NULL);
   INSERT OR IGNORE INTO temp._lived_ver VALUES('moments',1);
   CREATE TEMP TRIGGER IF NOT EXISTS _lived_m_ins AFTER INSERT ON lived_moments BEGIN UPDATE _lived_ver SET v=v+1 WHERE k='moments'; END;
   CREATE TEMP TRIGGER IF NOT EXISTS _lived_m_upd AFTER UPDATE ON lived_moments BEGIN UPDATE _lived_ver SET v=v+1 WHERE k='moments'; END;
   CREATE TEMP TRIGGER IF NOT EXISTS _lived_m_del AFTER DELETE ON lived_moments BEGIN UPDATE _lived_ver SET v=v+1 WHERE k='moments'; END;`);
    this.momentVerStmt = store.db.prepare("SELECT v FROM temp._lived_ver WHERE k='moments'");
    this.dataVersionStmt = store.db.prepare('PRAGMA data_version');
    if (!store.get('livedArchiveMigratedV1')) {
      for (const m of store.get<LivedMoment[]>('livedMomentsV1') ?? []) this.put(m);
      store.set('livedArchiveMigratedV1', true);
    }
    this.recoverRecentCommands();
  }
  private recoverRecentCommands() {
    if (this.store.get('livedMemoryInitializedV1')) return;
    const events = this.store
      .events(500)
      .reverse()
      .filter((e) => this.now() - Date.parse(e.at) >= -5000 && this.now() - Date.parse(e.at) < DAY);
    const recovered = new Map<number, LivedMoment>();
    let reason = '';
    for (const e of events) {
      if (e.kind === 'decision') {
        reason = clean(e.data.reason, 300);
        continue;
      }
      if (e.kind === 'action-start' && e.package && e.data.action?.kind) {
        const a = e.data.action as Action,
          text =
            a.kind === 'text' || a.kind === 'compose_text'
              ? a.text
              : a.kind === 'send_chat'
                ? a.expectedText
                : undefined;
        recovered.set(e.id, {
          id: 'action:' + e.id,
          eventId: e.id,
          at: e.at,
          day: localMemoryDay(Date.parse(e.at)),
          serial: this.store.config().serial,
          package: e.package,
          kind: 'action',
          actionKind: a.kind,
          text: clean(text),
          reason,
          stage: 'DISPATCH_OUTCOME_UNKNOWN',
          dispatched: null,
          commandAcknowledged: false,
          source: 'command-record',
          note: '从升级前的本机日志恢复；未保存会话归属，不能据此确认收件人或网络送达',
        });
      }
      const m = recovered.get(e.data?.event);
      if (
        m &&
        [
          'command-acknowledged',
          'command-not-dispatched',
          'command-dispatch-uncertain',
          'action-result',
          'action-error',
          'action-verification-deferred',
          'action-interrupted',
        ].includes(e.kind)
      ) {
        const stage = e.data.commandStage ?? e.data.stage;
        if (typeof stage === 'string') m.stage = stage;
        if (typeof e.data.commandAcknowledged === 'boolean')
          m.commandAcknowledged = e.data.commandAcknowledged;
        if (e.kind === 'command-acknowledged') m.commandAcknowledged = true;
        if (typeof e.data.dispatched === 'boolean' || e.data.dispatched === null)
          m.dispatched = e.data.dispatched;
        else if (e.data.result?.dispatched === false || m.stage === 'NOT_DISPATCHED')
          m.dispatched = false;
        else if (m.commandAcknowledged) m.dispatched = true;
      }
    }
    for (const m of [...recovered.values()].slice(-80)) if (!this.get(m.id)) this.put(m);
    this.store.set('livedMemoryInitializedV1', true);
  }
  private get(id: string): LivedMoment | undefined {
    const row = this.store.db.prepare('SELECT value FROM lived_moments WHERE id=?').get(id) as
      { value: string } | undefined;
    return row ? JSON.parse(row.value) : undefined;
  }
  sourceMoments(ids: string[]): LivedMoment[] {
    return ids
      .slice(0, 120)
      .map((id) => this.get(id))
      .filter((v): v is LivedMoment => !!v);
  }
  private momentsVersion(): string {
    const ver = (this.momentVerStmt.get() as { v: number } | undefined)?.v ?? 0;
    const dv = (this.dataVersionStmt.get() as { data_version: number }).data_version;
    return `${ver}:${dv}`;
  }
  private moments(): LivedMoment[] {
    const ver = this.momentsVersion();
    if (this.cachedMomentsVer === ver) return this.cachedMoments;
    this.cachedMoments = (
      this.store.db
        .prepare('SELECT value FROM lived_moments ORDER BY seq DESC LIMIT 2000')
        .all() as { value: string }[]
    )
      .reverse()
      .map((r) => JSON.parse(r.value));
    this.cachedMomentsVer = ver;
    return this.cachedMoments;
  }
  private brief(m: LivedMoment): LivedMoment {
    return {
      ...m,
      text: m.text?.slice(0, 360),
      reason: m.reason?.slice(0, 200),
      verification: m.verification?.slice(0, 160),
      scene: m.scene ? { ...m.scene, text: m.scene.text.slice(0, 180) } : undefined,
      after: m.after ? { ...m.after, text: m.after.text.slice(0, 180) } : undefined,
      messages: m.messages?.slice(-4).map((v) => ({ ...v, text: v.text.slice(0, 160) })),
      ...(this.store.config().freeRoam && m.kind === 'action'
        ? { ...commandReceipt(m), verification: undefined }
        : {}),
    };
  }
  private put(m: LivedMoment) {
    const wasHot = this.cachedMomentsVer !== '' && this.cachedMomentsVer === this.momentsVersion();
    this.store.db
      .prepare(
        'INSERT INTO lived_moments(id,at,day,serial,package,value) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value',
      )
      .run(m.id, m.at, m.day, m.serial, m.package, JSON.stringify(m));
    if (wasHot) {
      const idx = this.cachedMoments.findIndex((item) => item.id === m.id);
      if (idx >= 0) this.cachedMoments[idx] = m;
      else {
        this.cachedMoments.push(m);
        if (this.cachedMoments.length > 2000) this.cachedMoments.shift();
      }
      this.cachedMomentsVer = this.momentsVersion();
    }
    return m;
  }
  private scene(o: Observation): RememberedScene | undefined {
    if (o.sensitive || o.ui.some((n) => n.password)) return;
    const words = [
      ...o.ui
        .filter((n) => !n.editable && n.visible !== false)
        .flatMap((n) => [n.text, n.description]),
      ...(o.ocr?.status === 'ok' ? o.ocr.textTargets.map((t) => t.text) : []),
    ]
      .map((t) => clean(t, 240))
      .filter(Boolean);
    return {
      at: o.capturedAt ?? o.observedAt,
      package: o.package,
      activity: o.screen?.activity,
      text: [...new Set(words)].join(' · ').slice(0, 1800),
      imageFingerprint: o.visualFingerprint ?? o.screen?.image?.sha256,
    };
  }
  observeAfterAction(o: Observation) {
    const latest = this.moments()
      .filter((m) => m.serial === o.serial && m.kind === 'action' && m.dispatched !== false)
      .at(-1);
    if (!latest || !latest.commandAcknowledged || latest.after) return;
    const scene = this.scene(o),
      elapsed = scene ? Date.parse(scene.at) - Date.parse(latest.at) : -1;
    if (scene && elapsed >= 0 && elapsed <= 120000) this.put({ ...latest, after: scene });
  }
  recordReading(o: Observation, value: unknown) {
    const text = clean(value, 400),
      scene = this.scene(o);
    if (!text || !scene) return;
    const id =
      'reading:' +
      createHash('sha256')
        .update(o.serial + '|' + o.package + '|' + (o.screen?.observationId ?? scene.at))
        .digest('hex')
        .slice(0, 24);
    this.put({
      id,
      at: new Date(this.now()).toISOString(),
      day: localMemoryDay(this.now()),
      serial: o.serial,
      package: o.package,
      kind: 'screen-reading',
      text,
      scene,
      source: o.screenshot ? 'same-brain-vision' : 'ui-reading',
      note: '本轮看到的内容与同脑理解，可能误读；不是点击成功、业务完成或消息送达的证明',
    });
  }
  recordDecision(
    eventId: number,
    outcome: 'continue' | 'completed' | 'failed' | 'abandoned',
    o: Observation,
    reason: string,
    goal?: { id: string; title: string },
  ) {
    return this.put({
      id: 'decision:' + eventId,
      eventId,
      at: new Date(this.now()).toISOString(),
      day: localMemoryDay(this.now()),
      serial: o.serial,
      package: o.package,
      kind: 'decision',
      outcome,
      goal,
      reason: clean(reason, 300),
      scene: this.scene(o),
      source: 'model-decision',
      note: '模型对活动作出的决定；不是手机动作回执，不证明业务结果或整个目标已经完成',
    });
  }
  recordRest(eventId: number, wakeAt: string, reason: string, o?: Observation) {
    return this.put({
      id: 'rest:' + eventId,
      eventId,
      at: new Date(this.now()).toISOString(),
      day: localMemoryDay(this.now()),
      serial: this.store.config().serial,
      package: o?.package ?? '',
      kind: 'rest',
      outcome: 'rest',
      reason: clean(reason, 300),
      scene: o ? this.scene(o) : undefined,
      rest: { wakeAt },
      source: 'runtime-record',
      note: '运行时已安排休息；wakeAt 是计划恢复时间，尚不证明实际休息结束',
    });
  }
  resumeRest() {
    const latest = this.moments()
      .filter((m) => m.kind === 'rest' && m.serial === this.store.config().serial)
      .at(-1);
    if (!latest?.rest || latest.rest.resumedAt) return;
    return this.put({
      ...latest,
      rest: { ...latest.rest, resumedAt: new Date(this.now()).toISOString() },
      note: '运行时已经恢复活动；resumedAt 是实际恢复时刻，不证明期间持续运行或业务目标完成',
    });
  }
  recordAction(
    eventId: number,
    action: Action,
    o: Observation,
    stage: string,
    reason: string,
    thread?: ThreadCue | null,
    facts?: CommandFacts,
    idSuffix?: string,
  ) {
    const momentId = 'action:' + eventId + (idSuffix ? ':' + idSuffix : '');
    const prior = this.get(momentId);
    // Only the CURRENT decision may supply a thread; never inherit a previous peer.
    const scope = prior
      ? { threadId: prior.threadId, title: prior.title }
      : { threadId: thread?.id, title: thread?.title };
    const raw =
      action.kind === 'text' || action.kind === 'compose_text'
        ? action.text
        : action.kind === 'send_chat'
          ? action.expectedText
          : undefined;
    const text =
      raw && (o.sensitive || o.ui.some((n) => n.password)) ? '[受保护输入内容未保留]' : raw;
    const commandAcknowledged =
      prior?.commandAcknowledged === true ||
      (facts?.commandAcknowledged ?? ['ACKNOWLEDGED_OUTCOME_UNKNOWN', 'ACKNOWLEDGED'].includes(stage));
    const dispatched =
      prior?.commandAcknowledged === true
        ? true
        : (facts?.dispatched ??
          (facts?.dispatched === null
            ? null
            : stage === 'NOT_DISPATCHED'
              ? false
              : ['ACKNOWLEDGED_OUTCOME_UNKNOWN', 'ACKNOWLEDGED'].includes(stage)
                ? true
                : (prior?.dispatched ?? null)));
    const effectiveStage =
      prior?.commandAcknowledged === true && stage === 'NOT_DISPATCHED' ? prior.stage ?? stage : stage;
    const note = this.store.config().freeRoam
      ? commandReceipt({ dispatched, commandAcknowledged }).note
      : dispatched === false
        ? '本轮未写入/发送；即使草稿已存在，也不能当作自己刚写过'
        : stage === 'VERIFIED'
          ? '所列操作结果已核验；不代表网络送达或已读'
          : commandAcknowledged
            ? '命令已返回，实际效果仍要结合画面；不能当作没做过'
            : '已经提出/尝试派发，结果未明；不能当作没做过';
    const point =
      (action.kind === 'tap' || action.kind === 'long_press') &&
      action.x !== undefined &&
      action.y !== undefined
        ? ([action.x, action.y] as [number, number])
        : undefined;
    return this.put({
      id: momentId,
      eventId,
      at: prior?.at ?? new Date(this.now()).toISOString(),
      day: prior?.day ?? localMemoryDay(this.now()),
      serial: o.serial,
      package: o.package,
      kind: 'action',
      actionKind: action.kind,
      text: clean(text),
      reason: clean(reason, 300),
      stage: effectiveStage,
      dispatched,
      commandAcknowledged,
      verification: clean(facts?.verification ?? prior?.verification, 300),
      participation: facts?.participation ?? prior?.participation,
      point,
      key: action.kind === 'key' ? action.key : undefined,
      scene: prior?.scene ?? this.scene(o),
      after: facts?.afterObservation ? this.scene(facts.afterObservation) : prior?.after,
      ...scope,
      source: 'command-record',
      note: note + (scope.title ? '；标题是本轮画面线索，不是账号核验' : ''),
    });
  }
  /** IDs outrank titles. A title-only cue remains useful until known same-name threads make it ambiguous. */
  private threadMatcher(o: Observation, cue: ThreadCue | undefined, moments: LivedMoment[]) {
    const scoped = moments.filter((m) => m.serial === o.serial && m.package === o.package);
    const ids = new Set(
      scoped.filter((m) => m.title === cue?.title && m.threadId).map((m) => m.threadId),
    );
    if (cue?.id) ids.add(cue.id);
    return (m: LivedMoment) => {
      if (!cue || m.serial !== o.serial || m.package !== o.package) return false;
      if (cue.id && m.threadId) return cue.id === m.threadId;
      return Boolean(cue.title && m.title === cue.title && ids.size <= 1);
    };
  }
  observeChat(o: Observation, chat: Conversation | null, reading?: VisualChatReading) {
    if (
      !['com.tencent.mm', 'com.tencent.mobileqq'].includes(o.package) ||
      o.sensitive ||
      o.ui.some((n) => n.password)
    )
      return;
    const visual = reading && typeof o.screenshot === 'string' && o.screenshot.length > 0,
      title = clean(visual ? reading.title : chat?.title, 120);
    const threadId = chat && chat.title === title ? chat.id : undefined,
      moments = this.moments(),
      sameThread = this.threadMatcher(o, title ? { id: threadId, title } : undefined, moments);
    // Owner-provided visual convention (WeChat/QQ canvas): received bubbles are plain
    // white-background; her own sent bubbles use a distinct tinted background. Combine it
    // with her acknowledged words: her text + tinted bubble => hers; white bubble is never
    // hers; text she never wrote stays whatever the reader guessed (owner is never overwritten).
    const ownWords = new Set(
      moments
        .filter(
          (m) =>
            sameThread(m) &&
            m.kind === 'action' &&
            m.text &&
            (m.commandAcknowledged ||
              ['DISPATCH_OUTCOME_UNKNOWN', 'SUBMITTED'].includes(m.stage ?? '')) &&
            m.dispatched !== false,
        )
        .map((m) => norm(m.text!))
        .filter(Boolean),
    );
    const readingMessages =
      visual && Array.isArray(reading.messages)
        ? refineVisualMessages(
            o,
            reading.messages
              .slice(-24)
              .filter(
                (m) =>
                  m &&
                  typeof m.text === 'string' &&
                  ['incoming', 'outgoing', 'unknown'].includes(m.direction),
              ),
          )
        : [];
    const markOwn = (m: {
      text: string;
      direction: 'incoming' | 'outgoing' | 'unknown';
      background?: 'white' | 'tinted';
    }) => {
      const own = ownWords.has(norm(m.text)) && m.background !== 'white';
      return own
        ? {
            text: clean(m.text),
            direction: 'self' as const,
            selfBasis:
              m.background === 'tinted'
                ? ('own-words-and-tinted-bubble' as const)
                : ('own-acknowledged-command' as const),
          }
        : { text: clean(m.text), direction: m.direction };
    };
    const messages = visual
      ? readingMessages.map((m) => markOwn(m))
      : chat?.observedMessages?.length
        ? chat.observedMessages.slice(-24).map((m) => markOwn(m))
        : chat
          ? chat.visible
              .split('\n')
              .slice(-24)
              .map((line) => {
                const m = /^(incoming|outgoing|unknown):\s*(.*)$/.exec(line);
                return markOwn({
                  text: clean(m?.[2] ?? line),
                  direction: (m?.[1] ?? 'unknown') as 'incoming' | 'outgoing' | 'unknown',
                });
              })
          : [];
    const source = visual ? 'same-brain-vision' : 'ui-reading',
      serial = o.serial,
      at = new Date(this.now()).toISOString();
    if (!title || !messages.length) return;
    const signature = createHash('sha256')
      .update(JSON.stringify([serial, o.package, threadId ?? '', title, messages, source]))
      .digest('hex')
      .slice(0, 24);
    const last = moments
      .filter(
        (m) =>
          m.kind === 'chat-reading' &&
          m.serial === serial &&
          m.package === o.package &&
          m.source === source &&
          m.title === title &&
          m.threadId === threadId,
      )
      .at(-1);
    if (last?.id.endsWith(signature)) {
      this.put({ ...last, lastSeenAt: at });
      return;
    } // Same old messages, newly seen; not new incoming.
    this.put({
      id: 'chat:' + this.now() + ':' + signature,
      at,
      lastSeenAt: at,
      day: localMemoryDay(this.now()),
      serial,
      package: o.package,
      kind: 'chat-reading',
      threadId,
      title,
      source,
      messages,
      note: visual
        ? '同脑读屏的临时回忆，标题和气泡方向可能误读，不证明账号或送达'
        : '控件文字观察，方向仍可能有误，不证明账号或送达',
    });
  }
  private latestReading(o: Observation, chat: Conversation | null) {
    const moments = this.moments(),
      sameThread = this.threadMatcher(o, chat ?? undefined, moments);
    return moments
      .filter(
        (m) =>
          m.serial === o.serial &&
          m.package === o.package &&
          m.kind === 'chat-reading' &&
          (!chat || sameThread(m)),
      )
      .sort((a, b) => (a.lastSeenAt ?? a.at).localeCompare(b.lastSeenAt ?? b.at))
      .at(-1);
  }
  recallCues(o: Observation, chat: Conversation | null): string[] {
    const r = this.latestReading(o, chat);
    return r && this.now() - Date.parse(r.lastSeenAt ?? r.at) < 7 * DAY
      ? [r.title ?? '', ...(r.messages ?? []).slice(-4).map((m) => m.text)].map((v) =>
          v.slice(0, 160),
        )
      : [];
  }
  activityOverview(serial: string) {
    const until = new Date(this.now()).toISOString(),
      since = new Date(this.now() - 7 * DAY).toISOString();
    const groups = this.store.db
      .prepare(
        'SELECT package,MIN(at) firstRecordedAt,MAX(at) lastRecordedAt,COUNT(*) recordCount FROM lived_moments WHERE serial=? AND at>=? AND at<=? GROUP BY package ORDER BY lastRecordedAt DESC LIMIT 5',
      )
      .all(serial, since, until) as {
      package: string;
      firstRecordedAt: string;
      lastRecordedAt: string;
      recordCount: number;
    }[];
    const recentPkgStmt = this.store.db.prepare(
      'SELECT value FROM lived_moments WHERE serial=? AND package=? AND at>=? AND at<=? ORDER BY at DESC,seq DESC LIMIT 60',
    );
    const latest = this.store.db.prepare(
      "SELECT value FROM lived_moments WHERE serial=? AND package=? AND at>=? AND at<=? AND json_extract(value,'$.kind')=? ORDER BY at DESC,seq DESC LIMIT 1",
    );
    const wantedKinds = ['action', 'screen-reading', 'chat-reading', 'decision'] as const;
    let budget = 1800;
    return {
      since,
      until,
      source:
        'lived_moments; recorded observations, attempts and decisions; not continuous activity duration or success proof',
      activities: groups.map((group) => {
        const found = new Map<string, LivedMoment>();
        const rows = recentPkgStmt.all(serial, group.package, since, until) as { value: string }[];
        for (const row of rows) {
          const m = JSON.parse(row.value) as LivedMoment;
          if (!found.has(m.kind)) found.set(m.kind, m);
          if (found.size >= wantedKinds.length) break;
        }
        const scannedAll = rows.length < 80;
        const moments = wantedKinds.flatMap((kind) => {
          let m = found.get(kind);
          if (!m && !scannedAll) {
            const row = latest.get(serial, group.package, since, until, kind) as
              | { value: string }
              | undefined;
            if (row) m = JSON.parse(row.value) as LivedMoment;
          }
          if (!m) return [];
          const cue = {
            id: m.id,
            at: m.at,
            kind: m.kind,
            source: m.source,
            actionKind: m.actionKind,
            reason: m.reason,
            text: m.text,
            goal: m.goal,
            dispatched: m.dispatched,
            commandAcknowledged: m.commandAcknowledged,
          };
          const size = JSON.stringify(cue).length;
          if (size > budget) return [];
          budget -= size;
          return [cue];
        });
        return { ...group, moments };
      }),
    };
  }
  context(o: Observation, chat: Conversation | null) {
    const all = this.moments().filter((m) => m.serial === o.serial),
      read = this.latestReading(o, chat);
    const freshCue =
      read && this.now() - Date.parse(read.lastSeenAt ?? read.at) < 120000 ? read : undefined;
    const title = chat?.title ?? freshCue?.title,
      threadId = chat?.id ?? freshCue?.threadId;
    const sameCue = this.threadMatcher(o, title ? { id: threadId, title } : undefined, all);
    const isPreviewNoise = (m: LivedMoment) =>
      m.kind === 'screen-reading' && typeof m.text === 'string' && m.text.startsWith('落点复看：');
    const rawRecent = all
      .filter(
        (m) =>
          !isPreviewNoise(m) &&
          this.now() - Date.parse(m.rest?.resumedAt ?? m.at) < 30 * 60000,
      )
      .sort((a, b) => (a.rest?.resumedAt ?? a.at).localeCompare(b.rest?.resumedAt ?? b.at))
      .slice(-12);
    // 连续的 rest 记录只保留最新一条，防止空闲期间重复 rest 占满近期工作记忆
    const recent: LivedMoment[] = [];
    for (const m of rawRecent) {
      if (m.kind === 'rest' && recent.at(-1)?.kind === 'rest') {
        recent[recent.length - 1] = m;
      } else {
        recent.push(m);
      }
    }
    const recentIds = new Set(rawRecent.map((m) => m.id));
    const cues = [
      title ?? '',
      chat?.visible ?? '',
      this.store.activeGoal()?.title ?? '',
      this.scene(o)?.text ?? '',
      ...(read?.messages ?? []).map((m) => m.text),
    ].join(' ');
    const cueTokens = tokens(cues);
    const nowMs = this.now();
    const relatedScored: Array<{ moment: LivedMoment; score: number }> = [];
    for (const m of all) {
      if (recentIds.has(m.id) || isPreviewNoise(m)) continue;
      const age = nowMs - Date.parse(m.at);
      if (age < 0 || age >= 7 * DAY) continue;
      const crossAppRecent = m.package !== o.package && age < 2 * 3600_000;
      if (m.package !== o.package && !crossAppRecent) continue;
      // 跨应用近期联想不跨越微信/QQ 他人聊天正文，避免破坏跨会话私聊隔离
      if (
        crossAppRecent &&
        m.kind === 'chat-reading' &&
        ['com.tencent.mm', 'com.tencent.mobileqq'].includes(m.package)
      )
        continue;
      if (threadId && m.threadId && threadId !== m.threadId) continue;
      const matchedCue = sameCue(m);
      if (title && m.title === title && !matchedCue) continue;
      const momentText = [m.text, m.reason, m.goal?.title, m.scene?.text, m.after?.text]
        .filter(Boolean)
        .join(' ');
      const score = overlapTokens(cueTokens, momentText);
      if (!matchedCue && score < 2) continue;
      relatedScored.push({ moment: m, score });
    }
    const related = relatedScored
      .sort((a, b) => b.score - a.score || b.moment.at.localeCompare(a.moment.at))
      .slice(0, 12)
      .map((m) => m.moment);
    const own = all
      .filter(
        (m) =>
          m.package === o.package &&
          m.kind === 'action' &&
          m.text &&
          m.dispatched !== false &&
          (m.commandAcknowledged ||
            ['DISPATCH_OUTCOME_UNKNOWN', 'SUBMITTED'].includes(m.stage ?? '')) &&
          sameCue(m) &&
          !m.note.startsWith('本轮未写入/发送'),
      )
      .slice(-6);
    // Unscoped actions stay in recent/related recollection, never retroactive thread attribution.
    const reminders = own.map((m) => ({
      at: m.at,
      text: m.text,
      stage: this.store.config().freeRoam ? commandReceipt(m).stage : m.stage,
      dispatched: m.dispatched,
      commandAcknowledged: m.commandAcknowledged,
      seenAgain: (read?.messages ?? []).some((v) => norm(v.text) === norm(m.text!)),
      interpretation:
        '自己曾尝试写入/发送的内容；相同文字能唤起这件事，但方向未知的气泡不能升级为已发送证据',
    }));
    // Shared new-memory prompt budget; the full originals stay in lived_moments.
    const project = (items: LivedMoment[], budget: number) =>
      items.flatMap((m) => {
        const b = this.brief(m),
          size = JSON.stringify(b).length;
        if (size > budget) return [];
        budget -= size;
        return [b];
      });
    const readingRecall = title
      ? []
      : recallReading(this.store, o.serial, this.scene(o), this.now());
    const readingBudget = JSON.stringify(readingRecall).length;
    const totalWorkingBudget = 8000;
    const recalled = project(related, Math.max(0, Math.min(3000, totalWorkingBudget - readingBudget))),
      recentView = project(
        [...recent].reverse(),
        Math.max(2500, totalWorkingBudget - readingBudget - JSON.stringify(recalled).length),
      ).reverse();
    // 在 QQ/微信 会话列表页或未识别出当前会话标题时，提供近48小时本应用内自己发过的文字片段，
    // 防止模型把列表预览里自己最后发的语句误认成对方发来的新消息（不暴露他人私聊内容或联系人名）。
    const isMessagingApp = ['com.tencent.mm', 'com.tencent.mobileqq'].includes(o.package);
    const recentAppSentPreviews =
      isMessagingApp && !title && !threadId
        ? (() => {
            const seenText = new Set<string>();
            const items: Array<{ at: string; text: string }> = [];
            for (let i = all.length - 1; i >= 0 && items.length < 6; i--) {
              const m = all[i];
              if (
                m.package !== o.package ||
                m.kind !== 'action' ||
                !m.text ||
                m.dispatched === false ||
                m.note.startsWith('本轮未写入/发送')
              )
                continue;
              if (
                !m.commandAcknowledged &&
                !['DISPATCH_OUTCOME_UNKNOWN', 'SUBMITTED'].includes(m.stage ?? '')
              )
                continue;
              const age = nowMs - Date.parse(m.at);
              if (!Number.isFinite(age) || age < 0 || age > 48 * 3600_000) continue;
              const key = norm(m.text);
              if (!key || seenText.has(key)) continue;
              seenText.add(key);
              items.push({ at: m.at, text: clean(m.text).slice(0, 120) });
            }
            return items;
          })()
        : [];
    return {
      recent: recentView,
      recalled,
      readingRecall,
      ...(recentAppSentPreviews.length
        ? {
            recentAppSentPreviews: {
              items: recentAppSentPreviews,
              note: '会话列表预览只显示该会话最后一条消息，不区分是谁发的；若列表预览文字与这里你自己发过的话一致，那是你自己发出的，不是对方新发的',
            },
          }
        : {}),
      currentThread: {
        title,
        threadId,
        identity: '线索，不是账号核验；缓存标题不保证当前仍是同一会话',
        lastSeen: read
          ? {
              ...this.brief(read),
              messages: read.messages?.slice(-3).map((m) => ({ ...m, text: m.text.slice(0, 160) })),
            }
          : undefined,
        ownRecentWords: reminders,
      },
      interpretation:
        '这是刚才发生的事与线索唤起的回忆，不是限制清单。readingRecall.anchor 是当前可见长文字在既有阅读记录中的匹配，following 是此后同一前台过程里实际记录的阅读，遇到退出或换页边界停止；这些是有来源的回忆，不是整篇内容身份、完整阅读或操作成功的自动证明。分清旧话、新话、自己刚说过的话和未确认尝试；你决定下一步。不确定就再看聊天，不把没想起来等同于没做过。',
    };
  }
  daySource(): DaySource | null {
    const today = localMemoryDay(this.now());
    const nowIso = new Date(this.now()).toISOString();
    // 先把游标已走到尽头的旧天自动标为 complete=1，避免无效积压
    const exhaustedDays = this.store.db
      .prepare(
        "SELECT m.day,MAX(m.seq) maxSeq,COALESCE(d.cursor,0) cursor,COALESCE(d.part,0) part FROM lived_moments m LEFT JOIN lived_days d ON m.day=d.day WHERE m.day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND m.day<? AND (d.complete IS NULL OR d.complete=0) GROUP BY m.day HAVING COALESCE(d.cursor,0)>=MAX(m.seq)",
      )
      .all(today) as { day: string; maxSeq: number; cursor: number; part: number }[];
    for (const done of exhaustedDays) {
      this.store.db
        .prepare(
          'INSERT INTO lived_days VALUES(?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET complete=1,updatedAt=excluded.updatedAt',
        )
        .run(done.day, done.cursor, done.part, 1, nowIso);
    }
    // 近优先整理（ORDER BY m.day DESC）：确保昨天与最近几天的生活第一时间沉淀为长期回忆，再逐步回补历史积压
    const pendingDays = this.store.db
      .prepare(
        "SELECT m.day,COUNT(*) total,COALESCE(d.cursor,0) cursor,COALESCE(d.part,0) part FROM lived_moments m LEFT JOIN lived_days d ON m.day=d.day WHERE m.day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND m.day<? AND (d.complete IS NULL OR d.complete=0) GROUP BY m.day ORDER BY m.day DESC",
      )
      .all(today) as { day: string; total: number; cursor: number; part: number }[];
    for (const pending of pendingDays) {
      const rows = this.store.db
        .prepare('SELECT seq,value FROM lived_moments WHERE day=? AND seq>? ORDER BY seq LIMIT 160')
        .all(pending.day, pending.cursor) as { seq: number; value: string }[];
      const moments: LivedMoment[] = [];
      let size = 0,
        endSeq = pending.cursor;
      for (const row of rows) {
        const m = this.brief(JSON.parse(row.value)),
          length = JSON.stringify(m).length;
        if (moments.length && size + length > 18000) break;
        moments.push(m);
        size += length;
        endSeq = row.seq;
      }
      if (!moments.length) {
        // Cursor already reached the end of this day; close it so newer days cannot starve.
        this.store.db
          .prepare(
            'INSERT INTO lived_days VALUES(?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET complete=1,updatedAt=excluded.updatedAt',
          )
          .run(pending.day, pending.cursor, pending.part, 1, nowIso);
        continue;
      }
      const remaining = Number(
        (
          this.store.db
            .prepare('SELECT COUNT(*) n FROM lived_moments WHERE day=? AND seq>?')
            .get(pending.day, endSeq) as { n: number }
        ).n,
      );
      return {
        day: pending.day,
        ids: moments.map((m) => m.id),
        moments,
        total: pending.total,
        omitted: remaining,
        fromSeq: pending.cursor,
        endSeq,
        part: pending.part + 1,
        complete: remaining === 0,
      };
    }
    return null;
  }
  consolidate(source: DaySource, summary: string) {
    const content = clean(summary, 1800);
    if (!content) throw new Error('日终回忆为空');
    const done = this.store.db
      .prepare('SELECT cursor FROM lived_days WHERE day=?')
      .get(source.day) as { cursor: number } | undefined;
    if (done && done.cursor >= source.endSeq) return;
    if (
      (done?.cursor ?? 0) !== source.fromSeq ||
      !source.ids.length ||
      source.ids.some((id) => this.get(id)?.day !== source.day)
    )
      throw new Error('日终回忆来源不匹配');
    this.store.db.exec('SAVEPOINT lived_consolidation');
    try {
      this.store.remember(
        'episodic',
        `${source.day} 的经历回顾（第${source.part}段）：${content}`,
        0.7,
        0.65,
        `lived-day:${source.day}; range:${source.fromSeq}-${source.endSeq}; sources:${source.ids.join(',')}`,
      );
      this.store.db
        .prepare(
          'INSERT INTO lived_days VALUES(?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET cursor=excluded.cursor,part=excluded.part,complete=excluded.complete,updatedAt=excluded.updatedAt',
        )
        .run(
          source.day,
          source.endSeq,
          source.part,
          source.complete ? 1 : 0,
          new Date(this.now()).toISOString(),
        );
      this.store.event('lived-day-consolidated', {
        day: source.day,
        part: source.part,
        complete: source.complete,
        sourceCount: source.ids.length,
        total: source.total,
        omitted: source.omitted,
        sourceIds: source.ids,
        sourceKind: 'same-brain-summary; interpretations retain uncertainty',
      });
      this.store.db.exec('RELEASE lived_consolidation');
    } catch (error) {
      this.store.db.exec('ROLLBACK TO lived_consolidation; RELEASE lived_consolidation');
      throw error;
    }
  }
  /** Time changes accessibility, not truth or source retention. Cue candidates come
   * from the entire archive, with reserved type lanes before the shared budget. */
  recallLongTerm(
    query: string,
    limit = 16,
  ): Array<Memory & { retrievalStrength: number; recalledByCue: boolean }> {
    const candidates = new Map<string, Memory>(),
      add = (rows: Memory[]) => {
        for (const m of rows) candidates.set(m.id, m);
      };
    for (const type of ['episodic', 'semantic', 'procedural', 'interest', 'goal']) {
      add(
        this.store.db
          .prepare(
            `SELECT ${columns} FROM memories WHERE status='active' AND type=? ORDER BY importance DESC,updatedAt DESC LIMIT 60`,
          )
          .all(type) as unknown as Memory[],
      );
      add(
        this.store.db
          .prepare(
            `SELECT ${columns} FROM memories WHERE status='active' AND type=? ORDER BY updatedAt DESC LIMIT 60`,
          )
          .all(type) as unknown as Memory[],
      );
    }
    const cueTokens = [
      ...new Set([query.normalize('NFKC').toLowerCase().trim().slice(0, 300), ...tokens(query)]),
    ]
      .filter(Boolean)
      .slice(0, 24);
    if (cueTokens.length) {
      const score = cueTokens
        .map(() => '(CASE WHEN instr(lower(content),?)>0 THEN 1 ELSE 0 END)')
        .join('+');
      add(
        this.store.db
          .prepare(
            `SELECT ${columns},(${score}) cueScore FROM memories WHERE status='active' AND (${score})>0 ORDER BY cueScore DESC,importance DESC,updatedAt DESC LIMIT 240`,
          )
          .all(...cueTokens, ...cueTokens) as unknown as Memory[],
      );
    }
    const access = this.store.get<Record<string, Access>>('memoryAccessV1') ?? {};
    const ranked = [...candidates.values()]
      .map((m) => {
        const a = access[m.id],
          parsedAt = a?.at !== undefined && Number.isFinite(a.at) ? a.at : Date.parse(m.updatedAt),
          age = Number.isFinite(parsedAt) ? Math.max(0, (this.now() - parsedAt) / DAY) : 0,
          half =
            (m.type === 'goal'
              ? 365
              : m.type === 'procedural'
                ? 180
                : m.type === 'semantic'
                  ? 120
                  : m.type === 'interest'
                    ? 60
                    : 21) *
            (1 + 2 * m.importance * m.importance);
        const practice = 1 + Math.log2(1 + (a?.count ?? 0) + Math.max(0, m.count - 1)) * 0.25,
          strength = m.importance * Math.pow(0.5, age / (half * practice)),
          matches = query ? overlap(query, m.content) : 0;
        const namedCue = [...tokens(query)].some(
            (t) =>
              /^[a-z0-9_-]{3,}$/i.test(t) &&
              !['the', 'and', 'for', 'that', 'with'].includes(t) &&
              tokens(m.content).has(t),
          ),
          cued = matches >= 2 || namedCue;
        return { m, strength, cued, score: strength + (matches ? Math.min(1, matches * 0.12) : 0) };
      })
      .filter((v) => v.strength >= 0.08 || v.cued)
      .sort((a, b) => b.score - a.score);
    const groups = new Map<string, typeof ranked>();
    for (const v of ranked) {
      const group = groups.get(v.m.type) ?? [];
      group.push(v);
      groups.set(v.m.type, group);
    }
    const selected: typeof ranked = [];
    while (groups.size && selected.length < Math.min(40, Math.max(0, limit)))
      for (const [type, group] of groups) {
        selected.push(group.shift()!);
        if (!group.length) groups.delete(type);
        if (selected.length >= limit) break;
      }
    let changed = false,
      budget = 9000;
    const result: Array<Memory & { retrievalStrength: number; recalledByCue: boolean }> = [];
    for (const { m, strength, cued } of selected) {
      const projected = {
        ...m,
        content: m.content.slice(0, 700),
        evidence: m.evidence.slice(0, 240),
        retrievalStrength: Math.round(strength * 1000) / 1000,
        recalledByCue: cued,
      };
      const size = JSON.stringify(projected).length;
      if (size > budget) continue;
      budget -= size;
      result.push(projected);
      if (cued && (!access[m.id] || this.now() - access[m.id].at >= 6 * 3600000)) {
        access[m.id] = { at: this.now(), count: Math.min(100, (access[m.id]?.count ?? 0) + 1) };
        changed = true;
      }
    }
    if (changed) this.store.set('memoryAccessV1', access);
    return result;
  }
}
