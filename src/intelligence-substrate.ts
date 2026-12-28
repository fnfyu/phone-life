import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { redact, type Store } from './store.js';

const SYSTEM_SKIP_RE =
  /^(android|com\.android\.|com\.bbk\.|com\.vivo\.|com\.miui\.|com\.oppo\.|com\.dsh\.phonelife|com\.mobilerun|com\.unionpay|com\.cjtec|bin\.mt\.|com\.farplace|com\.github\.metacubex|com\.ss\.android\.ugc\.aweme\.livewallpaper)/i;

export interface PredictionEpisode {
  id: string;
  at: string;
  modelTag: string;
  package: string | null;
  goalId: string | null;
  actionKind: string;
  expectation: string;
  actualOutcome: string;
  uiChanged: boolean | null;
  visualChanged: boolean | null;
  surprise: number;
  resolvedAt: string | null;
}

export interface IntelligenceTelemetry {
  computedAt: string;
  currentModelTag: string;
  diversity: {
    windowDays: number;
    distinctApps: number;
    entropyPct: number;
    dominantApp: string | null;
    dominantSharePct: number;
  };
  memory: {
    totalCognitiveNodes: number;
    pendingQueue: number;
    pendingLivedDays: number;
    recentDecisionCount: number;
    recentMemoryRefCount: number;
    memoryReferenceRatePct: number;
    memoryAgentRuns: number;
  };
  worldModel: {
    totalPredictions: number;
    resolvedPredictions: number;
    highSurpriseCount: number;
    avgSurprise: number;
    recentSurprises: Array<{
      at: string;
      package: string | null;
      actionKind: string;
      expectation: string;
      actualOutcome: string;
      surprise: number;
    }>;
  };
  autonomy: {
    provenStrategies: number;
    hypothesisStrategies: number;
    activeCuriositySeeds: number;
    harvestedCuriositySeeds: number;
    completedGoals: number;
    totalGoals: number;
  };
  dataSubstrate: {
    eventsCount: number;
    livedMomentsCount: number;
    diaryAndScrapbookCount: number;
    distinctModelsRecorded: string[];
    reconsolidationReady: boolean;
  };
}

/**
 * 面向长期数据积累与未来模型代际升级的智能底座：
 * 1) 记录“预期 vs 实际变化”的预测误差（Prediction Error / Surprise），作为世界模型校准信号；
 * 2) 量化真实可观测的泛化、多样性、记忆复用与自治闭环指标；
 * 3) 支持导出脱敏、模型无关的高保真 JSONL 轨迹数据集，便于未来更强模型重整理、评测或蒸馏。
 */
export class IntelligenceSubstrate {
  constructor(private readonly store: Store) {
    this.ensureSchema();
  }

  private ensureSchema() {
    this.store.db.exec(`
      CREATE TABLE IF NOT EXISTS prediction_episodes(
        id TEXT PRIMARY KEY,
        at TEXT NOT NULL,
        modelTag TEXT NOT NULL,
        package TEXT,
        goalId TEXT,
        actionKind TEXT NOT NULL,
        expectation TEXT NOT NULL,
        actualOutcome TEXT NOT NULL,
        uiChanged INTEGER,
        visualChanged INTEGER,
        surprise REAL NOT NULL,
        resolvedAt TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_prediction_episodes_at ON prediction_episodes(at DESC);
    `);
  }

  currentModelTag(): string {
    const planning = this.store.config().models.planning;
    return planning ? `${planning.provider}/${planning.model}` : 'unconfigured';
  }

  recordExpectation(input: {
    expectation: string;
    package: string | null;
    goalId: string | null;
    actionKind: string;
    modelTag?: string;
  }): PredictionEpisode | null {
    const exp = redact(String(input.expectation ?? '')).trim().slice(0, 220);
    if (exp.length < 3) return null;
    const ep: PredictionEpisode = {
      id: 'pred:' + randomUUID().slice(0, 12),
      at: new Date().toISOString(),
      modelTag: input.modelTag || this.currentModelTag(),
      package: input.package,
      goalId: input.goalId,
      actionKind: input.actionKind || 'observe',
      expectation: exp,
      actualOutcome: '',
      uiChanged: null,
      visualChanged: null,
      surprise: 0,
      resolvedAt: null,
    };
    this.store.db
      .prepare(
        'INSERT INTO prediction_episodes(id,at,modelTag,package,goalId,actionKind,expectation,actualOutcome,uiChanged,visualChanged,surprise,resolvedAt) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        ep.id,
        ep.at,
        ep.modelTag,
        ep.package,
        ep.goalId,
        ep.actionKind,
        ep.expectation,
        ep.actualOutcome,
        null,
        null,
        0,
        null,
      );
    return ep;
  }

  resolveLatestExpectation(input: {
    actualOutcome: string;
    uiChanged: boolean | null;
    visualChanged: boolean | null;
    packageAfter?: string | null;
    actionErrored?: boolean;
  }): PredictionEpisode | null {
    const row = this.store.db
      .prepare(
        'SELECT * FROM prediction_episodes WHERE resolvedAt IS NULL ORDER BY at DESC LIMIT 1',
      )
      .get() as Record<string, any> | undefined;
    if (!row) return null;
    const actual = redact(String(input.actualOutcome ?? '')).trim().slice(0, 280);
    const exp = String(row.expectation ?? '');
    const surprise = estimateSurprise({
      expectation: exp,
      actualOutcome: actual,
      actionKind: String(row.actionKind ?? ''),
      uiChanged: input.uiChanged,
      visualChanged: input.visualChanged,
      packageBefore: row.package ?? null,
      packageAfter: input.packageAfter ?? null,
      actionErrored: input.actionErrored === true,
    });
    const resolvedAt = new Date().toISOString();
    this.store.db
      .prepare(
        'UPDATE prediction_episodes SET actualOutcome=?, uiChanged=?, visualChanged=?, surprise=?, resolvedAt=? WHERE id=?',
      )
      .run(
        actual,
        input.uiChanged === null ? null : input.uiChanged ? 1 : 0,
        input.visualChanged === null ? null : input.visualChanged ? 1 : 0,
        surprise,
        resolvedAt,
        row.id,
      );
    if (surprise >= 0.65) {
      this.store.event(
        'prediction-surprise-observed',
        {
          id: row.id,
          actionKind: row.actionKind,
          expectation: exp,
          actualOutcome: actual,
          surprise,
        },
        row.goalId ?? null,
        input.packageAfter ?? row.package ?? null,
      );
    }
    return {
      id: row.id,
      at: row.at,
      modelTag: row.modelTag,
      package: row.package ?? null,
      goalId: row.goalId ?? null,
      actionKind: row.actionKind,
      expectation: exp,
      actualOutcome: actual,
      uiChanged: input.uiChanged,
      visualChanged: input.visualChanged,
      surprise,
      resolvedAt,
    };
  }

  recentHighSurprises(limit = 4): Array<{
    at: string;
    package: string | null;
    actionKind: string;
    expectation: string;
    actualOutcome: string;
    surprise: number;
  }> {
    const rows = this.store.db
      .prepare(
        'SELECT at,package,actionKind,expectation,actualOutcome,surprise FROM prediction_episodes WHERE resolvedAt IS NOT NULL AND surprise>=0.55 ORDER BY at DESC LIMIT ?',
      )
      .all(limit) as Array<Record<string, any>>;
    return rows.map((r) => ({
      at: r.at,
      package: r.package ?? null,
      actionKind: r.actionKind,
      expectation: r.expectation,
      actualOutcome: r.actualOutcome,
      surprise: Number(r.surprise ?? 0),
    }));
  }

  telemetry(now = new Date()): IntelligenceTelemetry {
    const since7d = new Date(now.getTime() - 7 * 86400_000).toISOString();
    const decRows = this.store.db
      .prepare("SELECT package FROM events WHERE kind='decision' AND at>=?")
      .all(since7d) as Array<{ package: string | null }>;
    const appCounts = new Map<string, number>();
    for (const r of decRows) {
      if (!r.package || SYSTEM_SKIP_RE.test(r.package)) continue;
      appCounts.set(r.package, (appCounts.get(r.package) ?? 0) + 1);
    }
    const totalAppDec = [...appCounts.values()].reduce((a, b) => a + b, 0);
    const sorted = [...appCounts.entries()].sort((a, b) => b[1] - a[1]);
    let entropyPct = 0;
    if (appCounts.size > 1 && totalAppDec > 0) {
      let h = 0;
      for (const c of appCounts.values()) {
        const p = c / totalAppDec;
        if (p > 0) h -= p * Math.log2(p);
      }
      entropyPct = Math.round((h / Math.log2(appCounts.size)) * 100);
    }

    const safeCount = (sql: string, ...args: any[]): number => {
      try {
        const r = this.store.db.prepare(sql).get(...args) as { n?: number } | undefined;
        return Number(r?.n ?? 0);
      } catch {
        return 0;
      }
    };

    const totalCognitiveNodes = safeCount("SELECT COUNT(*) n FROM cognitive_nodes WHERE status='active'");
    const pendingQueue = safeCount('SELECT COUNT(*) n FROM cognitive_queue');
    const today = now.toISOString().slice(0, 10);
    const pendingLivedDays = safeCount(
      "SELECT COUNT(DISTINCT m.day) n FROM lived_moments m LEFT JOIN lived_days d ON m.day=d.day WHERE m.day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND m.day<? AND (d.complete IS NULL OR d.complete=0)",
      today,
    );
    const recentMemoryRefCount = safeCount(
      "SELECT COUNT(*) n FROM events WHERE kind='decision-memory-reference' AND at>=?",
      since7d,
    );
    const memoryAgentRuns = safeCount('SELECT COUNT(*) n FROM memory_agent_runs');

    const totalPredictions = safeCount('SELECT COUNT(*) n FROM prediction_episodes');
    const resolvedPredictions = safeCount(
      'SELECT COUNT(*) n FROM prediction_episodes WHERE resolvedAt IS NOT NULL',
    );
    const highSurpriseCount = safeCount(
      'SELECT COUNT(*) n FROM prediction_episodes WHERE resolvedAt IS NOT NULL AND surprise>=0.55',
    );
    const avgSurpriseRow = this.store.db
      .prepare('SELECT AVG(surprise) a FROM prediction_episodes WHERE resolvedAt IS NOT NULL')
      .get() as { a?: number | null } | undefined;

    const emergent = this.store.get<{ strategies?: Array<{ status?: string }> }>('emergentSelf');
    const strategies = Array.isArray(emergent?.strategies) ? emergent.strategies : [];
    const provenStrategies = strategies.filter((s) => s.status === 'proven').length;
    const hypothesisStrategies = strategies.filter((s) => s.status === 'hypothesis').length;

    const activeCuriositySeeds = safeCount(
      "SELECT COUNT(*) n FROM curiosity_seeds WHERE status IN ('sprouting','exploring')",
    );
    const harvestedCuriositySeeds = safeCount(
      "SELECT COUNT(*) n FROM curiosity_seeds WHERE status='harvested'",
    );
    const goals = this.store.goals();
    const completedGoals = goals.filter((g) => g.status === 'completed').length;

    const eventsCount = safeCount('SELECT COUNT(*) n FROM events');
    const livedMomentsCount = safeCount('SELECT COUNT(*) n FROM lived_moments');
    const diaryAndScrapbookCount =
      safeCount('SELECT COUNT(*) n FROM journal') +
      safeCount('SELECT COUNT(*) n FROM scrapbook_entries');

    const modelRows = this.store.db
      .prepare('SELECT DISTINCT modelTag FROM prediction_episodes ORDER BY modelTag')
      .all() as Array<{ modelTag: string }>;
    const distinctModelsRecorded = [
      ...new Set([this.currentModelTag(), ...modelRows.map((r) => r.modelTag)]),
    ].filter(Boolean);

    return {
      computedAt: now.toISOString(),
      currentModelTag: this.currentModelTag(),
      diversity: {
        windowDays: 7,
        distinctApps: appCounts.size,
        entropyPct,
        dominantApp: sorted[0]?.[0] ?? null,
        dominantSharePct:
          sorted[0] && totalAppDec > 0 ? Math.round((sorted[0][1] / totalAppDec) * 100) : 0,
      },
      memory: {
        totalCognitiveNodes,
        pendingQueue,
        pendingLivedDays,
        recentDecisionCount: decRows.length,
        recentMemoryRefCount,
        memoryReferenceRatePct:
          decRows.length > 0 ? Math.round((recentMemoryRefCount / decRows.length) * 1000) / 10 : 0,
        memoryAgentRuns,
      },
      worldModel: {
        totalPredictions,
        resolvedPredictions,
        highSurpriseCount,
        avgSurprise: Math.round(Number(avgSurpriseRow?.a ?? 0) * 100) / 100,
        recentSurprises: this.recentHighSurprises(5),
      },
      autonomy: {
        provenStrategies,
        hypothesisStrategies,
        activeCuriositySeeds,
        harvestedCuriositySeeds,
        completedGoals,
        totalGoals: goals.length,
      },
      dataSubstrate: {
        eventsCount,
        livedMomentsCount,
        diaryAndScrapbookCount,
        distinctModelsRecorded,
        reconsolidationReady: livedMomentsCount > 0 || eventsCount > 0,
      },
    };
  }

  /**
   * 导出脱敏、模型无关的高保真轨迹 JSONL（用于未来更强模型的跨代重整理、评测或个人化蒸馏）。
   */
  exportTrajectoryDataset(limit = 500): { path: string; records: number; modelTag: string } {
    const safeLimit = Math.max(10, Math.min(5000, Math.floor(limit)));
    const decisions = this.store.db
      .prepare("SELECT id, at, goalId, package, data FROM events WHERE kind='decision' ORDER BY id DESC LIMIT ?")
      .all(safeLimit) as Array<{ id: number; at: string; goalId: string | null; package: string | null; data: string }>;

    const predictions = this.store.db
      .prepare('SELECT * FROM prediction_episodes ORDER BY at DESC LIMIT ?')
      .all(safeLimit) as Array<Record<string, any>>;
    const predByMinutePkg = new Map<string, Record<string, any>>();
    for (const p of predictions) {
      predByMinutePkg.set(`${String(p.at).slice(0, 16)}|${p.package ?? ''}`, p);
    }

    const lines: string[] = [];
    const modelTag = this.currentModelTag();
    for (const row of decisions.reverse()) {
      let d: Record<string, any> = {};
      try {
        d = JSON.parse(row.data);
      } catch {}
      const pred = predByMinutePkg.get(`${row.at.slice(0, 16)}|${row.package ?? ''}`);
      const record = {
        schema: 'phone-life.trajectory.v1',
        eventId: row.id,
        at: row.at,
        modelTag: pred?.modelTag ?? modelTag,
        package: row.package,
        goalId: row.goalId,
        evaluation: redact(String(d.evaluation ?? '')),
        reason: redact(String(d.reason ?? '')),
        outcome: d.outcome ?? null,
        memoryUsed: Array.isArray(d.memoryUsed) ? d.memoryUsed : [],
        expectation: pred?.expectation ?? null,
        actualOutcome: pred?.actualOutcome ?? null,
        surprise: pred ? Number(pred.surprise ?? 0) : null,
      };
      lines.push(JSON.stringify(record));
    }

    const dir = join(this.store.directory, 'exports');
    mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filePath = join(dir, `trajectory-${stamp}.jsonl`);
    writeFileSync(filePath, lines.join('\n') + (lines.length ? '\n' : ''), 'utf8');
    this.store.event('trajectory-dataset-exported', {
      path: filePath,
      records: lines.length,
      modelTag,
    });
    return { path: filePath, records: lines.length, modelTag };
  }
}

export function estimateSurprise(input: {
  expectation: string;
  actualOutcome: string;
  actionKind: string;
  uiChanged: boolean | null;
  visualChanged: boolean | null;
  packageBefore: string | null;
  packageAfter: string | null;
  actionErrored: boolean;
}): number {
  let score = 0.15;
  if (input.actionErrored) score += 0.55;
  const expectChange =
    /打开|切换|进入|跳转|弹出|出现|发送|写入|展开|评论|搜索|播放|成功|加载/i.test(input.expectation);
  const unchanged = input.uiChanged === false && input.visualChanged === false;
  if (expectChange && unchanged) score += 0.55;
  if (
    input.packageBefore &&
    input.packageAfter &&
    input.packageBefore !== input.packageAfter &&
    !/切|打开|回到|离开|启动|launch/i.test(input.expectation)
  ) {
    score += 0.4;
  }
  if (/失败|没反应|没变化|弹窗|验证|登录|异常|卡住|拒绝|未知/i.test(input.actualOutcome)) {
    score += 0.3;
  }
  const positiveDiscovery =
    !input.actionErrored &&
    !unchanged &&
    /意外发现|居然|没想到|新玩法|藏着|有趣|新鲜|彩蛋|原来还能|惊喜/i.test(input.actualOutcome);
  if (positiveDiscovery) {
    score += 0.45;
  }
  if (input.actionKind === 'swipe' && !input.actionErrored && !unchanged && !positiveDiscovery) {
    score = Math.min(score, 0.25);
  }
  return Math.round(Math.max(0, Math.min(1, score)) * 100) / 100;
}
