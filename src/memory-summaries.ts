import { createHash } from 'node:crypto';
import { Store, redact } from './store.js';
import type { Config } from './types.js';
import type { LivedMemory } from './lived-memory.js';
import type { ExperienceMemory } from './experience.js';
import type { SelfEvolution } from './self-evolution.js';
import { validateMemorySummary } from './model-response.js';

/** Persists model results before committing them, so interrupted summaries can resume safely. */
export class MemorySummaries {
  constructor(
    private readonly store: Store,
    private readonly livedMemory: LivedMemory,
    private readonly experience: ExperienceMemory,
    private readonly generate: (
      prompt: string,
      config: Config,
      signal: AbortSignal,
    ) => Promise<string>,
    private readonly selfEvolution?: SelfEvolution,
  ) {}
  private commitMemorySummary(id: string, kind: string, source: any, raw: string) {
    this.store.db.exec('SAVEPOINT memory_summary_commit');
    try {
      if (kind === 'day') this.livedMemory.consolidate(source, validateMemorySummary(raw));
      else if (kind === 'episodes') {
        for (const item of source) {
          const current = this.store.db
            .prepare('SELECT revision,status,content FROM memories WHERE id=?')
            .get(item.id) as any;
          if (
            !current ||
            current.revision !== item.revision ||
            current.content !== item.content ||
            current.status !== 'active'
          )
            throw Object.assign(Error('整理来源已被修改，保留人工修订'), {
              code: 'MEMORY_SOURCE_CONFLICT',
            });
        }
        this.store.mergeEpisodes(
          source.map((m: any) => m.id),
          redact(validateMemorySummary(raw)).slice(0, 1800),
        );
      } else if (kind === 'experience') {
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw.trim());
        } catch {
          throw Error('复盘输出不是有效JSON数组');
        }
        if (!Array.isArray(parsed)) throw Error('复盘输出不是数组');
        const ids = source.map((item: any) => item.eventId);
        let learned = 0;
        for (const proposal of parsed.slice(0, 3))
          if (proposal && typeof proposal === 'object') {
            const result =
              (proposal as { kind?: unknown }).kind === 'tip'
                ? this.experience.learnTip(proposal, { evidenceIds: ids })
                : this.experience.learn(proposal, { evidenceIds: ids });
            if (result.status === 'learned') learned++;
          }
        this.store.set('experienceReviewAt', new Date().toISOString());
        this.store.set('experienceReviewDeferredUntil', null);
        this.store.event(
          'experience-reviewed',
          { sourceCount: source.length, proposals: Math.min(3, parsed.length), learned },
          null,
          'companion.experience',
        );
      } else if (kind === 'self' && this.selfEvolution) {
        this.selfEvolution.applyProposal(raw, source, {
          freeRoam: this.store.config().freeRoam === true,
        });
      } else throw Error('未知记忆整理任务');
      this.store.db
        .prepare(
          "UPDATE cognitive_reflections SET status='done',checkpoint='committed',leaseUntil=0 WHERE id=?",
        )
        .run(id);
      this.store.set('memorySyncPending', true);
      this.store.db.exec('RELEASE memory_summary_commit');
    } catch (error) {
      this.store.db.exec('ROLLBACK TO memory_summary_commit; RELEASE memory_summary_commit');
      throw error;
    }
  }
  async summarize(kind: string, source: unknown, prompt: string, c: Config, signal: AbortSignal) {
    const payload = JSON.stringify({ source, serial: c.serial }),
      id = 'maintenance:' + kind + ':' + createHash('sha256').update(payload).digest('hex');
    const old = this.store.db
      .prepare('SELECT status,result FROM cognitive_reflections WHERE id=?')
      .get(id) as { status: string; result: string | null } | undefined;
    if (old?.status === 'done') return;
    this.store.db
      .prepare(
        "INSERT INTO cognitive_reflections(id,at,status,sourceIds,payload,kind,leaseUntil) VALUES(?,?,'running','[]',?,?,?) ON CONFLICT(id) DO UPDATE SET status=CASE WHEN result IS NULL THEN 'running' ELSE 'prepared' END,attempts=attempts+1,leaseUntil=excluded.leaseUntil",
      )
      .run(id, new Date().toISOString(), payload, kind, Date.now() + 300000);
    try {
      const raw = old?.result ? JSON.parse(old.result) : await this.generate(prompt, c, signal);
      this.store.db
        .prepare(
          "UPDATE cognitive_reflections SET result=?,status='prepared',checkpoint='result-saved' WHERE id=?",
        )
        .run(JSON.stringify(raw), id);
      signal.throwIfAborted();
      if (this.store.config().serial !== c.serial || !this.store.config().dataConsent)
        throw Error('记忆整理授权或设备已变化');
      try {
        this.commitMemorySummary(id, kind, source, raw);
      } catch (error) {
        if (
          error &&
          typeof error === 'object' &&
          'code' in error &&
          error.code === 'MEMORY_SOURCE_CONFLICT'
        )
          this.store.db
            .prepare(
              "UPDATE cognitive_reflections SET status='conflict',checkpoint='sources-changed' WHERE id=?",
            )
            .run(id);
        else if (
          !(
            error &&
            typeof error === 'object' &&
            'code' in error &&
            String(error.code).includes('SQLITE')
          )
        )
          this.store.db
            .prepare(
              "UPDATE cognitive_reflections SET result=NULL,checkpoint='proposal-rejected' WHERE id=?",
            )
            .run(id);
        throw error;
      }
    } catch (error) {
      this.store.db
        .prepare(
          "UPDATE cognitive_reflections SET status=CASE WHEN result IS NULL THEN 'deferred' ELSE 'prepared' END,leaseUntil=0 WHERE id=? AND status NOT IN ('done','conflict')",
        )
        .run(id);
      throw error;
    }
  }
  recover() {
    let recovered = 0;
    const jobs = this.store.db
      .prepare(
        "SELECT id,kind,payload,result FROM cognitive_reflections WHERE kind<>'cognition' AND status='prepared' ORDER BY at LIMIT 16",
      )
      .all() as any[];
    for (const job of jobs)
      try {
        const payload = JSON.parse(job.payload);
        if (!this.store.config().dataConsent || payload.serial !== this.store.config().serial)
          continue;
        this.commitMemorySummary(job.id, job.kind, payload.source, JSON.parse(job.result));
        recovered++;
      } catch (error) {
        if (
          error &&
          typeof error === 'object' &&
          'code' in error &&
          error.code === 'MEMORY_SOURCE_CONFLICT'
        )
          this.store.db
            .prepare(
              "UPDATE cognitive_reflections SET status='conflict',checkpoint='sources-changed' WHERE id=?",
            )
            .run(job.id);
        this.store.event('memory-recovery-deferred', {
          id: job.id,
          error: redact(String(error)).slice(0, 200),
        });
      }
    return { recovered };
  }
}
