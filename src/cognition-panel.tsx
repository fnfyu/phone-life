import { MemoryRecordEditor, MemoryMaintenance } from './memory-maintenance.js';
import React, { useEffect, useRef, useState } from 'react';
import { MemoryGraph } from './memory-graph.js';
import { requestConfirm } from './confirm-dialog.js';

type Props = {
  rpc: (method: string, payload?: any) => Promise<any>;
  disabled?: boolean;
  active?: boolean;
  dataRevision?: number;
  erasedIds?: string[];
  onNotice?: (text: string) => void;
};
type RecordValue = Record<string, any>;
type Channel = 'status' | 'search' | 'detail' | 'mutation';
type Draft = { content: string; reason: string; expectedRevision: number | string };
const object = (value: any): RecordValue =>
  value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const list = (value: any): any[] => (Array.isArray(value) ? value : []);
const text = (value: any, fallback = '未提供'): string =>
  typeof value === 'string' && value
    ? value
    : typeof value === 'number' && Number.isFinite(value)
      ? String(value)
      : fallback;
const number = (value: any): string =>
  typeof value === 'number' && Number.isFinite(value) ? String(value) : '未知';
const score = (value: any): string =>
  typeof value === 'number' && Number.isFinite(value) ? value.toFixed(3) : '未知';
const plain = (value: any): string => {
  try {
    return JSON.stringify(value, null, 2) ?? '未提供';
  } catch {
    return '无法展示此回执';
  }
};
const revisionOf = (node: RecordValue): number | string | null =>
  typeof node.revision === 'number' && Number.isInteger(node.revision) && node.revision >= 0
    ? node.revision
    : typeof node.revision === 'string' && node.revision.trim()
      ? node.revision
      : null;
const contentOf = (node: RecordValue): string =>
  typeof node.content === 'string' ? node.content : typeof node.text === 'string' ? node.text : '';
const isSource = (node: RecordValue): boolean =>
  node.protected === true ||
  node.immutable === true ||
  (typeof node.sourceType === 'string' && !!node.sourceType && node.sourceType !== 'derived') ||
  /source|notebook|document|journal|observation|message|episode|event|^(note|person|procedure|goal)$/i.test(
    text(node.kind, ''),
  );
const isDerived = (node: RecordValue): boolean =>
  !isSource(node) &&
  (/belief|hypothesis|inference|claim|interest/i.test(text(node.kind, '')) ||
    node.derived === true ||
    node.sourceType === 'derived');

/** Mount inside Phone Life's existing .pl root; this panel never configures or wakes a phone. */
export function CognitionPanel({
  rpc,
  disabled = false,
  active = true,
  dataRevision,
  erasedIds,
  onNotice,
}: Props) {
  const [graphRevision, setGraphRevision] = useState(0),
    [inspectorOpen, setInspectorOpen] = useState(false);
  const inspector = useRef<HTMLDetailsElement>(null);
  const [recordDirty, setRecordDirty] = useState(false);
  useEffect(() => {
    setGraphRevision((value) => value + 1);
  }, [dataRevision]);
  useEffect(() => {
    if (inspectorOpen) inspector.current?.scrollIntoView({ block: 'start' });
  }, [inspectorOpen]);
  const [status, setStatus] = useState<RecordValue | null>(null);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<{ hits: RecordValue[]; query: string; mode: string } | null>(
    null,
  );
  const [detail, setDetail] = useState<RecordValue | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [eraseConfirmed, setEraseConfirmed] = useState(false);
  const [reviewConfirmed, setReviewConfirmed] = useState(false);
  const [review, setReview] = useState<RecordValue | null>(null);
  const [iterationState, setIterationState] = useState<{
    memoryAgent: RecordValue | null;
    evolution: RecordValue | null;
    selfIteration: RecordValue | null;
  } | null>(null);
  const [notice, setNotice] = useState('');
  const [mutationArea, setMutationArea] = useState<'node' | 'advanced'>('node');
  const [errors, setErrors] = useState<Partial<Record<Channel, string>>>({});
  const [loading, setLoading] = useState<Partial<Record<Channel, boolean>>>({});
  const life = useRef({ active: false, epoch: 0 });
  const tickets = useRef<Record<Channel, number>>({ status: 0, search: 0, detail: 0, mutation: 0 });
  const mutation = useRef(false);
  const blocked = useRef(disabled);
  blocked.current = disabled;
  const notify = (message: string) => {
    setNotice(message);
    try {
      onNotice?.(message);
    } catch {
      /* Host notification failures must not turn a committed mutation into a failed save. */
    }
  };

  async function run(channel: Channel, action: (valid: () => boolean) => Promise<void>) {
    if (!life.current.active || blocked.current || mutation.current) return;
    if (channel === 'mutation') mutation.current = true;
    const epoch = life.current.epoch,
      ticket = ++tickets.current[channel];
    const valid = () =>
      life.current.active &&
      life.current.epoch === epoch &&
      tickets.current[channel] === ticket &&
      !blocked.current;
    setLoading((current) => ({ ...current, [channel]: true }));
    setErrors((current) => ({ ...current, [channel]: '' }));
    try {
      await action(valid);
    } catch (error) {
      if (valid())
        setErrors((current) => ({
          ...current,
          [channel]:
            '操作失败；上次结果与草稿仍保留。' +
            (error instanceof Error ? error.message : String(error)),
        }));
    } finally {
      if (life.current.epoch === epoch && channel === 'mutation') mutation.current = false;
      if (valid()) setLoading((current) => ({ ...current, [channel]: false }));
    }
  }
  const readStatus = () =>
    run('status', async (valid) => {
      const result = await rpc('cognition-status');
      if (!result || typeof result !== 'object' || Array.isArray(result))
        throw new Error('状态回执缺失；不能确认语义能力。');
      if (valid()) setStatus(result);
    });
  useEffect(() => {
    life.current.active = true;
    ++life.current.epoch;
    mutation.current = false;
    setLoading({});
    if (!disabled) void readStatus();
    return () => {
      life.current.active = false;
      ++life.current.epoch;
    };
    // A new RPC connection invalidates every in-flight response. No semantic polling.
  }, [rpc, disabled]);
  useEffect(() => {
    if (!erasedIds?.length) return;
    ++life.current.epoch;
    for (const key of ['status', 'search', 'detail', 'mutation'] as Channel[])
      ++tickets.current[key];
    mutation.current = false;
    setLoading({});
    setStatus(null);
    setSearch(null);
    setDetail(null);
    setReview(null);
    setEraseConfirmed(false);
    setDrafts((current) =>
      Object.fromEntries(Object.entries(current).filter(([id]) => !erasedIds.includes(id))),
    );
    setNotice('已清除旧检索与来源缓存；未删除记录的人工草稿仍保留，请重新检查。');
  }, [erasedIds]);

  const find = () =>
    run('search', async (valid) => {
      const submitted = query.trim();
      if (!submitted) return;
      const result = await rpc('cognition-search', { query: submitted });
      const hits = Array.isArray(result) ? result : result?.hits;
      if (!Array.isArray(hits)) throw new Error('检索回执没有命中列表。');
      if (valid())
        setSearch({
          hits: hits.filter((hit) => hit && typeof hit.id === 'string' && hit.id),
          query: submitted,
          mode: text(result?.mode, '未知 / 旧版回执'),
        });
    });
  const inspect = (hit: RecordValue) => {
    const proceed = () =>
      run('detail', async (valid) => {
        const result = await rpc('cognition-explain', { id: hit.id });
        const node = object(result?.node ?? (result?.id ? result : null));
        if (node.id !== hit.id) throw new Error('详情缺失或 ID 不匹配；保留原选择。');
        if (!valid()) return;
        // Merge provenance hints from the hit, but never manufacture a current node revision.
        const merged = { ...hit, ...node, revision: node.revision };
        setDetail({
          node: merged,
          sources: list(result?.sources),
          relations: list(result?.relations),
          revisions: list(result?.revisions),
          connectionEpoch: life.current.epoch,
        });
        setEraseConfirmed(false);
        setErrors((current) => ({ ...current, mutation: '' }));
        const revision = revisionOf(merged);
        if (revision !== null)
          setDrafts((current) =>
            current[hit.id]
              ? current
              : {
                  ...current,
                  [hit.id]: { content: contentOf(merged), reason: '', expectedRevision: revision },
                },
          );
      });
    if (recordDirty && hit.id !== detail?.node?.id) {
      return requestConfirm('当前修改未保存，切换记录会放弃草稿。继续？').then((ok) =>
        ok ? proceed() : undefined,
      );
    }
    return proceed();
  };
  const node = object(detail?.node),
    id = text(node.id, ''),
    draft = drafts[id];
  const dirty = !!draft && (draft.content !== contentOf(node) || !!draft.reason);
  const editable =
    !!id &&
    detail?.connectionEpoch === life.current.epoch &&
    isDerived(node) &&
    revisionOf(node) !== null &&
    !!draft;
  const busy = disabled || !!loading.mutation;
  const readBusy = busy || !!loading.status || !!loading.search || !!loading.detail;
  const updateDraft = (patch: Partial<Draft>) => {
    if (draft && !busy)
      setDrafts((current) => ({ ...current, [id]: { ...current[id], ...patch } }));
  };
  const revise = () => {
    if (
      !editable ||
      draft.expectedRevision !== revisionOf(node) ||
      !draft.content.trim() ||
      !draft.reason.trim() ||
      !dirty ||
      readBusy
    )
      return;
    const selected = id,
      savedDraft = { ...draft };
    setMutationArea('node');
    return run('mutation', async (valid) => {
      const result = await rpc('cognition-revise', {
        id: selected,
        content: savedDraft.content,
        reason: savedDraft.reason.trim(),
        expectedRevision: savedDraft.expectedRevision,
      });
      const saved = object(result?.node);
      if (
        saved.id !== selected ||
        revisionOf(saved) === null ||
        String(revisionOf(saved)) === String(savedDraft.expectedRevision) ||
        !contentOf(saved).trim()
      )
        throw new Error('纠错回执缺少新版本或正文；请复制草稿后重新检查详情，不能视为保存成功。');
      if (!valid()) return;
      const merged = { ...node, ...saved };
      setDetail((current) =>
        current?.node?.id === selected
          ? {
              ...current,
              node: merged,
              revisions: [
                ...list(current.revisions),
                {
                  revision: saved.revision,
                  reason: savedDraft.reason,
                  content: contentOf(saved) || savedDraft.content,
                  source: '本次人工纠错回执',
                },
              ],
            }
          : current,
      );
      setDrafts((current) => ({
        ...current,
        [selected]: {
          content: contentOf(saved) || savedDraft.content,
          reason: '',
          expectedRevision: revisionOf(saved)!,
        },
      }));
      setSearch((current) =>
        current
          ? {
              ...current,
              hits: current.hits.map((hit) => (hit.id === selected ? { ...hit, ...saved } : hit)),
            }
          : current,
      );
      setEraseConfirmed(false);
      notify('已收到人工纠错的新版本；不是新的手机经历。来源与关联记录请重新检查详情。');
      setGraphRevision((value) => value + 1);
    });
  };
  const forget = () => {
    if (!editable || !eraseConfirmed || readBusy) return;
    const selected = id;
    setMutationArea('node');
    return run('mutation', async (valid) => {
      const result = await rpc('cognition-forget', { id: selected });
      if (!Array.isArray(result?.deletedIds) || !result.deletedIds.includes(selected))
        throw new Error('后端未确认所选记忆已删除；请检查详情。');
      if (!valid()) return;
      const deleted = new Set(result.deletedIds);
      setStatus(null);
      setGraphRevision((value) => value + 1);
      setSearch((current) =>
        current
          ? { ...current, hits: current.hits.filter((hit) => !deleted.has(hit.id)) }
          : current,
      );
      setDetail(null);
      setDrafts((current) => {
        const next = { ...current };
        for (const key of result.deletedIds) delete next[key];
        return next;
      });
      setEraseConfirmed(false);
      notify(
        `遗忘回执：${result.deletedIds.length} 条；范围：${text(result.scope, '未提供，需核对')}；来源原件${result.sourceDeleted === true ? '已删除（后端回执）' : result.sourceDeleted === false ? '未删除' : '是否删除未知'}。其他存储不在此确认范围。`,
      );
    });
  };
  const rebuild = () => {
    if (readBusy) return;
    setMutationArea('advanced');
    return run('mutation', async (valid) => {
      const result = await rpc('cognition-index');
      if (!result || typeof result !== 'object' || Array.isArray(result))
        throw new Error('没有索引状态回执。');
      if (!valid()) return;
      setStatus(result);
      setGraphRevision((value) => value + 1);
      notify('已收到本地索引回执；是否完成以待处理数和语义状态为准。未唤醒手机。');
    });
  };
  const reflect = () => {
    if (readBusy || !reviewConfirmed) return;
    setMutationArea('advanced');
    return run('mutation', async (valid) => {
      const result = await rpc('cognition-reflect');
      if (typeof result?.status !== 'string') throw new Error('没有反思状态回执。');
      if (!valid()) return;
      setReview(result);
      setGraphRevision((value) => value + 1);
      setReviewConfirmed(false);
      notify(
        '已收到人工反思回执：' + result.status + '；不代表执行了手机动作。请刷新状态查看实际变化。',
      );
    });
  };

  const embedding = object(status?.embedding),
    counts = object(status?.counts),
    usage = object(status?.usage);
  const semanticReady =
    status?.enabled === true &&
    embedding.state === 'ready' &&
    !embedding.error &&
    !status?.lastError;
  const statusLabel = !status
    ? '尚未确认'
    : status.enabled === false
      ? '未启用'
      : semanticReady
        ? '后端报告语义就绪'
        : '语义未就绪 / 降级或状态未知';
  const interests = list(status?.interests),
    suggestions = list(status?.suggestions);
  const conflicts = [
    ...list(status?.conflicts),
    ...list(detail?.relations).filter((relation) =>
      /conflict|contradict|disput|冲突|矛盾/i.test(plain(relation)),
    ),
  ];
  const sources = (ids: any) =>
    list(ids)
      .map((item) => text(item))
      .join('、') || '未提供，无法核验证据';

  return (
    <div className="stack" aria-label="认知检查面板">
      {active && (
        <MemoryGraph
          rpc={rpc}
          disabled={busy}
          revision={graphRevision}
          erasedIds={erasedIds}
          selectedId={id}
          onOpenRecord={(node) => {
            setInspectorOpen(true);
            void inspect(node);
          }}
        />
      )}
      <MemoryMaintenance
        rpc={rpc}
        disabled={busy}
        onChanged={(ids) => {
          setGraphRevision((value) => value + 1);
          if (ids?.length) {
            setDetail(null);
            setSearch(null);
            setStatus(null);
            setDrafts({});
            setRecordDirty(false);
          }
        }}
      />
      <details
        className="cognition-inspector"
        ref={inspector}
        open={inspectorOpen}
        onToggle={(event) => setInspectorOpen(event.currentTarget.open)}
      >
        <summary>检索、来源与认知维护</summary>
        <div className="stack">
          <section aria-label="语义状态" aria-busy={!!loading.status}>
            <header>
              <div>
                <h2>认知检查</h2>
                <p className="muted">查看记忆、来源和修改记录。</p>
              </div>
              <button
                type="button"
                disabled={busy || !!loading.status}
                onClick={() => void readStatus()}
              >
                {loading.status ? '正在读取状态…' : '刷新认知状态'}
              </button>
            </header>
            {disabled && (
              <p className="help" role="status">
                面板当前已禁用；保留上次结果与本地草稿，不发起操作。
              </p>
            )}
            <p className="feedback">
              <strong>{statusLabel}</strong> · embedding：{text(embedding.state, '未知')}
            </p>
            <small>
              这里显示的是上次刷新时的快照，实际检索方式以每次查询结果为准。
            </small>
            <div className="metrics">
              <div>
                <span>记忆节点</span>
                <strong>{number(counts.nodes)}</strong>
              </div>
              <div>
                <span>向量</span>
                <strong>{number(counts.vectors)}</strong>
              </div>
              <div>
                <span>待索引</span>
                <strong>{number(counts.pending)}</strong>
              </div>
              <div>
                <span>关联</span>
                <strong>{number(counts.links)}</strong>
              </div>
            </div>
            <p className="prose">
              模型 / 修订键：{text(embedding.modelKey)} · 维度：{number(embedding.dimensions)} ·
              模型修订：
              {text(embedding.revision ?? embedding.modelRevision, '未单独提供，以模型键为准')}
            </p>
            <p>
              localOnly：
              {embedding.localOnly === true
                ? 'true（后端报告仅本地嵌入）'
                : '未确认，不能承诺仅本地'}{' '}
              · 模型请求用量：{number(usage.requests)} / {number(usage.limit)}
            </p>
            {(embedding.error || status?.lastError) && (
              <p className="error" role="alert">
                后端降级 / 错误：{text(embedding.error, '')} {text(status?.lastError, '')}
              </p>
            )}
            {errors.status && (
              <p className="error" role="alert">
                {errors.status}
              </p>
            )}
          </section>
          {notice && (
            <p className="feedback" role="status">
              {notice}
            </p>
          )}
          <div className="grid">
            <section aria-label="记忆检索" aria-busy={!!loading.search}>
              <h2>检索记忆</h2>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!busy && !loading.search && query.trim()) void find();
                }}
              >
                <label>
                  搜索认知记忆
                  <input
                    type="search"
                    value={query}
                    disabled={busy}
                    maxLength={2000}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </label>
                <button
                  type="submit"
                  className="primary"
                  disabled={busy || !!loading.search || !query.trim()}
                >
                  {loading.search ? '正在检索…' : '搜索记忆'}
                </button>
              </form>
              <small>点搜索才会查询。匹配分数和置信度仅供参考。</small>
              {errors.search && (
                <p className="error" role="alert">
                  {errors.search}
                </p>
              )}
              {search && (
                <p className="muted">
                  最近成功查询：{search.query} · 模式：{search.mode} · {search.hits.length} 条
                </p>
              )}
              {!search ? (
                <p className="empty">输入关键词后搜索。</p>
              ) : !search.hits.length ? (
                <p className="empty">没有搜到匹配的记忆。</p>
              ) : (
                <div className="rows">
                  {search.hits.map((hit) => (
                    <article className="row" key={hit.id}>
                      <div className="rowtext">
                        <button
                          type="button"
                          disabled={busy || !!loading.detail}
                          aria-pressed={id === hit.id}
                          onClick={() => void inspect(hit)}
                        >
                          检查 {hit.id}
                        </button>
                        <p className="prose">{contentOf(hit) || '内容未提供'}</p>
                        <small>
                          类型：{text(hit.kind)} · 状态：{text(hit.status, '未知 / 未核验')} ·
                          修订：{text(hit.revision)}
                          {isSource(hit) ? ' · 受保护来源 / 只读' : ''}
                        </small>
                        <small>
                          匹配分数：{score(hit.score)} · 置信度：{score(hit.confidence)} · 重要性：
                          {score(hit.importance)}
                        </small>
                        <small>
                          为何命中：
                          {list(hit.reasons)
                            .map((reason) => text(reason))
                            .join('；') || '后端未提供解释'}
                        </small>
                        <small>来源 ID：{sources(hit.sourceIds)} · 真实性仍需核验原始证据。</small>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
            <section aria-label="所选记忆详情" aria-busy={!!loading.detail}>
              <h2>证据与修订</h2>
              {loading.detail && <p role="status">正在读取所选详情；保留原选择与草稿…</p>}
              {errors.detail && (
                <p className="error" role="alert">
                  {errors.detail}
                </p>
              )}
              {!detail ? (
                <p className="empty">选择一个命中，检查来源、关联与历史版本。</p>
              ) : (
                <>
                  <p className="prose">
                    <strong>{id}</strong> · {text(node.kind)} · {text(node.status, '未知 / 未核验')}{' '}
                    · 修订 {text(node.revision)}
                  </p>
                  <p className="prose">{contentOf(node) || '正文未提供'}</p>
                  <p className="help">
                    置信度：{score(node.confidence)} · 来源 ID：{sources(node.sourceIds)}（记忆内容仅供参考）。
                  </p>
                  {node.sourceType === 'memory' && (
                    <details>
                      <summary>编辑这条长期记忆</summary>
                      <MemoryRecordEditor
                        key={id}
                        rpc={rpc}
                        id={id}
                        revision={graphRevision}
                        disabled={busy}
                        onDirty={setRecordDirty}
                        onChanged={(ids) => {
                          setGraphRevision((value) => value + 1);
                          if (ids?.length) {
                            setDetail(null);
                            setSearch(null);
                            setDrafts({});
                            setRecordDirty(false);
                          }
                        }}
                      />
                    </details>
                  )}
                  <h3>来源证据</h3>
                  {!list(detail.sources).length ? (
                    <p className="muted">没有记录原始来源。</p>
                  ) : (
                    list(detail.sources).map((source, index) => (
                      <pre key={index}>{plain(source)}</pre>
                    ))
                  )}
                  <details>
                    <summary>关联 / links（{list(detail.relations).length}）</summary>
                    {list(detail.relations).length ? (
                      <pre>{plain(detail.relations)}</pre>
                    ) : (
                      <p>未返回关联。</p>
                    )}
                  </details>
                  <details>
                    <summary>修订历史（{list(detail.revisions).length}）</summary>
                    {list(detail.revisions).length ? (
                      <pre>{plain(detail.revisions)}</pre>
                    ) : (
                      <p>暂无修订历史。</p>
                    )}
                  </details>
                  <details>
                    <summary>高级：人工纠错与遗忘（仅本地认知记录）</summary>
                    <p className="muted">这里只改本地认知记录，不动手机。</p>
                    {!editable && (
                      <p className="help">
                        {isSource(node)
                          ? '受保护来源只读。请到现有「长期记忆」笔记编辑器核对和修订原文。'
                          : '尚未确认是可修订的派生认知，或缺少版本号；请先重新检查详情。'}
                      </p>
                    )}
                    {draft && (
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          void revise();
                        }}
                      >
                        <label>
                          认知纠错草稿
                          <textarea
                            rows={7}
                            maxLength={2400}
                            value={draft.content}
                            disabled={busy || !editable}
                            onChange={(event) => updateDraft({ content: event.target.value })}
                          />
                        </label>
                        <label>
                          纠错理由（必填）
                          <textarea
                            rows={2}
                            required
                            maxLength={500}
                            value={draft.reason}
                            disabled={busy || !editable}
                            onChange={(event) => updateDraft({ reason: event.target.value })}
                          />
                        </label>
                        {editable && draft.expectedRevision !== revisionOf(node) && (
                          <div className="help">
                            <p>
                              当前记录已到修订 {text(node.revision)}
                              ，草稿仍基于旧修订。请先核对新内容和来源；不会自动覆盖。
                            </p>
                            <button
                              type="button"
                              disabled={readBusy}
                              onClick={() => {
                                if (!readBusy && editable)
                                  updateDraft({ expectedRevision: revisionOf(node)! });
                              }}
                            >
                              保留草稿，按当前修订重新确认
                            </button>
                          </div>
                        )}
                        <small>
                          草稿基于修订 {text(draft.expectedRevision)}；保存发送
                          expectedRevision。冲突或失败保留草稿，不自动覆盖外部版本。切换检查会保留本面板中的草稿；关闭面板后不保留。
                        </small>
                        <button
                          type="submit"
                          className="primary"
                          disabled={
                            readBusy ||
                            !editable ||
                            !dirty ||
                            draft.expectedRevision !== revisionOf(node) ||
                            !draft.content.trim() ||
                            !draft.reason.trim()
                          }
                        >
                          保存人工纠错
                        </button>
                      </form>
                    )}
                    <div className="help">
                      <strong>遗忘范围：所选派生认知及后端声明的关联派生记录</strong>
                      <p>
                        不请求删除笔记原件、手机数据或其他备份；实际删除
                        ID、来源是否删除与范围以回执为准。所选草稿也会丢弃。
                      </p>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={eraseConfirmed}
                          disabled={busy || !editable}
                          onChange={(event) => setEraseConfirmed(event.target.checked)}
                        />
                        我确认遗忘所选记录 {id}，并理解此操作可能无法撤销
                      </label>
                      <button
                        type="button"
                        className="danger"
                        disabled={readBusy || !editable || !eraseConfirmed}
                        onClick={() => void forget()}
                      >
                        确认遗忘所选认知
                      </button>
                    </div>
                  </details>
                </>
              )}
              {mutationArea === 'node' && errors.mutation && (
                <p className="error" role="alert">
                  {errors.mutation}
                </p>
              )}
              {mutationArea === 'node' && loading.mutation && (
                <p role="status">正在等待后端操作回执，请勿重复提交…</p>
              )}
            </section>
          </div>
          <section aria-label="兴趣与冲突">
            <h2>兴趣与证据积累</h2>
            <small>根据日常经历整理的兴趣倾向，分数和天数仅供参考。</small>
            {!interests.length ? (
              <p className="empty">暂无兴趣记录。</p>
            ) : (
              <div className="rows">
                {interests.map((interest, index) => (
                  <article className="row" key={index}>
                    <div className="rowtext">
                      <strong>{text(interest?.topic)}</strong>
                      <p>
                        {interest?.state === 'stable'
                          ? '稳定（后端判断）'
                          : interest?.state === 'emerging'
                            ? '萌芽中'
                            : '状态未知'}{' '}
                        · 分数 {score(interest?.score)} · 证据天数 {number(interest?.days)}
                      </p>
                      <small>来源 ID：{sources(interest?.sourceIds)}</small>
                    </div>
                  </article>
                ))}
              </div>
            )}
            <details>
              <summary>可选建议（{suggestions.length}）</summary>
              {!suggestions.length ? (
                <p>没有返回建议。</p>
              ) : (
                suggestions.map((suggestion, index) => (
                  <div key={index}>
                    <h3>{text(suggestion?.title)}</h3>
                    <p className="prose">{text(suggestion?.reason)}</p>
                    <small>来源 ID：{sources(suggestion?.sourceIds)}</small>
                  </div>
                ))
              )}
            </details>
            <h3>冲突线索</h3>
            {conflicts.length ? (
              <pre>{plain(conflicts)}</pre>
            ) : (
              <p className="muted">当前回执未提供冲突线索；不代表已检查全部记忆或不存在冲突。</p>
            )}
          </section>
          <section>
            <details>
              <summary>高级：检查、索引与人工反思</summary>
              <p className="help">
                重建本地索引只刷新本地向量；人工反思会消耗模型配额，用来重新整理已有记忆。
              </p>
              {list(status?.reviewNeeded).length > 0 && (
                <section className="group">
                  <h3>来源变化，需重新理解</h3>
                  <p className="help">
                    这些旧推断不再参与日常联想，原记录和来源还留着，可以在这里核对或更正（最多显示 20 条）。
                  </p>
                  {list(status?.reviewNeeded).map((node) => (
                    <div className="stack" key={node.id}>
                      <p>{text(node.text)}</p>
                      <button
                        type="button"
                        disabled={busy || !!loading.detail}
                        onClick={() => void inspect(node)}
                      >
                        检查待重看认知 {text(node.id)}
                      </button>
                    </div>
                  ))}
                </section>
              )}
              {list(status?.lastInfluence?.ids).length > 0 && (
                <details>
                  <summary>最近决策提到的记忆</summary>
                  <p>{text(status?.lastInfluence?.at)}</p>
                  {list(status?.lastInfluence?.ids).map((id) => (
                    <button
                      key={String(id)}
                      type="button"
                      disabled={busy || !!loading.detail}
                      onClick={() => void inspect({ id })}
                    >
                      检查引用 {text(id)}
                    </button>
                  ))}
                </details>
              )}
              <details>
                <summary>记忆查证与自我迭代</summary>
                <div className="controls">
                  <button
                    type="button"
                    disabled={readBusy}
                    onClick={() =>
                      void run('status', async (valid) => {
                        const [memoryAgent, evolution, selfIteration] = await Promise.all([
                          rpc('memory-agent-status'),
                          rpc('evolution-status'),
                          rpc('self-iteration-status'),
                        ]);
                        if (valid()) setIterationState({ memoryAgent, evolution, selfIteration });
                      })
                    }
                  >
                    读取迭代状态
                  </button>
                  <button
                    type="button"
                    disabled={readBusy}
                    onClick={() =>
                      void run('mutation', async (valid) => {
                        setMutationArea('advanced');
                        const evolution = await rpc('evolution-reflect');
                        if (valid()) {
                          setIterationState((prev) => ({
                            memoryAgent: prev?.memoryAgent ?? null,
                            evolution,
                            selfIteration: prev?.selfIteration ?? null,
                          }));
                          notify('已完成自我反思与策略本更新。');
                        }
                      })
                    }
                  >
                    触发自我反思
                  </button>
                  <button
                    type="button"
                    disabled={readBusy}
                    onClick={() =>
                      void run('mutation', async (valid) => {
                        setMutationArea('advanced');
                        await rpc('self-iteration-analyze');
                        const selfIteration = await rpc('self-iteration-status');
                        if (valid()) {
                          setIterationState((prev) => ({
                            memoryAgent: prev?.memoryAgent ?? null,
                            evolution: prev?.evolution ?? null,
                            selfIteration,
                          }));
                          notify('已完成运行痛点分析与提案起草。');
                        }
                      })
                    }
                  >
                    分析系统痛点
                  </button>
                </div>
                {iterationState && (
                  <>
                    <p>
                      记忆查证：{number(iterationState.memoryAgent?.totalRuns)} 次运行 /{' '}
                      {number(iterationState.memoryAgent?.deliveredTurns)} 次有效送达 / 采用率{' '}
                      {iterationState.memoryAgent?.adoptionRate == null
                        ? '—'
                        : `${Math.round(Number(iterationState.memoryAgent.adoptionRate) * 100)}%`}
                    </p>
                    {list(iterationState.evolution?.history).length > 0 && (
                      <div>
                        <h4>策略本演化版本</h4>
                        {list(iterationState.evolution?.history)
                          .slice(0, 5)
                          .map((h: RecordValue) => (
                            <div key={String(h.revision)} className="controls">
                              <span>
                                v{number(h.revision)} · {text(h.actor)} · {text(h.diff)}
                              </span>
                              <button
                                type="button"
                                disabled={readBusy}
                                onClick={() =>
                                  void run('mutation', async (valid) => {
                                    setMutationArea('advanced');
                                    await rpc('evolution-rollback', { revision: h.revision });
                                    const evolution = await rpc('evolution-status');
                                    if (valid()) {
                                      setIterationState((prev) =>
                                        prev ? { ...prev, evolution } : prev,
                                      );
                                      notify(`已回滚策略本至 v${h.revision}。`);
                                    }
                                  })
                                }
                              >
                                回滚到此版
                              </button>
                            </div>
                          ))}
                      </div>
                    )}
                    {list(iterationState.selfIteration?.proposals).length > 0 && (
                      <div>
                        <h4>系统自迭代提案</h4>
                        {list(iterationState.selfIteration?.proposals)
                          .slice(0, 5)
                          .map((p: RecordValue) => (
                            <div key={String(p.id)}>
                              <p>
                                [{text(p.status)}] {text(p.title)}（{text(p.category)}）
                              </p>
                              <div className="controls">
                                {p.status === 'proposed' && (
                                  <button
                                    type="button"
                                    disabled={readBusy}
                                    onClick={() =>
                                      void run('mutation', async (valid) => {
                                        setMutationArea('advanced');
                                        await rpc('self-iteration-verify', { id: p.id });
                                        const selfIteration = await rpc('self-iteration-status');
                                        if (valid()) {
                                          setIterationState((prev) =>
                                            prev ? { ...prev, selfIteration } : prev,
                                          );
                                          notify(`提案 ${p.id} 预检通过。`);
                                        }
                                      })
                                    }
                                  >
                                    预检补丁
                                  </button>
                                )}
                                {p.status === 'verified' && (
                                  <button
                                    type="button"
                                    disabled={readBusy}
                                    onClick={() =>
                                      void run('mutation', async (valid) => {
                                        setMutationArea('advanced');
                                        await rpc('self-iteration-apply', {
                                          id: p.id,
                                          confirm: true,
                                        });
                                        const selfIteration = await rpc('self-iteration-status');
                                        if (valid()) {
                                          setIterationState((prev) =>
                                            prev ? { ...prev, selfIteration } : prev,
                                          );
                                          notify(`提案 ${p.id} 已应用并通过测试。`);
                                        }
                                      })
                                    }
                                  >
                                    确认应用并验证
                                  </button>
                                )}
                                {p.status === 'applied' && (
                                  <button
                                    type="button"
                                    disabled={readBusy}
                                    onClick={() =>
                                      void run('mutation', async (valid) => {
                                        setMutationArea('advanced');
                                        await rpc('self-iteration-rollback', { id: p.id });
                                        const selfIteration = await rpc('self-iteration-status');
                                        if (valid()) {
                                          setIterationState((prev) =>
                                            prev ? { ...prev, selfIteration } : prev,
                                          );
                                          notify(`已回滚提案 ${p.id} 的代码变更。`);
                                        }
                                      })
                                    }
                                  >
                                    回滚补丁
                                  </button>
                                )}
                              </div>
                            </div>
                          ))}
                      </div>
                    )}
                  </>
                )}
              </details>
              <details>
                <summary>最近状态原始回执（纯文本）</summary>
                <pre>{status ? plain(status) : '尚未读取'}</pre>
              </details>
              <div className="controls">
                <button type="button" disabled={readBusy} onClick={() => void rebuild()}>
                  重建本地索引（不唤醒手机）
                </button>
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={reviewConfirmed}
                  disabled={busy}
                  onChange={(event) => setReviewConfirmed(event.target.checked)}
                />
                我明确请求一次人工反思，理解会使用模型预算并可能修订派生认知
              </label>
              <button
                type="button"
                disabled={readBusy || !reviewConfirmed}
                onClick={() => void reflect()}
              >
                请求一次人工反思（使用模型预算）
              </button>
              {review && (
                <>
                  <h3>最近反思回执</h3>
                  <pre>{plain(review)}</pre>
                </>
              )}
              {mutationArea === 'advanced' && errors.mutation && (
                <p className="error" role="alert">
                  {errors.mutation}
                </p>
              )}
              {mutationArea === 'advanced' && loading.mutation && (
                <p role="status">正在等待后端操作回执，请勿重复提交…</p>
              )}
              <small>操作后请刷新状态查看变化。</small>
            </details>
          </section>
        </div>
      </details>
    </div>
  );
}
