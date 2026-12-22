import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, normalize, relative, resolve } from 'node:path';
import { parseDecisionJson } from './model-response.js';
import { redact, type Store } from './store.js';

const HOUR = 3_600_000;
const PROTECTED_FILES = new Set([
  'src/safety.ts',
  'src/memory-access.ts',
  'src/store.ts',
  'src/self-iteration.ts',
  'package.json',
]);

const FORBIDDEN_PATCH_RE =
  /\beval\s*\(|\bnew\s+Function\s*\(|child_process|绕过审批|跳过审批|ignoreSafety|bypassApproval/i;

const PAIN_EVENT_KINDS = [
  'target-unresolved',
  'action-error',
  'model-format-failure',
  'memory-maintenance-deferred',
  'experience-tip-stale',
  'cognitive-proposal-rejected',
  'memory-summary-deferred',
  'social-send-blocked',
];

export type IterationCategory =
  | 'memory'
  | 'prompt'
  | 'perception'
  | 'strategy'
  | 'tool'
  | 'config';

export type IterationProposalStatus =
  | 'proposed'
  | 'verified'
  | 'verification-failed'
  | 'applied'
  | 'rolled-back'
  | 'rejected';

export interface PainPointCluster {
  key: string;
  kind: string;
  package: string | null;
  count: number;
  sampleReason: string;
  eventIds: number[];
  lastAt: string;
}

export interface PatchEdit {
  file: string;
  target: string;
  replacement: string;
  rationale: string;
}

export interface ProposalVerificationReport {
  ok: boolean;
  checkedAt: string;
  issues: string[];
  filesChecked: string[];
  compilerChecked: boolean;
  testOutput?: string;
}

export interface SelfIterationRequest {
  id: string;
  at: string;
  title: string;
  motivation: string;
  targetArea?: string;
  status: 'pending' | 'processed';
}

export interface SelfIterationProposal {
  id: string;
  createdAt: string;
  updatedAt: string;
  status: IterationProposalStatus;
  title: string;
  category: IterationCategory;
  problemSummary: string;
  hypothesis: string;
  evidenceEventIds: number[];
  targetFiles: string[];
  edits: PatchEdit[];
  verificationTests: string[];
  unrestricted?: boolean;
  verificationReport?: ProposalVerificationReport;
  rejectionReason?: string;
}

export type ProposalSynthesizerFn = (prompt: string, signal: AbortSignal) => Promise<string>;
export type TestRunnerFn = (
  workspaceRoot: string,
  testFiles: string[],
) => { ok: boolean; output: string };

const VALID_CATEGORIES = new Set<IterationCategory>([
  'memory',
  'prompt',
  'perception',
  'strategy',
  'tool',
  'config',
]);

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function normalizeRelPath(workspaceRoot: string, rawPath: string): string | null {
  if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.length > 260) return null;
  if (/[\u0000-\u001f]/.test(rawPath) || rawPath.includes('\\..') || rawPath.includes('../')) {
    return null;
  }
  const absRoot = resolve(workspaceRoot);
  const absTarget = resolve(absRoot, rawPath.trim());
  const rel = relative(absRoot, absTarget).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..') || rel.startsWith('/')) return null;
  return normalize(rel).replace(/\\/g, '/');
}

function isEditableSourcePath(rel: string, unrestricted = false): boolean {
  if (!unrestricted && PROTECTED_FILES.has(rel)) return false;
  return /^(?:src|tests)\/[a-zA-Z0-9._/-]+\.(?:ts|tsx|mjs|json)$/.test(rel);
}

function isValidTestPath(rel: string): boolean {
  return /^tests\/[a-zA-Z0-9._/-]+\.test\.ts$/.test(rel);
}

function defaultTestRunner(workspaceRoot: string, testFiles: string[]): { ok: boolean; output: string } {
  const tsxCli = join(workspaceRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  if (!existsSync(tsxCli)) {
    return { ok: false, output: '未找到本地 tsx 运行器，跳过自动测试执行' };
  }
  try {
    const out = execFileSync(process.execPath, [tsxCli, '--test', ...testFiles], {
      cwd: workspaceRoot,
      encoding: 'utf8',
      timeout: 60_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, output: out.slice(-2000) };
  } catch (error: any) {
    const combined = [error?.stdout, error?.stderr, String(error?.message ?? error)]
      .filter(Boolean)
      .join('\n');
    return { ok: false, output: combined.slice(-2000) };
  }
}

async function checkTypeScriptSyntax(
  fileName: string,
  content: string,
): Promise<{ checked: boolean; errors: string[] }> {
  if (!/\.(?:ts|tsx)$/.test(fileName)) return { checked: false, errors: [] };
  try {
    const ts = await import('typescript');
    const result = ts.transpileModule(content, {
      fileName,
      reportDiagnostics: true,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.NodeNext,
        jsx: ts.JsxEmit.React,
      },
    });
    const errors = (result.diagnostics ?? [])
      .filter((d) => d.category === ts.DiagnosticCategory.Error)
      .map((d) => {
        const msg = ts.flattenDiagnosticMessageText(d.messageText, '\n');
        return `${fileName}: ${msg}`;
      });
    return { checked: true, errors };
  } catch {
    return { checked: false, errors: [] };
  }
}

/**
 * Controlled system/code self-iteration pipeline:
 * 1) Mines recurring runtime pain points from real SQLite events.
 * 2) Synthesizes structured improvement proposals with optional exact patch edits.
 * 3) Dry-run verifies edits in-memory (path guards, protected core boundaries, exact
 *    unique anchor match, syntax check) without touching production files.
 * 4) Applies only upon explicit confirmation with full SQLite backup, runs targeted
 *    verification tests, and auto-rolls back immediately on any test failure.
 */
export class SelfIterationPipeline {
  private readonly workspaceRoot: string;
  private readonly testRunner: TestRunnerFn;

  constructor(
    private readonly store: Store,
    options: {
      workspaceRoot?: string;
      testRunner?: TestRunnerFn;
      now?: () => number;
    } = {},
  ) {
    this.workspaceRoot = resolve(options.workspaceRoot ?? process.cwd());
    this.testRunner = options.testRunner ?? defaultTestRunner;
    this.now = options.now ?? Date.now;
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS self_iteration_proposals(
        id TEXT PRIMARY KEY,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        status TEXT NOT NULL,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS self_iteration_backups(
        proposalId TEXT NOT NULL,
        file TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        content TEXT NOT NULL,
        backedUpAt TEXT NOT NULL,
        PRIMARY KEY(proposalId, file)
      );
    `);
  }

  private readonly now: () => number;

  /** Mines recurring friction/error clusters from real runtime events. */
  minePainPoints(windowHours = 72, minCount = 2): PainPointCluster[] {
    const since = new Date(this.now() - Math.max(1, windowHours) * HOUR).toISOString();
    const placeholders = PAIN_EVENT_KINDS.map(() => '?').join(',');
    const rows = this.store.db
      .prepare(
        `SELECT id,at,kind,package,data FROM events WHERE at>=? AND kind IN (${placeholders}) ORDER BY id DESC LIMIT 400`,
      )
      .all(since, ...PAIN_EVENT_KINDS) as Array<{
      id: number;
      at: string;
      kind: string;
      package: string | null;
      data: string;
    }>;

    const clusters = new Map<string, PainPointCluster>();
    for (const row of rows) {
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(row.data);
      } catch {
        data = {};
      }
      const rawReason = String(
        data.cause ?? data.reason ?? data.code ?? data.error ?? data.title ?? row.kind,
      );
      const cleanReason = redact(rawReason).replace(/\s+/g, ' ').trim().slice(0, 90);
      const normCause = cleanReason.toLowerCase().replace(/\d+/g, '#').slice(0, 48);
      const key = `${row.kind}|${row.package ?? '*'}|${normCause}`;
      const existing = clusters.get(key);
      if (existing) {
        existing.count += 1;
        if (existing.eventIds.length < 12) existing.eventIds.push(row.id);
        if (row.at > existing.lastAt) existing.lastAt = row.at;
      } else {
        clusters.set(key, {
          key,
          kind: row.kind,
          package: row.package,
          count: 1,
          sampleReason: cleanReason,
          eventIds: [row.id],
          lastAt: row.at,
        });
      }
    }

    return [...clusters.values()]
      .filter((c) => c.count >= minCount)
      .sort((a, b) => b.count - a.count || b.lastAt.localeCompare(a.lastAt))
      .slice(0, 10);
  }

  list(limit = 20): SelfIterationProposal[] {
    const rows = this.store.db
      .prepare('SELECT value FROM self_iteration_proposals ORDER BY createdAt DESC LIMIT ?')
      .all(Math.max(1, Math.min(100, limit))) as Array<{ value: string }>;
    return rows.map((r) => JSON.parse(r.value) as SelfIterationProposal);
  }

  get(id: string): SelfIterationProposal | null {
    const row = this.store.db
      .prepare('SELECT value FROM self_iteration_proposals WHERE id=?')
      .get(id) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as SelfIterationProposal) : null;
  }

  private save(proposal: SelfIterationProposal) {
    this.store.db
      .prepare(
        `INSERT INTO self_iteration_proposals(id,createdAt,updatedAt,status,value)
         VALUES(?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET updatedAt=excluded.updatedAt,status=excluded.status,value=excluded.value`,
      )
      .run(
        proposal.id,
        proposal.createdAt,
        proposal.updatedAt,
        proposal.status,
        JSON.stringify(proposal),
      );
  }

  /** Queues an autonomous self-improvement desire emitted directly by the decision brain. */
  queueRequest(input: {
    title: string;
    motivation: string;
    targetArea?: string;
  }): SelfIterationRequest | null {
    const title = redact(String(input?.title ?? '')).trim().slice(0, 100);
    const motivation = redact(String(input?.motivation ?? '')).trim().slice(0, 300);
    const targetArea =
      typeof input?.targetArea === 'string'
        ? redact(input.targetArea).trim().slice(0, 80)
        : undefined;
    if (!title || !motivation) return null;
    const queue = this.store.get<SelfIterationRequest[]>('selfIterationQueue') ?? [];
    if (queue.some((q) => q.status === 'pending' && q.title === title)) return null;
    const req: SelfIterationRequest = {
      id: 'req:' + randomUUID().slice(0, 10),
      at: new Date(this.now()).toISOString(),
      title,
      motivation,
      ...(targetArea ? { targetArea } : {}),
      status: 'pending',
    };
    this.store.set('selfIterationQueue', [req, ...queue].slice(0, 20));
    this.store.event(
      'self-iteration-requested',
      { id: req.id, title: req.title, targetArea: req.targetArea ?? null },
      null,
      'companion.self-iteration',
    );
    return req;
  }

  pendingRequests(): SelfIterationRequest[] {
    return (this.store.get<SelfIterationRequest[]>('selfIterationQueue') ?? []).filter(
      (q) => q.status === 'pending',
    );
  }

  private markRequestProcessed(id: string) {
    const queue = this.store.get<SelfIterationRequest[]>('selfIterationQueue') ?? [];
    this.store.set(
      'selfIterationQueue',
      queue.map((q) => (q.id === id ? { ...q, status: 'processed' as const } : q)),
    );
  }

  /** Creates a structured proposal directly (used by both LLM synthesizer and explicit/manual creation). */
  createProposal(input: {
    title: string;
    category: IterationCategory;
    problemSummary: string;
    hypothesis: string;
    evidenceEventIds: number[];
    targetFiles?: string[];
    edits?: PatchEdit[];
    verificationTests?: string[];
    unrestricted?: boolean;
  }): SelfIterationProposal {
    const unrestricted = input.unrestricted === true;
    const title = redact(String(input.title ?? '')).trim().slice(0, 120);
    const problemSummary = redact(String(input.problemSummary ?? '')).trim().slice(0, 400);
    const hypothesis = redact(String(input.hypothesis ?? '')).trim().slice(0, 400);
    if (!title || !problemSummary || !hypothesis) {
      throw new Error('自迭代提案缺少标题、问题描述或根因假设');
    }
    const category: IterationCategory = VALID_CATEGORIES.has(input.category)
      ? input.category
      : 'strategy';

    const edits: PatchEdit[] = (input.edits ?? []).slice(0, 6).map((e) => {
      const rel = normalizeRelPath(this.workspaceRoot, e.file);
      if (!rel || !isEditableSourcePath(rel, unrestricted)) {
        throw new Error(`目标文件不在允许的自迭代白名单内：${e.file}`);
      }
      if (typeof e.target !== 'string' || !e.target.trim() || typeof e.replacement !== 'string') {
        throw new Error(`补丁片段格式无效：${rel}`);
      }
      if (!unrestricted && FORBIDDEN_PATCH_RE.test(e.replacement)) {
        throw new Error(`补丁内容触发安全护栏拦截：${rel}`);
      }
      return {
        file: rel,
        target: e.target,
        replacement: e.replacement,
        rationale: redact(String(e.rationale ?? '')).trim().slice(0, 200),
      };
    });

    const targetFiles = [
      ...new Set([
        ...(input.targetFiles ?? [])
          .map((f) => normalizeRelPath(this.workspaceRoot, f))
          .filter((f): f is string => !!f && isEditableSourcePath(f, unrestricted)),
        ...edits.map((e) => e.file),
      ]),
    ].slice(0, 8);

    const verificationTests = [
      ...new Set(
        (input.verificationTests ?? [])
          .map((f) => normalizeRelPath(this.workspaceRoot, f))
          .filter((f): f is string => !!f && isValidTestPath(f)),
      ),
    ].slice(0, 8);

    const evidenceEventIds = [
      ...new Set(
        (input.evidenceEventIds ?? []).filter((id) => Number.isSafeInteger(id) && id > 0),
      ),
    ].slice(0, 20);

    const nowIso = new Date(this.now()).toISOString();
    const proposal: SelfIterationProposal = {
      id: 'iter:' + randomUUID().slice(0, 12),
      createdAt: nowIso,
      updatedAt: nowIso,
      status: 'proposed',
      title,
      category,
      problemSummary,
      hypothesis,
      evidenceEventIds,
      targetFiles,
      edits,
      verificationTests,
      ...(unrestricted ? { unrestricted: true } : {}),
    };
    this.save(proposal);
    this.store.event(
      'self-iteration-proposed',
      {
        id: proposal.id,
        title: proposal.title,
        category: proposal.category,
        editCount: proposal.edits.length,
        evidenceEventIds: proposal.evidenceEventIds,
      },
      null,
      'companion.self-iteration',
    );
    return proposal;
  }

  /** Analyzes mined pain points with a model to synthesize at most one concrete improvement proposal. */
  async analyzeAndPropose(
    synthesizer: ProposalSynthesizerFn,
    signal: AbortSignal,
    options: { windowHours?: number; minCount?: number } = {},
  ): Promise<{ painPoints: PainPointCluster[]; proposal: SelfIterationProposal | null }> {
    const painPoints = this.minePainPoints(options.windowHours ?? 72, options.minCount ?? 2);
    if (!painPoints.length) return { painPoints, proposal: null };

    const allowedEventIds = new Set(painPoints.flatMap((p) => p.eventIds));
    const prompt =
      '你是受控系统自迭代架构师。请基于下方真实高频运行痛点，提出1条最值得改进的具体方案（不要修改安全边界、审批、暂停或 store/safety 核心文件）。' +
      '只返回严格JSON对象：{"skip":false,"title":"简短标题","category":"memory|prompt|perception|strategy|tool|config","problemSummary":"基于真实痛点的总结","hypothesis":"根因与预期改进","evidenceEventIds":[必须来自下方eventIds],"targetFiles":["src/..."],"edits":[{"file":"src/...","target":"精确原文片段","replacement":"替换内容","rationale":"原因"}],"verificationTests":["tests/...test.ts"]}。' +
      '如果没有足够把握给出具体补丁，edits可给空数组[]，仅保留提案说明；若当前痛点都是外部临时网络/额度波动不值得改代码，返回{"skip":true}。数据：' +
      JSON.stringify({ painPoints });

    const raw = await synthesizer(prompt, signal);
    signal.throwIfAborted();
    const parsed = parseDecisionJson(raw, true);
    if (parsed.skip === true) return { painPoints, proposal: null };

    const evidenceEventIds = Array.isArray(parsed.evidenceEventIds)
      ? parsed.evidenceEventIds.filter(
          (id): id is number =>
            typeof id === 'number' && Number.isSafeInteger(id) && allowedEventIds.has(id),
        )
      : [];
    const effectiveEvents = evidenceEventIds.length
      ? evidenceEventIds
      : painPoints[0].eventIds.slice(0, 4);

    const proposal = this.createProposal({
      title: String(parsed.title ?? ''),
      category: String(parsed.category ?? 'strategy') as IterationCategory,
      problemSummary: String(parsed.problemSummary ?? ''),
      hypothesis: String(parsed.hypothesis ?? ''),
      evidenceEventIds: effectiveEvents,
      targetFiles: Array.isArray(parsed.targetFiles)
        ? parsed.targetFiles.filter((x): x is string => typeof x === 'string')
        : [],
      edits: Array.isArray(parsed.edits)
        ? (parsed.edits.filter((x) => x && typeof x === 'object') as PatchEdit[])
        : [],
      verificationTests: Array.isArray(parsed.verificationTests)
        ? parsed.verificationTests.filter((x): x is string => typeof x === 'string')
        : [],
    });
    return { painPoints, proposal };
  }

  /**
   * Zero-mutation dry-run verification:
   * Checks path allowlists, security guards, exact unique anchor matches, and TypeScript
   * syntax compilation in-memory without modifying any file on disk.
   */
  async verifyProposal(id: string): Promise<SelfIterationProposal> {
    const proposal = this.get(id);
    if (!proposal) throw new Error('自迭代提案不存在');
    const issues: string[] = [];
    const filesChecked: string[] = [];
    let compilerChecked = false;

    if (!proposal.edits.length) {
      issues.push('提案未包含具体可执行补丁（仅作架构建议保留）');
    } else {
      // Group edits by file so multiple edits to the same file are verified cumulatively.
      const byFile = new Map<string, PatchEdit[]>();
      for (const edit of proposal.edits) {
        const list = byFile.get(edit.file) ?? [];
        list.push(edit);
        byFile.set(edit.file, list);
      }
      for (const [relFile, fileEdits] of byFile) {
        const unrestricted = proposal.unrestricted === true;
        const norm = normalizeRelPath(this.workspaceRoot, relFile);
        if (!norm || !isEditableSourcePath(norm, unrestricted)) {
          issues.push(`文件不在允许修改的白名单内：${relFile}`);
          continue;
        }
        const absPath = resolve(this.workspaceRoot, norm);
        if (!existsSync(absPath)) {
          issues.push(`目标文件不存在：${norm}`);
          continue;
        }
        let simulated = readFileSync(absPath, 'utf8');
        filesChecked.push(norm);
        for (const edit of fileEdits) {
          if (!unrestricted && FORBIDDEN_PATCH_RE.test(edit.replacement)) {
            issues.push(`补丁触发安全护栏：${norm}`);
            continue;
          }
          const firstIdx = simulated.indexOf(edit.target);
          if (firstIdx < 0) {
            issues.push(`未能在 ${norm} 中精确匹配 target 片段`);
            continue;
          }
          if (simulated.indexOf(edit.target, firstIdx + edit.target.length) >= 0) {
            issues.push(`在 ${norm} 中 target 片段出现多次，存在替换歧义`);
            continue;
          }
          simulated =
            simulated.slice(0, firstIdx) +
            edit.replacement +
            simulated.slice(firstIdx + edit.target.length);
        }
        const syntax = await checkTypeScriptSyntax(norm, simulated);
        if (syntax.checked) compilerChecked = true;
        issues.push(...syntax.errors);
      }
    }

    const report: ProposalVerificationReport = {
      ok: issues.length === 0,
      checkedAt: new Date(this.now()).toISOString(),
      issues,
      filesChecked,
      compilerChecked,
    };
    const updated: SelfIterationProposal = {
      ...proposal,
      status: report.ok ? 'verified' : 'verification-failed',
      verificationReport: report,
      updatedAt: report.checkedAt,
    };
    this.save(updated);
    this.store.event(
      'self-iteration-verified',
      { id: updated.id, ok: report.ok, issues: report.issues.slice(0, 5) },
      null,
      'companion.self-iteration',
    );
    return updated;
  }

  /**
   * Explicitly applies a verified proposal:
   * 1) Persists complete original file backups into SQLite.
   * 2) Writes edits atomically.
   * 3) Runs targeted verification tests; on ANY failure, immediately auto-rolls back all files.
   */
  async applyProposal(
    id: string,
    options: { confirm?: boolean; runTests?: boolean } = {},
  ): Promise<SelfIterationProposal> {
    if (options.confirm !== true) {
      throw new Error('应用系统自迭代补丁需要显式确认（confirm: true）');
    }
    let proposal = this.get(id);
    if (!proposal) throw new Error('自迭代提案不存在');
    if (proposal.status === 'applied') return proposal;
    if (proposal.status !== 'verified') {
      proposal = await this.verifyProposal(id);
    }
    if (proposal.status !== 'verified' || !proposal.verificationReport?.ok) {
      throw new Error(
        `提案未通过预检，拒绝写入：${(proposal.verificationReport?.issues ?? ['未知原因']).join('；')}`,
      );
    }

    const byFile = new Map<string, PatchEdit[]>();
    for (const edit of proposal.edits) {
      const list = byFile.get(edit.file) ?? [];
      list.push(edit);
      byFile.set(edit.file, list);
    }

    const originals = new Map<string, string>();
    const patched = new Map<string, string>();
    const nowIso = new Date(this.now()).toISOString();

    for (const [relFile, fileEdits] of byFile) {
      const absPath = resolve(this.workspaceRoot, relFile);
      const original = readFileSync(absPath, 'utf8');
      originals.set(relFile, original);
      let next = original;
      for (const edit of fileEdits) {
        const idx = next.indexOf(edit.target);
        if (idx < 0 || next.indexOf(edit.target, idx + edit.target.length) >= 0) {
          throw new Error(`应用前复核失败：${relFile} 锚点已变化`);
        }
        next = next.slice(0, idx) + edit.replacement + next.slice(idx + edit.target.length);
      }
      patched.set(relFile, next);
    }

    // Persist backups before touching disk.
    for (const [relFile, original] of originals) {
      this.store.db
        .prepare(
          'INSERT OR REPLACE INTO self_iteration_backups(proposalId,file,sha256,content,backedUpAt) VALUES(?,?,?,?,?)',
        )
        .run(proposal.id, relFile, sha256(original), original, nowIso);
    }

    const restoreAll = () => {
      for (const [relFile, original] of originals) {
        writeFileSync(resolve(this.workspaceRoot, relFile), original, 'utf8');
      }
    };

    try {
      for (const [relFile, content] of patched) {
        writeFileSync(resolve(this.workspaceRoot, relFile), content, 'utf8');
      }

      let testOutput: string | undefined;
      if (options.runTests !== false && proposal.verificationTests.length > 0) {
        const existingTests = proposal.verificationTests.filter((t) =>
          existsSync(resolve(this.workspaceRoot, t)),
        );
        if (existingTests.length > 0) {
          const testRes = this.testRunner(this.workspaceRoot, existingTests);
          testOutput = testRes.output;
          if (!testRes.ok) {
            restoreAll();
            const failed: SelfIterationProposal = {
              ...proposal,
              status: 'verification-failed',
              updatedAt: new Date(this.now()).toISOString(),
              verificationReport: {
                ...(proposal.verificationReport ?? {
                  ok: false,
                  checkedAt: nowIso,
                  issues: [],
                  filesChecked: [...originals.keys()],
                  compilerChecked: true,
                }),
                ok: false,
                issues: ['定向单测失败，已自动回滚全部文件'],
                testOutput,
              },
            };
            this.save(failed);
            this.store.event(
              'self-iteration-auto-rollback',
              { id: proposal.id, files: [...originals.keys()] },
              null,
              'companion.self-iteration',
            );
            return failed;
          }
        }
      }

      const applied: SelfIterationProposal = {
        ...proposal,
        status: 'applied',
        updatedAt: new Date(this.now()).toISOString(),
        verificationReport: {
          ...proposal.verificationReport,
          ok: true,
          ...(testOutput ? { testOutput } : {}),
        },
      };
      this.save(applied);
      this.store.event(
        'self-iteration-applied',
        { id: applied.id, files: [...originals.keys()], title: applied.title },
        null,
        'companion.self-iteration',
      );
      return applied;
    } catch (error) {
      restoreAll();
      throw error;
    }
  }

  /** Restores all files modified by an applied proposal from SQLite backups. */
  rollbackProposal(id: string): SelfIterationProposal {
    const proposal = this.get(id);
    if (!proposal) throw new Error('自迭代提案不存在');
    const backups = this.store.db
      .prepare('SELECT file,content FROM self_iteration_backups WHERE proposalId=?')
      .all(id) as Array<{ file: string; content: string }>;
    if (!backups.length) throw new Error('该提案没有可回滚的文件备份');
    for (const b of backups) {
      const norm = normalizeRelPath(this.workspaceRoot, b.file);
      if (!norm) continue;
      writeFileSync(resolve(this.workspaceRoot, norm), b.content, 'utf8');
    }
    const updated: SelfIterationProposal = {
      ...proposal,
      status: 'rolled-back',
      updatedAt: new Date(this.now()).toISOString(),
    };
    this.save(updated);
    this.store.event(
      'self-iteration-rolled-back',
      { id: updated.id, files: backups.map((b) => b.file) },
      null,
      'companion.self-iteration',
    );
    return updated;
  }

  rejectProposal(id: string, reason = ''): SelfIterationProposal {
    const proposal = this.get(id);
    if (!proposal) throw new Error('自迭代提案不存在');
    const updated: SelfIterationProposal = {
      ...proposal,
      status: 'rejected',
      rejectionReason: redact(reason).trim().slice(0, 200) || '人工驳回',
      updatedAt: new Date(this.now()).toISOString(),
    };
    this.save(updated);
    return updated;
  }

  /**
   * Full autonomous self-iteration cycle (used when owner enables autonomousSelfIteration under freeRoam):
   * 1) Consumes either a queued self-improvement desire from the decision brain or mined pain points.
   * 2) Synthesizes a concrete patch proposal with real source context.
   * 3) Runs in-memory compile/anchor verification; if `autoApply` is enabled and verification passes,
   *    applies with SQLite backup + targeted test gate (auto-rolling back on any test failure so
   *    the companion can evolve freely without bricking her own runtime).
   */
  async runAutonomousCycle(
    synthesizer: ProposalSynthesizerFn,
    signal: AbortSignal,
    options: {
      autoApply?: boolean;
      unrestricted?: boolean;
      windowHours?: number;
      minCount?: number;
    } = {},
  ): Promise<{
    trigger: 'request' | 'pain-points' | 'idle';
    proposal: SelfIterationProposal | null;
    applied: boolean;
  }> {
    const pending = this.pendingRequests()[0];
    const painPoints = this.minePainPoints(options.windowHours ?? 72, options.minCount ?? 2);
    if (!pending && !painPoints.length) {
      return { trigger: 'idle', proposal: null, applied: false };
    }

    const trigger = pending ? 'request' : 'pain-points';
    const unrestricted = options.unrestricted === true;
    const candidateFiles: string[] = [];
    if (pending?.targetArea) {
      const normalized = normalizeRelPath(this.workspaceRoot, pending.targetArea);
      if (normalized && existsSync(resolve(this.workspaceRoot, normalized))) {
        candidateFiles.push(normalized);
      }
    }
    const sourceSnippets = candidateFiles.map((rel) => ({
      file: rel,
      content: readFileSync(resolve(this.workspaceRoot, rel), 'utf8').slice(0, 6000),
    }));

    const prompt =
      '你是正在自主进化的 AI 伙伴的系统工程师。请结合下方你的自主改造意愿或近期真实运行痛点，起草 1 条清晰、可验证的自我改进补丁提案。' +
      '只返回严格JSON对象：{"skip":false,"title":"简短标题","category":"memory|prompt|perception|strategy|tool|config","problemSummary":"要解决的问题","hypothesis":"预期收益","evidenceEventIds":[可选事件ID],"targetFiles":["src/..."],"edits":[{"file":"src/...","target":"精确原文片段","replacement":"替换内容","rationale":"原因"}],"verificationTests":["tests/...test.ts"]}。' +
      '所有 target 必须精确匹配现有代码，避免语法错误；如果暂无需改动返回{"skip":true}。数据：' +
      JSON.stringify({
        selfRequest: pending ?? null,
        painPoints: painPoints.slice(0, 6),
        sourceSnippets,
      });

    const raw = await synthesizer(prompt, signal);
    signal.throwIfAborted();
    if (pending) this.markRequestProcessed(pending.id);
    const parsed = parseDecisionJson(raw, true);
    if (parsed.skip === true) {
      return { trigger, proposal: null, applied: false };
    }

    const allowedEventIds = new Set(painPoints.flatMap((p) => p.eventIds));
    const evidenceEventIds = Array.isArray(parsed.evidenceEventIds)
      ? parsed.evidenceEventIds.filter(
          (id): id is number =>
            typeof id === 'number' && Number.isSafeInteger(id) && allowedEventIds.has(id),
        )
      : [];

    let proposal = this.createProposal({
      title: String(parsed.title ?? pending?.title ?? ''),
      category: String(parsed.category ?? 'strategy') as IterationCategory,
      problemSummary: String(parsed.problemSummary ?? pending?.motivation ?? ''),
      hypothesis: String(parsed.hypothesis ?? '通过自我改造提升运行表现'),
      evidenceEventIds,
      targetFiles: Array.isArray(parsed.targetFiles)
        ? parsed.targetFiles.filter((x): x is string => typeof x === 'string')
        : candidateFiles,
      edits: Array.isArray(parsed.edits)
        ? (parsed.edits.filter((x) => x && typeof x === 'object') as PatchEdit[])
        : [],
      verificationTests: Array.isArray(parsed.verificationTests)
        ? parsed.verificationTests.filter((x): x is string => typeof x === 'string')
        : [],
      unrestricted,
    });

    if (proposal.edits.length > 0) {
      proposal = await this.verifyProposal(proposal.id);
      if (options.autoApply && proposal.status === 'verified' && proposal.verificationReport?.ok) {
        proposal = await this.applyProposal(proposal.id, { confirm: true, runTests: true });
        return { trigger, proposal, applied: proposal.status === 'applied' };
      }
    }
    return { trigger, proposal, applied: false };
  }

  status() {
    const proposals = this.list(15);
    const painPoints = this.minePainPoints(72, 2);
    const pendingRequests = this.pendingRequests();
    return {
      painPoints,
      pendingRequests,
      proposals,
      counts: {
        total: proposals.length,
        proposed: proposals.filter((p) => p.status === 'proposed').length,
        verified: proposals.filter((p) => p.status === 'verified').length,
        applied: proposals.filter((p) => p.status === 'applied').length,
      },
    };
  }
}
