import React, { useEffect, useRef, useState } from 'react';
import { requestConfirm } from './confirm-dialog.js';
type Rpc = (method: string, payload?: any) => Promise<any>;
const types: Record<string, string> = {
  semantic: '知识与事实',
  episodic: '经历',
  procedural: '操作经验',
  interest: '兴趣',
  goal: '目标',
};
const evidenceNames: Record<string, string> = {
  owner: '用户明确表达',
  observation: '实际观察',
  command: '执行记录',
  inference: '推测',
  summary: '整理摘要',
  legacy: '历史来源',
};

export function MemoryRecordEditor({
  rpc,
  id,
  revision,
  disabled = false,
  onChanged,
  onDirty,
}: {
  rpc: Rpc;
  id?: string;
  revision?: number;
  disabled?: boolean;
  onChanged?: (deleted?: string[]) => void;
  onDirty?: (value: boolean) => void;
}) {
  const [detail, setDetail] = useState<any>(null),
    [latest, setLatest] = useState<any>(null),
    [content, setContent] = useState(''),
    [reason, setReason] = useState(''),
    [action, setAction] = useState('CORRECT'),
    [type, setType] = useState('semantic'),
    [importance, setImportance] = useState(0.6),
    [occurredAt, setOccurredAt] = useState(''),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false);
  const dirty = useRef(false),
    operation = useRef(''),
    selection = useRef(id);
  const markDirty = () => {
    dirty.current = true;
    operation.current = '';
    onDirty?.(true);
  };
  useEffect(() => {
    let active = true;
    if (!id) return;
    void rpc('memory-read', { id, limit: 20 })
      .then((result) => {
        if (!active) return;
        if (dirty.current && selection.current === id) {
          if (result.record.revision !== detail?.record.revision) setLatest(result);
          return;
        }
        selection.current = id;
        setDetail(result);
        setContent(result.record.content);
        setImportance(result.record.importance);
        setOccurredAt(result.record.occurredAt?.slice(0, 10) ?? '');
        setError('');
      })
      .catch((error) => {
        if (active) setError(String(error));
      });
    return () => {
      active = false;
    };
  }, [rpc, id, revision]);
  const changed = () => {
    dirty.current = false;
    onDirty?.(false);
    operation.current = '';
  };
  const run = async (task: () => Promise<void>) => {
    if (busy || disabled) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await task();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      operation.current ||= crypto.randomUUID();
      const result = await rpc('memory-write', {
        id: detail?.record.id,
        action: detail ? action : 'ADD',
        type,
        content,
        importance,
        confidence: detail?.record.confidence ?? 0.85,
        expectedRevision: detail?.record.revision,
        occurredAt: occurredAt || null,
        reason,
        operationId: operation.current,
      });
      setDetail(result);
      setLatest(null);
      setContent(result.record.content);
      setReason('');
      changed();
      setNotice(result.syncPending ? '记忆已保存，Markdown同步待处理。' : '记忆已保存。');
      onChanged?.();
    });
  const archive = () =>
    run(async () => {
      const result = await rpc('memory-archive', {
        id: detail.record.id,
        archived: detail.record.status !== 'archived',
        expectedRevision: detail.record.revision,
        operationId: crypto.randomUUID(),
        reason: '主人调整归档状态',
      });
      setDetail(result);
      changed();
      setNotice(result.record.status === 'archived' ? '已归档。' : '已恢复。');
      onChanged?.();
    });
  const erase = () => {
    void requestConfirm('删除这条记忆及依赖它的认知？独立人工笔记与历史备份不会一并删除。').then(
      (ok) => {
        if (!ok) return;
        void run(async () => {
          const result = await rpc('memory-delete', {
            id: detail.record.id,
            expectedRevision: detail.record.revision,
            confirmed: true,
          });
          setContent('');
          setReason('');
          setDetail(null);
          changed();
          setNotice('已删除所选记忆。');
          onChanged?.(result.deletedIds);
        });
      },
    );
  };
  return (
    <div className="memory-editor" aria-label="长期记忆修订">
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="feedback" role="status">
          {notice}
        </p>
      )}
      {id && !detail && !error ? (
        <p role="status">正在读取记忆…</p>
      ) : (
        <>
          {detail && (
            <>
              <div className="metrics">
                <div>
                  <span>类型</span>
                  <strong>{types[detail.record.type]}</strong>
                </div>
                <div>
                  <span>状态</span>
                  <strong>{detail.record.status === 'archived' ? '已归档' : '当前记忆'}</strong>
                </div>
                <div>
                  <span>修订</span>
                  <strong>{detail.record.revision}</strong>
                </div>
              </div>
              <small>
                记忆 ID：{detail.record.id}
                <br />
                发生：{detail.record.occurredAt ?? '未明确'} · 记录：{detail.record.recordedAt} ·
                修改：{detail.record.updatedAt}
                <br />
                性质：{evidenceNames[detail.record.sourceKind]} · 置信度：{detail.record.confidence}
              </small>
            </>
          )}
          {latest && (
            <div className="help">
              <p>已有新的修订，草稿已保留。</p>
              <p className="prose">{latest.record.content}</p>
              <button
                disabled={busy || disabled}
                onClick={() => {
                  setDetail(latest);
                  setLatest(null);
                }}
              >
                保留草稿，按此修订继续
              </button>
            </div>
          )}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            {detail ? (
              <label>
                更新方式
                <select
                  aria-label="记忆更新方式"
                  value={action}
                  disabled={busy || disabled}
                  onChange={(event) => {
                    setAction(event.target.value);
                    markDirty();
                  }}
                >
                  <option value="CORRECT">纠正过去的错误</option>
                  <option value="UPDATE">事实发生了变化</option>
                  <option value="REINFORCE">新的独立证据确认</option>
                </select>
              </label>
            ) : (
              <label>
                记忆类型
                <select
                  aria-label="新增记忆类型"
                  value={type}
                  onChange={(event) => {
                    setType(event.target.value);
                    markDirty();
                  }}
                >
                  {Object.entries(types).map(([key, label]) => (
                    <option value={key} key={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              记忆正文
              <textarea
                aria-label="记忆正文"
                rows={5}
                required
                maxLength={3000}
                value={content}
                disabled={busy || disabled || (action === 'REINFORCE' && !!detail)}
                onChange={(event) => {
                  setContent(event.target.value);
                  markDirty();
                }}
              />
            </label>
            <label>
              本次更新的原始依据
              <textarea
                aria-label="本次更新的原始依据"
                rows={2}
                required
                maxLength={2000}
                value={reason}
                disabled={busy || disabled}
                onChange={(event) => {
                  setReason(event.target.value);
                  markDirty();
                }}
              />
            </label>
            <div className="formgrid">
              <label>
                重要性
                <input
                  type="number"
                  min={0}
                  max={1}
                  step={0.05}
                  value={importance}
                  disabled={busy || disabled}
                  onChange={(event) => {
                    setImportance(Number(event.target.value));
                    markDirty();
                  }}
                />
              </label>
              <label>
                发生日期（可留空）
                <input
                  type="date"
                  value={occurredAt}
                  disabled={busy || disabled}
                  onChange={(event) => {
                    setOccurredAt(event.target.value);
                    markDirty();
                  }}
                />
              </label>
            </div>
            <button
              className="primary"
              disabled={busy || disabled || !content.trim() || !reason.trim() || !!latest}
            >
              保存记忆
            </button>
          </form>
          {detail && (
            <>
              <div className="controls">
                <button disabled={busy || disabled} onClick={() => void archive()}>
                  {detail.record.status === 'archived' ? '恢复记忆' : '归档记忆'}
                </button>
                <button className="danger" disabled={busy || disabled} onClick={erase}>
                  删除这条记忆
                </button>
              </div>
              <details>
                <summary>原始依据（{detail.evidenceTotal ?? detail.evidence.length}）</summary>
                {detail.evidence.map((item: any) => (
                  <article className="row" key={item.sourceId}>
                    <strong>{evidenceNames[item.kind] ?? item.kind}</strong>
                    <p className="prose">{item.text}</p>
                    <small>
                      {item.sourceId} · {item.occurredAt ?? '发生时间未明确'} · 记录于{' '}
                      {item.recordedAt}
                    </small>
                  </article>
                ))}
                {detail.evidenceTotal > detail.evidence.length && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const next = await rpc('memory-read', {
                          id: detail.record.id,
                          offset: detail.evidence.length,
                          limit: 20,
                        });
                        setDetail((current: any) => ({
                          ...current,
                          evidence: [...current.evidence, ...next.evidence],
                        }));
                      })
                    }
                  >
                    读取更多依据
                  </button>
                )}
              </details>
              <details>
                <summary>修改历史（{detail.historyTotal ?? detail.history.length}）</summary>
                {detail.history.map((item: any) => (
                  <article className="row" key={item.revision}>
                    <strong>
                      修订 {item.revision} ·{' '}
                      {
                        (
                          {
                            ADD: '首次记录',
                            UPDATE: '事实变化',
                            CORRECT: '纠错',
                            REINFORCE: '独立证据强化',
                            ARCHIVE: '归档',
                            RESTORE: '恢复',
                          } as any
                        )[item.operation]
                      }
                    </strong>
                    <p className="prose">{item.snapshot.content}</p>
                    <small>
                      {item.recordedAt} · {item.actor}
                    </small>
                  </article>
                ))}
                {detail.historyTotal > detail.history.length && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const next = await rpc('memory-read', {
                          id: detail.record.id,
                          offset: detail.history.length,
                          limit: 20,
                        });
                        setDetail((current: any) => ({
                          ...current,
                          history: [...current.history, ...next.history],
                        }));
                      })
                    }
                  >
                    读取更早历史
                  </button>
                )}
              </details>
            </>
          )}
        </>
      )}
    </div>
  );
}

export function MemoryMaintenance({
  rpc,
  disabled = false,
  onChanged,
}: {
  rpc: Rpc;
  disabled?: boolean;
  onChanged: (ids?: string[]) => void;
}) {
  const [opened, setOpened] = useState(false),
    [records, setRecords] = useState<any[]>([]),
    [status, setStatus] = useState('active'),
    [query, setQuery] = useState(''),
    [offset, setOffset] = useState(0),
    [selected, setSelected] = useState<string | undefined>(),
    [adding, setAdding] = useState(false),
    [dirty, setDirty] = useState(false),
    [metrics, setMetrics] = useState<any>(null),
    [grants, setGrants] = useState<any[]>([]),
    [created, setCreated] = useState<any>(null),
    [name, setName] = useState(''),
    [write, setWrite] = useState(false),
    [remove, setRemove] = useState(false),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [topic, setTopic] = useState(''),
    [topicSource, setTopicSource] = useState('');
  const request = useRef(0);
  const load = async () => {
    const version = ++request.current;
    const [list, stats, access] = await Promise.all([
      rpc('memory-list', { query, status, offset, limit: 40 }),
      rpc('memory-metrics'),
      rpc('memory-access-list'),
    ]);
    if (version === request.current) {
      setRecords(list);
      setMetrics(stats);
      setGrants(access);
    }
  };
  useEffect(() => {
    if (!opened) return;
    let active = true;
    void load().catch((error) => {
      if (active) setError(String(error));
    });
    return () => {
      active = false;
      ++request.current;
    };
  }, [opened, rpc, status, offset]);
  const run = async (task: () => Promise<void>) => {
    if (busy || disabled) return;
    setBusy(true);
    setError('');
    try {
      await task();
    } catch (error) {
      setError(String(error));
    } finally {
      setBusy(false);
    }
  };
  const choose = (id?: string) => {
    const apply = () => {
      setSelected(id);
      setAdding(!id);
      setDirty(false);
    };
    if (dirty) {
      void requestConfirm('当前修改还未保存，切换记忆会放弃草稿。继续？').then((ok) => {
        if (ok) apply();
      });
      return;
    }
    apply();
  };
  const changed = (ids?: string[]) => {
    if (ids?.length) {
      setSelected(undefined);
      setAdding(false);
    }
    onChanged(ids);
    void run(load);
  };
  return (
    <details
      className="cognition-inspector"
      onToggle={(event) => setOpened(event.currentTarget.open)}
    >
      <summary>记忆维护与工具访问</summary>
      {opened && (
        <div className="stack" style={{ padding: '16px 0' }}>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <section>
            <h2>长期记忆管理</h2>
            <form
              className="controls"
              onSubmit={(event) => {
                event.preventDefault();
                if (offset) setOffset(0);
                else void run(load);
              }}
            >
              <label>
                查找记忆
                <input value={query} onChange={(event) => setQuery(event.target.value)} />
              </label>
              <label>
                记忆状态
                <select
                  aria-label="记忆管理状态"
                  value={status}
                  onChange={(event) => {
                    setStatus(event.target.value);
                    setOffset(0);
                  }}
                >
                  <option value="active">当前记忆</option>
                  <option value="archived">已归档</option>
                  <option value="all">全部记录</option>
                </select>
              </label>
              <button disabled={busy || disabled}>查找</button>
              <button type="button" disabled={disabled} onClick={() => choose()}>
                新增记忆
              </button>
            </form>
            <div className="grid">
              <div className="memory-record-list" style={{ maxHeight: 480, overflow: 'auto' }}>
                {records.map((record) => (
                  <button
                    style={{ display: 'block', width: '100%', textAlign: 'left', marginBottom: 6 }}
                    key={record.id}
                    disabled={disabled}
                    aria-pressed={selected === record.id}
                    onClick={() => choose(record.id)}
                  >
                    <small>
                      {types[record.type]} · 修订 {record.revision}
                    </small>
                    {record.content.slice(0, 90)}
                  </button>
                ))}
                {!records.length && <p className="empty">暂无符合条件的记忆。</p>}
              </div>
              <div>
                {selected || adding ? (
                  <MemoryRecordEditor
                    key={selected ?? 'new'}
                    rpc={rpc}
                    id={selected}
                    disabled={disabled}
                    onChanged={changed}
                    onDirty={setDirty}
                  />
                ) : (
                  <p className="empty">选择一条记忆。</p>
                )}
              </div>
            </div>
            <div className="controls">
              <button
                disabled={busy || offset === 0}
                onClick={() => setOffset(Math.max(0, offset - 40))}
              >
                上一页
              </button>
              <span>第 {Math.floor(offset / 40) + 1} 页</span>
              <button disabled={busy || records.length < 40} onClick={() => setOffset(offset + 40)}>
                下一页
              </button>
            </div>
          </section>
          <section>
            <h2>主题与关联</h2>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void run(async () => {
                  await rpc('memory-topic-link', {
                    title: topic,
                    sources: topicSource.split(/\s+/).filter(Boolean),
                  });
                  setTopic('');
                  setTopicSource('');
                  onChanged();
                  await load();
                });
              }}
            >
              <div className="formgrid">
                <label>
                  主题名称
                  <input
                    required
                    maxLength={80}
                    value={topic}
                    onChange={(event) => setTopic(event.target.value)}
                  />
                </label>
                <label>
                  来源记忆 ID
                  <input
                    required
                    value={topicSource}
                    onChange={(event) => setTopicSource(event.target.value)}
                    placeholder="memory:… 或图谱节点 ID"
                  />
                </label>
              </div>
              <button disabled={busy || disabled}>保存关联</button>
            </form>
          </section>
          <section>
            <h2>整理与检索</h2>
            <p>
              {metrics?.syncPending ? 'Markdown同步待处理' : 'Markdown同步状态正常'} · 待处理整理{' '}
              {metrics?.jobs?.length ?? '…'} 项
            </p>
            <button
              disabled={busy || disabled}
              onClick={() =>
                void run(async () => {
                  await rpc('memory-recover');
                  await load();
                  onChanged();
                })
              }
            >
              恢复检查点并同步
            </button>
            <details>
              <summary>性能与任务记录</summary>
              <pre>{JSON.stringify(metrics, null, 2)}</pre>
            </details>
          </section>
          <section>
            <h2>外部工具授权</h2>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const submitGrant = () =>
                  void run(async () => {
                    setCreated(
                      await rpc('memory-access-create', {
                        name,
                        scopes: [
                          'read',
                          ...(write ? ['write'] : []),
                          ...(remove ? ['delete'] : []),
                        ],
                        days: 7,
                      }),
                    );
                    await load();
                  });
                if (remove) {
                  void requestConfirm('允许此客户端删除指定记忆及其关联派生？').then((ok) => {
                    if (ok) submitGrant();
                  });
                  return;
                }
                submitGrant();
              }}
            >
              <label>
                客户端名称
                <input
                  required
                  maxLength={120}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="例如 Codex"
                />
              </label>
              <div className="controls">
                <label className="check">
                  <input type="checkbox" checked disabled />
                  读取记忆
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={write}
                    onChange={(event) => setWrite(event.target.checked)}
                  />
                  写入与修订
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={remove}
                    onChange={(event) => setRemove(event.target.checked)}
                  />
                  删除记忆
                </label>
                <button disabled={busy || disabled}>创建七天授权</button>
              </div>
            </form>
            {created && (
              <div className="help">
                <strong>连接配置</strong>
                <small>令牌仅此次显示，请妥善保存。</small>
                <pre>
                  {JSON.stringify(
                    {
                      mcpServers: {
                        'phone-life-memory': {
                          command: created.command,
                          args: [created.script],
                          env: {
                            PHONE_LIFE_MEMORY_URL: location.origin,
                            PHONE_LIFE_MEMORY_TOKEN: created.token,
                          },
                        },
                      },
                    },
                    null,
                    2,
                  )}
                </pre>
                <button onClick={() => setCreated(null)}>隐藏令牌</button>
              </div>
            )}
            {grants.map((grant) => (
              <article className="row" key={grant.id}>
                <strong>{grant.name}</strong>
                <p>
                  {grant.scopes
                    .map(
                      (scope: string) =>
                        (({ read: '读取', write: '写入', delete: '删除' }) as any)[scope],
                    )
                    .join('、')}{' '}
                  · {grant.revokedAt ? '已撤销' : '到期 ' + grant.expiresAt}
                </p>
                {!grant.revokedAt && (
                  <button
                    disabled={busy || disabled}
                    onClick={() =>
                      void run(async () => {
                        await rpc('memory-access-revoke', { id: grant.id });
                        if (created?.id === grant.id) setCreated(null);
                        await load();
                      })
                    }
                  >
                    撤销授权
                  </button>
                )}
              </article>
            ))}
          </section>
        </div>
      )}
    </details>
  );
}
