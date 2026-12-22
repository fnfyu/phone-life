import React, { useEffect, useMemo, useRef, useState } from 'react';
import cytoscape, { type Core, type StylesheetJson } from 'cytoscape';
import {
  Compass,
  Maximize2,
  RefreshCw,
  Search,
  Shuffle,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { humanDateTime } from './client-format.js';
import type {
  CognitiveKind,
  MemoryGraphData,
  MemoryGraphNode,
} from './cognitive-types.js';

type Props = {
  rpc: (method: string, payload?: unknown) => Promise<any>;
  disabled?: boolean;
  revision?: number;
  erasedIds?: string[];
  selectedId?: string;
  onOpenRecord?: (node: MemoryGraphNode) => void;
};

const kinds: Record<CognitiveKind, string> = {
  episode: '经历',
  belief: '理解',
  person: '人物',
  note: '手记',
  procedure: '经验',
  interest: '兴趣',
  goal: '打算',
  topic: '主题',
};

const relations: Record<string, string> = {
  source: '源自',
  related: '相关联',
  causal: '因果脉络',
  'about-person': '相关人物',
  'about-topic': '同属主题',
  supersedes: '新理解',
  contradicts: '不同看法',
};

const DARK_PALETTE: Record<CognitiveKind, string> = {
  episode: '#60a5fa',
  belief: '#c084fc',
  person: '#34d399',
  note: '#22d3ee',
  procedure: '#fbbf24',
  interest: '#fb7185',
  goal: '#a3e635',
  topic: '#fb923c',
};

const LIGHT_PALETTE: Record<CognitiveKind, string> = {
  episode: '#2563eb',
  belief: '#7c3aed',
  person: '#059669',
  note: '#0891b2',
  procedure: '#d97706',
  interest: '#e11d48',
  goal: '#65a30d',
  topic: '#ea580c',
};

function isLightContainer(el: HTMLElement | null): boolean {
  if (!el) return false;
  const scheme = getComputedStyle(el).colorScheme;
  return scheme.includes('light') && !scheme.includes('dark');
}

function graphStyle(container: HTMLElement): StylesheetJson {
  const css = getComputedStyle(container);
  const color = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const light = isLightContainer(container);
  const textColor = color('--text', light ? '#1c2d27' : '#eef6fc');
  const bgColor = color('--bg-deep', light ? '#eae5d9' : '#050810');
  const accent = color('--accent', light ? '#0f766e' : '#34f5c5');
  const accentBright = color('--accent-bright', light ? '#14b8a6' : '#6dfce0');
  const edgeBase = light ? 'rgba(30, 52, 44, 0.24)' : 'rgba(148, 185, 226, 0.28)';
  const historyEdge = light ? '#d97706' : '#f59e0b';

  return [
    {
      selector: 'node',
      style: {
        'background-color': 'data(color)',
        'background-opacity': light ? 0.92 : 0.94,
        width: 'data(size)',
        height: 'data(size)',
        label: 'data(label)',
        color: textColor,
        'font-size': 'data(fontSize)',
        'font-weight': 500,
        'font-family': 'Segoe UI Variable, PingFang SC, Microsoft YaHei, sans-serif',
        'text-valign': 'bottom',
        'text-margin-y': 10,
        'text-max-width': '124px',
        'text-wrap': 'ellipsis',
        'text-outline-width': 2.5,
        'text-outline-color': bgColor,
        'text-outline-opacity': light ? 0.88 : 0.82,
        'min-zoomed-font-size': 9,
        'border-width': 2,
        'border-color': light ? '#ffffff' : 'rgba(255,255,255,0.42)',
        'border-opacity': light ? 0.9 : 0.65,
        'underlay-color': 'data(color)',
        'underlay-padding': 7,
        'underlay-opacity': light ? 0.14 : 0.22,
        'underlay-shape': 'ellipse',
        'overlay-opacity': 0,
        'transition-property': 'opacity, width, height, border-width, underlay-opacity',
        'transition-duration': 180,
      },
    },
    { selector: 'node[kind = "person"]', style: { shape: 'round-rectangle' } },
    { selector: 'node[kind = "procedure"]', style: { shape: 'diamond' } },
    { selector: 'node[kind = "goal"]', style: { shape: 'hexagon' } },
    {
      selector: 'edge',
      style: {
        width: 1.25,
        'line-color': edgeBase,
        'curve-style': 'bezier',
        opacity: light ? 0.68 : 0.56,
        'target-arrow-shape': 'none',
        'overlay-padding': 8,
        'overlay-opacity': 0,
        'transition-property': 'opacity, line-color, width',
        'transition-duration': 180,
      },
    },
    {
      selector: 'edge[kind = "source"]',
      style: {
        'target-arrow-shape': 'triangle',
        'target-arrow-color': edgeBase,
        'arrow-scale': 0.55,
      },
    },
    {
      selector: '.historical',
      style: {
        'line-style': 'dashed',
        'line-color': historyEdge,
        'target-arrow-color': historyEdge,
        opacity: 0.45,
      },
    },
    {
      selector: 'node.historical',
      style: {
        'border-style': 'dashed',
        'border-width': 2.5,
        'border-color': historyEdge,
      },
    },
    {
      selector: '.dimmed',
      style: {
        opacity: 0.12,
        'text-opacity': 0.12,
        'underlay-opacity': 0,
      },
    },
    {
      selector: 'node.neighbor',
      style: {
        opacity: 0.95,
        'underlay-opacity': light ? 0.22 : 0.34,
        'underlay-padding': 9,
      },
    },
    {
      selector: 'node.focused',
      style: {
        'border-width': 3.2,
        'border-color': light ? accent : '#ffffff',
        'border-opacity': 1,
        'underlay-color': accentBright,
        'underlay-padding': 13,
        'underlay-opacity': light ? 0.28 : 0.46,
        'font-weight': 700,
        'font-size': 13,
        'z-index': 30,
      },
    },
    {
      selector: 'edge.focused',
      style: {
        width: 2.3,
        'line-color': accentBright,
        'target-arrow-color': accentBright,
        opacity: 0.92,
        'z-index': 15,
      },
    },
  ];
}

export function MemoryGraph({
  rpc,
  disabled = false,
  revision = 0,
  erasedIds,
  selectedId: externalSelection,
}: Props) {
  const [data, setData] = useState<MemoryGraphData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [kind, setKind] = useState<CognitiveKind | ''>('');
  const [focus, setFocus] = useState('');
  const [isolated, setIsolated] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [themeTick, setThemeTick] = useState(0);
  const [selectedId, setSelectedId] = useState('');
  const [edgeId, setEdgeId] = useState('');

  const container = useRef<HTMLDivElement>(null);
  const graph = useRef<Core | null>(null);
  const chooseNode = useRef<(id: string) => void>(() => {});
  const chooseEdge = useRef<(id: string) => void>(() => {});
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  useEffect(() => {
    const onTheme = () => setThemeTick((v) => v + 1);
    window.addEventListener('phone-life-theme-change', onTheme);
    return () => window.removeEventListener('phone-life-theme-change', onTheme);
  }, []);

  useEffect(() => {
    setData(null);
    setSelectedId('');
    setEdgeId('');
  }, [rpc, revision, erasedIds]);

  useEffect(() => {
    if (disabled) return;
    let active = true;
    setLoading(true);
    setError('');
    void rpc('cognition-graph', {
      query: submitted,
      ...(kind ? { kind } : {}),
      ...(focus ? { focus } : {}),
      includeHistory: false,
    })
      .then((result: MemoryGraphData) => {
        if (!active) return;
        setData(result);
        setSelectedId((current) =>
          result.nodes.some((n) => n.id === current) ? current : '',
        );
        setEdgeId('');
      })
      .catch((err) => {
        if (active)
          setError('星图读取失败：' + (err instanceof Error ? err.message : String(err)));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [rpc, submitted, kind, focus, refresh, revision, erasedIds, disabled]);

  useEffect(() => {
    if (externalSelection) setSelectedId(externalSelection);
  }, [externalSelection]);

  const nodeMap = useMemo(
    () => new Map((data?.nodes ?? []).map((n) => [n.id, n])),
    [data],
  );

  const degreeMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const edge of data?.edges ?? []) {
      map.set(edge.source, (map.get(edge.source) ?? 0) + 1);
      map.set(edge.target, (map.get(edge.target) ?? 0) + 1);
    }
    return map;
  }, [data]);

  const visibleNodes = useMemo(
    () =>
      (data?.nodes ?? []).filter(
        (n) =>
          isolated ||
          !!submitted ||
          !!kind ||
          !!focus ||
          (degreeMap.get(n.id) ?? 0) > 0,
      ),
    [data, isolated, submitted, kind, focus, degreeMap],
  );

  const kindCounts = useMemo(() => {
    const counts = new Map<CognitiveKind, number>();
    for (const n of data?.nodes ?? []) {
      counts.set(n.kind, (counts.get(n.kind) ?? 0) + 1);
    }
    return counts;
  }, [data]);

  const highlightStars = useMemo(() => {
    return [...visibleNodes]
      .sort(
        (a, b) =>
          (degreeMap.get(b.id) ?? 0) * 2 +
          b.importance * 3 -
          ((degreeMap.get(a.id) ?? 0) * 2 + a.importance * 3),
      )
      .slice(0, 6);
  }, [visibleNodes, degreeMap]);

  const node = nodeMap.get(selectedId);
  const edge = data?.edges.find((e) => e.id === edgeId);
  const connections = useMemo(
    () =>
      (data?.edges ?? []).filter(
        (e) => e.source === selectedId || e.target === selectedId,
      ),
    [data, selectedId],
  );

  chooseNode.current = (id) => {
    if (disabledRef.current) return;
    setSelectedId(id);
    setEdgeId('');
  };
  chooseEdge.current = (id) => {
    if (disabledRef.current) return;
    setEdgeId(id);
    setSelectedId('');
  };

  useEffect(() => {
    if (!data || !container.current) return;
    const element = container.current;
    const light = isLightContainer(element);
    const palette = light ? LIGHT_PALETTE : DARK_PALETTE;
    const ids = new Set(visibleNodes.map((n) => n.id));

    const cy = cytoscape({
      container: element,
      elements: [
        ...visibleNodes.map((n) => {
          const deg = degreeMap.get(n.id) ?? 0;
          const size = Math.round(
            18 + Math.min(18, Math.log2(deg + 1) * 6.5) + n.importance * 12,
          );
          return {
            data: {
              ...n,
              label: n.label.slice(0, 20),
              size,
              fontSize: deg >= 3 || n.importance >= 0.75 ? 11.5 : 10.5,
              color: palette[n.kind] ?? palette.note,
            },
            classes: ['archived', 'superseded'].includes(n.status) ? 'historical' : '',
          };
        }),
        ...data.edges
          .filter((e) => ids.has(e.source) && ids.has(e.target))
          .map((e) => ({ data: e, classes: e.current ? '' : 'historical' })),
      ],
      style: graphStyle(element),
      layout: {
        name: 'cose',
        animate: false,
        randomize: true,
        padding: 58,
        nodeRepulsion: 11000,
        idealEdgeLength: 122,
        componentSpacing: 110,
        gravity: 0.45,
        numIter: 460,
      },
      minZoom: 0.18,
      maxZoom: 3.6,
      wheelSensitivity: 0.25,
      selectionType: 'single',
      boxSelectionEnabled: false,
    });
    graph.current = cy;

    cy.on('mouseover', 'node, edge', () => {
      element.style.cursor = 'pointer';
    });
    cy.on('mouseout', 'node, edge', () => {
      element.style.cursor = 'grab';
    });
    cy.on('tap', 'node', (event) => chooseNode.current(event.target.id()));
    cy.on('tap', 'edge', (event) => chooseEdge.current(event.target.id()));
    cy.on('tap', (event) => {
      if (event.target === cy) {
        setSelectedId('');
        setEdgeId('');
      }
    });

    let previousWidth = element.clientWidth;
    const resize = new ResizeObserver(() => {
      cy.resize();
      if (element.clientWidth !== previousWidth) {
        previousWidth = element.clientWidth;
        cy.fit(undefined, 54);
      }
    });
    resize.observe(element);

    return () => {
      resize.disconnect();
      cy.destroy();
      graph.current = null;
    };
  }, [data, isolated, degreeMap]);

  // 主题变化时平滑更新节点/画布配色，不重新排布位置
  useEffect(() => {
    const cy = graph.current;
    const el = container.current;
    if (!cy || !el) return;
    const palette = isLightContainer(el) ? LIGHT_PALETTE : DARK_PALETTE;
    cy.batch(() => {
      cy.nodes().forEach((n) => {
        const k = n.data('kind') as CognitiveKind;
        n.data('color', palette[k] ?? palette.note);
      });
      cy.style(graphStyle(el));
    });
  }, [themeTick]);

  useEffect(() => {
    const cy = graph.current;
    if (!cy) return;
    cy.batch(() => {
      cy.elements().removeClass('dimmed focused neighbor');
      const selection = cy.getElementById(edgeId || selectedId);
      if (selection.empty()) return;
      const neighborhood = edgeId
        ? selection.union(selection.connectedNodes())
        : selection.closedNeighborhood();
      cy.elements().difference(neighborhood).addClass('dimmed');
      neighborhood.nodes().difference(selection).addClass('neighbor');
      selection.addClass('focused');
      neighborhood.edges().addClass('focused');
    });
  }, [selectedId, edgeId, data, isolated]);

  useEffect(() => {
    graph.current?.autoungrabify(disabled);
    graph.current?.autounselectify(disabled);
  }, [disabled, data, isolated]);

  const choose = (id: string) => {
    chooseNode.current(id);
    const cy = graph.current;
    const target = cy?.getElementById(id);
    if (cy && target?.nonempty()) {
      cy.animate(
        {
          center: { eles: target },
          zoom: Math.max(cy.zoom(), 1.05),
        },
        { duration: 360, easing: 'ease-out-cubic' },
      );
    }
  };

  const zoom = (factor: number) => {
    const cy = graph.current;
    if (cy) {
      cy.animate(
        {
          zoom: {
            level: Math.max(cy.minZoom(), Math.min(cy.maxZoom(), cy.zoom() * factor)),
            renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
          },
        },
        { duration: 220, easing: 'ease-out-cubic' },
      );
    }
  };

  const reset = () => {
    setQuery('');
    setSubmitted('');
    setKind('');
    setFocus('');
    setSelectedId('');
    setEdgeId('');
  };

  const localFocus = (id: string) => {
    setFocus(id);
    setQuery('');
    setSubmitted('');
    setKind('');
  };

  const paletteNow = isLightContainer(container.current) ? LIGHT_PALETTE : DARK_PALETTE;

  return (
    <section className="memory-map cosmic-map" aria-label="记忆星图" aria-busy={loading}>
      <style>{graphCss}</style>

      {/* 顶部星图控制栏 */}
      <div className="map-topbar">
        <form
          className="map-search-pill"
          onSubmit={(event) => {
            event.preventDefault();
            setFocus('');
            setSubmitted(query.trim());
          }}
        >
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            placeholder="在星图中搜索记忆、经历或话题…"
            maxLength={500}
            value={query}
            disabled={disabled}
            onChange={(event) => setQuery(event.target.value)}
          />
          {(query || submitted) && (
            <button
              type="button"
              className="map-search-clear"
              aria-label="清空搜索"
              onClick={reset}
            >
              <X size={13} />
            </button>
          )}
        </form>

        <div className="map-topbar-right">
          {focus && (
            <button
              type="button"
              className="ghost-btn small-btn"
              disabled={disabled}
              onClick={reset}
            >
              返回全图
            </button>
          )}
          <label className="map-pill-toggle">
            <input
              type="checkbox"
              checked={isolated}
              onChange={(event) => setIsolated(event.target.checked)}
            />
            <span>显示孤立星点</span>
          </label>
          <button
            type="button"
            className="ghost-btn small-btn"
            disabled={disabled || loading}
            title="刷新星图"
            onClick={() => setRefresh((v) => v + 1)}
          >
            <RefreshCw size={14} className={loading ? 'spin' : ''} />
            刷新
          </button>
        </div>
      </div>

      {/* 彩色发光分类筛选胶囊（兼具图例与筛选） */}
      <div className="map-kind-bar" role="tablist" aria-label="按类型筛选星图">
        <button
          type="button"
          className={'map-kind-pill' + (!kind ? ' active' : '')}
          onClick={() => setKind('')}
        >
          <span>全部星点</span>
          <strong>{data?.nodes.length ?? 0}</strong>
        </button>
        {(Object.entries(kinds) as [CognitiveKind, string][]).map(([key, label]) => {
          const count = kindCounts.get(key) ?? 0;
          if (!count && kind !== key) return null;
          const active = kind === key;
          const dotColor = paletteNow[key];
          return (
            <button
              key={key}
              type="button"
              className={'map-kind-pill' + (active ? ' active' : '')}
              style={
                active
                  ? {
                      borderColor: dotColor,
                      boxShadow: `0 0 16px color-mix(in srgb, ${dotColor} 32%, transparent)`,
                    }
                  : undefined
              }
              disabled={disabled}
              onClick={() => setKind(active ? '' : key)}
            >
              <i className="map-kind-dot" style={{ background: dotColor }} aria-hidden="true" />
              <span>{label}</span>
              <strong>{count}</strong>
            </button>
          );
        })}
      </div>

      {error && (
        <p className="error map-error" role="alert">
          {error}
        </p>
      )}

      {/* 星穹画布 + 玻璃侧栏 */}
      <div className="map-layout">
        <div className="map-stage">
          {/* 氛围感同心星轨装饰层 */}
          <svg
            className="map-orbit-bg"
            viewBox="0 0 800 600"
            preserveAspectRatio="xMidYMid slice"
            aria-hidden="true"
          >
            <circle cx="400" cy="300" r="145" />
            <circle cx="400" cy="300" r="245" />
            <circle cx="400" cy="300" r="350" />
          </svg>
          <div className="map-nebula-glow" aria-hidden="true" />

          <div
            ref={container}
            className="map-canvas"
            role="img"
            aria-label={`记忆星图，当前呈现 ${visibleNodes.length} 颗记忆星点`}
          />

          {(!data || !visibleNodes.length) && (
            <div className="map-empty" role="status">
              <Sparkles size={22} />
              <strong>
                {loading
                  ? '正在点亮记忆星图…'
                  : error
                    ? '暂时无法读取星图'
                    : data?.nodes.length
                      ? '这些记忆暂时还没有连成星群'
                      : submitted || kind || focus
                        ? '没有找到符合条件的记忆'
                        : '星图还是安静的，等她积累更多经历'}
              </strong>
              {!!data?.nodes.length && !isolated && (
                <button className="ghost-btn small-btn" onClick={() => setIsolated(true)}>
                  显示孤立星点
                </button>
              )}
              {!loading && !error && !data?.nodes.length && (submitted || kind || focus) && (
                <button className="ghost-btn small-btn" onClick={reset}>
                  查看全部星点
                </button>
              )}
            </div>
          )}

          {/* 悬浮毛玻璃视图微控栏 */}
          <div className="map-tools" aria-label="星图视角控制">
            <button
              type="button"
              title="放大"
              aria-label="放大星图"
              disabled={!visibleNodes.length}
              onClick={() => zoom(1.3)}
            >
              <ZoomIn size={15} />
            </button>
            <button
              type="button"
              title="缩小"
              aria-label="缩小星图"
              disabled={!visibleNodes.length}
              onClick={() => zoom(1 / 1.3)}
            >
              <ZoomOut size={15} />
            </button>
            <button
              type="button"
              title="适应画面"
              aria-label="适应整个星图"
              disabled={!visibleNodes.length}
              onClick={() =>
                graph.current?.animate(
                  { fit: { eles: graph.current.elements(), padding: 54 } },
                  { duration: 320, easing: 'ease-out-cubic' },
                )
              }
            >
              <Maximize2 size={14} />
            </button>
            <button
              type="button"
              title="重新排布星群"
              aria-label="重新排列星图"
              disabled={!visibleNodes.length}
              onClick={() =>
                graph.current
                  ?.layout({
                    name: 'cose',
                    animate: true,
                    animationDuration: 420,
                    randomize: true,
                    padding: 58,
                    nodeRepulsion: 11000,
                    idealEdgeLength: 122,
                    componentSpacing: 110,
                    numIter: 420,
                  })
                  .run()
              }
            >
              <Shuffle size={14} />
            </button>
          </div>

          <div className="map-count">
            {data ? `${visibleNodes.length} 颗星点 · ${data.edges.length} 条连线` : '正在读取…'}
            {data?.truncated && (
              <span>已呈现最活跃的部分星群（共 {data.total} 条，可搜索定位）</span>
            )}
          </div>
        </div>

        {/* 右侧精致详情玻璃抽屉 */}
        <aside className="map-inspector" aria-label="记忆星点详情">
          {node ? (
            <div className="map-detail-card">
              <div className="map-node-type">
                <i
                  className="map-kind-dot"
                  style={{ background: paletteNow[node.kind] }}
                  aria-hidden="true"
                />
                <span>{kinds[node.kind]}</span>
                <time>{humanDateTime(node.updatedAt, '')}</time>
              </div>
              <h3>{node.label}</h3>
              <p className="map-node-content">{node.text}</p>

              <div className="map-clarity">
                <div className="map-clarity-head">
                  <span>印象清晰度</span>
                  <strong>{Math.round(node.confidence * 100)}%</strong>
                </div>
                <div className="map-clarity-track">
                  <div
                    className="map-clarity-fill"
                    style={{
                      width: `${Math.max(8, Math.min(100, Math.round(node.confidence * 100)))}%`,
                      background: paletteNow[node.kind],
                    }}
                  />
                </div>
              </div>

              <div className="map-record-actions">
                <button
                  type="button"
                  className="primary small-btn"
                  disabled={disabled}
                  onClick={() => (focus === node.id ? reset() : localFocus(node.id))}
                >
                  <Compass size={14} />
                  {focus === node.id ? '展开完整星图' : '聚焦关联星群'}
                </button>
              </div>

              <h4>
                相连的记忆 <span>{connections.length}</span>
              </h4>
              {connections.length ? (
                <div className="map-neighbors">
                  {connections.map((relation) => {
                    const other = nodeMap.get(
                      relation.source === node.id ? relation.target : relation.source,
                    );
                    if (!other) return null;
                    return (
                      <button
                        type="button"
                        key={relation.id}
                        disabled={disabled}
                        onClick={() => choose(other.id)}
                      >
                        <small>
                          <i
                            className="map-kind-dot"
                            style={{ background: paletteNow[other.kind] }}
                          />
                          {relations[relation.kind] ?? relation.kind}
                        </small>
                        <span>{other.label}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <p className="muted map-empty-rel">这颗星点目前独立存在。</p>
              )}
            </div>
          ) : edge ? (
            <div className="map-detail-card">
              <div className="map-node-type">
                <span>记忆联结</span>
              </div>
              <h3>{relations[edge.kind] ?? edge.kind}</h3>
              {edge.reason && <p className="map-node-content">{edge.reason}</p>}
              <h4>联结两端</h4>
              <div className="map-neighbors">
                {[edge.source, edge.target].map((endId) => {
                  const endNode = nodeMap.get(endId);
                  if (!endNode) return null;
                  return (
                    <button type="button" key={endId} onClick={() => choose(endId)}>
                      <small>
                        <i
                          className="map-kind-dot"
                          style={{ background: paletteNow[endNode.kind] }}
                        />
                        {kinds[endNode.kind]}
                      </small>
                      <span>{endNode.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="map-inspector-guide">
              <div className="map-constellation-icon" aria-hidden="true">
                <span />
                <span />
                <span />
              </div>
              <h3>轻点任意一颗星</h3>
              <p className="muted">
                看看她的经历、想法和兴趣怎么连在一起。滚轮缩放，拖动平移。
              </p>

              {highlightStars.length > 0 && (
                <>
                  <h4>核心亮星</h4>
                  <div className="map-neighbors">
                    {highlightStars.map((star) => (
                      <button
                        type="button"
                        key={star.id}
                        disabled={disabled}
                        onClick={() => choose(star.id)}
                      >
                        <small>
                          <i
                            className="map-kind-dot"
                            style={{ background: paletteNow[star.kind] }}
                          />
                          {kinds[star.kind]} · {degreeMap.get(star.id) ?? 0} 条联结
                        </small>
                        <span>{star.label}</span>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}

const graphCss = `
.pl .cosmic-map{
  padding:0;
  overflow:hidden;
  border-radius:24px;
  border:1px solid color-mix(in srgb,var(--accent) 22%,var(--line));
  background:color-mix(in srgb,var(--panel) 88%,transparent);
}
.pl .map-topbar{
  display:flex;
  align-items:center;
  justify-content:space-between;
  gap:14px;
  flex-wrap:wrap;
  padding:18px 22px 12px;
}
.pl .map-search-pill{
  display:flex;
  align-items:center;
  gap:8px;
  flex:1;
  min-width:min(100%,260px);
  max-width:440px;
  padding:0 12px;
  min-height:38px;
  border-radius:999px;
  border:1px solid var(--line);
  background:color-mix(in srgb,var(--bg-deep) 66%,transparent);
  color:var(--muted);
  transition:border-color .18s,box-shadow .18s;
}
.pl .map-search-pill:focus-within{
  border-color:var(--accent);
  box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 16%,transparent);
}
.pl .map-search-pill input{
  border:0;
  background:transparent;
  padding:6px 2px;
  min-height:34px;
  font-size:13px;
  box-shadow:none;
}
.pl .map-search-pill input:focus{box-shadow:none}
.pl .map-search-clear{
  min-height:24px;
  width:24px;
  padding:0;
  border:0;
  background:transparent;
  color:var(--muted);
  border-radius:99px;
}
.pl .map-topbar-right{
  display:flex;
  align-items:center;
  gap:10px;
  flex-wrap:wrap;
}
.pl .map-pill-toggle{
  display:inline-flex;
  flex-direction:row;
  align-items:center;
  gap:7px;
  margin:0;
  padding:5px 12px;
  border-radius:999px;
  border:1px solid var(--line);
  background:color-mix(in srgb,var(--bg-deep) 52%,transparent);
  font-size:12px;
  color:var(--muted);
  cursor:pointer;
}
.pl .map-pill-toggle input{
  width:14px;
  height:14px;
  min-height:14px;
  margin:0;
  accent-color:var(--accent);
}

.pl .map-kind-bar{
  display:flex;
  align-items:center;
  gap:8px;
  flex-wrap:wrap;
  padding:0 22px 14px;
  border-bottom:1px solid var(--line);
}
.pl .map-kind-pill{
  display:inline-flex;
  align-items:center;
  gap:7px;
  min-height:30px;
  padding:4px 11px;
  border-radius:999px;
  font-size:12px;
  font-weight:500;
  color:var(--muted);
  background:color-mix(in srgb,var(--bg-deep) 46%,transparent);
  border:1px solid var(--line);
  box-shadow:none;
}
.pl .map-kind-pill strong{
  font-size:11px;
  font-variant-numeric:tabular-nums;
  opacity:.78;
}
.pl .map-kind-pill:hover:not(:disabled){
  color:var(--text);
  background:var(--soft);
  transform:none;
}
.pl .map-kind-pill.active{
  color:var(--text);
  background:color-mix(in srgb,var(--panel-elev) 90%,transparent);
  border-color:var(--accent);
  font-weight:650;
}
.pl .map-kind-dot{
  display:inline-block;
  width:8px;
  height:8px;
  border-radius:50%;
  flex:none;
  box-shadow:0 0 8px currentColor;
}
.pl .map-error{margin:12px 22px 0}

.pl .map-layout{
  display:grid;
  grid-template-columns:minmax(0,1fr) 316px;
  min-height:610px;
}
.pl .map-stage{
  position:relative;
  min-width:0;
  isolation:isolate;
  overflow:hidden;
  background:
    radial-gradient(620px circle at 26% 24%, color-mix(in srgb, var(--accent) 11%, transparent), transparent 62%),
    radial-gradient(540px circle at 78% 76%, color-mix(in srgb, var(--accent-3) 12%, transparent), transparent 60%),
    radial-gradient(var(--dot-ink) 1px, transparent 1px),
    color-mix(in srgb, var(--bg-deep) 88%, transparent);
  background-size:auto, auto, 28px 28px, auto;
}
.pl .map-orbit-bg{
  position:absolute;
  inset:0;
  width:100%;
  height:100%;
  pointer-events:none;
  z-index:0;
  opacity:.55;
}
.pl .map-orbit-bg circle{
  fill:none;
  stroke:var(--line);
  stroke-width:0.8;
  stroke-dasharray:3 7;
}
.pl .map-nebula-glow{
  position:absolute;
  inset:15%;
  border-radius:50%;
  background:radial-gradient(circle, color-mix(in srgb,var(--accent-2) 8%,transparent), transparent 66%);
  pointer-events:none;
  z-index:0;
}
.pl .map-canvas{
  position:absolute;
  inset:0;
  width:100%;
  height:100%;
  min-height:610px;
  z-index:1;
  cursor:grab;
}
.pl .map-empty{
  position:absolute;
  inset:0;
  z-index:2;
  display:flex;
  flex-direction:column;
  justify-content:center;
  align-items:center;
  gap:12px;
  color:var(--muted);
  padding:32px;
  text-align:center;
  pointer-events:none;
}
.pl .map-empty strong{font-size:14px;font-weight:500}
.pl .map-empty button{pointer-events:auto}

.pl .map-tools{
  position:absolute;
  top:16px;
  left:16px;
  z-index:3;
  display:flex;
  gap:2px;
  padding:4px;
  border-radius:14px;
  background:color-mix(in srgb,var(--panel-solid) 78%,transparent);
  backdrop-filter:blur(16px);
  border:1px solid var(--line-bright);
  box-shadow:var(--shadow);
}
.pl .map-tools button{
  width:34px;
  height:34px;
  min-height:34px;
  padding:0;
  border:0;
  border-radius:10px;
  background:transparent;
  color:var(--muted);
  box-shadow:none;
}
.pl .map-tools button:hover:not(:disabled){
  background:var(--soft);
  color:var(--accent);
  transform:none;
}
.pl .map-count{
  position:absolute;
  bottom:16px;
  left:16px;
  z-index:3;
  max-width:calc(100% - 32px);
  padding:6px 12px;
  font-size:11.5px;
  border-radius:999px;
  background:color-mix(in srgb,var(--panel-solid) 76%,transparent);
  backdrop-filter:blur(14px);
  border:1px solid var(--line);
  color:var(--muted);
  pointer-events:none;
}
.pl .map-count span{display:block;margin-top:2px;font-size:10.5px;opacity:.85}

.pl .map-inspector{
  padding:22px;
  border-left:1px solid var(--line);
  background:color-mix(in srgb,var(--panel) 94%,transparent);
  max-height:660px;
  overflow:auto;
  min-width:0;
}
.pl .map-node-type{
  display:flex;
  align-items:center;
  gap:8px;
  font-size:12px;
  color:var(--muted);
}
.pl .map-node-type time{margin-left:auto;font-size:11px;opacity:.85}
.pl .map-detail-card h3{
  font-family:var(--serif);
  font-size:18px;
  font-weight:650;
  line-height:1.5;
  margin:14px 0 12px;
  overflow-wrap:anywhere;
}
.pl .map-node-content{
  font-size:13.5px;
  line-height:1.85;
  white-space:pre-wrap;
  overflow-wrap:anywhere;
  padding:12px 14px;
  border-radius:14px;
  background:color-mix(in srgb,var(--bg-deep) 52%,transparent);
  border:1px solid var(--line);
  max-height:220px;
  overflow:auto;
  margin:0 0 16px;
}
.pl .map-clarity{margin-bottom:16px}
.pl .map-clarity-head{
  display:flex;
  justify-content:space-between;
  font-size:12px;
  color:var(--muted);
  margin-bottom:6px;
}
.pl .map-clarity-head strong{color:var(--text);font-variant-numeric:tabular-nums}
.pl .map-clarity-track{
  height:5px;
  border-radius:99px;
  background:var(--line);
  overflow:hidden;
}
.pl .map-clarity-fill{
  height:100%;
  border-radius:99px;
  transition:width .35s ease;
}
.pl .map-record-actions{display:flex;gap:8px;margin-bottom:18px}
.pl .map-record-actions button{flex:1}
.pl .map-inspector h4{
  display:flex;
  align-items:center;
  justify-content:space-between;
  margin:18px 0 10px;
  font-size:12px;
  font-weight:600;
  color:var(--muted);
  letter-spacing:.05em;
}
.pl .map-inspector h4 span{
  padding:1px 7px;
  border-radius:99px;
  background:var(--soft);
  color:var(--accent);
}
.pl .map-neighbors{display:grid;gap:7px}
.pl .map-neighbors button{
  display:grid;
  gap:4px;
  text-align:left;
  padding:10px 12px;
  border-radius:12px;
  border:1px solid var(--line);
  background:color-mix(in srgb,var(--bg-deep) 44%,transparent);
  font-size:12.5px;
  line-height:1.45;
  color:var(--text);
  overflow-wrap:anywhere;
  box-shadow:none;
}
.pl .map-neighbors button:hover:not(:disabled){
  background:var(--soft);
  border-color:color-mix(in srgb,var(--accent) 44%,var(--line));
  transform:translateY(-1px);
}
.pl .map-neighbors small{
  display:inline-flex;
  align-items:center;
  gap:6px;
  font-size:11px;
  color:var(--muted);
}
.pl .map-empty-rel{font-size:12.5px}

.pl .map-inspector-guide{padding-top:6px}
.pl .map-inspector-guide h3{
  font-family:var(--serif);
  font-size:17px;
  margin:12px 0 6px;
}
.pl .map-inspector-guide p{font-size:13px;line-height:1.7;margin:0 0 14px}
.pl .map-constellation-icon{
  width:72px;
  height:46px;
  position:relative;
}
.pl .map-constellation-icon::before,
.pl .map-constellation-icon::after{
  content:'';
  position:absolute;
  top:22px;
  left:10px;
  width:48px;
  height:1px;
  background:linear-gradient(90deg,var(--accent),var(--accent-3));
  opacity:.55;
  transform:rotate(-22deg);
}
.pl .map-constellation-icon::after{transform:rotate(24deg)}
.pl .map-constellation-icon span{
  position:absolute;
  width:11px;
  height:11px;
  border-radius:50%;
  background:var(--accent);
  box-shadow:0 0 12px var(--accent);
  top:18px;
  left:4px;
}
.pl .map-constellation-icon span:nth-child(2){
  left:52px;
  top:4px;
  width:9px;
  height:9px;
  background:var(--accent-2);
  box-shadow:0 0 12px var(--accent-2);
}
.pl .map-constellation-icon span:nth-child(3){
  left:50px;
  top:32px;
  width:10px;
  height:10px;
  background:var(--accent-3);
  box-shadow:0 0 12px var(--accent-3);
}

@media(max-width:1100px){
  .pl .map-layout{grid-template-columns:minmax(0,1fr) 270px}
}
@media(max-width:780px){
  .pl .map-layout{grid-template-columns:1fr}
  .pl .map-stage,.pl .map-canvas{min-height:440px}
  .pl .map-inspector{border-left:0;border-top:1px solid var(--line);max-height:460px}
}
`;
