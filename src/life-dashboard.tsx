import React, { useEffect, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  BookHeart,
  Network,
  Pause,
  Play,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import {
  filterKeyTimelineEvents,
  humanAppName,
  humanEventSummary,
  humanEventTitle,
} from './client-format.js';
import type { DoctorItem, DoctorReport, Rpc } from './settings-rpc.js';
import {
  ActivityRhythmChart,
  PhoneTelemetryStage,
  type HourBin,
} from './visualizations.js';
import { CompanionInteractionRow } from './companion-studio.js';
import { DesktopPresenceAndFeeds } from './agi-workspace.js';

export const modeNames: Record<string, string> = {
  running: '正在生活',
  paused: '已暂停',
  stopped: '未启动',
  takeover: '人工接管',
  emergency: '紧急停止',
};

const shortDate = (at: string) =>
  new Date(at).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

export function LifeDashboard({
  rpc,
  state,
  config,
  busy,
  screen,
  onNavigate,
  onControl,
  onObserve,
}: {
  rpc: Rpc;
  state: any;
  config: any;
  busy: boolean;
  screen: any;
  onNavigate: (tab: string, settingsSection?: string) => void;
  onControl: (mode: string) => void;
  onObserve: () => void;
}) {
  const [events, setEvents] = useState<any[] | null>(null);
  const [doctor, setDoctor] = useState<DoctorReport | null>(null);
  const [error, setError] = useState('');
  const [dayOffset, setDayOffset] = useState(0);
  const [selectedHour, setSelectedHour] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    void rpc('doctor')
      .then((report) => {
        if (active && report && Array.isArray(report.items)) setDoctor(report);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [
    rpc,
    config?.serial,
    config?.dataConsent,
    config?.models?.planning?.provider,
    config?.models?.planning?.model,
  ]);

  const doctorItems: DoctorItem[] = doctor?.items ?? [
    {
      id: 'model',
      label: '规划模型',
      status: config?.models?.planning ? 'ok' : 'missing',
      detail: config?.models?.planning ? config.models.planning.model : '未选择规划模型',
      tab: 'settings',
    },
    {
      id: 'device',
      label: '设备与授权',
      status:
        config?.serial && config?.dedicatedDeviceConfirmed && config?.dataConsent
          ? 'ok'
          : 'missing',
      detail:
        config?.serial && config?.dedicatedDeviceConfirmed && config?.dataConsent
          ? `已绑定 ${config.serial}`
          : '待补全设备绑定与授权',
      tab: 'settings',
    },
  ];
  const doctorIssues = doctorItems.filter((item) => item.status === 'missing');

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const records = await rpc('history', { limit: 500, scope: 'timeline' });
        if (active) {
          setEvents(records);
          setError('');
        }
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 30000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [rpc]);

  const currentHour = new Date().getHours();
  const date = new Date();
  date.setDate(date.getDate() - dayOffset);
  date.setHours(0, 0, 0, 0);
  const end = new Date(date);
  end.setDate(end.getDate() + 1);

  const keyEvents = filterKeyTimelineEvents(events ?? []);
  const daily = keyEvents.filter(
    (event) => Date.parse(event.at) >= date.getTime() && Date.parse(event.at) < end.getTime(),
  );
  const bins: HourBin[] = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: `${String(hour).padStart(2, '0')}:00`,
    count: daily.filter((event) => new Date(event.at).getHours() === hour).length,
    isCurrent: dayOffset === 0 && hour === currentHour,
  }));
  const visible = daily
    .filter((event) => selectedHour === null || new Date(event.at).getHours() === selectedHour)
    .slice(0, 5);

  const isLive = state.mode === 'running';

  return (
    <div className="dashboard">
      {doctorIssues.length > 0 && (
        <section className="doctor-strip" aria-label="运行环境提示">
          <div className="doctor-head">
            <div className="doctor-title">
              <span className="doctor-icon warn">
                <ShieldAlert size={16} />
              </span>
              <strong>还有 {doctorIssues.length} 项基础配置待完善</strong>
            </div>
            <div className="doctor-pills">
              {doctorIssues.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={'doctor-pill ' + item.status}
                  title={item.detail}
                  onClick={() =>
                    onNavigate(
                      'settings',
                      item.id === 'model' ? 'sec-mind' : 'sec-device',
                    )
                  }
                >
                  <span className="pill-indicator" />
                  {item.label}
                </button>
              ))}
            </div>
          </div>
          <p className="muted doctor-detail">
            {doctorIssues.map((item) => `${item.label}：${item.detail}`).join(' · ')}
          </p>
        </section>
      )}

      <section className="companion-card" data-live={isLive ? 'true' : 'false'}>
        <div className="companion-mesh" aria-hidden="true" />
        <div className="companion-copy">
          <div className="companion-kicker">
            <span className="kicker-tag">
              <Sparkles size={13} />
              {config.companionRole || '你的私人 AI 手机伙伴'}
            </span>
            <span className={'mode-badge ' + state.mode}>
              <span className="mode-dot" />
              {modeNames[state.mode] ?? state.mode}
              {isLive && (
                <span className="mini-eq" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
              )}
            </span>
          </div>
          <h2>{config.companionName || '伙伴'}的此刻</h2>
          <p className="activity-title">{state.life?.activity || '新的一天，慢慢开始。'}</p>
          <div className="thought-card">
            <span className="thought-mark" aria-hidden="true">
              “
            </span>
            <p className="thought">{state.life?.thought || '还没有留下想法。'}</p>
          </div>
          <div className="companion-meta">
            {state.life?.mood && <span className="meta-chip">心情 · {state.life.mood}</span>}
            {state.lifeRhythm?.phaseLabel && (
              <span className="meta-chip">节律 · {state.lifeRhythm.phaseLabel}</span>
            )}
            {typeof state.activeCuriosityCount === 'number' && state.activeCuriosityCount > 0 && (
              <span className="meta-chip">好奇心课题 · {state.activeCuriosityCount}</span>
            )}
            {typeof state.pendingOwnerNotesCount === 'number' && state.pendingOwnerNotesCount > 0 && (
              <span className="meta-chip">待读纸条 · {state.pendingOwnerNotesCount}</span>
            )}
            <span className="meta-chip">
              {state.life?.updatedAt ? '记录于 ' + shortDate(state.life.updatedAt) : '暂无记录'}
            </span>
            {state.wakeAt && (
              <span className="meta-chip">下次醒来 · {shortDate(state.wakeAt)}</span>
            )}
          </div>
          <div className="controls">
            <button
              className="primary hero-cta"
              disabled={busy}
              onClick={() => onControl(isLive ? 'paused' : 'running')}
            >
              {isLive ? <Pause size={16} /> : <Play size={16} />}
              {isLive ? '暂停一下' : state.mode === 'stopped' ? '开始生活' : '继续生活'}
            </button>
            <button className="ghost-btn" disabled={busy} onClick={() => onNavigate('journal')}>
              <BookHeart size={16} />
              翻开日记
            </button>
            <button className="ghost-btn" disabled={busy} onClick={() => onNavigate('cognition')}>
              <Network size={16} />
              记忆星图
            </button>
          </div>
        </div>
        <div
          className="companion-orbit"
          data-live={isLive ? 'true' : 'false'}
          aria-hidden="true"
        >
          <div className="orbit-aura" />
          <div className="orbit orbit-outer">
            <span className="orbit-dot" />
          </div>
          <div className="orbit orbit-one">
            <span className="orbit-dot" />
          </div>
          <div className="orbit orbit-two">
            <span className="orbit-dot" />
          </div>
          <div className="companion-initial">
            <span>{(config.companionName || '伴').slice(0, 1)}</span>
          </div>
          <span className="orbit-caption">
            {state.life?.mood || modeNames[state.mode] || state.mode}
          </span>
        </div>
      </section>

      <div className="dashboard-grid">
        <section className="activity-card">
          <div className="section-heading">
            <div className="heading-with-icon">
              <span className="icon-badge">
                <Activity size={16} />
              </span>
              <h2>24小时节律与动态</h2>
            </div>
            <div className="segmented" aria-label="活动日期">
              {['今天', '昨天'].map((label, index) => (
                <button
                  key={label}
                  aria-pressed={dayOffset === index}
                  onClick={() => {
                    setDayOffset(index);
                    setSelectedHour(null);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <p className="muted chart-sub">
            {date.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })} ·{' '}
            {events === null ? '读取中…' : `关键动态 ${daily.length} 条`}
          </p>
          {error && (
            <p className="error" role="alert">
              动态读取失败：{error}
            </p>
          )}
          <ActivityRhythmChart
            bins={bins}
            selectedHour={selectedHour}
            onSelectHour={setSelectedHour}
          />
          <div className="activity-selection">
            <select
              aria-label="按时段查看活动"
              value={selectedHour ?? ''}
              onChange={(event) =>
                setSelectedHour(event.target.value === '' ? null : Number(event.target.value))
              }
            >
              <option value="">全天动态</option>
              {bins.map((bin) => (
                <option value={bin.hour} key={bin.hour}>
                  {bin.hour}:00 - {bin.hour + 1}:00 · {bin.count} 条
                </option>
              ))}
            </select>
            <small>
              {selectedHour === null
                ? '点击柱形可按时段筛选'
                : `${selectedHour}:00 - ${selectedHour + 1}:00 · ${bins[selectedHour].count} 条`}
            </small>
            {selectedHour !== null && (
              <button className="text-button" onClick={() => setSelectedHour(null)}>
                查看全天
              </button>
            )}
          </div>
          {visible.length ? (
            <div className="event-list">
              {visible.map((event) => (
                <div className="event-item" key={event.id}>
                  <time dateTime={event.at}>
                    {new Date(event.at).toLocaleTimeString('zh-CN', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </time>
                  <div>
                    <strong>
                      {humanEventTitle(event)}
                      {event._repeatCount && event._repeatCount > 1
                        ? ` ×${event._repeatCount}`
                        : ''}
                      {event.package ? (
                        <span className="event-app-tag">{humanAppName(event.package)}</span>
                      ) : null}
                    </strong>
                    <p>{humanEventSummary(event)}</p>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="chart-empty">
              {loading
                ? '正在读取动态…'
                : events === null
                  ? '暂时无法读取动态'
                  : daily.length
                    ? '这个时段暂无记录'
                    : '这一天还没有关键动态'}
            </p>
          )}
          <button className="text-button" onClick={() => onNavigate('history')}>
            查看完整时间线 <ArrowUpRight size={14} />
          </button>
        </section>

        <PhoneTelemetryStage
          screen={screen}
          observation={state.observation}
          reason={state.reason}
          busy={busy}
          onObserve={onObserve}
          shortDate={shortDate}
        />
      </div>

      <CompanionInteractionRow rpc={rpc} rhythm={state.lifeRhythm} busy={busy} />
      <DesktopPresenceAndFeeds rpc={rpc} busy={busy} companionName={state.config?.companionName} />
    </div>
  );
}
