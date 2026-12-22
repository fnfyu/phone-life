import React, { useId } from 'react';
import {
  Area,
  Bar,
  Cell,
  ComposedChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BatteryCharging, Flame, RefreshCw, Smartphone, Sparkles } from 'lucide-react';
import { humanAppName, visibleRuntimeReason } from './client-format.js';

export type HourBin = {
  hour: number;
  label: string;
  count: number;
  isCurrent: boolean;
};

function hourColor(hour: number, selected: boolean, isCurrent: boolean) {
  if (selected) return 'var(--accent-bright)';
  if (isCurrent) return 'var(--accent-2, var(--accent-bright))';
  if (hour >= 5 && hour < 9) return 'var(--bar-dawn, #f59e0b)';
  if (hour >= 9 && hour < 17) return 'var(--bar-day, #34d399)';
  if (hour >= 17 && hour < 21) return 'var(--bar-dusk, #fb7185)';
  return 'var(--bar-night, #818cf8)';
}

export function ActivityRhythmChart({
  bins,
  selectedHour,
  onSelectHour,
}: {
  bins: HourBin[];
  selectedHour: number | null;
  onSelectHour: (hour: number | null) => void;
}) {
  const areaGradId = useId();
  return (
    <div className="viz-chart-shell" role="group" aria-label="24小时生活节律可视化图">
      <ResponsiveContainer width="100%" height={208}>
        <ComposedChart
          data={bins}
          margin={{ top: 14, right: 8, left: -24, bottom: 2 }}
          onClick={(chartState: any) => {
            const payload = chartState?.activePayload?.[0]?.payload;
            if (payload && typeof payload.hour === 'number') {
              onSelectHour(selectedHour === payload.hour ? null : payload.hour);
            }
          }}
        >
          <defs>
            <linearGradient id={areaGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent-bright)" stopOpacity={0.36} />
              <stop offset="95%" stopColor="var(--accent)" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <XAxis
            dataKey="label"
            interval={3}
            tick={{ fill: 'var(--muted)', fontSize: 11 }}
            axisLine={{ stroke: 'var(--line)' }}
            tickLine={false}
          />
          <YAxis
            allowDecimals={false}
            tick={{ fill: 'var(--muted)', fontSize: 10 }}
            axisLine={false}
            tickLine={false}
          />
          <Tooltip
            cursor={{ fill: 'var(--soft)', opacity: 0.35 }}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const item = payload[0].payload as HourBin;
              return (
                <div className="viz-tooltip">
                  <strong>
                    {String(item.hour).padStart(2, '0')}:00 –{' '}
                    {String(item.hour + 1).padStart(2, '0')}:00
                  </strong>
                  <span>
                    {item.count} 条动态{item.isCurrent ? ' · 当前时段' : ''}
                  </span>
                </div>
              );
            }}
          />
          <Area
            type="monotone"
            dataKey="count"
            stroke="var(--accent-bright)"
            strokeWidth={2}
            fill={`url(#${areaGradId})`}
            isAnimationActive={false}
          />
          <Bar
            dataKey="count"
            barSize={12}
            radius={[6, 6, 2, 2]}
            isAnimationActive={false}
            style={{ cursor: 'pointer' }}
          >
            {bins.map((bin) => (
              <Cell
                key={bin.hour}
                fill={hourColor(bin.hour, selectedHour === bin.hour, bin.isCurrent)}
                fillOpacity={
                  selectedHour === null || selectedHour === bin.hour ? 0.92 : 0.3
                }
              />
            ))}
          </Bar>
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

export function PhoneTelemetryStage({
  screen,
  observation,
  reason,
  busy,
  onObserve,
  shortDate,
}: {
  screen: any;
  observation: any;
  reason?: string;
  busy: boolean;
  onObserve: () => void;
  shortDate: (at: string) => string;
}) {
  const battery = typeof observation?.battery === 'number' ? observation.battery : null;
  const temp = typeof observation?.temperature === 'number' ? observation.temperature : null;
  const appLabel = observation?.package ? humanAppName(observation.package) : '尚未读取';
  const displayReason = visibleRuntimeReason(reason);
  return (
    <section className="device-card">
      <div className="section-heading">
        <div className="heading-with-icon">
          <span className="icon-badge">
            <Smartphone size={16} />
          </span>
          <h2>手机一瞥</h2>
        </div>
        <button className="ghost-btn small-btn" disabled={busy} onClick={onObserve}>
          <RefreshCw size={14} className={busy ? 'spin' : ''} />
          刷新画面
        </button>
      </div>
      <div className="device-preview">
        <div className="mini-phone">
          <span className="phone-notch" aria-hidden="true" />
          <span className="phone-glare" aria-hidden="true" />
          {screen?.screenshot ? (
            <img src={'data:image/png;base64,' + screen.screenshot} alt="最近一次手机截图" />
          ) : (
            <span className="phone-placeholder">
              <Sparkles size={16} />
              {screen?.sensitive ? '敏感界面' : '暂无画面'}
            </span>
          )}
        </div>
        <div className="device-summary">
          <small>当前所在应用</small>
          <p className="pkg-pill" title={observation?.package || ''}>
            {appLabel}
          </p>
          <div className="telemetry-bars">
            <div className="telemetry-item">
              <div className="telemetry-head">
                <span>
                  <BatteryCharging size={13} /> 电量
                </span>
                <strong>{battery !== null ? `${battery}%` : '未知'}</strong>
              </div>
              <div className="telemetry-track">
                <div
                  className={
                    'telemetry-fill' + (battery !== null && battery <= 20 ? ' low' : ' ok')
                  }
                  style={{
                    width: `${battery !== null ? Math.max(4, Math.min(100, battery)) : 0}%`,
                  }}
                />
              </div>
            </div>
            <div className="telemetry-item">
              <div className="telemetry-head">
                <span>
                  <Flame size={13} /> 温度
                </span>
                <strong>{temp !== null ? `${temp}°C` : '未知'}</strong>
              </div>
              <div className="telemetry-track">
                <div
                  className={
                    'telemetry-fill' + (temp !== null && temp >= 40 ? ' warm' : ' cool')
                  }
                  style={{
                    width: `${temp !== null ? Math.max(6, Math.min(100, (temp / 50) * 100)) : 0}%`,
                  }}
                />
              </div>
            </div>
          </div>
          <small className="capture-stamp">
            {screen?.capturedAt ? '更新于 ' + shortDate(screen.capturedAt) : '点击右上角刷新读取'}
          </small>
        </div>
      </div>
      {displayReason && <p className="device-reason">{displayReason}</p>}
    </section>
  );
}
