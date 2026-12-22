import type {
  MemoryGraphData,
  MemoryGraphEdge,
  MemoryGraphNode,
  MemoryGraphQuery,
} from './cognitive-types.js';
import type { Store } from './store.js';

export function readCognitiveGraph(
  store: Store,
  { query = '', kind, focus, includeHistory = false, from, to }: MemoryGraphQuery = {},
): MemoryGraphData {
  const edges = `SELECT 'link:'||json_array(a,b,kind) AS id,a AS source,b AS target,kind,weight,reason,weight>0 AS current,NULL AS revision FROM cognitive_links ${includeHistory ? '' : 'WHERE weight>0'}
   UNION ALL SELECT 'source:'||json_array(s.nodeId,s.revision,s.sourceId),s.nodeId,s.sourceId,'source',1,
    CASE WHEN s.sourceHash=n.hash AND s.sourceRevision=n.revision THEN '引用来源' ELSE '历史或未绑定版本的来源' END,
    s.revision=owner.revision AND s.sourceHash=n.hash AND s.sourceRevision=n.revision,s.revision
   FROM cognitive_sources s JOIN cognitive_nodes owner ON owner.id=s.nodeId JOIN cognitive_nodes n ON n.id=s.sourceId ${includeHistory ? '' : 'WHERE s.revision=owner.revision'}`;
  const conditions = [includeHistory ? '1' : "n.status IN ('active','contested')"],
    params: string[] = [];
  if (query.trim()) {
    conditions.push('(instr(lower(n.text),lower(?))>0 OR instr(lower(n.id),lower(?))>0)');
    params.push(query.trim(), query.trim());
  }
  if (kind) {
    conditions.push('n.kind=?');
    params.push(kind);
  }
  for (const [value, operator, end] of [
    [from, '>=', false],
    [to, '<=', true],
  ] as const)
    if (value) {
      const at = /^\d{4}-\d{2}-\d{2}$/.test(value)
        ? value + (end ? 'T23:59:59.999' : 'T00:00:00')
        : value;
      conditions.push('julianday(n.at)' + operator + 'julianday(?)');
      params.push(new Date(at).toISOString());
    }
  if (focus) {
    conditions.push(
      '(n.id=? OR n.id IN (SELECT target FROM edges WHERE source=? UNION SELECT source FROM edges WHERE target=?))',
    );
    params.push(focus, focus, focus);
  }
  const cte = `WITH edges AS (${edges})`,
    where = conditions.join(' AND '),
    limit = 400;
  const total = Number(
    (
      store.db
        .prepare(`${cte} SELECT count(*) AS count FROM cognitive_nodes n WHERE ${where}`)
        .get(...params) as { count: number }
    ).count,
  );
  const connected = `SELECT e.source FROM edges e JOIN cognitive_nodes other ON other.id=e.target ${includeHistory ? '' : "WHERE other.status IN ('active','contested')"}
   UNION SELECT e.target FROM edges e JOIN cognitive_nodes other ON other.id=e.source ${includeHistory ? '' : "WHERE other.status IN ('active','contested')"}`;
  const rows = store.db
    .prepare(
      `${cte} SELECT n.id,n.kind,n.text,n.sourceType,n.sourceKind,n.grounding,n.confidence,n.importance,n.status,n.revision,n.at,n.updatedAt,n.protected,n.meta FROM cognitive_nodes n WHERE ${where}
   ORDER BY n.id IN (${connected}) DESC,n.updatedAt DESC,n.seq DESC LIMIT ?`,
    )
    .all(...params, limit) as unknown as Array<
    Omit<MemoryGraphNode, 'label' | 'protected'> & { protected: number; meta: string }
  >;
  const nodes = rows.map(({ meta, protected: protectedSource, ...node }) => {
    const metadata = JSON.parse(meta);
    let title = metadata.title || metadata.subject,
      content = node.text;
    if (node.sourceType === 'moment') {
      try {
        const moment = JSON.parse(content);
        title = title || moment.title || moment.text || moment.intent;
        content = [moment.text, moment.intent, moment.note]
          .filter((value) => typeof value === 'string' && value.trim())
          .join('\n\n');
      } catch {
        content = '';
      }
      title =
        title ||
        (node.sourceKind === 'command-record'
          ? '手机操作记录'
          : node.sourceKind === 'runtime-record'
            ? '休息记录'
            : node.sourceKind === 'model-decision'
              ? '活动决定'
              : '屏幕观察记录') +
          ' ' +
          new Date(node.at).toLocaleString('zh-CN', {
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          });
    }
    return {
      ...node,
      text: content.slice(0, 1600),
      label: String(title || content.split(/[\n；]/)[0] || node.id)
        .replace(/^#+\s*/, '')
        .replace(/\s+/g, ' ')
        .slice(0, 36),
      protected: !!protectedSource,
    };
  });
  if (!nodes.length) return { nodes, edges: [], total, limit, truncated: total > 0 };
  const ids = nodes.map((n) => n.id),
    placeholders = ids.map(() => '?').join(',');
  const links = store.db
    .prepare(
      `${cte} SELECT * FROM edges WHERE source IN (${placeholders}) AND target IN (${placeholders}) ORDER BY current DESC,kind,id LIMIT 1601`,
    )
    .all(...ids, ...ids) as unknown as Array<
    Omit<MemoryGraphEdge, 'current'> & { current: number }
  >;
  return {
    nodes,
    edges: links.slice(0, 1600).map((edge) => ({ ...edge, current: !!edge.current })),
    total,
    limit,
    truncated: total > nodes.length || links.length > 1600,
  };
}
