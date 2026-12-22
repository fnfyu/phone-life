import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookHeart,
  BookMarked,
  Compass,
  Edit3,
  FileText,
  Film,
  Lightbulb,
  PenLine,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { humanDateTime } from './client-format.js';
import type { Rpc } from './settings-rpc.js';

type NotebookDocument = {
  path: string;
  title: string;
  category: string;
  updatedAt: string;
  revision: number | string;
  content?: string;
  excerpt?: string;
};

type CategoryMeta = {
  label: string;
  color: string;
  icon: LucideIcon;
};

const CATEGORY_MAP: Record<string, CategoryMeta> = {
  memories: { label: '生活印象', color: '#34f5c5', icon: Sparkles },
  experiences: { label: '经历故事', color: '#38bdf8', icon: Compass },
  journal: { label: '随笔日记', color: '#fb7185', icon: BookHeart },
  plans: { label: '未来打算', color: '#fbbf24', icon: Lightbulb },
  procedural: { label: '经验心得', color: '#a78bfa', icon: BookMarked },
  knowledge: { label: '知识笔记', color: '#60a5fa', icon: BookMarked },
  people: { label: '身边的人', color: '#34d399', icon: Users },
  media: { label: '影音印象', color: '#f472b6', icon: Film },
  user: { label: '我的补充', color: '#fb923c', icon: PenLine },
  notes: { label: '零星手记', color: '#94a3b8', icon: FileText },
};

function categoryMeta(category: string): CategoryMeta {
  const key = (category || 'notes').toLowerCase();
  return (
    CATEGORY_MAP[key] ?? {
      label: category || '手记',
      color: '#64748b',
      icon: FileText,
    }
  );
}

/** 纯 React 安全渲染行内加粗与行内代码，绝不使用 dangerouslySetInnerHTML */
function renderInlineText(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code className="nb-inline-code" key={index}>
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={index}>{part}</React.Fragment>;
  });
}

/** 纯 React 安全 Markdown 精排阅读器 */
function MarkdownReader({ content }: { content: string }) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    if (/^---+$/.test(trimmed) || /^\*\*\*+$/.test(trimmed)) {
      blocks.push(<hr className="nb-hr" key={i} />);
      i++;
      continue;
    }

    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      const body = renderInlineText(heading[2]);
      if (level === 1) blocks.push(<h2 className="nb-h1" key={i}>{body}</h2>);
      else if (level === 2) blocks.push(<h3 className="nb-h2" key={i}>{body}</h3>);
      else blocks.push(<h4 className="nb-h3" key={i}>{body}</h4>);
      i++;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      const start = i;
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push(
        <blockquote className="nb-quote" key={start}>
          {quoteLines.map((line, idx) => (
            <p key={idx}>{renderInlineText(line)}</p>
          ))}
        </blockquote>,
      );
      continue;
    }

    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      const start = i;
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul className="nb-list" key={start}>
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineText(item)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      const start = i;
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      blocks.push(
        <ol className="nb-list ordered" key={start}>
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineText(item)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    const paraLines: string[] = [];
    const start = i;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4}\s+|[-*•]\s+|\d+\.\s+|>|---+$|\*\*\*+$)/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    blocks.push(
      <p className="nb-para" key={start}>
        {renderInlineText(paraLines.join('\n'))}
      </p>,
    );
  }

  return <div className="nb-reader-body">{blocks}</div>;
}

export function useNotebookWorkspace({
  active,
  rpc,
  busy,
  run,
  setNotice,
}: {
  active: boolean;
  rpc: Rpc;
  busy: boolean;
  run: (fn: () => Promise<any>) => Promise<any>;
  setNotice: (message: string) => void;
}) {
  const [documents, setDocuments] = useState<NotebookDocument[]>([]);
  const [notebookQuery, setNotebookQuery] = useState('');
  const [listedQuery, setListedQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('');
  const [notebookError, setNotebookError] = useState('');
  const [note, setNote] = useState<NotebookDocument | null>(null);
  const [noteContent, setNoteContent] = useState('');
  const [savedNoteContent, setSavedNoteContent] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newNoteTitle, setNewNoteTitle] = useState('');
  const [newNoteBody, setNewNoteBody] = useState('');

  const notebookListRequest = useRef(0);
  const notebookReadRequest = useRef(0);

  const noteDirty =
    editing && !!note && (savedNoteContent === null || noteContent !== savedNoteContent);

  const mayReplaceNote = () =>
    !noteDirty || window.confirm('当前有未保存的编辑内容，切换后将丢弃这些改动。继续？');

  const loadNotebook = async (query: string, isActive: () => boolean = () => true) => {
    const request = ++notebookListRequest.current;
    try {
      const list = await rpc(
        query.trim() ? 'notebook-search' : 'notebook-list',
        query.trim() ? { query: query.trim() } : undefined,
      );
      if (isActive() && request === notebookListRequest.current) {
        setDocuments(Array.isArray(list) ? list : []);
        setListedQuery(query.trim());
        setNotebookError('');
      }
    } catch (e) {
      if (isActive() && request === notebookListRequest.current)
        setNotebookError(e instanceof Error ? e.message : String(e));
      throw e;
    }
  };

  const openNote = (document: NotebookDocument) => {
    if (busy || (note?.path === document.path && !creating) || !mayReplaceNote()) return;
    const request = ++notebookReadRequest.current;
    setCreating(false);
    setEditing(false);
    void run(async () => {
      try {
        const result = await rpc('notebook-read', { path: document.path });
        if (request !== notebookReadRequest.current) return;
        setNote(result);
        setNoteContent(result.content ?? '');
        setSavedNoteContent(result.content ?? '');
        setNotebookError('');
      } catch (e) {
        setNotebookError(e instanceof Error ? e.message : String(e));
        throw e;
      }
    });
  };

  const saveNote = () => {
    if (busy || !note || !noteDirty) return;
    const current = note;
    const content = noteContent;
    const selection = notebookReadRequest.current;
    const listRequest = notebookListRequest.current;
    void run(async () => {
      try {
        const saved = await rpc('notebook-save', {
          path: current.path,
          content,
          ...(savedNoteContent === null ? {} : { expectedRevision: current.revision }),
        });
        if (selection === notebookReadRequest.current) {
          setNote({ ...saved, content });
          setSavedNoteContent(content);
          setEditing(false);
          setNotebookError('');
        }
        setNotice('记忆已保存。');
      } catch (e) {
        setNotebookError(
          '保存失败或文件已被更新：' + (e instanceof Error ? e.message : String(e)),
        );
        throw e;
      }
      try {
        if (listRequest === notebookListRequest.current) await loadNotebook(listedQuery);
      } catch {
        /* 保持已保存的正文状态 */
      }
    });
  };

  const submitNewNote = (event: React.FormEvent) => {
    event.preventDefault();
    const title = newNoteTitle.trim();
    if (busy || !title) return;
    const content = `# ${title}\n\n${newNoteBody.trim()}`;
    const path = `user/${Date.now()}-${crypto.randomUUID()}.md`;
    const selection = ++notebookReadRequest.current;
    const listRequest = notebookListRequest.current;
    void run(async () => {
      const saved = await rpc('notebook-save', { path, content });
      if (selection === notebookReadRequest.current) {
        setNote({ ...saved, content });
        setNoteContent(content);
        setSavedNoteContent(content);
        setCreating(false);
        setEditing(false);
        setNewNoteTitle('');
        setNewNoteBody('');
        setNotebookError('');
      }
      setNotice('已新增这条长期记忆。');
      if (listRequest === notebookListRequest.current) await loadNotebook(listedQuery);
    });
  };

  useEffect(() => {
    if (!noteDirty) return;
    const protect = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [noteDirty]);

  const categoryStats = useMemo(() => {
    const counts = new Map<string, number>();
    for (const doc of documents) {
      const key = (doc.category || 'notes').toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([key, count]) => ({
        key,
        count,
        ratio: documents.length ? (count / documents.length) * 100 : 0,
        meta: categoryMeta(key),
      }));
  }, [documents]);

  const filteredDocuments = useMemo(() => {
    if (!selectedCategory) return documents;
    return documents.filter(
      (doc) => (doc.category || 'notes').toLowerCase() === selectedCategory,
    );
  }, [documents, selectedCategory]);

  const featuredDocs = useMemo(() => filteredDocuments.slice(0, 8), [filteredDocuments]);

  return {
    dirty: noteDirty,
    load: (isActive: () => boolean) => loadNotebook(listedQuery, isActive),
    view: active ? (
      <div className="stack nb-atlas">
        {/* 顶部可视化全景与检索 */}
        <section className="nb-overview-card">
          <div className="nb-head-row">
            <div className="heading-with-icon">
              <span className="icon-badge">
                <BookMarked size={17} />
              </span>
              <div>
                <h2>长期记忆全景</h2>
                <p className="muted nb-sub">
                  共收录 <strong>{documents.length}</strong> 篇记忆
                  {listedQuery ? ` · 搜索「${listedQuery}」` : ''}
                </p>
              </div>
            </div>

            <div className="nb-head-actions">
              <form
                className="nb-search-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!busy) void run(() => loadNotebook(notebookQuery));
                }}
              >
                <span className="nb-search-wrap">
                  <Search size={14} aria-hidden="true" />
                  <input
                    type="search"
                    placeholder="搜索记住的事、话题或关键词…"
                    disabled={busy}
                    value={notebookQuery}
                    onChange={(event) => setNotebookQuery(event.target.value)}
                  />
                  {notebookQuery && (
                    <button
                      type="button"
                      className="nb-clear-btn"
                      aria-label="清空搜索"
                      onClick={() => {
                        setNotebookQuery('');
                        if (listedQuery) void run(() => loadNotebook(''));
                      }}
                    >
                      <X size={13} />
                    </button>
                  )}
                </span>
                <button type="submit" className="ghost-btn small-btn" disabled={busy}>
                  搜索
                </button>
              </form>

              <button
                type="button"
                className="primary small-btn"
                disabled={busy}
                onClick={() => {
                  if (!mayReplaceNote()) return;
                  setCreating(true);
                  setEditing(false);
                }}
              >
                <Plus size={14} /> 记一条
              </button>
              <button
                type="button"
                className="ghost-btn small-btn"
                disabled={busy}
                title="刷新记忆"
                onClick={() => void run(() => loadNotebook(listedQuery))}
              >
                <RefreshCw size={14} className={busy ? 'spin' : ''} />
              </button>
            </div>
          </div>

          {/* 可视化彩色分布光谱条 */}
          {documents.length > 0 && (
            <>
              <div className="nb-spectrum-bar" aria-label="记忆分类占比分布">
                {categoryStats.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={
                      'nb-spectrum-seg' +
                      (selectedCategory && selectedCategory !== item.key ? ' dimmed' : '')
                    }
                    style={{
                      width: `${Math.max(4, item.ratio)}%`,
                      background: item.meta.color,
                    }}
                    title={`${item.meta.label}：${item.count} 篇 (${Math.round(item.ratio)}%)`}
                    onClick={() =>
                      setSelectedCategory((cur) => (cur === item.key ? '' : item.key))
                    }
                  />
                ))}
              </div>

              <div className="nb-category-chips" role="tablist" aria-label="按分类筛选记忆">
                <button
                  type="button"
                  className={'nb-cat-chip' + (!selectedCategory ? ' active' : '')}
                  onClick={() => setSelectedCategory('')}
                >
                  <span>全部</span>
                  <strong>{documents.length}</strong>
                </button>
                {categoryStats.map((item) => {
                  const Icon = item.meta.icon;
                  const isActive = selectedCategory === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      className={'nb-cat-chip' + (isActive ? ' active' : '')}
                      style={
                        isActive
                          ? {
                              borderColor: item.meta.color,
                              boxShadow: `0 0 18px color-mix(in srgb, ${item.meta.color} 28%, transparent)`,
                            }
                          : undefined
                      }
                      onClick={() => setSelectedCategory(isActive ? '' : item.key)}
                    >
                      <span
                        className="nb-cat-dot"
                        style={{ background: item.meta.color }}
                        aria-hidden="true"
                      />
                      <Icon size={13} aria-hidden="true" />
                      <span>{item.meta.label}</span>
                      <strong>{item.count}</strong>
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {notebookError && (
            <p className="error" role="alert" style={{ marginTop: 12, marginBottom: 0 }}>
              {notebookError}
            </p>
          )}
        </section>

        {/* 主体双栏：视觉卡片列表 + 沉浸式精排阅读 / 橱窗 */}
        <div className="nb-workspace-grid">
          <aside className="nb-rail" aria-label="记忆列表">
            {filteredDocuments.length === 0 ? (
              <div className="nb-empty-box">
                <Sparkles size={22} />
                <p>
                  {busy
                    ? '正在翻阅记忆…'
                    : listedQuery
                      ? '没有找到匹配的记忆'
                      : '这里还是空的。'}
                </p>
              </div>
            ) : (
              <div className="nb-card-list">
                {filteredDocuments.map((doc) => {
                  const meta = categoryMeta(doc.category);
                  const isSelected = !creating && note?.path === doc.path;
                  return (
                    <button
                      key={doc.path}
                      type="button"
                      className={'nb-doc-card' + (isSelected ? ' selected' : '')}
                      style={{ '--cat-color': meta.color } as React.CSSProperties}
                      disabled={busy}
                      onClick={() => openNote(doc)}
                    >
                      <div className="nb-doc-top">
                        <span className="nb-doc-badge">
                          <i style={{ background: meta.color }} />
                          {meta.label}
                        </span>
                        <time>{humanDateTime(doc.updatedAt, '')}</time>
                      </div>
                      <strong className="nb-doc-title">{doc.title || doc.path}</strong>
                      {doc.excerpt && <p className="nb-doc-excerpt">{doc.excerpt}</p>}
                    </button>
                  );
                })}
              </div>
            )}
          </aside>

          <section className="nb-stage" aria-label="记忆内容">
            {creating ? (
              <form className="nb-editor-form" onSubmit={submitNewNote}>
                <div className="nb-stage-head">
                  <div>
                    <span className="nb-stage-tag" style={{ color: '#fb923c' }}>
                      <PenLine size={13} /> 新增一条记忆
                    </span>
                    <h2>写下你想让她记住的事</h2>
                  </div>
                  <button
                    type="button"
                    className="ghost-btn small-btn"
                    onClick={() => setCreating(false)}
                  >
                    <X size={14} /> 取消
                  </button>
                </div>
                <label>
                  标题
                  <input
                    required
                    maxLength={160}
                    placeholder="例如：周末想去吃火锅、我的作息习惯…"
                    disabled={busy}
                    value={newNoteTitle}
                    onChange={(event) => setNewNoteTitle(event.target.value)}
                  />
                </label>
                <label>
                  内容（支持 Markdown）
                  <textarea
                    rows={12}
                    maxLength={180000}
                    placeholder="写下具体内容…"
                    disabled={busy}
                    value={newNoteBody}
                    onChange={(event) => setNewNoteBody(event.target.value)}
                  />
                </label>
                <div className="controls">
                  <button
                    type="submit"
                    className="primary"
                    disabled={busy || !newNoteTitle.trim()}
                  >
                    <Save size={14} /> 保存记忆
                  </button>
                </div>
              </form>
            ) : note ? (
              <div className="nb-article">
                <div className="nb-stage-head">
                  <div className="nb-stage-title-wrap">
                    {(() => {
                      const meta = categoryMeta(note.category);
                      const Icon = meta.icon;
                      return (
                        <span className="nb-stage-tag" style={{ color: meta.color }}>
                          <Icon size={13} /> {meta.label}
                        </span>
                      );
                    })()}
                    <h2>{note.title || '记忆正文'}</h2>
                    <small className="nb-stage-meta">
                      更新于 {humanDateTime(note.updatedAt, '刚刚')}
                    </small>
                  </div>

                  <div className="controls compact-controls">
                    {editing ? (
                      <>
                        <button
                          type="button"
                          className="ghost-btn small-btn"
                          disabled={busy}
                          onClick={() => {
                            setNoteContent(savedNoteContent ?? '');
                            setEditing(false);
                          }}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          className="primary small-btn"
                          disabled={busy || !noteDirty}
                          onClick={saveNote}
                        >
                          <Save size={14} /> 保存
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="ghost-btn small-btn"
                        disabled={busy}
                        onClick={() => setEditing(true)}
                      >
                        <Edit3 size={14} /> 编辑
                      </button>
                    )}
                  </div>
                </div>

                {editing ? (
                  <div className="nb-editor-wrap">
                    <textarea
                      className="nb-markdown-input"
                      rows={18}
                      maxLength={180000}
                      disabled={busy}
                      value={noteContent}
                      onChange={(event) => setNoteContent(event.target.value)}
                    />
                  </div>
                ) : (
                  <MarkdownReader content={savedNoteContent ?? ''} />
                )}
              </div>
            ) : (
              /* 未选择文档时：图形化记忆印象橱窗 */
              <div className="nb-showcase">
                <div className="nb-showcase-head">
                  <Sparkles size={18} />
                  <div>
                    <h3>最近留下的印象</h3>
                    <p className="muted">点开任意一张卡片，阅读她的完整回忆。</p>
                  </div>
                </div>
                {featuredDocs.length > 0 ? (
                  <div className="nb-mosaic">
                    {featuredDocs.map((doc, idx) => {
                      const meta = categoryMeta(doc.category);
                      const Icon = meta.icon;
                      return (
                        <button
                          key={doc.path}
                          type="button"
                          className={'nb-tile' + (idx === 0 || idx === 3 ? ' wide' : '')}
                          style={{ '--cat-color': meta.color } as React.CSSProperties}
                          onClick={() => openNote(doc)}
                        >
                          <div className="nb-tile-glow" aria-hidden="true" />
                          <div className="nb-tile-top">
                            <span className="nb-tile-icon" style={{ color: meta.color }}>
                              <Icon size={15} />
                            </span>
                            <span className="nb-tile-cat">{meta.label}</span>
                            <time>{humanDateTime(doc.updatedAt, '')}</time>
                          </div>
                          <strong>{doc.title || doc.path}</strong>
                          {doc.excerpt && <p>{doc.excerpt}</p>}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p className="empty">暂无可展示的记忆卡片。</p>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    ) : null,
  };
}
