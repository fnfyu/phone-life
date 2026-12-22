import type { Runtime } from './runtime.js';
import {
  readMemoryRecord,
  writeMemoryRecord,
  supportedMemoryEvidence,
  type MemoryUpdate,
} from './memory-records.js';

export const memoryMethods: Record<string, 'read' | 'write' | 'delete'> = {
  'memory-search': 'read',
  'memory-read': 'read',
  'memory-relations': 'read',
  'memory-topics': 'read',
  'memory-list': 'read',
  'memory-metrics': 'read',
  'memory-write': 'write',
  'memory-topic-link': 'write',
  'memory-archive': 'write',
  'memory-note-save': 'write',
  'memory-recover': 'write',
  'memory-delete': 'delete',
};
const string = (value: unknown, max = 500) => {
  if (typeof value !== 'string' || value.length > max) throw Error('文字参数无效');
  return value;
};
const id = (value: unknown) => {
  const result = string(value, 300);
  if (!result.trim()) throw Error('记忆ID不能为空');
  return result;
};
const integer = (value: unknown, fallback: number, max = 100) => {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || Number(value) < 0 || Number(value) > max)
    throw Error('数量参数无效');
  return Number(value);
};
const rawId = (value: string) => (value.startsWith('memory:') ? value.slice(7) : value);

export async function manageMemory(
  runtime: Runtime,
  method: string,
  payload: any,
  signal: AbortSignal,
  actor: 'owner' | 'external' = 'owner',
): Promise<unknown> {
  const store = runtime.store;
  const synchronize = () => {
    runtime.cognition.synchronize(true);
    runtime.invalidateMemoryDecision();
    try {
      runtime.notebook.sync();
      return { syncPending: store.get('memorySyncPending') === true };
    } catch (error) {
      store.set('memorySyncPending', true);
      return { syncPending: true, syncError: String(error) };
    }
  };
  switch (method) {
    case 'memory-search': {
      const query = string(payload?.query ?? '', 1000),
        limit = Math.max(1, integer(payload?.limit, 10, 20));
      if (store.config().cognition.enabled)
        return runtime.cognition.search(query, {}, signal, limit, false);
      return { mode: 'lexical', hits: runtime.livedMemory.recallLongTerm(query, limit) };
    }
    case 'memory-list': {
      const query = string(payload?.query ?? ''),
        status = payload?.status ?? 'active',
        type = payload?.type;
      if (
        !['active', 'archived', 'all'].includes(status) ||
        (type !== undefined &&
          !['episodic', 'semantic', 'procedural', 'interest', 'goal'].includes(type))
      )
        throw Error('记忆筛选无效');
      const where = ['instr(lower(content),lower(?))>0'],
        params: (string | number)[] = [query];
      if (status !== 'all') {
        where.push('status=?');
        params.push(status);
      }
      if (type) {
        where.push('type=?');
        params.push(type);
      }
      for (const [key, operator] of [
        ['from', '>='],
        ['to', '<='],
      ] as const)
        if (payload?.[key]) {
          const value = string(payload[key], 40),
            at = /^\d{4}-\d{2}-\d{2}$/.test(value)
              ? value + (key === 'to' ? 'T23:59:59.999' : 'T00:00:00')
              : value;
          if (!Number.isFinite(Date.parse(at))) throw Error('时间筛选无效');
          where.push(`julianday(coalesce(occurredAt,createdAt))${operator}julianday(?)`);
          params.push(new Date(at).toISOString());
        }
      return store.db
        .prepare(
          'SELECT * FROM memories WHERE ' +
            where.join(' AND ') +
            ' ORDER BY updatedAt DESC LIMIT ? OFFSET ?',
        )
        .all(
          ...params,
          Math.max(1, integer(payload?.limit, 40, 100)),
          integer(payload?.offset, 0, 100000),
        );
    }
    case 'memory-read': {
      const value = id(payload?.id);
      if (value.startsWith('notebook:')) return runtime.notebook.read(value.slice(9));
      if (!value.includes(':') || value.startsWith('memory:')) {
        const detail = readMemoryRecord(store, rawId(value)),
          offset = integer(payload?.offset, 0, 100000),
          limit = Math.max(1, integer(payload?.limit, 10, 50));
        return {
          ...detail,
          history: detail.history.slice(offset, offset + limit),
          evidence: detail.evidence.slice(offset, offset + limit),
          historyTotal: detail.history.length,
          evidenceTotal: detail.evidence.length,
          offset,
          limit,
        };
      }
      return runtime.cognition.explain(value);
    }
    case 'memory-relations': {
      const graph = runtime.cognition.graph({
        focus: id(payload?.id),
        includeHistory: payload?.includeHistory === true,
      });
      return {
        ...graph,
        nodes: graph.nodes.map(({ id, label, kind, status, revision }) => ({
          id,
          label,
          kind,
          status,
          revision,
        })),
      };
    }
    case 'memory-topics':
      return runtime.cognition.topics();
    case 'memory-metrics':
      return {
        samples: store.db
          .prepare(
            'SELECT phase,cold,count(*) AS samples,round(avg(elapsedMs),2) AS averageMs,round(max(elapsedMs),2) AS maximumMs,sum(items) AS items,sum(chars) AS chars,sum(inputTokens) AS inputTokens,sum(outputTokens) AS outputTokens FROM memory_metrics GROUP BY phase,cold',
          )
          .all(),
        syncPending: store.get('memorySyncPending') === true,
        generation: store.get('memoryGeneration') ?? 0,
        jobs: store.db
          .prepare(
            "SELECT id,at,status,checkpoint,attempts FROM cognitive_reflections WHERE status IN ('running','prepared','deferred','conflict') ORDER BY at LIMIT 40",
          )
          .all(),
      };
    case 'memory-write': {
      if (!payload || typeof payload !== 'object') throw Error('缺少记忆更新');
      const operationId = id(payload.operationId),
        reason = string(payload.reason, 2000);
      if (!reason.trim()) throw Error('请提供本次写入或更正的依据');
      const sources = payload.sources ?? [];
      if (
        !Array.isArray(sources) ||
        sources.length > 12 ||
        sources.some((value) => typeof value !== 'string')
      )
        throw Error('来源列表无效');
      let evidence =
        actor === 'owner'
          ? [
              {
                sourceId: 'owner:' + operationId,
                kind: 'owner' as const,
                text: reason,
                occurredAt: payload.occurredAt,
              },
            ]
          : sources.length
            ? runtime.cognition.evidence(sources)
            : [{ sourceId: 'agent:' + operationId, kind: 'inference' as const, text: reason }];
      if (payload.content !== undefined) string(payload.content, 3000);
      if (actor === 'external') {
        const content =
          payload.content ??
          (payload.id ? readMemoryRecord(store, rawId(payload.id)).record.content : '');
        evidence = supportedMemoryEvidence(evidence, content);
      }
      for (const key of ['subject', 'predicate'] as const)
        if (payload[key] !== undefined) string(payload[key], 160);
      const result = writeMemoryRecord(
        store,
        {
          action: payload.action,
          id: payload.id ? rawId(id(payload.id)) : undefined,
          type: payload.type,
          content: payload.content,
          importance: payload.importance,
          confidence: payload.confidence,
          expectedRevision: payload.expectedRevision,
          occurredAt: payload.occurredAt,
          subject: payload.subject,
          predicate: payload.predicate,
          operationId,
          evidence,
        } as MemoryUpdate,
        actor,
      );
      store.event('memory-maintained', {
        actor,
        id: result.record.id,
        operation: payload.action,
        revision: result.record.revision,
        duplicate: result.duplicate,
      });
      return { ...result, ...synchronize() };
    }
    case 'memory-archive': {
      const value = id(payload.id);
      if (typeof payload.archived !== 'boolean') throw Error('归档状态无效');
      if (value.startsWith('memory:') || !value.includes(':')) {
        const result = writeMemoryRecord(
          store,
          {
            id: rawId(value),
            action: payload.archived ? 'ARCHIVE' : 'RESTORE',
            expectedRevision: payload.expectedRevision,
            operationId: id(payload.operationId),
            evidence: [
              {
                sourceId: actor + ':' + payload.operationId,
                kind: actor === 'owner' ? 'owner' : 'inference',
                text: string(payload.reason ?? '人工归档状态调整'),
              },
            ],
          },
          actor,
        );
        return { ...result, ...synchronize() };
      }
      const result = runtime.cognition.archive(value, payload.expectedRevision, payload.archived);
      return { ...result, ...synchronize() };
    }
    case 'memory-delete': {
      if (payload?.confirmed !== true) throw Error('删除需要明确确认');
      const value = id(payload.id);
      const expected =
        value.startsWith('memory:') || !value.includes(':')
          ? readMemoryRecord(store, rawId(value)).record.revision
          : runtime.cognition.explain(value).node.revision;
      if (payload.expectedRevision !== expected) throw Error('删除目标版本已变化，请重新检查');
      const result =
        value.startsWith('memory:') || !value.includes(':')
          ? runtime.cognition.forgetMemory(rawId(value))
          : runtime.cognition.forget(value);
      store.set('memorySyncPending', true);
      return { ...result, ...synchronize() };
    }
    case 'memory-note-save': {
      const result = runtime.notebook.save(
        string(payload.path, 500),
        string(payload.content, 1024 * 1024),
        string(payload.expectedRevision, 128),
        actor,
      );
      runtime.cognition.synchronize(true);
      runtime.invalidateMemoryDecision();
      return result;
    }
    case 'memory-topic-link': {
      const sources = payload?.sources;
      if (!Array.isArray(sources) || !sources.length || sources.length > 24)
        throw Error('主题需要来源');
      runtime.cognition.synchronize(true);
      const refs = sources.map((value) => runtime.cognition.explain(id(value)).node);
      if (refs.some((node) => !['active', 'contested'].includes(node.status)))
        throw Error('主题来源已归档或失效');
      const result = runtime.cognition.linkTopic(
        string(payload.title, 80),
        string(payload.category ?? 'topic', 30),
        refs,
      );
      return { topic: result, ...synchronize() };
    }
    case 'memory-recover': {
      const recovery = runtime.cognition.recoverPrepared(),
        summaries = runtime.recoverMemorySummaries();
      return { ...recovery, summaries, ...synchronize() };
    }
    default:
      throw Error('未知记忆操作');
  }
}
