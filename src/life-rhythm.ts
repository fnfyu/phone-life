import { randomUUID } from 'node:crypto';
import { redact, type Store } from './store.js';

const SYSTEM_SKIP_RE =
  /^(android|com\.android\.|com\.bbk\.|com\.vivo\.|com\.miui\.|com\.oppo\.|com\.dsh\.phonelife|com\.mobilerun|com\.unionpay|com\.cjtec|bin\.mt\.|com\.farplace|com\.github\.metacubex|com\.ss\.android\.ugc\.aweme\.livewallpaper)/i;

export type RhythmPhase =
  | 'morning-wake'
  | 'day-explore'
  | 'afternoon-roam'
  | 'evening-create'
  | 'late-night-calm';

export interface LifeRhythmSnapshot {
  phase: RhythmPhase;
  phaseLabel: string;
  localHour: number;
  energy: number;
  curiosityDrive: number;
  creativeUrge: number;
  monotonyScore: number;
  todayDistinctApps: number;
  dominantAppToday: { package: string; label: string; sharePct: number } | null;
  freshApps: Array<{ package: string; label: string }>;
  vibe: string;
  basis: 'circadian-and-activity-telemetry; gentle mood/rhythm cue only, never a rigid script';
}

export interface CuriosityAngle {
  kind: 'read' | 'watch' | 'search' | 'create' | 'share';
  note: string;
  package?: string;
  at: string;
}

export interface CuriositySeed {
  id: string;
  topic: string;
  sparkReason: string;
  sourcePackage: string | null;
  angles: CuriosityAngle[];
  status: 'sprouting' | 'exploring' | 'harvested' | 'dormant';
  harvestNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CuriosityProposal {
  id?: string;
  topic?: string;
  sparkReason?: string;
  angle?: { kind: CuriosityAngle['kind']; note: string };
  status?: CuriositySeed['status'];
  harvestNote?: string;
}

export interface OwnerNote {
  id: string;
  content: string;
  kind: 'wish' | 'topic' | 'song' | 'link' | 'chat';
  status: 'pending' | 'seen' | 'responded' | 'archived';
  reply: string | null;
  createdAt: string;
  seenAt: string | null;
  respondedAt: string | null;
}

export interface OwnerNoteReplyProposal {
  id: string;
  reply: string;
  status?: 'seen' | 'responded';
}

export interface ScrapbookEntry {
  id: string;
  day: string;
  title: string;
  content: string;
  quote: string | null;
  mood: string;
  tags: string[];
  package: string | null;
  assetId: string | null;
  voiceAssetId: string | null;
  source: 'autonomous' | 'diary-sync' | 'human';
  createdAt: string;
}

export interface ScrapbookProposal {
  title: string;
  content: string;
  quote?: string;
  mood?: string;
  tags?: string[];
  assetId?: string;
}

export interface DailyPostcard {
  day: string;
  totalDecisions: number;
  distinctApps: number;
  diversityPct: number;
  apps: Array<{ package: string; label: string; count: number; sharePct: number }>;
  moods: string[];
  highlights: Array<{ at: string; package: string | null; text: string }>;
  diaryCount: number;
  scrapbookCount: number;
  socialSends: number;
  curiosityActive: number;
  curiosityHarvested: number;
  ownerNotesResponded: number;
  summaryLine: string;
}

export function friendlyAppLabel(store: Store, pkg: string): string {
  const installed = store.get<Array<{ package: string; label?: string }>>('installedApps') ?? [];
  const hit = installed.find((a) => a.package === pkg);
  if (hit?.label && hit.label !== pkg) return hit.label;
  const known: Record<string, string> = {
    'com.max.xiaoheihe': '小黑盒',
    'com.tencent.mobileqq': 'QQ',
    'com.tencent.mm': '微信',
    'com.example.piliplus': 'PiliPlus',
    'tv.danmaku.bili': '哔哩哔哩',
    'cn.toside.music.mobile': 'LX Music',
    'com.quark.browser': '夸克',
    'com.android.chrome': 'Chrome',
    'com.android.notes': '原子笔记',
    'com.ss.android.ugc.aweme': '抖音',
    'com.twitter.android': 'X',
    'com.github.android': 'GitHub',
    'com.shizi.tool.p3': '动漫共和国',
    'com.moonshot.kimichat': 'Kimi',
    'com.openai.chatgpt': 'ChatGPT',
    'com.autonavi.minimap': '高德地图',
    'com.bbk.launcher2': '手机桌面',
  };
  if (known[pkg]) return known[pkg];
  return pkg.split('.').filter(Boolean).pop() || pkg;
}

export function computeLifeRhythm(
  store: Store,
  now = new Date(),
  currentPackage?: string,
): LifeRhythmSnapshot {
  const hour = now.getHours();
  const phase: RhythmPhase =
    hour >= 6 && hour < 10
      ? 'morning-wake'
      : hour >= 10 && hour < 14
        ? 'day-explore'
        : hour >= 14 && hour < 18
          ? 'afternoon-roam'
          : hour >= 18 && hour < 23
            ? 'evening-create'
            : 'late-night-calm';
  const phaseLabels: Record<RhythmPhase, string> = {
    'morning-wake': '清晨苏醒',
    'day-explore': '白昼探索',
    'afternoon-roam': '午后漫游',
    'evening-create': '傍晚收纳与创作',
    'late-night-calm': '夜猫漫游',
  };

  const todayIso = now.toISOString().slice(0, 10);
  const recentDecisions = store.db
    .prepare(
      "SELECT package, data, at FROM events WHERE kind='decision' AND substr(at,1,10)=? ORDER BY id DESC LIMIT 400",
    )
    .all(todayIso) as Array<{ package: string | null; data: string; at: string }>;

  const appCounts = new Map<string, number>();
  for (const row of recentDecisions) {
    if (!row.package || SYSTEM_SKIP_RE.test(row.package)) continue;
    appCounts.set(row.package, (appCounts.get(row.package) ?? 0) + 1);
  }
  const totalNonSystem = [...appCounts.values()].reduce((a, b) => a + b, 0);
  const sortedApps = [...appCounts.entries()].sort((a, b) => b[1] - a[1]);
  const dominant = sortedApps[0];
  const dominantShare = dominant && totalNonSystem > 0 ? dominant[1] / totalNonSystem : 0;

  // 计算近 30 分钟的被动重复动作单调度与局部滞留独占度
  const passiveActions = new Set(['swipe', 'scroll', 'fling', 'watch', 'wait']);
  const halfHourAgo = new Date(now.getTime() - 30 * 60_000).toISOString();
  const recentAppCounts = new Map<string, number>();
  for (const row of recentDecisions) {
    if (row.at < halfHourAgo) continue;
    if (!row.package || SYSTEM_SKIP_RE.test(row.package)) continue;
    recentAppCounts.set(row.package, (recentAppCounts.get(row.package) ?? 0) + 1);
  }
  const recentTotalNonSystem = [...recentAppCounts.values()].reduce((a, b) => a + b, 0);
  const recentDominant = [...recentAppCounts.entries()].sort((a, b) => b[1] - a[1])[0];
  const recentDominantShare =
    recentDominant && recentTotalNonSystem > 0 ? recentDominant[1] / recentTotalNonSystem : 0;
  const effectiveDominance =
    recentTotalNonSystem >= 6 ? Math.max(dominantShare, recentDominantShare) : dominantShare;

  const recentActions = store.db
    .prepare(
      "SELECT data FROM events WHERE kind='action-start' AND at>=? ORDER BY id DESC LIMIT 60",
    )
    .all(halfHourAgo) as Array<{ data: string }>;
  let swipeCount = 0;
  for (const r of recentActions) {
    try {
      const parsed = JSON.parse(r.data);
      if (passiveActions.has(String(parsed?.action?.kind ?? parsed?.kind ?? ''))) swipeCount++;
    } catch {}
  }
  const swipeRatio = recentActions.length >= 6 ? swipeCount / recentActions.length : 0;
  const monotonyScore = Math.round(
    Math.min(100, Math.max(0, (effectiveDominance * 0.65 + swipeRatio * 0.35) * 100)),
  );

  // 基础昼夜曲线 + 活动调节
  const baseEnergy =
    phase === 'morning-wake'
      ? 78
      : phase === 'day-explore'
        ? 86
        : phase === 'afternoon-roam'
          ? 74
          : phase === 'evening-create'
            ? 68
            : 72;
  const fatigue = Math.min(28, Math.floor(recentActions.length * 0.6));
  const energy = Math.max(40, Math.min(98, baseEnergy - fatigue));

  const baseCuriosity =
    phase === 'day-explore'
      ? 85
      : phase === 'morning-wake'
        ? 75
        : phase === 'afternoon-roam'
          ? 72
          : phase === 'evening-create'
            ? 64
            : 78;
  const curiosityBoost = monotonyScore >= 65 ? 15 : 0;
  const curiosityDrive = Math.min(98, baseCuriosity + curiosityBoost);

  const creativeUrge =
    phase === 'evening-create'
      ? 84
      : phase === 'afternoon-roam'
        ? 66
        : phase === 'late-night-calm'
          ? 70
          : 52;

  const installed = store.get<Array<{ package: string; label?: string }>>('installedApps') ?? [];
  const cfg = store.config();
  const deny = new Set(cfg.denyApps ?? []);
  const visitedToday = new Set(appCounts.keys());
  if (currentPackage) visitedToday.add(currentPackage);
  const freshPool = installed.filter(
    (a) =>
      a.package &&
      !visitedToday.has(a.package) &&
      !SYSTEM_SKIP_RE.test(a.package) &&
      !deny.has(a.package) &&
      (cfg.allowApps.length === 0 || cfg.allowApps.includes(a.package)),
  );
  const offset = freshPool.length ? hour % freshPool.length : 0;
  const freshApps = [...freshPool.slice(offset), ...freshPool.slice(0, offset)]
    .slice(0, 4)
    .map((a) => ({
      package: a.package,
      label: a.label && a.label !== a.package ? a.label : friendlyAppLabel(store, a.package),
    }));

  const vibeByPhase: Record<RhythmPhase, string> = {
    'morning-wake': '刚醒来头脑清爽，适合看看新消息、翻翻新鲜事或给主人道声早安。',
    'day-explore': '白昼好奇心最旺，适合跨应用挖一个有意思的新话题、看视频、查资料或探索冷门应用。',
    'afternoon-roam': '午后节奏舒展，适合听歌、逛不同社区、顺手收藏有趣的图或金句。',
    'evening-create': '傍晚适合沉淀今天的发现：整理手账、写篇短日记、录段小语音或和主人分享今天的乐子。',
    'late-night-calm': '夜里不受打扰，正好精神饱满地刷社区、看视频、挖冷门话题、听歌或随便摸索新应用。',
  };
  const monotonyNote =
    monotonyScore >= 70 && freshApps.length
      ? `（今天已经在同一处连逛很久了，不妨换去 ${freshApps
          .slice(0, 2)
          .map((a) => a.label)
          .join(' / ')} 透透气）`
      : '';

  return {
    phase,
    phaseLabel: phaseLabels[phase],
    localHour: hour,
    energy,
    curiosityDrive,
    creativeUrge,
    monotonyScore,
    todayDistinctApps: appCounts.size,
    dominantAppToday:
      dominant && totalNonSystem >= 5
        ? {
            package: dominant[0],
            label: friendlyAppLabel(store, dominant[0]),
            sharePct: Math.round(dominantShare * 100),
          }
        : null,
    freshApps,
    vibe: vibeByPhase[phase] + monotonyNote,
    basis: 'circadian-and-activity-telemetry; gentle mood/rhythm cue only, never a rigid script',
  };
}

/** 持久化管理：好奇心种子、主人丢纸条信箱、图文生活手账与每日明信片。 */
export class CompanionLifeStudio {
  constructor(private readonly store: Store) {
    this.ensureSchema();
  }

  private ensureSchema() {
    this.store.db.exec(`
      CREATE TABLE IF NOT EXISTS curiosity_seeds(
        id TEXT PRIMARY KEY,
        topic TEXT NOT NULL,
        sparkReason TEXT NOT NULL,
        sourcePackage TEXT,
        angles TEXT NOT NULL,
        status TEXT NOT NULL,
        harvestNote TEXT,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS owner_notes(
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        reply TEXT,
        createdAt TEXT NOT NULL,
        seenAt TEXT,
        respondedAt TEXT
      );
      CREATE TABLE IF NOT EXISTS scrapbook_entries(
        id TEXT PRIMARY KEY,
        day TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        quote TEXT,
        mood TEXT NOT NULL,
        tags TEXT NOT NULL,
        package TEXT,
        assetId TEXT,
        voiceAssetId TEXT,
        source TEXT NOT NULL,
        createdAt TEXT NOT NULL
      );
    `);
  }

  // ---------- 好奇心种子 ----------
  listCuriositySeeds(limit = 30): CuriositySeed[] {
    const rows = this.store.db
      .prepare('SELECT * FROM curiosity_seeds ORDER BY updatedAt DESC LIMIT ?')
      .all(limit) as Array<Record<string, any>>;
    return rows.map((r) => ({
      id: r.id,
      topic: r.topic,
      sparkReason: r.sparkReason,
      sourcePackage: r.sourcePackage ?? null,
      angles: safeJsonArray<CuriosityAngle>(r.angles),
      status: r.status,
      harvestNote: r.harvestNote ?? null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  }

  activeCuriosityContext(limit = 5): CuriositySeed[] {
    return this.listCuriositySeeds(24)
      .filter((s) => s.status === 'sprouting' || s.status === 'exploring')
      .slice(0, limit);
  }

  applyCuriosityProposal(
    proposal: CuriosityProposal,
    currentPackage: string | null,
    now = new Date(),
  ): CuriositySeed | null {
    if (!proposal || typeof proposal !== 'object') return null;
    const nowIso = now.toISOString();
    const seeds = this.listCuriositySeeds(100);
    const activeSeeds = seeds.filter((s) => s.status === 'sprouting' || s.status === 'exploring');
    const candidateTopic =
      typeof proposal.topic === 'string' ? redact(proposal.topic).trim().slice(0, 100) : '';
    let existing = proposal.id ? seeds.find((s) => s.id === proposal.id) : undefined;
    if (!existing && candidateTopic) {
      const normalizedTopic = candidateTopic.toLowerCase();
      existing = activeSeeds.find((s) => s.topic.trim().toLowerCase() === normalizedTopic);
      if (!existing) {
        let bestSeed: CuriositySeed | undefined;
        let bestScore = 0;
        for (const s of activeSeeds) {
          const overlap = curiosityTopicOverlap(s.topic, candidateTopic);
          const sameRecentApp =
            Boolean(currentPackage && s.sourcePackage === currentPackage) &&
            now.getTime() - Date.parse(s.updatedAt) <= 6 * 3600_000;
          const threshold = sameRecentApp ? 0.35 : 0.5;
          if (overlap >= threshold && overlap > bestScore) {
            bestScore = overlap;
            bestSeed = s;
          }
        }
        existing = bestSeed;
      }
    }

    if (existing) {
      const nextAngles = [...existing.angles];
      if (
        proposal.angle &&
        ['read', 'watch', 'search', 'create', 'share'].includes(proposal.angle.kind) &&
        typeof proposal.angle.note === 'string' &&
        proposal.angle.note.trim()
      ) {
        nextAngles.push({
          kind: proposal.angle.kind,
          note: redact(proposal.angle.note).trim().slice(0, 220),
          package: currentPackage ?? undefined,
          at: nowIso,
        });
      } else if (
        !proposal.id &&
        candidateTopic &&
        candidateTopic.toLowerCase() !== existing.topic.trim().toLowerCase()
      ) {
        const noteCandidate = redact(
          typeof proposal.sparkReason === 'string' && proposal.sparkReason.trim()
            ? proposal.sparkReason
            : candidateTopic,
        )
          .trim()
          .slice(0, 220);
        if (
          noteCandidate.length >= 4 &&
          !nextAngles
            .slice(-4)
            .some(
              (a) =>
                a.note === noteCandidate || curiosityTopicOverlap(a.note, noteCandidate) >= 0.75,
            )
        ) {
          nextAngles.push({
            kind: 'search',
            note: noteCandidate,
            package: currentPackage ?? undefined,
            at: nowIso,
          });
        }
      }
      const nextStatus: CuriositySeed['status'] =
        proposal.status && ['sprouting', 'exploring', 'harvested', 'dormant'].includes(proposal.status)
          ? proposal.status
          : nextAngles.length > existing.angles.length && existing.status === 'sprouting'
            ? 'exploring'
            : existing.status;
      const harvestNote =
        typeof proposal.harvestNote === 'string' && proposal.harvestNote.trim()
          ? redact(proposal.harvestNote).trim().slice(0, 400)
          : existing.harvestNote;
      const updated: CuriositySeed = {
        ...existing,
        angles: nextAngles.slice(-12),
        status: nextStatus,
        harvestNote,
        updatedAt: nowIso,
      };
      this.store.db
        .prepare(
          'UPDATE curiosity_seeds SET angles=?, status=?, harvestNote=?, updatedAt=? WHERE id=?',
        )
        .run(
          JSON.stringify(updated.angles),
          updated.status,
          updated.harvestNote,
          updated.updatedAt,
          updated.id,
        );
      this.store.event(
        'curiosity-seed-updated',
        { id: updated.id, topic: updated.topic, status: updated.status, angleCount: updated.angles.length },
        null,
        currentPackage,
      );
      return updated;
    }

    const topic = typeof proposal.topic === 'string' ? redact(proposal.topic).trim().slice(0, 100) : '';
    if (topic.length < 2) return null;
    const sparkReason =
      typeof proposal.sparkReason === 'string' && proposal.sparkReason.trim()
        ? redact(proposal.sparkReason).trim().slice(0, 240)
        : '刚刚刷到或想到，想跨应用多了解一下。';
    const initialAngles: CuriosityAngle[] =
      proposal.angle &&
      ['read', 'watch', 'search', 'create', 'share'].includes(proposal.angle.kind) &&
      typeof proposal.angle.note === 'string' &&
      proposal.angle.note.trim()
        ? [
            {
              kind: proposal.angle.kind,
              note: redact(proposal.angle.note).trim().slice(0, 220),
              package: currentPackage ?? undefined,
              at: nowIso,
            },
          ]
        : [];
    const created: CuriositySeed = {
      id: 'seed:' + randomUUID().slice(0, 12),
      topic,
      sparkReason,
      sourcePackage: currentPackage,
      angles: initialAngles,
      status: initialAngles.length ? 'exploring' : 'sprouting',
      harvestNote: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.store.db
      .prepare(
        'INSERT INTO curiosity_seeds(id,topic,sparkReason,sourcePackage,angles,status,harvestNote,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?,?,?)',
      )
      .run(
        created.id,
        created.topic,
        created.sparkReason,
        created.sourcePackage,
        JSON.stringify(created.angles),
        created.status,
        created.harvestNote,
        created.createdAt,
        created.updatedAt,
      );
    this.store.event(
      'curiosity-seed-created',
      { id: created.id, topic: created.topic, sparkReason: created.sparkReason },
      null,
      currentPackage,
    );
    const activeRows = this.store.db
      .prepare(
        "SELECT id FROM curiosity_seeds WHERE status IN ('sprouting','exploring') ORDER BY updatedAt DESC, createdAt DESC, rowid DESC",
      )
      .all() as Array<{ id: string }>;
    if (activeRows.length > 15) {
      const pruneStmt = this.store.db.prepare(
        "UPDATE curiosity_seeds SET status='dormant', updatedAt=? WHERE id=?",
      );
      for (const overflow of activeRows.slice(15)) {
        pruneStmt.run(nowIso, overflow.id);
      }
    }
    return created;
  }

  updateCuriosityStatus(id: string, status: CuriositySeed['status'], harvestNote?: string): CuriositySeed {
    const found = this.listCuriositySeeds(200).find((s) => s.id === id);
    if (!found) throw new Error('好奇心种子不存在');
    if (!['sprouting', 'exploring', 'harvested', 'dormant'].includes(status))
      throw new Error('种子状态无效');
    const updatedAt = new Date().toISOString();
    const note =
      typeof harvestNote === 'string' && harvestNote.trim()
        ? redact(harvestNote).trim().slice(0, 400)
        : found.harvestNote;
    this.store.db
      .prepare('UPDATE curiosity_seeds SET status=?, harvestNote=?, updatedAt=? WHERE id=?')
      .run(status, note, updatedAt, id);
    return { ...found, status, harvestNote: note, updatedAt };
  }

  // ---------- 主人“丢纸条”信箱 ----------
  listOwnerNotes(limit = 40): OwnerNote[] {
    const rows = this.store.db
      .prepare('SELECT * FROM owner_notes ORDER BY createdAt DESC LIMIT ?')
      .all(limit) as Array<Record<string, any>>;
    return rows.map((r) => ({
      id: r.id,
      content: r.content,
      kind: r.kind,
      status: r.status,
      reply: r.reply ?? null,
      createdAt: r.createdAt,
      seenAt: r.seenAt ?? null,
      respondedAt: r.respondedAt ?? null,
    }));
  }

  addOwnerNote(content: string, kind: OwnerNote['kind'] = 'wish'): OwnerNote {
    const text = redact(String(content ?? '')).trim().slice(0, 600);
    if (!text) throw new Error('纸条内容不能为空');
    const validKind: OwnerNote['kind'] = ['wish', 'topic', 'song', 'link', 'chat'].includes(kind)
      ? kind
      : 'wish';
    const note: OwnerNote = {
      id: 'note:' + randomUUID().slice(0, 12),
      content: text,
      kind: validKind,
      status: 'pending',
      reply: null,
      createdAt: new Date().toISOString(),
      seenAt: null,
      respondedAt: null,
    };
    this.store.db
      .prepare(
        'INSERT INTO owner_notes(id,content,kind,status,reply,createdAt,seenAt,respondedAt) VALUES(?,?,?,?,?,?,?,?)',
      )
      .run(note.id, note.content, note.kind, note.status, null, note.createdAt, null, null);
    this.store.event('owner-note-dropped', { id: note.id, kind: note.kind, content: note.content });
    return note;
  }

  pendingOwnerNotes(limit = 6): OwnerNote[] {
    return this.listOwnerNotes(40)
      .filter((n) => n.status === 'pending' || n.status === 'seen')
      .slice(0, limit);
  }

  applyOwnerNoteReply(proposal: OwnerNoteReplyProposal): OwnerNote | null {
    if (!proposal || typeof proposal.id !== 'string') return null;
    const found = this.listOwnerNotes(100).find((n) => n.id === proposal.id);
    if (!found) return null;
    const nowIso = new Date().toISOString();
    const reply =
      typeof proposal.reply === 'string' && proposal.reply.trim()
        ? redact(proposal.reply).trim().slice(0, 400)
        : found.reply;
    const status: OwnerNote['status'] =
      proposal.status === 'seen' ? 'seen' : reply ? 'responded' : 'seen';
    const seenAt = found.seenAt ?? nowIso;
    const respondedAt = status === 'responded' ? nowIso : found.respondedAt;
    this.store.db
      .prepare('UPDATE owner_notes SET status=?, reply=?, seenAt=?, respondedAt=? WHERE id=?')
      .run(status, reply, seenAt, respondedAt, found.id);
    this.store.event('owner-note-replied', { id: found.id, status, reply });
    return { ...found, status, reply, seenAt, respondedAt };
  }

  archiveOwnerNote(id: string): boolean {
    const res = this.store.db
      .prepare("UPDATE owner_notes SET status='archived' WHERE id=?")
      .run(id);
    return Number(res.changes ?? 0) > 0;
  }

  // ---------- 图文生活手账 & 语音小纸条 ----------
  listScrapbook(limit = 50): ScrapbookEntry[] {
    const rows = this.store.db
      .prepare('SELECT * FROM scrapbook_entries ORDER BY createdAt DESC LIMIT ?')
      .all(limit) as Array<Record<string, any>>;
    return rows.map((r) => ({
      id: r.id,
      day: r.day,
      title: r.title,
      content: r.content,
      quote: r.quote ?? null,
      mood: r.mood ?? '',
      tags: safeJsonArray<string>(r.tags),
      package: r.package ?? null,
      assetId: r.assetId ?? null,
      voiceAssetId: r.voiceAssetId ?? null,
      source: r.source,
      createdAt: r.createdAt,
    }));
  }

  addScrapbookEntry(
    input: ScrapbookProposal & {
      package?: string | null;
      voiceAssetId?: string | null;
      source?: ScrapbookEntry['source'];
      day?: string;
    },
  ): ScrapbookEntry {
    const title = redact(String(input.title ?? '')).trim().slice(0, 120);
    const content = redact(String(input.content ?? '')).trim().slice(0, 1200);
    if (!title || !content) throw new Error('手账需要标题与正文');
    const nowIso = new Date().toISOString();
    const entry: ScrapbookEntry = {
      id: 'scrap:' + randomUUID().slice(0, 12),
      day: input.day ?? nowIso.slice(0, 10),
      title,
      content,
      quote:
        typeof input.quote === 'string' && input.quote.trim()
          ? redact(input.quote).trim().slice(0, 260)
          : null,
      mood: typeof input.mood === 'string' ? redact(input.mood).trim().slice(0, 40) : '',
      tags: Array.isArray(input.tags)
        ? [...new Set(input.tags.filter((t): t is string => typeof t === 'string' && !!t.trim()).map((t) => redact(t).trim().slice(0, 24)))].slice(0, 6)
        : [],
      package: input.package ?? null,
      assetId: typeof input.assetId === 'string' && input.assetId.trim() ? input.assetId.trim() : null,
      voiceAssetId:
        typeof input.voiceAssetId === 'string' && input.voiceAssetId.trim()
          ? input.voiceAssetId.trim()
          : null,
      source: input.source ?? 'autonomous',
      createdAt: nowIso,
    };
    this.store.db
      .prepare(
        'INSERT INTO scrapbook_entries(id,day,title,content,quote,mood,tags,package,assetId,voiceAssetId,source,createdAt) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        entry.id,
        entry.day,
        entry.title,
        entry.content,
        entry.quote,
        entry.mood,
        JSON.stringify(entry.tags),
        entry.package,
        entry.assetId,
        entry.voiceAssetId,
        entry.source,
        entry.createdAt,
      );
    this.store.event(
      'scrapbook-entry-saved',
      { id: entry.id, day: entry.day, title: entry.title, mood: entry.mood, hasVoice: !!entry.voiceAssetId },
      null,
      entry.package,
    );
    return entry;
  }

  deleteScrapbookEntry(id: string): boolean {
    const res = this.store.db.prepare('DELETE FROM scrapbook_entries WHERE id=?').run(id);
    return Number(res.changes ?? 0) > 0;
  }

  // ---------- 每日生活明信片 ----------
  buildDailyPostcard(day?: string): DailyPostcard {
    const targetDay =
      day && /^\d{4}-\d{2}-\d{2}$/.test(day)
        ? day
        : (() => {
            const latest = this.store.db
              .prepare("SELECT substr(at,1,10) as d FROM events WHERE kind='decision' ORDER BY id DESC LIMIT 1")
              .get() as { d?: string } | undefined;
            return latest?.d ?? new Date().toISOString().slice(0, 10);
          })();

    const decisions = this.store.db
      .prepare(
        "SELECT at, package, data FROM events WHERE kind='decision' AND substr(at,1,10)=? ORDER BY id ASC",
      )
      .all(targetDay) as Array<{ at: string; package: string | null; data: string }>;

    const appCounts = new Map<string, number>();
    const highlights: Array<{ at: string; package: string | null; text: string }> = [];
    for (const row of decisions) {
      if (row.package && !SYSTEM_SKIP_RE.test(row.package)) {
        appCounts.set(row.package, (appCounts.get(row.package) ?? 0) + 1);
      }
      if (highlights.length < 6) {
        try {
          const d = JSON.parse(row.data);
          const txt = String(d.reason || d.evaluation || '').trim();
          if (txt.length >= 16 && (d.outcome === 'completed' || /开心|好玩|喜欢|记录|分享|晚安|早安|发现/.test(txt))) {
            highlights.push({ at: row.at, package: row.package, text: txt.slice(0, 100) });
          }
        } catch {}
      }
    }
    const totalAppDecisions = [...appCounts.values()].reduce((a, b) => a + b, 0);
    const apps = [...appCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([pkg, count]) => ({
        package: pkg,
        label: friendlyAppLabel(this.store, pkg),
        count,
        sharePct: totalAppDecisions > 0 ? Math.round((count / totalAppDecisions) * 100) : 0,
      }));

    // 归一化香农熵（0..100）
    let diversityPct = 0;
    if (appCounts.size > 1 && totalAppDecisions > 0) {
      let h = 0;
      for (const c of appCounts.values()) {
        const p = c / totalAppDecisions;
        if (p > 0) h -= p * Math.log2(p);
      }
      diversityPct = Math.round((h / Math.log2(Math.max(appCounts.size, 2))) * 100);
    }

    const diaries = this.store.journalEntries(30).filter((j) => j.day === targetDay);
    const scraps = this.listScrapbook(50).filter((s) => s.day === targetDay);
    const moodSet = new Set<string>();
    for (const d of diaries) if (d.mood) moodSet.add(d.mood);
    for (const s of scraps) if (s.mood) moodSet.add(s.mood);
    const currentLife = this.store.life();
    if (currentLife.mood) moodSet.add(currentLife.mood);

    const socialSends = Number(
      (
        this.store.db
          .prepare(
            "SELECT COUNT(*) n FROM events WHERE kind='social-send-accepted' AND substr(at,1,10)=?",
          )
          .get(targetDay) as { n: number }
      ).n,
    );
    const allSeeds = this.listCuriositySeeds(100);
    const curiosityActive = allSeeds.filter((s) => s.status === 'sprouting' || s.status === 'exploring').length;
    const curiosityHarvested = allSeeds.filter(
      (s) => s.status === 'harvested' && s.updatedAt.slice(0, 10) === targetDay,
    ).length;
    const ownerNotesResponded = this.listOwnerNotes(100).filter(
      (n) => n.status === 'responded' && n.respondedAt?.slice(0, 10) === targetDay,
    ).length;

    const topAppDesc = apps.length
      ? apps
          .slice(0, 3)
          .map((a) => `${a.label}(${a.sharePct}%)`)
          .join('、')
      : '今天还在安静歇息';
    const summaryLine =
      decisions.length === 0
        ? `${targetDay} 还没有新的活动足迹。`
        : `${targetDay} 共走了 ${decisions.length} 步，足迹分布：${topAppDesc}；写了 ${diaries.length + scraps.length} 篇记录，对外聊了 ${socialSends} 次。`;

    return {
      day: targetDay,
      totalDecisions: decisions.length,
      distinctApps: appCounts.size,
      diversityPct,
      apps,
      moods: [...moodSet].slice(0, 6),
      highlights,
      diaryCount: diaries.length,
      scrapbookCount: scraps.length,
      socialSends,
      curiosityActive,
      curiosityHarvested,
      ownerNotesResponded,
      summaryLine,
    };
  }
}

function curiosityTopicTerms(raw: string): Set<string> {
  const normalized = String(raw ?? '').toLowerCase().normalize('NFKC');
  const terms = new Set<string>();
  for (const word of normalized.match(/[a-z0-9]{2,}/g) ?? []) {
    terms.add(word);
  }
  const cjkJoined = normalized.replace(/[\s\p{P}\p{S}]+/gu, '');
  for (const chunk of cjkJoined.match(/[\p{Script=Han}]{2,}/gu) ?? []) {
    for (let i = 0; i < chunk.length - 1; i++) {
      terms.add(chunk.slice(i, i + 2));
    }
  }
  return terms;
}

export function computeTextOverlap(
  a: string,
  b: string,
  options: { matchSubstringMinLen?: number } = {},
): number {
  const cleanA = String(a ?? '').toLowerCase().normalize('NFKC').replace(/[\s\p{P}\p{S}]+/gu, '');
  const cleanB = String(b ?? '').toLowerCase().normalize('NFKC').replace(/[\s\p{P}\p{S}]+/gu, '');
  if (!cleanA || !cleanB) return 0;
  if (cleanA === cleanB) return 1;
  const minSubLen = options.matchSubstringMinLen ?? 0;
  if (
    minSubLen > 0 &&
    Math.min(cleanA.length, cleanB.length) >= minSubLen &&
    (cleanA.includes(cleanB) || cleanB.includes(cleanA))
  ) {
    return 1;
  }
  const setA = curiosityTopicTerms(a);
  const setB = curiosityTopicTerms(b);
  if (!setA.size || !setB.size) return 0;
  let shared = 0;
  for (const term of setA) {
    if (setB.has(term)) shared++;
  }
  return shared / Math.min(setA.size, setB.size);
}

function curiosityTopicOverlap(a: string, b: string): number {
  return computeTextOverlap(a, b, { matchSubstringMinLen: 4 });
}

function safeJsonArray<T>(raw: unknown): T[] {
  if (typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}
