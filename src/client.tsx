import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BookHeart,
  BookMarked,
  Check,
  Clock,
  Command,
  Compass,
  History,
  LayoutDashboard,
  Maximize2,
  MessageCircle,
  Minimize2,
  Minus,
  Moon,
  Network,
  OctagonAlert,
  Palette,
  Pause,
  PenLine,
  Pin,
  Play,
  Power,
  RefreshCw,
  Settings,
  ShieldAlert,
  Sparkles,
  Sun,
  Trash2,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  computeAppComposition,
  filterKeyTimelineEvents,
  groupTimelineEpisodes,
  humanActionText,
  humanAppName,
  humanApprovalRisk,
  humanDateTime,
  humanEventSummary,
  humanEventTitle,
  timelineCategory,
  type KeyTimelineCategory,
} from './client-format.js';
import { clientCss } from './client-styles.js';
import {
  IntelligenceEvolutionPanel,
  JournalStudioSection,
} from './companion-studio.js';
import { AgiEvolutionStudio } from './agi-workspace.js';
import { LifeDashboard, modeNames } from './life-dashboard.js';
import { MemoryGraph } from './memory-graph.js';
import type { ModelEntry } from './model.js';
import { useNotebookWorkspace } from './notebook-workspace.js';
import { SettingsPanel } from './settings-panel.js';
import type { Rpc } from './settings-rpc.js';
import type { Config } from './types.js';

export type LifePlan = Omit<import('./continuity.js').LifePlan, 'createdAt' | 'why'> & {
  why?: string;
};
export type { Rpc } from './settings-rpc.js';

type ThemeChoice = 'nebula' | 'sakura' | 'cyber' | 'porcelain' | 'auto';
type TimeOfDay = 'dawn' | 'day' | 'dusk' | 'night';

type CloseBehavior = 'ask' | 'tray' | 'quit';

type DesktopBridge = {
  isDesktop: boolean;
  platform: string;
  minimize: () => Promise<void>;
  toggleMaximize: () => Promise<boolean>;
  close: () => Promise<void>;
  resolveClose?: (choice: { action: 'tray' | 'quit'; remember: boolean }) => Promise<void>;
  quit?: () => Promise<void>;
  restartBackend?: () => Promise<{ ok: boolean; url?: string }>;
  isMaximized: () => Promise<boolean>;
  toggleAlwaysOnTop: () => Promise<boolean>;
  openExternal: (url: string) => Promise<void>;
  getDesktopPrefs?: () => Promise<{
    closeBehavior: CloseBehavior;
    autoStart: boolean;
    hasTray: boolean;
    logDir?: string;
  }>;
  setDesktopPrefs?: (patch: {
    closeBehavior?: CloseBehavior;
    autoStart?: boolean;
  }) => Promise<{ closeBehavior: CloseBehavior; autoStart: boolean; hasTray: boolean }>;
  createShortcuts?: (options?: {
    desktop?: boolean;
    startMenu?: boolean;
    remove?: boolean;
  }) => Promise<{ ok: boolean; message: string }>;
  openLogsFolder?: () => Promise<string>;
  onWindowState?: (
    cb: (state: {
      maximized: boolean;
      alwaysOnTop: boolean;
      closeBehavior?: CloseBehavior;
      autoStart?: boolean;
    }) => void,
  ) => () => void;
  onCloseRequested?: (
    cb: (payload: { hasTray: boolean; closeBehavior: CloseBehavior }) => void,
  ) => () => void;
};

function getDesktopBridge(): DesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as any).phoneLifeDesktop;
  return bridge?.isDesktop ? (bridge as DesktopBridge) : null;
}

function currentTimeOfDay(): TimeOfDay {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 9) return 'dawn';
  if (hour >= 9 && hour < 17) return 'day';
  if (hour >= 17 && hour < 21) return 'dusk';
  return 'night';
}

const TOD_META: Record<TimeOfDay, { tag: string; greeting: string }> = {
  dawn: { tag: '晨光初照', greeting: '早安，今天也会有新的故事' },
  day: { tag: '晴昼安然', greeting: '每一天，都有新的故事' },
  dusk: { tag: '暮色温柔', greeting: '傍晚微风，记下今天的片段' },
  night: { tag: '静夜星屿', greeting: '夜色安静，收好今日心事' },
};

const THEME_ORDER: ThemeChoice[] = ['nebula', 'sakura', 'cyber', 'porcelain', 'auto'];
const THEME_META: Record<ThemeChoice, { label: string; dot: string }> = {
  nebula: { label: '星夜极光', dot: '#34f5c5' },
  sakura: { label: '暮霞浮光', dot: '#fb7185' },
  cyber: { label: '霓虹幻境', dot: '#22d3ee' },
  porcelain: { label: '晨露玉瓷', dot: '#0f766e' },
  auto: { label: '随昼夜流转', dot: '#f59e0b' },
};

function readSavedTheme(): ThemeChoice {
  try {
    const raw =
      typeof window !== 'undefined' && 'localStorage' in window
        ? window.localStorage?.getItem('phone-life-theme')
        : null;
    if (raw === 'light') return 'porcelain';
    if (raw === 'dark') return 'nebula';
    return THEME_ORDER.includes(raw as ThemeChoice) ? (raw as ThemeChoice) : 'nebula';
  } catch {
    return 'nebula';
  }
}

function readSavedAmbient(): boolean {
  try {
    const raw =
      typeof window !== 'undefined' && 'localStorage' in window
        ? window.localStorage?.getItem('phone-life-ambient')
        : null;
    return raw !== 'off';
  } catch {
    return true;
  }
}

const NAV_ITEMS = [
  ['overview', '概览'],
  ['journal', '日记'],
  ['history', '时间线'],
  ['notebook', '长期记忆'],
  ['cognition', '记忆星图'],
] as const;

const NAV_ICONS: Record<string, LucideIcon> = {
  overview: LayoutDashboard,
  journal: BookHeart,
  history: History,
  notebook: BookMarked,
  cognition: Network,
  settings: Settings,
};

const PAGE_TITLES: Record<string, string> = {
  journal: '她的日记',
  history: '活动时间线',
  notebook: '长期记忆',
  cognition: '记忆星图',
  settings: '设置',
};

const TIMELINE_FILTERS: Array<{ id: '' | KeyTimelineCategory; label: string }> = [
  { id: '', label: '全部关键动态' },
  { id: 'social', label: '聊天互动' },
  { id: 'activity', label: '应用与浏览' },
  { id: 'reflection', label: '日记与打算' },
  { id: 'status', label: '状态变化' },
];

const TIMELINE_CAT_ICON: Record<KeyTimelineCategory, LucideIcon> = {
  social: MessageCircle,
  activity: Compass,
  reflection: BookHeart,
  status: Activity,
};

function dayGroupLabel(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '较早记录';
  const now = new Date();
  const startOf = (dt: Date) => new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
  const diffDays = Math.round((startOf(now) - startOf(d)) / 86400000);
  if (diffDays === 0) return '今天';
  if (diffDays === 1) return '昨天';
  return d.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' });
}

export function PhoneLife({ rpc }: { rpc: Rpc }) {
  const [settingsDestination, setSettingsDestination] = useState<{ section: string } | null>(null);
  const [cognitionErasedIds, setCognitionErasedIds] = useState<string[]>([]);
  const [theme, setTheme] = useState<ThemeChoice>(readSavedTheme);
  const [ambientOn, setAmbientOn] = useState<boolean>(readSavedAmbient);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [winMaximized, setWinMaximized] = useState(false);
  const [winPinned, setWinPinned] = useState(false);
  const [closeBehavior, setCloseBehavior] = useState<CloseBehavior>('ask');
  const [autoStart, setAutoStart] = useState(false);
  const [closeDialogOpen, setCloseDialogOpen] = useState(false);
  const [closeRemember, setCloseRemember] = useState(false);

  const [state, setState] = useState<any>(null);
  const [config, setConfig] = useState<Config | null>(null);
  const [tab, setTab] = useState('overview');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [screenSnapshot, setScreen] = useState<any>(null);
  const [rows, setRows] = useState<any[]>([]);
  const [timelineFilter, setTimelineFilter] = useState<'' | KeyTimelineCategory>('');
  const [timelineView, setTimelineView] = useState<'episodes' | 'raw'>('episodes');
  const [expandedEpisodes, setExpandedEpisodes] = useState<Record<string, boolean>>({});
  const [pendingApprovals, setPendingApprovals] = useState<any[]>([]);
  const [models, setModels] = useState<ModelEntry[]>([]);
  const [notice, setNotice] = useState('');
  const [journalComposing, setJournalComposing] = useState(false);
  const [journalContent, setJournalContent] = useState('');
  const [journalMood, setJournalMood] = useState('');
  const [journalLimit, setJournalLimit] = useState(100);

  const desktop = getDesktopBridge();

  const screenDevice = JSON.stringify([config?.serial, config?.adbPath, config?.pythonPath]);
  const screenDeviceRef = useRef(screenDevice);
  const screenRequest = useRef(0);
  const configuredScreenDevice = useRef<string | undefined>(undefined);
  const deviceRevision = useRef(0);
  if (screenDeviceRef.current !== screenDevice) ++deviceRevision.current;
  screenDeviceRef.current = screenDevice;

  const screen =
    screenSnapshot?.device === screenDevice && screenSnapshot.observation?.serial === config?.serial
      ? screenSnapshot.observation
      : null;

  useEffect(() => {
    if (!desktop) return;
    void desktop.isMaximized().then(setWinMaximized).catch(() => {});
    void desktop.getDesktopPrefs?.().then((prefs) => {
      if (prefs?.closeBehavior) setCloseBehavior(prefs.closeBehavior);
      if (typeof prefs?.autoStart === 'boolean') setAutoStart(prefs.autoStart);
    }).catch(() => {});
    const offState = desktop.onWindowState?.((st) => {
      setWinMaximized(st.maximized);
      setWinPinned(st.alwaysOnTop);
      if (st.closeBehavior) setCloseBehavior(st.closeBehavior);
      if (typeof st.autoStart === 'boolean') setAutoStart(st.autoStart);
    });
    const offClose = desktop.onCloseRequested?.(() => {
      setCloseRemember(false);
      setCloseDialogOpen(true);
    });
    return () => {
      offState?.();
      offClose?.();
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((prev) => !prev);
        setPaletteQuery('');
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'q' && desktop?.quit) {
        event.preventDefault();
        void desktop.quit();
      } else if (event.key === 'Escape') {
        setPaletteOpen(false);
        setThemeMenuOpen(false);
        setCloseDialogOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('phone-life-theme-change', { detail: { theme } }));
    }
  }, [theme]);

  useEffect(() => {
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent('phone-life-ambient-change', { detail: { enabled: ambientOn } }),
      );
    }
  }, [ambientOn]);

  useEffect(() => {
    if (!config) return;
    const previous = configuredScreenDevice.current;
    configuredScreenDevice.current = screenDevice;
    if (previous === undefined || previous === screenDevice) return;
    ++screenRequest.current;
    setScreen(null);
    setState((current: any) => (current ? { ...current, observation: null } : current));
  }, [screenDevice]);

  const pendingRuns = useRef(0);
  const mounted = useRef(false);
  const workspaceRef = useRef<HTMLDivElement | null>(null);

  const changeTab = (next: string, settingsSection?: string) => {
    if (next === 'settings' && settingsSection) {
      setSettingsDestination({ section: settingsSection });
    }
    if (next === tab) return;
    if (
      tab === 'notebook' &&
      notebook.dirty &&
      !window.confirm('长期记忆有未保存的编辑内容，确定离开当前页面？')
    )
      return;
    setNotice('');
    setTab(next);
    if (workspaceRef.current) workspaceRef.current.scrollTop = 0;
  };

  const run = async (fn: () => Promise<any>) => {
    if (!mounted.current) return;
    ++pendingRuns.current;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      return await fn();
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (--pendingRuns.current === 0 && mounted.current) setBusy(false);
    }
  };

  const notebook = useNotebookWorkspace({ active: tab === 'notebook', rpc, busy, run, setNotice });

  const refresh = async () => {
    const device = screenDeviceRef.current;
    const revision = deviceRevision.current;
    const next = await rpc('state');
    if (
      mounted.current &&
      device === screenDeviceRef.current &&
      revision === deviceRevision.current
    )
      setState(next);
  };

  useEffect(() => {
    if (state?.memoryErasure?.ids?.length) setCognitionErasedIds(state.memoryErasure.ids);
  }, [state?.memoryErasure?.generation]);

  // 仅当存在待审批操作时按需拉取
  useEffect(() => {
    let active = true;
    if (!state?.pendingApprovals) {
      setPendingApprovals([]);
      return;
    }
    void rpc('approvals')
      .then((list) => {
        if (active && Array.isArray(list)) {
          setPendingApprovals(list.filter((item) => item.status === 'pending'));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [state?.pendingApprovals]);

  useEffect(() => {
    let active = true;
    mounted.current = true;
    const failed = (e: unknown) => {
      if (active) setError(e instanceof Error ? e.message : String(e));
    };
    void Promise.all([rpc('state'), rpc('config')])
      .then(([s, c]) => {
        if (active) {
          setState(s);
          setConfig(c);
        }
      })
      .catch(failed);
    void rpc('models')
      .then((m) => {
        if (active) setModels(m);
      })
      .catch(failed);
    const timer = setInterval(() => {
      const device = screenDeviceRef.current;
      const revision = deviceRevision.current;
      if (active && !document.hidden)
        void rpc('state')
          .then((s) => {
            if (active && device === screenDeviceRef.current && revision === deviceRevision.current)
              setState(s);
          })
          .catch(failed);
    }, 2000);
    return () => {
      active = false;
      mounted.current = false;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    let active = true;
    setRows([]);
    setBusy(false);
    if (['history', 'journal', 'notebook'].includes(tab)) {
      setBusy(true);
      setError('');
      const load = async () => {
        if (tab === 'notebook') {
          await notebook.load(() => active);
          return;
        }
        const records = await rpc(
          tab,
          tab === 'journal' ? { limit: journalLimit } : { limit: 500, scope: 'timeline' },
        );
        if (active) setRows(Array.isArray(records) ? records : []);
      };
      void load()
        .catch((e) => {
          if (active) setError(e instanceof Error ? e.message : String(e));
        })
        .finally(() => {
          if (active) setBusy(false);
        });
    }
    return () => {
      active = false;
    };
  }, [tab, journalLimit]);

  useEffect(() => {
    let active = true;
    if (
      tab === 'overview' &&
      state?.observation?.observedAt &&
      state.observation.serial === config?.serial
    ) {
      const request = ++screenRequest.current;
      void rpc('latest-observation')
        .then((o) => {
          if (
            active &&
            request === screenRequest.current &&
            screenDevice === screenDeviceRef.current &&
            o?.serial === config?.serial
          )
            setScreen((current: any) =>
              !current ||
              current.device !== screenDevice ||
              Date.parse(o.observedAt) >= Date.parse(current.observation.observedAt)
                ? { device: screenDevice, observation: o }
                : current,
            );
        })
        .catch((e) => {
          if (active) setError('最近画面读取失败：' + String(e));
        });
    }
    return () => {
      active = false;
    };
  }, [tab, state?.observation?.observedAt, screenDevice, config?.dataConsent]);

  const observeScreen = () =>
    run(async () => {
      const device = screenDevice;
      const request = ++screenRequest.current;
      const observed = await rpc('observe');
      if (
        mounted.current &&
        device === screenDeviceRef.current &&
        request === screenRequest.current &&
        observed?.serial === config?.serial
      )
        setScreen({ device, observation: observed });
    });

  const control = (mode: string) =>
    run(async () => {
      await rpc('control', { mode });
      await refresh();
    });

  const timeOfDay = currentTimeOfDay();

  const applyTheme = (next: ThemeChoice) => {
    setTheme(next);
    setThemeMenuOpen(false);
    try {
      if (typeof window !== 'undefined' && 'localStorage' in window)
        window.localStorage?.setItem('phone-life-theme', next);
    } catch {}
  };

  const toggleAmbient = () => {
    const next = !ambientOn;
    setAmbientOn(next);
    try {
      if (typeof window !== 'undefined' && 'localStorage' in window)
        window.localStorage?.setItem('phone-life-ambient', next ? 'on' : 'off');
    } catch {}
  };

  const timelineGroups = useMemo(() => {
    if (tab !== 'history') return [];
    const keyRows = filterKeyTimelineEvents(rows);
    const filtered = timelineFilter
      ? keyRows.filter((item) => timelineCategory(item) === timelineFilter)
      : keyRows;
    const groups: Array<{ label: string; items: typeof filtered }> = [];
    for (const item of filtered) {
      const label = dayGroupLabel(item.at);
      const last = groups[groups.length - 1];
      if (last && last.label === label) last.items.push(item);
      else groups.push({ label, items: [item] });
    }
    return groups;
  }, [tab, rows, timelineFilter]);

  const commandItems = [
    ...NAV_ITEMS.map(([id, label]) => ({
      id: 'nav-' + id,
      label: `前往 ${label}`,
      group: '页面',
      action: () => changeTab(id),
    })),
    { id: 'nav-settings', label: '前往 设置', group: '页面', action: () => changeTab('settings') },
    {
      id: 'set-self',
      label: '设置 → 伙伴设定',
      group: '设置',
      action: () => changeTab('settings', 'sec-self'),
    },
    {
      id: 'set-device',
      label: '设置 → 设备连接',
      group: '设置',
      action: () => changeTab('settings', 'sec-device'),
    },
    {
      id: 'set-mind',
      label: '设置 → 模型与配额',
      group: '设置',
      action: () => changeTab('settings', 'sec-mind'),
    },
    {
      id: 'set-perm',
      label: '设置 → 权限与社交',
      group: '设置',
      action: () => changeTab('settings', 'sec-perm'),
    },
    ...THEME_ORDER.map((choice) => ({
      id: 'theme-' + choice,
      label: `切换主题 → ${THEME_META[choice].label}`,
      group: '氛围',
      action: () => applyTheme(choice),
    })),
    {
      id: 'quick-mode',
      label: state?.mode === 'running' ? '暂停自主生活' : '启动自主生活',
      group: '控制',
      action: () => void control(state?.mode === 'running' ? 'paused' : 'running'),
    },
    ...(desktop
      ? [
          {
            id: 'desktop-autostart',
            label: autoStart ? '关闭开机自动启动' : '开启开机自动启动（托盘静默运行）',
            group: '桌面',
            action: () => {
              void desktop.setDesktopPrefs?.({ autoStart: !autoStart }).then((res) => {
                if (typeof res?.autoStart === 'boolean') setAutoStart(res.autoStart);
                setNotice(res?.autoStart ? '已开启开机自动启动。' : '已关闭开机自动启动。');
              });
            },
          },
          {
            id: 'desktop-shortcuts',
            label: '创建桌面与开始菜单快捷方式',
            group: '桌面',
            action: () => {
              void desktop
                .createShortcuts?.({ desktop: true, startMenu: true })
                .then((res) => setNotice(res?.message || '已更新快捷方式。'));
            },
          },
          {
            id: 'desktop-logs',
            label: '打开桌面端日志目录',
            group: '桌面',
            action: () => void desktop.openLogsFolder?.(),
          },
          {
            id: 'desktop-restart',
            label: '重启本地后端服务',
            group: '桌面',
            action: () => void desktop.restartBackend?.(),
          },
          {
            id: 'desktop-quit',
            label: '彻底退出 Phone Life',
            group: '桌面',
            action: () => void desktop.quit?.(),
          },
        ]
      : []),
  ];

  const filteredCommands = paletteQuery.trim()
    ? commandItems.filter((item) =>
        (item.label + ' ' + item.group).toLowerCase().includes(paletteQuery.trim().toLowerCase()),
      )
    : commandItems;

  const renderNavIcon = (id: string) => {
    const Icon = NAV_ICONS[id] ?? Sparkles;
    return (
      <span className="nav-icon" aria-hidden="true">
        <Icon size={16} />
      </span>
    );
  };

  return (
    <main
      className={'pl' + (desktop ? ' is-desktop' : '')}
      data-tod={timeOfDay}
      data-theme={theme}
      aria-busy={busy}
    >
      <style>{clientCss}</style>

      <aside className="sidebar">
        <a
          className="brand"
          href="#"
          onClick={(event) => {
            event.preventDefault();
            changeTab('overview');
          }}
        >
          <span className="brand-mark" aria-hidden="true">
            <span>p.</span>
          </span>
          <span className="brand-copy">
            <strong>Phone Life</strong>
            <small>{config?.companionName ? `${config.companionName} 的小世界` : '浮光星屿'}</small>
          </span>
        </a>

        <nav className="main-nav" aria-label="主导航">
          {NAV_ITEMS.map(([id, label]) => (
            <button
              key={id}
              aria-current={tab === id ? 'page' : undefined}
              aria-pressed={tab === id}
              onClick={() => changeTab(id)}
            >
              <span className="nav-btn-left">
                {renderNavIcon(id)}
                <span>{label}</span>
              </span>
              <span className="nav-indicator" aria-hidden="true" />
            </button>
          ))}

          <div className="nav-divider" />

          <button
            aria-current={tab === 'settings' ? 'page' : undefined}
            aria-pressed={tab === 'settings'}
            onClick={() => changeTab('settings')}
          >
            <span className="nav-btn-left">
              {renderNavIcon('settings')}
              <span>设置</span>
            </span>
            <span className="nav-indicator" aria-hidden="true" />
          </button>
        </nav>

        <div className="sidebar-footer">
          <div className="presence-card">
            <div className={'presence-orb ' + (state?.mode === 'running' ? 'live' : '')}>
              {(config?.companionName || '伴').slice(0, 1)}
            </div>
            <div className="presence-meta">
              <strong>{config?.companionName || 'Phone Life'}</strong>
              <span className="presence-line">
                <span className={'status-dot ' + (state?.mode === 'running' ? 'active' : '')} />
                {modeNames[state?.mode] || '连接中'}
              </span>
            </div>
          </div>

          <button
            type="button"
            className="theme-toggle"
            title="切换界面光影氛围"
            onClick={() => {
              const next = THEME_ORDER[(THEME_ORDER.indexOf(theme) + 1) % THEME_ORDER.length];
              applyTheme(next);
            }}
          >
            <span className="theme-dot" style={{ background: THEME_META[theme].dot }} />
            <span>{THEME_META[theme].label}</span>
            <Palette size={13} aria-hidden="true" />
          </button>
        </div>
      </aside>

      <div className="workspace" ref={workspaceRef}>
        <header className="topbar topbar-clean">
          <div className="topbar-left">
            <p className="eyebrow">
              {new Date().toLocaleDateString('zh-CN', {
                month: 'long',
                day: 'numeric',
                weekday: 'short',
              })}{' '}
              · {TOD_META[timeOfDay].tag}
            </p>
            <h1>{tab === 'overview' ? TOD_META[timeOfDay].greeting : PAGE_TITLES[tab]}</h1>
          </div>

          <div className="topbar-actions">
            <button
              type="button"
              className={'icon-pill' + (ambientOn ? ' lit' : '')}
              title={ambientOn ? '关闭星光氛围画布' : '开启星光氛围画布'}
              onClick={toggleAmbient}
            >
              <Sparkles size={15} />
            </button>

            <div className="theme-picker-wrap">
              <button
                type="button"
                className="icon-pill"
                title="选择氛围主题"
                onClick={() => setThemeMenuOpen((prev) => !prev)}
              >
                {theme === 'porcelain' ? <Sun size={15} /> : <Moon size={15} />}
              </button>
              {themeMenuOpen && (
                <div className="theme-popover" role="menu">
                  {THEME_ORDER.map((choice) => (
                    <button
                      key={choice}
                      type="button"
                      className={'theme-option' + (theme === choice ? ' active' : '')}
                      onClick={() => applyTheme(choice)}
                    >
                      <span
                        className="theme-dot"
                        style={{ background: THEME_META[choice].dot }}
                      />
                      <span>{THEME_META[choice].label}</span>
                      {theme === choice && <Check size={13} />}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {state && (
              <button
                type="button"
                className={'live-pill ' + (state.mode === 'running' ? 'running' : 'paused')}
                disabled={busy}
                onClick={() => control(state.mode === 'running' ? 'paused' : 'running')}
                title={state.mode === 'running' ? '暂停自主生活' : '开始自主生活'}
              >
                {state.mode === 'running' ? <Pause size={13} /> : <Play size={13} />}
                <span>{state.mode === 'running' ? '暂停' : '启动'}</span>
              </button>
            )}

            <button className="emergency" onClick={() => control('emergency')}>
              <OctagonAlert size={15} aria-hidden="true" />
              紧急停止
            </button>

            {desktop && (
              <div className="win-controls" aria-label="窗口控制">
                <button
                  type="button"
                  className={'win-btn' + (winPinned ? ' pinned' : '')}
                  title={winPinned ? '取消窗口置顶' : '窗口置顶'}
                  onClick={() => void desktop.toggleAlwaysOnTop()}
                >
                  <Pin size={13} />
                </button>
                <button
                  type="button"
                  className="win-btn quit"
                  title="彻底退出 Phone Life (Ctrl+Q)"
                  aria-label="彻底退出 Phone Life"
                  onClick={() => void desktop.quit?.()}
                >
                  <Power size={13} />
                </button>
                <button
                  type="button"
                  className="win-btn"
                  title="最小化"
                  onClick={() => void desktop.minimize()}
                >
                  <Minus size={14} />
                </button>
                <button
                  type="button"
                  className="win-btn"
                  title={winMaximized ? '还原窗口' : '最大化'}
                  onClick={() => void desktop.toggleMaximize()}
                >
                  {winMaximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                </button>
                <button
                  type="button"
                  className="win-btn close"
                  title={
                    closeBehavior === 'tray'
                      ? '隐藏到系统托盘'
                      : closeBehavior === 'quit'
                        ? '彻底退出 Phone Life'
                        : '关闭窗口'
                  }
                  onClick={() => void desktop.close()}
                >
                  <X size={14} />
                </button>
              </div>
            )}
          </div>
        </header>

        <div className="page-content">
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

          {/* 仅当真正有待确认操作时浮现的审批条 */}
          {pendingApprovals.length > 0 && (
            <section className="approval-banner" aria-label="待你确认的操作">
              <div className="approval-banner-head">
                <span className="risk-badge">
                  <ShieldAlert size={14} /> 有 {pendingApprovals.length} 项操作等待你确认
                </span>
              </div>
              <div className="approval-banner-list">
                {pendingApprovals.map((item) => (
                  <div className="approval-banner-item" key={item.id}>
                    <div>
                      <strong>
                        {humanApprovalRisk(item.risk)} · {humanAppName(item.package) || '手机应用'}
                      </strong>
                      <p>
                        {item.reason || humanActionText(item.action)}
                      </p>
                    </div>
                    <div className="controls compact-controls">
                      <button
                        className="primary small-btn"
                        disabled={busy}
                        onClick={() =>
                          run(async () => {
                            await rpc('approve', { id: item.id, approved: true });
                            await refresh();
                            const list = await rpc('approvals');
                            setPendingApprovals(
                              Array.isArray(list) ? list.filter((x) => x.status === 'pending') : [],
                            );
                          })
                        }
                      >
                        批准一次
                      </button>
                      <button
                        className="subtle-danger-btn small-btn"
                        disabled={busy}
                        onClick={() =>
                          run(async () => {
                            await rpc('approve', { id: item.id, approved: false });
                            await refresh();
                            const list = await rpc('approvals');
                            setPendingApprovals(
                              Array.isArray(list) ? list.filter((x) => x.status === 'pending') : [],
                            );
                          })
                        }
                      >
                        拒绝
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {!state || !config ? (
            <div className="boot-card" role="status">
              <Sparkles size={22} className="spin-slow" />
              <p>正在连接伙伴状态…</p>
            </div>
          ) : (
            <>
              {tab === 'overview' && (
                <LifeDashboard
                  rpc={rpc}
                  state={{
                    ...state,
                    observation:
                      state.observation?.serial === config.serial ? state.observation : null,
                  }}
                  config={config}
                  busy={busy}
                  screen={screen}
                  onNavigate={(next, section) => changeTab(next, section)}
                  onControl={control}
                  onObserve={observeScreen}
                />
              )}

              {tab === 'cognition' && (
                <div className="stack">
                  <MemoryGraph
                    rpc={rpc}
                    disabled={busy}
                    revision={state?.memoryGeneration}
                    erasedIds={cognitionErasedIds}
                  />
                  <IntelligenceEvolutionPanel rpc={rpc} />
                  <AgiEvolutionStudio rpc={rpc} />
                </div>
              )}

              {tab === 'notebook' && notebook.view}

              {tab === 'journal' && (
                <div className="stack">
                  <JournalStudioSection rpc={rpc} busy={busy} />
                  <section>
                    <div className="section-heading">
                      <div className="heading-with-icon">
                        <span className="icon-badge">
                          <BookHeart size={16} />
                        </span>
                        <div>
                          <h2>她的日记</h2>
                          <small className="muted">记录每一天的心情与片段</small>
                        </div>
                      </div>
                      <div className="controls compact-controls">
                        <label className="inline-select">
                          <select
                            aria-label="显示日记条数"
                            disabled={busy}
                            value={journalLimit}
                            onChange={(e) => setJournalLimit(Number(e.target.value))}
                          >
                            <option value={50}>最近 50 篇</option>
                            <option value={100}>最近 100 篇</option>
                            <option value={500}>最近 500 篇</option>
                          </select>
                        </label>
                        <button
                          type="button"
                          className="ghost-btn small-btn"
                          disabled={busy}
                          onClick={() => setJournalComposing((prev) => !prev)}
                        >
                          <PenLine size={14} /> {journalComposing ? '收起' : '补记一篇'}
                        </button>
                        <button
                          type="button"
                          className="ghost-btn small-btn"
                          disabled={busy}
                          onClick={() =>
                            run(async () => setRows(await rpc('journal', { limit: journalLimit })))
                          }
                        >
                          <RefreshCw size={14} className={busy ? 'spin' : ''} /> 刷新
                        </button>
                      </div>
                    </div>

                    {journalComposing && (
                      <form
                        className="journal-compose"
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (busy || !journalContent.trim()) return;
                          void run(async () => {
                            await rpc('write-diary', {
                              content: journalContent,
                              mood: journalMood,
                            });
                            setJournalContent('');
                            setJournalMood('');
                            setJournalComposing(false);
                            setRows(await rpc('journal', { limit: journalLimit }));
                            setNotice('日记已保存。');
                          });
                        }}
                      >
                        <label>
                          内容
                          <textarea
                            disabled={busy}
                            rows={5}
                            maxLength={1800}
                            required
                            placeholder="写下想补充记录的内容…"
                            value={journalContent}
                            onChange={(e) => setJournalContent(e.target.value)}
                          />
                        </label>
                        <div className="journal-compose-bar">
                          <input
                            disabled={busy}
                            maxLength={80}
                            placeholder="心情标签（可选，如：开心、平静）"
                            value={journalMood}
                            onChange={(e) => setJournalMood(e.target.value)}
                          />
                          <button
                            className="primary small-btn"
                            type="submit"
                            disabled={busy || !journalContent.trim()}
                          >
                            保存
                          </button>
                        </div>
                      </form>
                    )}

                    {rows.length === 0 ? (
                      <p className="empty">
                        {busy ? '正在翻开日记…' : '日记还是空白，等她慢慢写下第一篇。'}
                      </p>
                    ) : (
                      <div className="journal-grid">
                        {rows.map((entry) => (
                          <article className="row journal-entry" key={entry.id}>
                            <div className="entry-head">
                              <div className="journal-title-group">
                                <h3>{entry.day}</h3>
                                {entry.mood && <span className="mood-pill">{entry.mood}</span>}
                              </div>
                              <button
                                type="button"
                                className="journal-del-btn"
                                title="删除这条日记"
                                aria-label="删除这条日记"
                                disabled={busy}
                                onClick={() => {
                                  if (!window.confirm('删除这条日记？删除后不可恢复。')) return;
                                  void run(async () => {
                                    const result = await rpc('delete-diary', { id: entry.id });
                                    if (!result.deleted)
                                      throw new Error('这条日记不存在或已被删除，请刷新列表。');
                                    setCognitionErasedIds(
                                      Array.isArray(result.deletedIds) ? result.deletedIds : [],
                                    );
                                    setRows(await rpc('journal', { limit: journalLimit }));
                                    setNotice('日记已删除。');
                                  });
                                }}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                            <p className="prose">{entry.content}</p>
                            <small className="entry-meta">
                              <Clock size={12} aria-hidden="true" />{' '}
                              {humanDateTime(entry.createdAt)}
                              {entry.package ? ` · ${humanAppName(entry.package)}` : ''}
                            </small>
                          </article>
                        ))}
                      </div>
                    )}
                  </section>
                </div>
              )}

              {tab === 'history' && (
                <section className="timeline-section">
                  <div className="section-heading">
                    <div className="heading-with-icon">
                      <span className="icon-badge">
                        <History size={16} />
                      </span>
                      <div>
                        <h2>活动时间线</h2>
                        <small className="muted">只列重要的事</small>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="ghost-btn small-btn"
                      disabled={busy}
                      onClick={() =>
                        run(async () =>
                          setRows(await rpc('history', { limit: 500, scope: 'timeline' })),
                        )
                      }
                    >
                      <RefreshCw size={14} className={busy ? 'spin' : ''} /> 刷新
                    </button>
                  </div>

                  <div className="tl-filter-bar" role="tablist" aria-label="按类别筛选动态">
                    {TIMELINE_FILTERS.map((f) => (
                      <button
                        key={f.id || 'all'}
                        type="button"
                        className={'tl-filter-chip' + (timelineFilter === f.id ? ' active' : '')}
                        onClick={() => setTimelineFilter(f.id)}
                      >
                        {f.label}
                      </button>
                    ))}
                    <div className="segmented tl-view-toggle" aria-label="时间线视图模式">
                      <button
                        type="button"
                        aria-pressed={timelineView === 'episodes'}
                        onClick={() => setTimelineView('episodes')}
                      >
                        剧集切片
                      </button>
                      <button
                        type="button"
                        aria-pressed={timelineView === 'raw'}
                        onClick={() => setTimelineView('raw')}
                      >
                        原始流水
                      </button>
                    </div>
                  </div>

                  {timelineGroups.length === 0 ? (
                    <p className="empty">
                      {busy ? '正在整理时间线…' : '暂无关键生活动态。'}
                    </p>
                  ) : (
                    <div className="tl-groups">
                      {timelineGroups.map((group) => {
                        const composition = computeAppComposition(group.items);
                        const episodes = timelineView === 'episodes' ? groupTimelineEpisodes(group.items) : [];
                        return (
                          <div className="tl-day-group" key={group.label}>
                            <div className="tl-day-header">
                              <span>{group.label}</span>
                              <small>
                                {timelineView === 'episodes'
                                  ? `${episodes.length} 个切片 · ${group.items.length} 条`
                                  : `${group.items.length} 条`}
                              </small>
                            </div>
                            {composition.length > 0 && (
                              <div className="tl-day-composition">
                                <div className="composition-bar">
                                  {composition.map((seg, i) => (
                                    <div
                                      key={seg.label}
                                      className="composition-seg"
                                      style={{
                                        width: `${Math.max(4, seg.pct)}%`,
                                        background: [
                                          'var(--accent)',
                                          'var(--accent-2)',
                                          'var(--accent-3)',
                                          'var(--warn)',
                                          'var(--danger)',
                                          'var(--ok)',
                                        ][i % 6],
                                      }}
                                      title={`${seg.label} ${seg.pct}%`}
                                    />
                                  ))}
                                </div>
                                <div className="composition-legend">
                                  {composition.map((seg, i) => (
                                    <span key={seg.label} className="legend-item">
                                      <i
                                        style={{
                                          background: [
                                            'var(--accent)',
                                            'var(--accent-2)',
                                            'var(--accent-3)',
                                            'var(--warn)',
                                            'var(--danger)',
                                            'var(--ok)',
                                          ][i % 6],
                                        }}
                                      />
                                      {seg.label} {seg.pct}%
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}
                            <div className="tl-rail">
                              {timelineView === 'episodes'
                                ? episodes.map((ep) => {
                                    const first = ep.items[0];
                                    const cat = timelineCategory(first);
                                    const CatIcon = TIMELINE_CAT_ICON[cat];
                                    const expanded = !!expandedEpisodes[ep.id];
                                    const startT = ep.startedAt
                                      ? new Date(ep.startedAt).toLocaleTimeString('zh-CN', {
                                          hour: '2-digit',
                                          minute: '2-digit',
                                        })
                                      : '';
                                    const endT = ep.endedAt
                                      ? new Date(ep.endedAt).toLocaleTimeString('zh-CN', {
                                          hour: '2-digit',
                                          minute: '2-digit',
                                        })
                                      : '';
                                    const rangeLabel =
                                      startT && endT && startT !== endT ? `${startT}–${endT}` : endT || startT;
                                    return (
                                      <article className={'tl-node tl-cat-' + cat} key={ep.id}>
                                        <span className="tl-dot" aria-hidden="true">
                                          <CatIcon size={12} />
                                        </span>
                                        <div className="tl-card">
                                          <div className="tl-card-head">
                                            <strong>{ep.headline}</strong>
                                            <div className="tl-card-meta">
                                              {ep.appLabel && (
                                                <span className="event-app-tag">{ep.appLabel}</span>
                                              )}
                                              {ep.items.length > 1 && (
                                                <button
                                                  type="button"
                                                  className="text-button tl-ep-toggle"
                                                  onClick={() =>
                                                    setExpandedEpisodes((prev) => ({
                                                      ...prev,
                                                      [ep.id]: !prev[ep.id],
                                                    }))
                                                  }
                                                >
                                                  {expanded ? '收起细节' : `展开 ${ep.items.length} 条`}
                                                </button>
                                              )}
                                              <time>{rangeLabel}</time>
                                            </div>
                                          </div>
                                          <p className="tl-summary">{ep.summary}</p>
                                          {expanded && ep.items.length > 1 && (
                                            <div className="tl-ep-children">
                                              {ep.items.map((sub, sIdx) => (
                                                <div key={sub.id ?? sIdx} className="tl-ep-child">
                                                  <time>
                                                    {new Date(sub.at).toLocaleTimeString('zh-CN', {
                                                      hour: '2-digit',
                                                      minute: '2-digit',
                                                    })}
                                                  </time>
                                                  <div>
                                                    <strong>{humanEventTitle(sub)}</strong>
                                                    <p>{humanEventSummary(sub)}</p>
                                                  </div>
                                                </div>
                                              ))}
                                            </div>
                                          )}
                                        </div>
                                      </article>
                                    );
                                  })
                                : group.items.map((item, idx) => {
                                    const cat = timelineCategory(item);
                                    const CatIcon = TIMELINE_CAT_ICON[cat];
                                    const app = humanAppName(item.package || item.data?.package);
                                    return (
                                      <article
                                        className={'tl-node tl-cat-' + cat}
                                        key={item.id ?? idx}
                                      >
                                        <span className="tl-dot" aria-hidden="true">
                                          <CatIcon size={12} />
                                        </span>
                                        <div className="tl-card">
                                          <div className="tl-card-head">
                                            <strong>
                                              {humanEventTitle(item)}
                                              {item._repeatCount && item._repeatCount > 1
                                                ? ` ×${item._repeatCount}`
                                                : ''}
                                            </strong>
                                            <div className="tl-card-meta">
                                              {app && <span className="event-app-tag">{app}</span>}
                                              <time dateTime={item.at}>
                                                {new Date(item.at).toLocaleTimeString('zh-CN', {
                                                  hour: '2-digit',
                                                  minute: '2-digit',
                                                })}
                                              </time>
                                            </div>
                                          </div>
                                          <p className="tl-summary">{humanEventSummary(item)}</p>
                                        </div>
                                      </article>
                                    );
                                  })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              )}

              <SettingsPanel
                destination={settingsDestination}
                active={tab === 'settings'}
                savedConfig={config}
                rpc={rpc}
                onSaved={setConfig}
                refresh={refresh}
                models={models}
                setModels={setModels}
              />
            </>
          )}
        </div>
      </div>

      {paletteOpen && (
        <div
          className="cmd-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="快捷命令面板"
          onClick={() => setPaletteOpen(false)}
        >
          <div className="cmd-modal" onClick={(e) => e.stopPropagation()}>
            <div className="cmd-search">
              <Command size={16} aria-hidden="true" />
              <input
                autoFocus
                placeholder="输入页面、设置项或主题名称…"
                value={paletteQuery}
                onChange={(e) => setPaletteQuery(e.target.value)}
              />
              <button
                type="button"
                className="cmd-close"
                aria-label="关闭命令面板"
                onClick={() => setPaletteOpen(false)}
              >
                <X size={15} />
              </button>
            </div>
            <div className="cmd-list">
              {filteredCommands.length === 0 ? (
                <p className="empty">没有匹配的命令。</p>
              ) : (
                filteredCommands.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="cmd-item"
                    onClick={() => {
                      item.action();
                      setPaletteOpen(false);
                    }}
                  >
                    <span className="cmd-group">{item.group}</span>
                    <span>{item.label}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
      {closeDialogOpen && desktop && (
        <div
          className="cmd-backdrop close-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="关闭 Phone Life"
          onClick={() => setCloseDialogOpen(false)}
        >
          <div className="close-modal" onClick={(e) => e.stopPropagation()}>
            <div className="close-modal-head">
              <div>
                <h3>关闭 Phone Life</h3>
                <p>关掉窗口后怎么处理？之后可以在托盘菜单里改。</p>
              </div>
              <button
                type="button"
                className="cmd-close"
                aria-label="取消关闭"
                onClick={() => setCloseDialogOpen(false)}
              >
                <X size={15} />
              </button>
            </div>
            <div className="close-choice-grid">
              <button
                type="button"
                className="close-choice"
                onClick={() => {
                  setCloseDialogOpen(false);
                  void desktop.resolveClose?.({ action: 'tray', remember: closeRemember });
                }}
              >
                <strong>隐藏到系统托盘</strong>
                <span>窗口收进右下角托盘，她在后台照常活动</span>
              </button>
              <button
                type="button"
                className="close-choice danger"
                onClick={() => {
                  setCloseDialogOpen(false);
                  void desktop.resolveClose?.({ action: 'quit', remember: closeRemember });
                }}
              >
                <strong>彻底退出应用</strong>
                <span>停掉后台服务、断开手机，然后退出</span>
              </button>
            </div>
            <div className="close-modal-foot">
              <label className="close-remember">
                <input
                  type="checkbox"
                  checked={closeRemember}
                  onChange={(e) => setCloseRemember(e.target.checked)}
                />
                <span>记住我的选择</span>
              </label>
              <button
                type="button"
                className="ghost"
                onClick={() => setCloseDialogOpen(false)}
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
