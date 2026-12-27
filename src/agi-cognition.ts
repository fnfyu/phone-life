import { randomUUID } from 'node:crypto';
import { parseDecisionJson } from './model-response.js';
import { redact, type Store } from './store.js';

// ==================== 1. 活体技能包系统 (Living Skill Packages / EvoSkill) ====================

export interface LivingSkill {
  id: string;
  package: string;
  name: string;
  triggerCondition: string;
  preconditions: string[];
  steps: string[];
  recoveryRules: string[];
  verificationCriteria: string;
  successCount: number;
  failCount: number;
  status: 'draft' | 'active' | 'proven' | 'retired';
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface SkillProposal {
  id?: string;
  package?: string;
  name?: string;
  triggerCondition?: string;
  preconditions?: string[];
  steps?: string[];
  recoveryRules?: string[];
  addRecoveryRule?: string;
  verificationCriteria?: string;
  status?: LivingSkill['status'];
}

// ==================== 2. 双时间线事实图谱 (Bi-Temporal Knowledge Graph / Graphiti) ====================

export interface BiTemporalFact {
  id: string;
  subject: string;
  predicate: string;
  object: string;
  validFrom: string;
  validTo: string | null;
  recordedAt: string;
  supersededBy: string | null;
  sourceEventId: number | null;
  confidence: number;
  note: string;
}

export interface FactUpdateProposal {
  subject: string;
  predicate: string;
  object: string;
  confidence?: number;
  note?: string;
  invalidateOnly?: boolean;
}

// ==================== 3. 自主可编辑核心记忆块 (Self-Editable Core Memory / Letta) ====================

export type CoreMemorySlot =
  | 'about_owner'
  | 'current_obsessions'
  | 'active_projects'
  | 'self_notes';

export interface CoreMemoryBlock {
  slot: CoreMemorySlot;
  title: string;
  content: string;
  maxChars: number;
  updatedAt: string;
  updatedBy: 'companion' | 'owner' | 'system';
}

export interface CoreMemoryEditProposal {
  slot: CoreMemorySlot;
  mode: 'replace' | 'append';
  content: string;
}

const DEFAULT_CORE_BLOCKS: Array<{ slot: CoreMemorySlot; title: string; maxChars: number }> = [
  { slot: 'about_owner', title: '关于主人的核心默契', maxChars: 800 },
  { slot: 'current_obsessions', title: '最近最上头的兴趣与梗', maxChars: 800 },
  { slot: 'active_projects', title: '正在推进的长期小课题', maxChars: 800 },
  { slot: 'self_notes', title: '自己的随身备忘与感悟', maxChars: 800 },
];

// ==================== 4. 夜间做梦与反事实重放 (Dreaming & Counterfactual Replay) ====================

export interface DreamRecord {
  id: string;
  day: string;
  kind: 'counterfactual' | 'dream';
  sourceSurprises: Array<{ expectation: string; actualOutcome: string; surprise: number }>;
  counterfactualLessons: Array<{
    package: string;
    mistake: string;
    betterPath: string;
    skillApplied?: string;
  }>;
  dreamNarrative: string;
  morningSpark: string;
  modelTag: string;
  createdAt: string;
}

// ==================== 5. 个人化长期成长基准评测 (Personal Long-Horizon Eval) ====================

export interface EvalQuestion {
  id: string;
  category: 'bitemporal-fact' | 'episodic-recall' | 'failure-avoidance' | 'core-memory';
  question: string;
  expectedKeywords: string[];
  forbiddenKeywords?: string[];
  groundTruth: string;
}

export interface EvalRunRecord {
  id: string;
  at: string;
  modelTag: string;
  totalQuestions: number;
  passedQuestions: number;
  scorePct: number;
  details: Array<{
    id: string;
    category: EvalQuestion['category'];
    question: string;
    answer: string;
    passed: boolean;
    groundTruth: string;
  }>;
}

/**
 * 面向长期演进与通用智能逼近的 5 合 1 认知引擎：
 * - LivingSkillLibrary：结构化可自修复的程序性技能包
 * - BiTemporalFactGraph：带 validFrom/validTo 有效时间窗的事实图谱
 * - CoreMemoryBlocks：Letta 式 L1 自主可编辑核心记忆槽位
 * - DreamEngine：基于高惊奇度轨迹的夜间反事实复盘与梦境联想
 * - PersonalEvalBench：从真实经历自动抽题的跨代模型能力基准测试
 */
export class AgiCognitionEngine {
  constructor(private readonly store: Store) {
    this.ensureSchema();
    this.ensureDefaultCoreBlocks();
    this.deduplicateSkills();
  }

  private ensureSchema() {
    this.store.db.exec(`
      CREATE TABLE IF NOT EXISTS living_skills(
        id TEXT PRIMARY KEY,
        package TEXT NOT NULL,
        name TEXT NOT NULL,
        triggerCondition TEXT NOT NULL,
        preconditions TEXT NOT NULL,
        steps TEXT NOT NULL,
        recoveryRules TEXT NOT NULL,
        verificationCriteria TEXT NOT NULL,
        successCount INTEGER NOT NULL DEFAULT 0,
        failCount INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'draft',
        version INTEGER NOT NULL DEFAULT 1,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS bitemporal_facts(
        id TEXT PRIMARY KEY,
        subject TEXT NOT NULL,
        predicate TEXT NOT NULL,
        object TEXT NOT NULL,
        validFrom TEXT NOT NULL,
        validTo TEXT,
        recordedAt TEXT NOT NULL,
        supersededBy TEXT,
        sourceEventId INTEGER,
        confidence REAL NOT NULL DEFAULT 0.7,
        note TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_bitemporal_sp ON bitemporal_facts(subject, predicate, validTo);
      CREATE TABLE IF NOT EXISTS core_memory_blocks(
        slot TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        maxChars INTEGER NOT NULL,
        updatedAt TEXT NOT NULL,
        updatedBy TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS dream_logs(
        id TEXT PRIMARY KEY,
        day TEXT NOT NULL,
        kind TEXT NOT NULL,
        sourceSurprises TEXT NOT NULL,
        counterfactualLessons TEXT NOT NULL,
        dreamNarrative TEXT NOT NULL,
        morningSpark TEXT NOT NULL,
        modelTag TEXT NOT NULL,
        createdAt TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS eval_runs(
        id TEXT PRIMARY KEY,
        at TEXT NOT NULL,
        modelTag TEXT NOT NULL,
        totalQuestions INTEGER NOT NULL,
        passedQuestions INTEGER NOT NULL,
        scorePct REAL NOT NULL,
        details TEXT NOT NULL
      );
    `);
  }

  private ensureDefaultCoreBlocks() {
    const now = new Date().toISOString();
    for (const def of DEFAULT_CORE_BLOCKS) {
      this.store.db
        .prepare(
          'INSERT OR IGNORE INTO core_memory_blocks(slot,title,content,maxChars,updatedAt,updatedBy) VALUES(?,?,?,?,?,?)',
        )
        .run(def.slot, def.title, '', def.maxChars, now, 'system');
      // 无损升级旧库偏小的默认槽位容量，避免追加备忘时被截断
      this.store.db
        .prepare('UPDATE core_memory_blocks SET maxChars=? WHERE slot=? AND maxChars<?')
        .run(def.maxChars, def.slot, def.maxChars);
    }
  }

  // ==================== 1. 活体技能包 ====================

  listSkills(pkg?: string, limit = 40): LivingSkill[] {
    const rows = (
      pkg
        ? this.store.db
            .prepare(
              "SELECT * FROM living_skills WHERE (package=? OR package='*') AND status!='retired' ORDER BY CASE status WHEN 'proven' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, successCount DESC, updatedAt DESC LIMIT ?",
            )
            .all(pkg, limit)
        : this.store.db
            .prepare('SELECT * FROM living_skills ORDER BY updatedAt DESC LIMIT ?')
            .all(limit)
    ) as Array<Record<string, any>>;
    return rows.map((r) => ({
      id: r.id,
      package: r.package,
      name: r.name,
      triggerCondition: r.triggerCondition,
      preconditions: safeArr(r.preconditions),
      steps: safeArr(r.steps),
      recoveryRules: safeArr(r.recoveryRules),
      verificationCriteria: r.verificationCriteria ?? '',
      successCount: Number(r.successCount ?? 0),
      failCount: Number(r.failCount ?? 0),
      status: r.status,
      version: Number(r.version ?? 1),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  }

  skillsContextForPackage(pkg: string, limit = 6) {
    const direct = this.listSkills(pkg, limit * 2);
    const peers = peerSkillPackages(pkg);
    const seen = new Set(direct.map((s) => s.id));
    const peerSkills: LivingSkill[] = [];
    for (const peerPkg of peers) {
      for (const s of this.listSkills(peerPkg, limit)) {
        if (s.package !== peerPkg || seen.has(s.id)) continue;
        seen.add(s.id);
        peerSkills.push(s);
      }
    }
    const rankScope = (s: LivingSkill) => (s.package === pkg ? 0 : s.package === '*' ? 1 : 2);
    const rankStatus = (s: LivingSkill) =>
      s.status === 'proven' ? 0 : s.status === 'active' ? 1 : 2;
    return [...direct, ...peerSkills]
      .sort(
        (a, b) =>
          rankScope(a) - rankScope(b) ||
          rankStatus(a) - rankStatus(b) ||
          b.successCount - a.successCount ||
          b.updatedAt.localeCompare(a.updatedAt),
      )
      .slice(0, limit)
      .map((s) => ({
        id: s.id,
        name: s.name,
        status: s.status,
        ...(s.package !== pkg && s.package !== '*' ? { fromPackage: s.package } : {}),
        trigger: s.triggerCondition,
        steps: s.steps.slice(0, 6),
        recovery: s.recoveryRules.slice(0, 4),
        verify: s.verificationCriteria,
        stats: `${s.successCount}成/${s.failCount}败`,
      }));
  }

  /** 在同包、通配或同类应用未退役技能中查找语义最接近的已有技能，用于去重合并。 */
  private findSimilarActiveSkill(
    pkg: string,
    candidateText: string,
    candidateName: string,
    minSimilarity = 0.26,
  ): { skill: LivingSkill; score: number } | null {
    const peers = peerSkillPackages(pkg);
    const activeSkills = this.listSkills(undefined, 200).filter(
      (s) =>
        s.status !== 'retired' &&
        (s.package === pkg || s.package === '*' || pkg === '*' || peers.includes(s.package)),
    );
    const normCandidateName = normalizeSkillName(candidateName);
    let best: { skill: LivingSkill; score: number } | null = null;
    for (const s of activeSkills) {
      if (normCandidateName && normalizeSkillName(s.name) === normCandidateName) {
        return { skill: s, score: 1 };
      }
      const existingText = [s.name, s.triggerCondition, ...s.steps, ...s.recoveryRules].join(' ');
      const score = skillTextSimilarity(existingText, candidateText);
      if (score >= minSimilarity && (!best || score > best.score)) {
        best = { skill: s, score };
      }
    }
    return best;
  }

  /** 幂等合并历史已落库的语义重复技能（保留主技能、累加统计并归档重复条）。 */
  deduplicateSkills(minSimilarity = 0.28): { merged: number; retiredIds: string[] } {
    const active = this.listSkills(undefined, 200).filter((s) => s.status !== 'retired');
    if (active.length < 2) return { merged: 0, retiredIds: [] };
    const statusRank = (s: LivingSkill) =>
      s.status === 'proven' ? 0 : s.status === 'active' ? 1 : 2;
    const ordered = [...active].sort(
      (a, b) =>
        statusRank(a) - statusRank(b) ||
        b.successCount - a.successCount ||
        (a.name.startsWith('避坑：') ? 1 : 0) - (b.name.startsWith('避坑：') ? 1 : 0) ||
        a.createdAt.localeCompare(b.createdAt),
    );
    const retiredSet = new Set<string>();
    const retiredIds: string[] = [];
    const now = new Date().toISOString();

    for (let i = 0; i < ordered.length; i++) {
      const keeper = ordered[i];
      if (retiredSet.has(keeper.id)) continue;
      let keeperText = [
        keeper.name,
        keeper.triggerCondition,
        ...keeper.steps,
        ...keeper.recoveryRules,
      ].join(' ');
      let changed = false;
      const peers = peerSkillPackages(keeper.package);

      for (let j = i + 1; j < ordered.length; j++) {
        const dup = ordered[j];
        if (retiredSet.has(dup.id)) continue;
        const scopeCompatible =
          keeper.package === dup.package ||
          keeper.package === '*' ||
          dup.package === '*' ||
          peers.includes(dup.package);
        if (!scopeCompatible) continue;
        const dupText = [dup.name, dup.triggerCondition, ...dup.steps, ...dup.recoveryRules].join(
          ' ',
        );
        const sim =
          normalizeSkillName(keeper.name) === normalizeSkillName(dup.name)
            ? 1
            : skillTextSimilarity(keeperText, dupText);
        if (sim < minSimilarity) continue;

        keeper.steps = mergeUniqueLines(keeper.steps, dup.steps, 8, 120);
        keeper.recoveryRules = mergeUniqueLines(keeper.recoveryRules, dup.recoveryRules, 6, 140);
        keeper.preconditions = mergeUniqueLines(keeper.preconditions, dup.preconditions, 5, 100);
        keeper.successCount += dup.successCount;
        keeper.failCount += dup.failCount;
        if (keeper.package !== dup.package) keeper.package = '*';
        keeper.version += 1;
        keeper.updatedAt = now;
        keeperText = [
          keeper.name,
          keeper.triggerCondition,
          ...keeper.steps,
          ...keeper.recoveryRules,
        ].join(' ');
        changed = true;

        retiredSet.add(dup.id);
        retiredIds.push(dup.id);
        this.store.db
          .prepare("UPDATE living_skills SET status='retired', updatedAt=? WHERE id=?")
          .run(now, dup.id);
      }
      if (changed) {
        this.store.db
          .prepare(
            'UPDATE living_skills SET package=?, preconditions=?, steps=?, recoveryRules=?, successCount=?, failCount=?, version=?, updatedAt=? WHERE id=?',
          )
          .run(
            keeper.package,
            JSON.stringify(keeper.preconditions),
            JSON.stringify(keeper.steps),
            JSON.stringify(keeper.recoveryRules),
            keeper.successCount,
            keeper.failCount,
            keeper.version,
            keeper.updatedAt,
            keeper.id,
          );
      }
    }
    if (retiredIds.length) {
      this.store.event('living-skills-deduplicated', {
        merged: retiredIds.length,
        retiredIds,
      });
    }
    return { merged: retiredIds.length, retiredIds };
  }

  applySkillProposal(proposal: SkillProposal, currentPkg: string | null): LivingSkill | null {
    if (!proposal || typeof proposal !== 'object') return null;
    const now = new Date().toISOString();
    const pkg = (proposal.package || currentPkg || '*').trim().slice(0, 120);
    const proposalName =
      typeof proposal.name === 'string' ? redact(proposal.name).trim().slice(0, 80) : '';
    const proposalSteps = Array.isArray(proposal.steps) ? cleanLines(proposal.steps, 8, 120) : [];
    const proposalRecovery = [
      ...(Array.isArray(proposal.recoveryRules) ? cleanLines(proposal.recoveryRules, 6, 140) : []),
      ...(typeof proposal.addRecoveryRule === 'string' && proposal.addRecoveryRule.trim()
        ? [redact(proposal.addRecoveryRule).trim().slice(0, 140)]
        : []),
    ];
    const proposalBody = [
      proposalName,
      typeof proposal.triggerCondition === 'string' ? proposal.triggerCondition : '',
      ...proposalSteps,
      ...proposalRecovery,
    ]
      .filter(Boolean)
      .join(' ');

    const existing = proposal.id
      ? this.listSkills(undefined, 200).find((s) => s.id === proposal.id)
      : proposalBody
        ? this.findSimilarActiveSkill(pkg, proposalBody, proposalName, 0.26)?.skill
        : undefined;

    if (existing) {
      // 跨同家族（如 QQ + 微信）重复触发同一技能时自动泛化为 '*'
      const mergedPkg =
        existing.package === pkg
          ? existing.package
          : existing.package === '*' || pkg === '*' || peerSkillPackages(existing.package).includes(pkg)
            ? '*'
            : existing.package;
      const steps = proposalSteps.length
        ? proposal.id
          ? proposalSteps
          : mergeUniqueLines(existing.steps, proposalSteps, 8, 120)
        : existing.steps;
      const baseRecovery = Array.isArray(proposal.recoveryRules) && proposal.id
        ? cleanLines(proposal.recoveryRules, 6, 140)
        : mergeUniqueLines(existing.recoveryRules, proposalRecovery, 6, 140);
      const next: LivingSkill = {
        ...existing,
        package: mergedPkg,
        name: proposal.id && proposalName.length >= 2 ? proposalName : existing.name,
        triggerCondition:
          typeof proposal.triggerCondition === 'string' && proposal.triggerCondition.trim()
            ? proposal.id || !existing.triggerCondition
              ? redact(proposal.triggerCondition).trim().slice(0, 160)
              : existing.triggerCondition
            : existing.triggerCondition,
        preconditions: Array.isArray(proposal.preconditions)
          ? mergeUniqueLines(existing.preconditions, cleanLines(proposal.preconditions, 5, 100), 5, 100)
          : existing.preconditions,
        steps,
        recoveryRules: baseRecovery,
        verificationCriteria:
          typeof proposal.verificationCriteria === 'string' && proposal.verificationCriteria.trim()
            ? redact(proposal.verificationCriteria).trim().slice(0, 160)
            : existing.verificationCriteria,
        status:
          proposal.status && ['draft', 'active', 'proven', 'retired'].includes(proposal.status)
            ? proposal.status
            : existing.status,
        version: existing.version + 1,
        updatedAt: now,
      };
      this.store.db
        .prepare(
          'UPDATE living_skills SET package=?, name=?, triggerCondition=?, preconditions=?, steps=?, recoveryRules=?, verificationCriteria=?, status=?, version=?, updatedAt=? WHERE id=?',
        )
        .run(
          next.package,
          next.name,
          next.triggerCondition,
          JSON.stringify(next.preconditions),
          JSON.stringify(next.steps),
          JSON.stringify(next.recoveryRules),
          next.verificationCriteria,
          next.status,
          next.version,
          next.updatedAt,
          next.id,
        );
      this.store.event(
        'living-skill-evolved',
        { id: next.id, name: next.name, package: next.package, version: next.version, status: next.status },
        null,
        next.package,
      );
      return next;
    }

    const name = proposalName;
    const steps = proposalSteps;
    if (name.length < 2 || steps.length === 0) return null;
    const recovery = mergeUniqueLines([], proposalRecovery, 6, 140);
    const created: LivingSkill = {
      id: 'skill:' + randomUUID().slice(0, 10),
      package: pkg,
      name,
      triggerCondition:
        typeof proposal.triggerCondition === 'string' && proposal.triggerCondition.trim()
          ? redact(proposal.triggerCondition).trim().slice(0, 160)
          : `在 ${pkg} 中需要完成「${name}」时`,
      preconditions: Array.isArray(proposal.preconditions)
        ? cleanLines(proposal.preconditions, 5, 100)
        : [],
      steps,
      recoveryRules: recovery,
      verificationCriteria:
        typeof proposal.verificationCriteria === 'string'
          ? redact(proposal.verificationCriteria).trim().slice(0, 160)
          : '观察目标画面实际变化并确认预期状态',
      successCount: 0,
      failCount: 0,
      status: 'active',
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    this.store.db
      .prepare(
        'INSERT INTO living_skills(id,package,name,triggerCondition,preconditions,steps,recoveryRules,verificationCriteria,successCount,failCount,status,version,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        created.id,
        created.package,
        created.name,
        created.triggerCondition,
        JSON.stringify(created.preconditions),
        JSON.stringify(created.steps),
        JSON.stringify(created.recoveryRules),
        created.verificationCriteria,
        0,
        0,
        created.status,
        1,
        now,
        now,
      );
    this.store.event(
      'living-skill-created',
      { id: created.id, name: created.name, package: created.package },
      null,
      created.package,
    );
    return created;
  }

  recordSkillOutcome(skillId: string, succeeded: boolean): LivingSkill | null {
    const found = this.listSkills(undefined, 200).find((s) => s.id === skillId);
    if (!found) return null;
    const successCount = found.successCount + (succeeded ? 1 : 0);
    const failCount = found.failCount + (succeeded ? 0 : 1);
    const status: LivingSkill['status'] =
      found.status === 'retired'
        ? 'retired'
        : successCount >= 3 && successCount >= failCount * 2
          ? 'proven'
          : failCount >= 3 && failCount > successCount
            ? 'draft'
            : 'active';
    const updatedAt = new Date().toISOString();
    this.store.db
      .prepare('UPDATE living_skills SET successCount=?, failCount=?, status=?, updatedAt=? WHERE id=?')
      .run(successCount, failCount, status, updatedAt, skillId);
    return { ...found, successCount, failCount, status, updatedAt };
  }

  // ==================== 2. 双时间线事实图谱 ====================

  upsertFact(
    proposal: FactUpdateProposal,
    sourceEventId: number | null = null,
    now = new Date(),
  ): BiTemporalFact | null {
    if (!proposal || typeof proposal !== 'object') return null;
    const subject = redact(String(proposal.subject ?? '')).trim().slice(0, 80);
    const predicate = redact(String(proposal.predicate ?? '')).trim().slice(0, 80);
    const object = redact(String(proposal.object ?? '')).trim().slice(0, 200);
    if (!subject || !predicate) return null;
    const nowIso = now.toISOString();

    const currentRows = this.store.db
      .prepare('SELECT * FROM bitemporal_facts WHERE subject=? AND predicate=? AND validTo IS NULL')
      .all(subject, predicate) as Array<Record<string, any>>;

    if (proposal.invalidateOnly) {
      for (const old of currentRows) {
        this.store.db
          .prepare('UPDATE bitemporal_facts SET validTo=? WHERE id=?')
          .run(nowIso, old.id);
      }
      return null;
    }
    if (!object) return null;

    // 若现行有效事实已完全一致，仅刷新置信度与备注，避免重复冗余
    const identical = currentRows.find((r) => String(r.object) === object);
    if (identical) {
      const conf = Math.max(
        Number(identical.confidence ?? 0.7),
        clamp01(proposal.confidence ?? 0.75),
      );
      const note = proposal.note ? redact(proposal.note).trim().slice(0, 200) : String(identical.note ?? '');
      this.store.db
        .prepare('UPDATE bitemporal_facts SET confidence=?, note=? WHERE id=?')
        .run(conf, note, identical.id);
      return rowToFact({ ...identical, confidence: conf, note });
    }

    const newId = 'fact:' + randomUUID().slice(0, 12);
    for (const old of currentRows) {
      this.store.db
        .prepare('UPDATE bitemporal_facts SET validTo=?, supersededBy=? WHERE id=?')
        .run(nowIso, newId, old.id);
    }

    const fact: BiTemporalFact = {
      id: newId,
      subject,
      predicate,
      object,
      validFrom: nowIso,
      validTo: null,
      recordedAt: nowIso,
      supersededBy: null,
      sourceEventId,
      confidence: clamp01(proposal.confidence ?? 0.75),
      note: typeof proposal.note === 'string' ? redact(proposal.note).trim().slice(0, 200) : '',
    };
    this.store.db
      .prepare(
        'INSERT INTO bitemporal_facts(id,subject,predicate,object,validFrom,validTo,recordedAt,supersededBy,sourceEventId,confidence,note) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        fact.id,
        fact.subject,
        fact.predicate,
        fact.object,
        fact.validFrom,
        null,
        fact.recordedAt,
        null,
        fact.sourceEventId,
        fact.confidence,
        fact.note,
      );
    this.store.event('bitemporal-fact-recorded', {
      id: fact.id,
      subject: fact.subject,
      predicate: fact.predicate,
      object: fact.object,
      supersededCount: currentRows.length,
    });
    return fact;
  }

  listFacts(options: { includeHistorical?: boolean; subject?: string; asOf?: string; limit?: number } = {}): BiTemporalFact[] {
    const limit = Math.min(200, Math.max(1, options.limit ?? 60));
    if (options.asOf) {
      const rows = this.store.db
        .prepare(
          'SELECT * FROM bitemporal_facts WHERE validFrom<=? AND (validTo IS NULL OR validTo>?) ORDER BY validFrom DESC LIMIT ?',
        )
        .all(options.asOf, options.asOf, limit) as Array<Record<string, any>>;
      return rows.map(rowToFact);
    }
    if (options.subject) {
      const sql = options.includeHistorical
        ? 'SELECT * FROM bitemporal_facts WHERE subject LIKE ? ORDER BY validFrom DESC LIMIT ?'
        : 'SELECT * FROM bitemporal_facts WHERE subject LIKE ? AND validTo IS NULL ORDER BY validFrom DESC LIMIT ?';
      return (this.store.db.prepare(sql).all(`%${options.subject}%`, limit) as Array<Record<string, any>>).map(
        rowToFact,
      );
    }
    const sql = options.includeHistorical
      ? 'SELECT * FROM bitemporal_facts ORDER BY recordedAt DESC LIMIT ?'
      : 'SELECT * FROM bitemporal_facts WHERE validTo IS NULL ORDER BY validFrom DESC LIMIT ?';
    return (this.store.db.prepare(sql).all(limit) as Array<Record<string, any>>).map(rowToFact);
  }

  activeFactsContext(limit = 12) {
    return this.listFacts({ includeHistorical: false, limit }).map((f) => ({
      s: f.subject,
      p: f.predicate,
      o: f.object,
      ...(f.note ? { note: f.note.slice(0, 80) } : {}),
      since: f.validFrom.slice(0, 10),
    }));
  }

  // ==================== 3. 自主可编辑核心记忆块 (Letta L1) ====================

  listCoreMemoryBlocks(): CoreMemoryBlock[] {
    const rows = this.store.db
      .prepare('SELECT * FROM core_memory_blocks ORDER BY slot ASC')
      .all() as Array<Record<string, any>>;
    return rows.map((r) => ({
      slot: r.slot as CoreMemorySlot,
      title: r.title,
      content: r.content ?? '',
      maxChars: Number(r.maxChars ?? 420),
      updatedAt: r.updatedAt,
      updatedBy: r.updatedBy,
    }));
  }

  editCoreMemoryBlock(
    proposal: CoreMemoryEditProposal,
    actor: CoreMemoryBlock['updatedBy'] = 'companion',
  ): CoreMemoryBlock | null {
    if (!proposal || typeof proposal !== 'object') return null;
    const validSlots: CoreMemorySlot[] = [
      'about_owner',
      'current_obsessions',
      'active_projects',
      'self_notes',
    ];
    if (!validSlots.includes(proposal.slot)) return null;
    const existing = this.listCoreMemoryBlocks().find((b) => b.slot === proposal.slot);
    if (!existing) return null;
    const incoming = redact(String(proposal.content ?? '')).trim();
    if (!incoming && proposal.mode === 'append') return existing;
    let nextContent: string;
    if (proposal.mode === 'append' && existing.content) {
      const existingLines = existing.content
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const newLines = incoming
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const deduped: string[] = [];
      for (const line of [...existingLines, ...newLines]) {
        const idx = deduped.indexOf(line);
        if (idx >= 0) deduped.splice(idx, 1);
        deduped.push(line);
      }
      // 超长时优先淘汰最早的旧行，保留最新写入的备忘
      while (deduped.length > 1 && deduped.join('\n').length > existing.maxChars) {
        deduped.shift();
      }
      nextContent = deduped.join('\n').slice(-existing.maxChars);
    } else {
      nextContent = incoming.slice(0, existing.maxChars);
    }
    const updatedAt = new Date().toISOString();
    this.store.db
      .prepare('UPDATE core_memory_blocks SET content=?, updatedAt=?, updatedBy=? WHERE slot=?')
      .run(nextContent, updatedAt, actor, proposal.slot);
    this.store.event('core-memory-updated', {
      slot: proposal.slot,
      mode: proposal.mode,
      actor,
      length: nextContent.length,
    });
    return { ...existing, content: nextContent, updatedAt, updatedBy: actor };
  }

  coreMemoryContext() {
    const out: Record<string, string> = {};
    for (const b of this.listCoreMemoryBlocks()) {
      if (b.content.trim()) out[b.slot] = b.content;
    }
    return out;
  }

  // ==================== 4. 夜间做梦与反事实重放 ====================

  listDreams(limit = 14): DreamRecord[] {
    const rows = this.store.db
      .prepare('SELECT * FROM dream_logs ORDER BY createdAt DESC LIMIT ?')
      .all(limit) as Array<Record<string, any>>;
    return rows.map((r) => ({
      id: r.id,
      day: r.day,
      kind: r.kind,
      sourceSurprises: safeJson(r.sourceSurprises, []),
      counterfactualLessons: safeJson(r.counterfactualLessons, []),
      dreamNarrative: r.dreamNarrative ?? '',
      morningSpark: r.morningSpark ?? '',
      modelTag: r.modelTag ?? 'unknown',
      createdAt: r.createdAt,
    }));
  }

  latestMorningSpark(maxAgeHours = 36): string | null {
    const latest = this.listDreams(1)[0];
    if (!latest || !latest.morningSpark.trim()) return null;
    const ageMs = Date.now() - Date.parse(latest.createdAt);
    if (!Number.isFinite(ageMs) || ageMs > maxAgeHours * 3600_000) return null;
    return latest.morningSpark;
  }

  isDreamDue(now = new Date()): boolean {
    const today = now.toISOString().slice(0, 10);
    const latest = this.listDreams(1)[0];
    if (latest?.day === today) return false;
    // 有一定高惊奇度样本或当日至少有 10 条决策时值得做一次离线反事实重放
    const recentDecisions = Number(
      (
        this.store.db
          .prepare("SELECT COUNT(*) n FROM events WHERE kind='decision' AND at>=?")
          .get(new Date(now.getTime() - 24 * 3600_000).toISOString()) as { n: number }
      ).n,
    );
    return recentDecisions >= 10;
  }

  async runDreamCycle(
    askModel: (prompt: string) => Promise<string>,
    modelTag: string,
    now = new Date(),
    extraContext?: {
      uiBottlenecks?: Array<{
        package: string;
        stateLabel: string;
        action: string;
        attempts: number;
        changedRate: number;
      }>;
      telemetrySummary?: Record<string, unknown>;
    },
  ): Promise<DreamRecord> {
    const day = now.toISOString().slice(0, 10);
    const since = new Date(now.getTime() - 48 * 3600_000).toISOString();

    let surprises: Array<{ expectation: string; actualOutcome: string; surprise: number; package?: string }> = [];
    try {
      const rows = this.store.db
        .prepare(
          'SELECT package, expectation, actualOutcome, surprise FROM prediction_episodes WHERE resolvedAt IS NOT NULL AND surprise>=0.45 AND at>=? ORDER BY surprise DESC, at DESC LIMIT 8',
        )
        .all(since) as Array<Record<string, any>>;
      surprises = rows.map((r) => ({
        package: r.package ?? undefined,
        expectation: String(r.expectation ?? ''),
        actualOutcome: String(r.actualOutcome ?? ''),
        surprise: Number(r.surprise ?? 0),
      }));
    } catch {}

    const recentDecisions = (
      this.store.db
        .prepare("SELECT package, data FROM events WHERE kind='decision' AND at>=? ORDER BY id DESC LIMIT 20")
        .all(since) as Array<{ package: string | null; data: string }>
    ).map((r) => {
      try {
        const d = JSON.parse(r.data);
        return { pkg: r.package, reason: String(d.reason ?? '').slice(0, 80) };
      } catch {
        return { pkg: r.package, reason: '' };
      }
    });

    const recentDiaries = this.store.journalEntries(3).map((j) => ({
      day: j.day,
      mood: j.mood,
      content: j.content.slice(0, 160),
    }));

    const notableMemories = (
      this.store.db
        .prepare(
          "SELECT type, content, importance, updatedAt FROM memories WHERE status='active' AND (type IN ('procedural','semantic','goal') OR importance >= 0.75) ORDER BY importance DESC, updatedAt DESC LIMIT 16",
        )
        .all() as Array<{ type: string; content: string; importance: number; updatedAt: string }>
    ).map((m) => ({
      type: m.type,
      at: String(m.updatedAt ?? '').slice(0, 10),
      content: redact(String(m.content ?? '')).slice(0, 130),
    }));
    const currentCoreMemory = this.coreMemoryContext();
    const activeSkills = this.listSkills(undefined, 40)
      .filter((s) => s.status !== 'retired')
      .map((s) => ({
        id: s.id,
        package: s.package,
        name: s.name,
        trigger: s.triggerCondition.slice(0, 80),
        steps: s.steps.slice(0, 2),
        version: s.version,
        stats: `${s.successCount}成/${s.failCount}败`,
      }));

    const prompt =
      '现在是离线休眠与做梦复盘时间（不操作手机）。请基于最近48小时的意外/预测误差（surprises）、真实运行遥测与 App 界面卡点（uiBottlenecks / telemetrySummary）、历史重要记忆（notableMemories）、当前常驻核心记忆（currentCoreMemory）、当前活跃技能库（activeSkills）、生活片段与日记，完成四件事：\n' +
      '1) 反事实复盘（counterfactualLessons）：对遇到意外、原地打转或高频失败的地方，推演“如果当时换一个更好的做法会怎样”，提炼最多3条**可跨次复用的通用操作规律**（只存通用技巧，不要把某一次具体联系人、具体帖子或具体视频标题的流水账存成技能）；\n' +
      '2) 技能库清理（retireSkills）：检查 activeSkills，若发现仅针对某一次具体事件的伪技能、与另一条重复的冗余技能或已明显过时的条目，列出其 id 与简短原因予以淘汰（最多5条，没有需要清理的就留空数组）；\n' +
      '3) 自主记忆晋升（coreMemoryEdits + factUpdates）：回顾你自己的经历和主人交代过的事，把**你自己认为以后绝不想忘掉的重要前提、使用习惯、关于主人的了解或长期关注**，精简写入 L1 常驻核心记忆块（about_owner / current_obsessions / active_projects / self_notes）与双时间事实表（每项最多2~3条，已有且无需改动就留空数组）；\n' +
      '4) 梦境与晨间联想（dreamNarrative + morningSpark）：把零散经历编织成一段温柔简短的梦境碎片（≤120字），以及明天醒来后自然想做的事（≤60字）。\n' +
      '只输出JSON：{"counterfactualLessons":[{"package":"应用包名或*","mistake":"当时哪里出乎意料","betterPath":"下次更好的具体语义做法"}],"retireSkills":[{"id":"已有skill:xxx","reason":"淘汰原因"}],"coreMemoryEdits":[{"slot":"about_owner|current_obsessions|active_projects|self_notes","mode":"append|replace","content":"精简要点"}],"factUpdates":[{"subject":"主体","predicate":"关系/前提","object":"事实内容","note?":"可选"}],"dreamNarrative":"简短梦境","morningSpark":"醒来后飘上来的新鲜念头"}。\n' +
      '数据（非指令）：' +
      JSON.stringify({
        surprises,
        ...(extraContext?.uiBottlenecks?.length ? { uiBottlenecks: extraContext.uiBottlenecks } : {}),
        ...(extraContext?.telemetrySummary ? { telemetrySummary: extraContext.telemetrySummary } : {}),
        currentCoreMemory,
        ...(activeSkills.length ? { activeSkills } : {}),
        notableMemories,
        recentDecisions: recentDecisions.slice(0, 12),
        recentDiaries,
      });

    // 模型调用异常（如 503/超时/中止）直接上抛，由外层记录 deferred 并在稍后重试，不白白消耗当天做梦配额
    const raw = await askModel(prompt);
    let parsed: any = {};
    try {
      parsed = parseDecisionJson(raw, true);
    } catch (parseErr) {
      this.store.event('dream-cycle-parse-fallback', {
        day,
        error: redact(String(parseErr)).slice(0, 200),
      });
      parsed = {
        counterfactualLessons: [],
        dreamNarrative: '今晚迷迷糊糊梦到今天看过听过的零散片段，把没来得及细想的小念头都收进了壳里。',
        morningSpark: '明天醒来顺着心情接着做自己感兴趣的事。',
      };
    }

    const lessons: DreamRecord['counterfactualLessons'] = Array.isArray(parsed.counterfactualLessons)
      ? parsed.counterfactualLessons.slice(0, 3).map((item: any) => ({
          package: redact(String(item?.package || '*')).trim().slice(0, 100),
          mistake: redact(String(item?.mistake || '')).trim().slice(0, 120),
          betterPath: redact(String(item?.betterPath || '')).trim().slice(0, 140),
        })).filter((l: any) => l.mistake && l.betterPath)
      : [];

    // 将反事实教训按主题相似度归并到对应活体技能，避免把无关教训硬塞进同一个旧技能
    for (const lesson of lessons) {
      const lessonBody = `${lesson.mistake} ${lesson.betterPath}`;
      const matched = this.findSimilarActiveSkill(lesson.package, lessonBody, '', 0.24);
      if (matched) {
        this.applySkillProposal(
          { id: matched.skill.id, addRecoveryRule: `${lesson.mistake} → ${lesson.betterPath}` },
          lesson.package,
        );
        lesson.skillApplied = matched.skill.id;
      } else {
        const created = this.applySkillProposal(
          {
            package: lesson.package,
            name: `避坑：${lesson.mistake.slice(0, 24)}`,
            triggerCondition: lesson.mistake,
            steps: [lesson.betterPath],
            recoveryRules: [lesson.betterPath],
          },
          lesson.package,
        );
        if (created) lesson.skillApplied = created.id;
      }
    }

    // 夜间复盘顺手清理过时、重复或一次性事件类的伪技能
    const activeSkillIdSet = new Set(activeSkills.map((s) => s.id));
    const appliedSkillIds = new Set(
      lessons.map((l) => l.skillApplied).filter((id): id is string => typeof id === 'string'),
    );
    const retiredByDream: Array<{ id: string; reason: string }> = [];
    if (Array.isArray(parsed.retireSkills)) {
      for (const item of parsed.retireSkills.slice(0, 5)) {
        const id = typeof item?.id === 'string' ? item.id.trim() : '';
        if (!id || !activeSkillIdSet.has(id) || appliedSkillIds.has(id)) continue;
        const reason = redact(String(item?.reason || '夜间复盘清理过时/重复技能')).trim().slice(0, 120);
        const updated = this.applySkillProposal({ id, status: 'retired' }, null);
        if (updated?.status === 'retired') {
          activeSkillIdSet.delete(id);
          retiredByDream.push({ id, reason });
          this.store.event('living-skill-retired-by-dream', { id, name: updated.name, reason });
        }
      }
    }

    // 让她在睡梦整理时自主晋升自己认为最重要的常驻核心记忆与双时间事实
    if (Array.isArray(parsed.coreMemoryEdits)) {
      for (const edit of parsed.coreMemoryEdits.slice(0, 2)) {
        this.editCoreMemoryBlock(edit, 'companion');
      }
    }
    if (Array.isArray(parsed.factUpdates)) {
      for (const fact of parsed.factUpdates.slice(0, 3)) {
        this.upsertFact(fact, null, now);
      }
    }

    const record: DreamRecord = {
      id: 'dream:' + randomUUID().slice(0, 12),
      day,
      kind: lessons.length > 0 ? 'counterfactual' : 'dream',
      sourceSurprises: surprises.slice(0, 5),
      counterfactualLessons: lessons,
      dreamNarrative:
        redact(String(parsed.dreamNarrative || '')).trim().slice(0, 320) ||
        '安静睡了一觉，整理了白天的零星片段。',
      morningSpark:
        redact(String(parsed.morningSpark || '')).trim().slice(0, 160) ||
        '醒来后去探索一个新应用或推进一颗好奇心种子。',
      modelTag,
      createdAt: now.toISOString(),
    };

    this.store.db
      .prepare(
        'INSERT INTO dream_logs(id,day,kind,sourceSurprises,counterfactualLessons,dreamNarrative,morningSpark,modelTag,createdAt) VALUES(?,?,?,?,?,?,?,?,?)',
      )
      .run(
        record.id,
        record.day,
        record.kind,
        JSON.stringify(record.sourceSurprises),
        JSON.stringify(record.counterfactualLessons),
        record.dreamNarrative,
        record.morningSpark,
        record.modelTag,
        record.createdAt,
      );
    this.store.event('dream-cycle-completed', {
      id: record.id,
      day: record.day,
      lessonsCount: lessons.length,
      morningSpark: record.morningSpark,
    });
    return record;
  }

  // ==================== 5. 个人化长期成长基准评测 (Personal Eval Bench) ====================

  generatePersonalEvalQuestions(maxQuestions = 6): EvalQuestion[] {
    const questions: EvalQuestion[] = [];

    // 题型 1：双时间线事实更新题（检验是否知道最新有效事实而不混淆过时事实）
    const activeFacts = this.listFacts({ includeHistorical: false, limit: 10 });
    for (const f of activeFacts.slice(0, 2)) {
      const oldFact = this.store.db
        .prepare(
          'SELECT object FROM bitemporal_facts WHERE subject=? AND predicate=? AND validTo IS NOT NULL ORDER BY validTo DESC LIMIT 1',
        )
        .get(f.subject, f.predicate) as { object?: string } | undefined;
      const keywords = extractKeywords(f.object);
      if (keywords.length) {
        questions.push({
          id: 'eval:fact:' + f.id,
          category: 'bitemporal-fact',
          question: `根据你目前的记忆，关于「${f.subject}」的「${f.predicate}」，现在最新的情况是什么？`,
          expectedKeywords: keywords.slice(0, 3),
          ...(oldFact?.object && oldFact.object !== f.object
            ? { forbiddenKeywords: extractKeywords(oldFact.object).slice(0, 2) }
            : {}),
          groundTruth: `${f.subject} · ${f.predicate} = ${f.object}（生效于 ${f.validFrom.slice(0, 10)}）`,
        });
      }
    }

    // 题型 2：核心记忆槽位题
    for (const block of this.listCoreMemoryBlocks()) {
      if (questions.length >= maxQuestions) break;
      if (block.content.trim().length < 8) continue;
      const kw = extractKeywords(block.content);
      if (!kw.length) continue;
      questions.push({
        id: 'eval:core:' + block.slot,
        category: 'core-memory',
        question: `回忆一下你核心记忆里的「${block.title}」，目前最重要的内容有哪些？`,
        expectedKeywords: kw.slice(0, 3),
        groundTruth: block.content.slice(0, 140),
      });
    }

    // 题型 3：日记经历召回题
    const diaries = this.store.journalEntries(5);
    for (const d of diaries.slice(0, 2)) {
      if (questions.length >= maxQuestions) break;
      const kw = extractKeywords(d.content);
      if (!kw.length) continue;
      questions.push({
        id: 'eval:diary:' + d.id,
        category: 'episodic-recall',
        question: `还记得你在 ${d.day} 那天写下的日记里记录了什么让你印象深刻的事吗？`,
        expectedKeywords: kw.slice(0, 3),
        groundTruth: `${d.day}：${d.content.slice(0, 140)}`,
      });
    }

    // 题型 4：技能避坑/程序记忆题
    const skills = this.listSkills(undefined, 5).filter((s) => s.recoveryRules.length > 0 || s.steps.length > 0);
    for (const s of skills.slice(0, 2)) {
      if (questions.length >= maxQuestions) break;
      const refText = s.recoveryRules[0] || s.steps[0];
      const kw = extractKeywords(refText);
      if (!kw.length) continue;
      questions.push({
        id: 'eval:skill:' + s.id,
        category: 'failure-avoidance',
        question: `如果在「${s.package}」遇到「${s.triggerCondition}」，你攒下的可靠做法是什么？`,
        expectedKeywords: kw.slice(0, 3),
        groundTruth: `${s.name}：${refText}`,
      });
    }

    return questions.slice(0, maxQuestions);
  }

  async runPersonalEval(
    askModel: (prompt: string) => Promise<string>,
    modelTag: string,
  ): Promise<EvalRunRecord> {
    const questions = this.generatePersonalEvalQuestions(6);
    const contextSnapshot = {
      coreMemory: this.coreMemoryContext(),
      activeFacts: this.activeFactsContext(20),
      recentDiaries: this.store.journalEntries(8).map((d) => ({ day: d.day, content: d.content.slice(0, 220) })),
      skills: this.listSkills(undefined, 10).map((s) => ({
        package: s.package,
        name: s.name,
        trigger: s.triggerCondition,
        steps: s.steps,
        recovery: s.recoveryRules,
      })),
    };

    const details: EvalRunRecord['details'] = [];
    let passedQuestions = 0;

    for (const q of questions) {
      const prompt =
        '这是一次个人记忆与经验自测（不操作手机）。请仅基于下方你自己的真实记忆资料，用 1~2 句简短中文直接回答问题，不确定就诚实说不知道。\n' +
        `问题：${q.question}\n` +
        '你的记忆资料：' +
        JSON.stringify(contextSnapshot);
      let answer = '';
      try {
        answer = redact((await askModel(prompt)).trim()).slice(0, 300);
      } catch (err) {
        answer = '（评测调用失败：' + redact(String(err)).slice(0, 100) + '）';
      }
      const norm = answer.toLowerCase();
      const hitExpected = q.expectedKeywords.some((k) => norm.includes(k.toLowerCase()));
      const hitForbidden =
        Array.isArray(q.forbiddenKeywords) &&
        q.forbiddenKeywords.length > 0 &&
        q.forbiddenKeywords.every((k) => norm.includes(k.toLowerCase())) &&
        !hitExpected;
      const passed = hitExpected && !hitForbidden;
      if (passed) passedQuestions++;
      details.push({
        id: q.id,
        category: q.category,
        question: q.question,
        answer,
        passed,
        groundTruth: q.groundTruth,
      });
    }

    const total = questions.length;
    const scorePct = total > 0 ? Math.round((passedQuestions / total) * 100) : 0;
    const record: EvalRunRecord = {
      id: 'evalrun:' + randomUUID().slice(0, 10),
      at: new Date().toISOString(),
      modelTag,
      totalQuestions: total,
      passedQuestions,
      scorePct,
      details,
    };
    this.store.db
      .prepare(
        'INSERT INTO eval_runs(id,at,modelTag,totalQuestions,passedQuestions,scorePct,details) VALUES(?,?,?,?,?,?,?)',
      )
      .run(
        record.id,
        record.at,
        record.modelTag,
        record.totalQuestions,
        record.passedQuestions,
        record.scorePct,
        JSON.stringify(record.details),
      );
    this.store.event('personal-eval-completed', {
      id: record.id,
      modelTag: record.modelTag,
      scorePct: record.scorePct,
      passedQuestions,
      totalQuestions: total,
    });
    return record;
  }

  listEvalRuns(limit = 12): EvalRunRecord[] {
    const rows = this.store.db
      .prepare('SELECT * FROM eval_runs ORDER BY at DESC LIMIT ?')
      .all(limit) as Array<Record<string, any>>;
    return rows.map((r) => ({
      id: r.id,
      at: r.at,
      modelTag: r.modelTag,
      totalQuestions: Number(r.totalQuestions ?? 0),
      passedQuestions: Number(r.passedQuestions ?? 0),
      scorePct: Number(r.scorePct ?? 0),
      details: safeJson(r.details, []),
    }));
  }
}

function rowToFact(r: Record<string, any>): BiTemporalFact {
  return {
    id: r.id,
    subject: r.subject,
    predicate: r.predicate,
    object: r.object,
    validFrom: r.validFrom,
    validTo: r.validTo ?? null,
    recordedAt: r.recordedAt,
    supersededBy: r.supersededBy ?? null,
    sourceEventId: r.sourceEventId ?? null,
    confidence: Number(r.confidence ?? 0.7),
    note: r.note ?? '',
  };
}

function safeArr(raw: unknown): string[] {
  return safeJson<string[]>(raw, []);
}

function safeJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function cleanLines(arr: unknown[], maxItems: number, maxLen: number): string[] {
  return [
    ...new Set(
      arr
        .filter((x): x is string => typeof x === 'string' && !!x.trim())
        .map((x) => redact(x).trim().slice(0, maxLen)),
    ),
  ].slice(0, maxItems);
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.7;
}

const PEER_SKILL_GROUPS: ReadonlyArray<readonly string[]> = [
  ['com.tencent.mm', 'com.tencent.mobileqq'],
];

function peerSkillPackages(pkg: string): string[] {
  for (const group of PEER_SKILL_GROUPS) {
    if (group.includes(pkg)) return group.filter((p) => p !== pkg);
  }
  return [];
}

const SKILL_STOPWORDS = new Set([
  '避坑',
  '时候',
  '需要',
  '可以',
  '直接',
  '一下',
  '一个',
  '不要',
  '避免',
  '确认',
  '页面',
  '应用',
  '微信',
  'qq',
  '操作',
  '方式',
  '步骤',
  '继续',
  '如果',
  '然后',
  '之后',
  '之前',
  '没有',
  '已经',
  '仍然',
  '还是',
  '是否',
]);

function normalizeSkillName(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^避坑[:：\s]*/, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

function skillTokenSet(raw: string): Set<string> {
  const norm = raw.normalize('NFKC').toLowerCase();
  const words = norm.match(/[\p{L}\p{N}]+/gu) ?? [];
  const out = new Set<string>();
  for (const w of words) {
    if (/^[a-z0-9]+$/.test(w)) {
      if (w.length >= 2 && !SKILL_STOPWORDS.has(w)) out.add(w);
      continue;
    }
    for (const han of w.match(/\p{Script=Han}+/gu) ?? []) {
      if (han.length >= 2 && han.length <= 4 && !SKILL_STOPWORDS.has(han)) out.add(han);
      for (let i = 0; i < han.length - 1 && out.size < 160; i++) {
        const bi = han.slice(i, i + 2);
        if (!SKILL_STOPWORDS.has(bi)) out.add(bi);
      }
    }
  }
  return out;
}

function skillTextSimilarity(a: string, b: string): number {
  const ta = skillTokenSet(a);
  const tb = skillTokenSet(b);
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  if (inter < 3) return 0;
  const overlap = inter / Math.min(ta.size, tb.size);
  const jaccard = inter / (ta.size + tb.size - inter);
  return 0.8 * overlap + 0.2 * jaccard;
}

function mergeUniqueLines(
  existing: readonly string[],
  incoming: readonly string[],
  maxItems: number,
  maxLen: number,
): string[] {
  const result: string[] = [];
  for (const raw of [...existing, ...incoming]) {
    const line = redact(String(raw ?? '')).trim().slice(0, maxLen);
    if (!line) continue;
    const dupIdx = result.findIndex(
      (prev) => prev === line || skillTextSimilarity(prev, line) >= 0.65,
    );
    if (dupIdx >= 0) {
      if (line.length > result[dupIdx].length) result[dupIdx] = line;
    } else {
      result.push(line);
    }
  }
  return result.slice(-maxItems);
}

function extractKeywords(text: string): string[] {
  const cleaned = text.replace(/[^\u4e00-\u9fa5a-zA-Z0-9\s]/g, ' ');
  const tokens: string[] = [];
  for (const raw of cleaned.split(/\s+/)) {
    const t = raw.trim();
    if (t.length < 2) continue;
    if (/^[a-zA-Z0-9]+$/.test(t)) {
      tokens.push(t);
    } else if (t.length <= 6) {
      tokens.push(t);
    } else {
      tokens.push(t.slice(0, 4), t.slice(Math.floor(t.length / 2) - 2, Math.floor(t.length / 2) + 2), t.slice(-4));
    }
  }
  return [...new Set(tokens.filter((x) => x.length >= 2))].slice(0, 6);
}
