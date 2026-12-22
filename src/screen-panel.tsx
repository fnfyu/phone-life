import React, { useEffect, useRef, useState } from 'react';
import type { Observation } from './types.js';
import {
  perceptionDefaults,
  type PerceptionConfig,
  type RectPx,
  type SemanticTarget,
  type TargetCandidate,
  type TargetResolution,
} from './screen-types.js';
import { deviceRegionToImage } from './screen-geometry.js';

type Props = {
  deviceSerial?: string;
  rpc: (method: string, payload?: any) => Promise<any>;
  disabled?: boolean;
  onNotice?: (text: string) => void;
  onConfig?: (config: PerceptionConfig) => void;
};
type RecordValue = Record<string, any>;
type Draft = {
  description: string;
  text: string;
  context: string;
  resourceId: string;
  role: string;
  within: string;
  expectedKind: string;
  expectedValue: string;
  expectedResourceId: string;
  expectedProperty: string;
  expectedState: boolean;
};
const initialDraft: Draft = {
  description: '',
  text: '',
  context: '',
  resourceId: '',
  role: '',
  within: '',
  expectedKind: '',
  expectedValue: '',
  expectedResourceId: '',
  expectedProperty: 'selected',
  expectedState: false,
};
const modeText = (m: string) =>
  ({
    running: '自主生活中',
    paused: '已暂停',
    takeover: '人工接管中',
    stopped: '未启动',
    emergency: '紧急停止',
  })[m] ?? (m === '未知' ? '暂未连接' : m);
const bridgeSummary = (access: RecordValue) => {
  if (access.connected === true) return '已连上';
  if (access.status === 'failed') return '检查失败';
  if (access.installed === false) return '未安装';
  if (access.enabled === false) return '已安装，未开启';
  if (access.enabled === true && access.connected === false) return '已开启，未连接';
  return '待检测';
};
const ocrSummary = (ocr: RecordValue) => {
  const langs = ocr.languages && typeof ocr.languages === 'object' ? ocr.languages : {};
  if (ocr.ready === true) {
    if (langs.chi_sim === true) return '可用（支持中英文）';
    if (langs.eng === true) return '仅英文可用';
    return '可用';
  }
  if (ocr.ready === false) return '暂不可用';
  return '待检测';
};
const resolutionSummary = (status?: string) =>
  ({
    resolved: '已找到目标',
    ambiguous: '找到多个相似目标',
    unresolved: '未找到匹配目标',
    stale: '画面已过期',
  })[status ?? ''] ?? (status || '未知');
const shortTime = (value: unknown) => {
  if (typeof value !== 'string' || !value) return '未知时间';
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? value
    : d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
};
const fields = [
  ['maxObservationAgeMs', '观察有效期（毫秒）', 1000, 60000],
  ['maxSkewMs', '来源最大时差（毫秒）', 250, 15000],
  ['groundingTimeoutMs', '视觉定位超时（毫秒）', 1000, 120000],
  ['uiautomatorTimeoutMs', 'UIAutomator 超时（毫秒）', 1000, 10000],
  ['uiautomatorCooldownMs', 'UIAutomator 冷却（毫秒）', 1000, 120000],
] as const;
const obj = (v: any): RecordValue => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const array = (v: any): any[] => (Array.isArray(v) ? v : []);
const text = (v: any, fallback = '未知'): string =>
  typeof v === 'string' && v
    ? v
    : typeof v === 'number' && Number.isFinite(v)
      ? String(v)
      : fallback;
const bool = (v: any) => (v === true ? 'true' : v === false ? 'false' : '未知');
const json = (v: any) => JSON.stringify(v, null, 2) ?? '未提供';
const id = (v: any): v is string => typeof v === 'string' && !!v.trim() && v.length <= 240;
const fresh = (expires: any) =>
  typeof expires === 'string' &&
  Number.isFinite(Date.parse(expires)) &&
  Date.parse(expires) > Date.now();
const age = (at: any) =>
  typeof at === 'string' && Number.isFinite(Date.parse(at))
    ? `${Date.now() - Date.parse(at)} ms`
    : '未知';
const rect = (v: any, w: number, h: number): v is RectPx =>
  Array.isArray(v) &&
  v.length === 4 &&
  v.every((n: any) => typeof n === 'number' && Number.isFinite(n)) &&
  v[0] >= 0 &&
  v[1] >= 0 &&
  v[2] > v[0] &&
  v[3] > v[1] &&
  v[2] <= w &&
  v[3] <= h;
const plain = (v: string, max: number) =>
  !!v.trim() && v.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v);
function intentFrom(d: Draft, o: Observation | null): SemanticTarget {
  if (!plain(d.description, 400)) throw Error('请填写有效的目标描述（最多400字）。');
  const intent: SemanticTarget = { description: d.description.trim() };
  for (const key of ['text', 'context', 'resourceId', 'role'] as const)
    if (d[key]) {
      if (!plain(d[key], key === 'context' ? 400 : 240)) throw Error('目标约束无效。');
      intent[key] = d[key].trim();
    }
  if (d.within.trim()) {
    let box: any;
    try {
      box = JSON.parse(d.within);
    } catch {
      throw Error('区域必须是 JSON 数组 [left,top,right,bottom]。');
    }
    if (
      !o?.screen ||
      !rect(box, o.screen.geometry.width, o.screen.geometry.height) ||
      !box.every(Number.isInteger) ||
      box.some((n: number) => n > 20000)
    )
      throw Error('区域必须是当前设备范围内的整数像素矩形；请先人工观察。');
    intent.within = box;
  }
  if (d.expectedKind) {
    if (
      !['visible-text', 'package', 'activity', 'node-state'].includes(d.expectedKind) ||
      !plain(d.expectedValue, 240)
    )
      throw Error('请填写有效的预期核验值。');
    intent.expected = {
      kind: d.expectedKind as NonNullable<SemanticTarget['expected']>['kind'],
      value: d.expectedValue.trim(),
    };
    if (d.expectedKind === 'node-state') {
      if (
        !plain(d.expectedResourceId, 240) ||
        !['selected', 'checked', 'enabled'].includes(d.expectedProperty)
      )
        throw Error('节点状态核验需要 resourceId 与有效属性。');
      Object.assign(intent.expected, {
        resourceId: d.expectedResourceId.trim(),
        property: d.expectedProperty,
        state: d.expectedState,
      });
    }
  }
  return intent;
}
function bindingProblem(
  o: Observation | null,
  r: TargetResolution | null,
  actualSerial: any,
  maxAge: number,
): string {
  const s = o?.screen;
  if (!o || !s || !r) return '请先人工观察并定位当前目标。';
  if (
    !id(r.id) ||
    !id(s.observationId) ||
    !id(r.observationId) ||
    r.observationId !== s.observationId
  )
    return '观察 / 定位 ID 不匹配。';
  if (!o.connected || !id(actualSerial) || o.serial !== actualSerial || r.deviceId !== o.serial)
    return '实际选中设备与观察 / 定位不匹配或已断开。';
  if (!s.current || !fresh(s.expiresAt) || !fresh(r.expiresAt))
    return '观察或定位已过期；请重新观察定位。';
  if (
    s.image &&
    (!Number.isFinite(Date.parse(s.image.capturedAt)) ||
      Date.now() - Date.parse(s.image.capturedAt) > maxAge ||
      Date.parse(s.image.capturedAt) > Date.now() + 5000)
  )
    return '截图采样时间未知或已过期；请重新观察。';
  if (o.sensitive || s.protection?.secureWindow || s.protection?.passwordEvidence === 'positive')
    return '受保护 / 敏感画面不可测试点击。';
  if (
    !id(r.windowId) ||
    r.windowId !== s.windowId ||
    !id(r.windowFingerprint) ||
    r.windowFingerprint !== s.windowFingerprint ||
    r.appId !== o.package
  )
    return '当前应用 / 窗口证据不匹配。';
  if (
    s.image &&
    (s.image.phoneActionable !== true ||
      !id(s.image.id) ||
      s.image.observationId !== s.observationId ||
      r.screenshotId !== s.image.id)
  )
    return '截图 ID 不匹配或不是当前可操作图片。';
  if (!s.image && r.screenshotId) return '缺少定位所引用的截图。';
  return '';
}
function candidateProblem(c: TargetCandidate, o: Observation): string {
  const s = o.screen!;
  return !id(c?.id) ||
    c.windowId !== s.windowId ||
    !rect(c.boundsPx, s.geometry.width, s.geometry.height) ||
    !c.pointPx ||
    !Number.isFinite(c.pointPx.x) ||
    !Number.isFinite(c.pointPx.y) ||
    c.pointPx.x < c.boundsPx[0] ||
    c.pointPx.x >= c.boundsPx[2] ||
    c.pointPx.y < c.boundsPx[1] ||
    c.pointPx.y >= c.boundsPx[3]
    ? '候选 ID、窗口或坐标无效。'
    : '';
}

/** Standalone child of the existing .pl root. Only status is read on mount. */
export function ScreenPanel({ rpc, disabled = false, onNotice, onConfig, deviceSerial }: Props) {
  const [status, setStatus] = useState<RecordValue | null>(null),
    [observation, setObservation] = useState<Observation | null>(null),
    [resolution, setResolution] = useState<TargetResolution | null>(null);
  const [draft, setDraft] = useState<Draft>({ ...initialDraft }),
    [config, setConfig] = useState<RecordValue>({ ...perceptionDefaults });
  const [selected, setSelected] = useState(''),
    [confirmation, setConfirmation] = useState(''),
    [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [receipt, setReceipt] = useState<any>(null),
    [expired, setExpired] = useState(false);
  const life = useRef({ active: false, epoch: 0 }),
    lock = useRef(false),
    blocked = useRef(disabled),
    editVersion = useRef(0),
    configDirty = useRef(false),
    consumed = useRef('');
  blocked.current = disabled;
  const invalidate = () => {
    setConfirmation('');
    setSelected('');
    setExpired(false);
  };
  const notify = (message: string) => {
    setNotice(message);
    try {
      onNotice?.(message);
    } catch {
      /* The host notice is not execution evidence. */
    }
  };
  async function run(method: string, payload: any, accept: (result: any) => void) {
    if (!life.current.active || blocked.current || lock.current) return;
    lock.current = true;
    const epoch = life.current.epoch;
    const valid = () => life.current.active && life.current.epoch === epoch && !blocked.current;
    setBusy(method);
    setError('');
    setConfirmation('');
    try {
      const result = await rpc(method, payload);
      if (valid()) accept(result);
    } catch (e) {
      if (valid())
        setError(
          (e instanceof Error ? e.message : String(e)) +
            (method === 'screen-click'
              ? '；派发结果可能未知；不会自动重试，请重新观察并核对执行证据。'
              : ''),
        );
    } finally {
      if (life.current.epoch === epoch) {
        lock.current = false;
        if (valid()) setBusy('');
      }
    }
  }
  const readStatus = () =>
    run('screen-status', undefined, (result) => {
      if (!result || typeof result !== 'object' || Array.isArray(result))
        throw Error('状态回执缺失；保留旧快照，不代表当前可用。');
      setStatus(result);
      invalidate();
      setResolution(null);
      if (!configDirty.current && result.config) setConfig({ ...result.config });
    });
  useEffect(() => {
    life.current.active = true;
    ++life.current.epoch;
    lock.current = false;
    consumed.current = '';
    setBusy('');
    setStatus(null);
    setObservation(null);
    setResolution(null);
    invalidate();
    if (!disabled) void readStatus();
    return () => {
      life.current.active = false;
      ++life.current.epoch;
    };
  }, [rpc, disabled, deviceSerial]);
  const maxAge = Number.isFinite(status?.config?.maxObservationAgeMs)
    ? status!.config.maxObservationAgeMs
    : perceptionDefaults.maxObservationAgeMs;
  useEffect(() => {
    const times = [observation?.screen?.expiresAt, resolution?.expiresAt]
      .filter(Boolean)
      .map((value) => Date.parse(value!));
    if (observation?.screen?.image)
      times.push(Date.parse(observation.screen.image.capturedAt) + maxAge);
    if (!times.length) return;
    const expiry = Math.min(...times);
    if (!Number.isFinite(expiry) || expiry <= Date.now()) {
      setExpired(true);
      setConfirmation('');
      return;
    }
    const timer = setTimeout(
      () => {
        if (life.current.active) {
          setExpired(true);
          setConfirmation('');
        }
      },
      Math.min(expiry - Date.now() + 1, 2147483647),
    );
    return () => clearTimeout(timer);
  }, [observation, resolution, maxAge]);
  const update = (patch: Partial<Draft>) => {
    if (blocked.current) return;
    ++editVersion.current;
    setDraft((current) => ({ ...current, ...patch }));
    invalidate();
    setResolution(null);
  };
  const acceptObservation = (value: any): Observation => {
    if (!value || typeof value !== 'object' || !id(value.serial) || !Array.isArray(value.ui))
      throw Error('观察回执缺失或无效。');
    if (deviceSerial !== undefined && value.serial !== deviceSerial)
      throw Error('观察来自其他设备，请重新观察当前设备。');
    setObservation(value);
    invalidate();
    return value;
  };
  const observe = () => {
    if (lock.current || disabled) return;
    invalidate();
    setResolution(null);
    return run('screen-observe', {}, (result) => {
      acceptObservation(result?.observation);
      notify('已读取人工观察；未执行点击，不会自动持续采集。');
    });
  };
  const resolve = () => {
    if (lock.current || disabled) return;
    let intent: SemanticTarget;
    try {
      intent = intentFrom(draft, observation);
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    const revision = editVersion.current;
    invalidate();
    setResolution(null);
    const observationId = observation?.screen?.observationId;
    return run(
      'screen-resolve',
      { intent, ...(id(observationId) ? { observationId } : {}) },
      (result) => {
        if (revision !== editVersion.current) return;
        const r = result?.resolution;
        if (
          !r ||
          !id(r.id) ||
          !Array.isArray(r.candidates) ||
          !['resolved', 'ambiguous', 'stale', 'unresolved'].includes(r.status)
        )
          throw Error('定位回执无效。');
        acceptObservation(result.observation);
        setResolution(r);
        setStatus((current) => ({ ...current, mode: result.mode }));
        notify('定位测试完成；未点击。候选、置信度不是权限或业务成功证据。');
      },
    );
  };
  const capabilities = obj(status?.capabilities),
    access = obj(capabilities.accessibility),
    ocr = obj(capabilities.ocr),
    imageComparison = obj(capabilities.imageComparison),
    metrics = obj(status?.metrics);
  const mode = text(status?.mode),
    candidates = array(resolution?.candidates) as TargetCandidate[],
    selectedCandidate = candidates.find((c) => c.id === selected);
  const binding = bindingProblem(observation, resolution, capabilities.serial, maxAge);
  const uniqueIds =
    candidates.every((c) => id(c.id)) &&
    new Set(candidates.map((c) => c.id)).size === candidates.length;
  const resolvedCandidate = resolution?.candidate;
  const sole =
    resolution?.status === 'resolved' &&
    candidates.length === 1 &&
    uniqueIds &&
    id(resolvedCandidate?.id) &&
    resolvedCandidate.id === candidates[0]?.id;
  const candidateIssue =
    selectedCandidate && observation?.screen
      ? candidateProblem(selectedCandidate, observation)
      : '请显式选择候选。';
  const diagnosticActivity =
    observation?.package === 'com.dsh.phonelife.voice' &&
    /(?:^|[./])UiDiagnosticActivity$/.test(observation.screen?.activity ?? '');
  const modeAllowed = mode === 'takeover' || (mode === 'paused' && diagnosticActivity);
  const eligibility =
    !binding &&
    !expired &&
    !!sole &&
    !!selectedCandidate &&
    !candidateIssue &&
    selectedCandidate.visible === true &&
    selectedCandidate.enabled === true &&
    selectedCandidate.clickable === true &&
    modeAllowed;
  const key =
    resolution && observation?.screen
      ? `${life.current.epoch}:${editVersion.current}:${resolution.id}:${observation.screen.observationId}:${selected}`
      : '';
  const click = () => {
    if (
      lock.current ||
      disabled ||
      !eligibility ||
      !key ||
      confirmation !== key ||
      consumed.current === resolution?.id ||
      !fresh(resolution?.expiresAt) ||
      !fresh(observation?.screen?.expiresAt)
    )
      return;
    consumed.current = resolution!.id;
    setConfirmation('');
    return run(
      'screen-click',
      {
        resolutionId: resolution!.id,
        observationId: observation!.screen!.observationId,
        confirmation: true,
      },
      (result) => {
        setReceipt(result);
        setResolution(null);
        invalidate();
        if (result?.observation) acceptObservation(result.observation);
        notify(
          '已收到测试点击回执；请核对 stage / verification / 执行证据。命令确认或画面变化不代表业务成功，不自动重放。',
        );
      },
    );
  };
  const save = () => {
    if (lock.current || disabled) return;
    const partial: RecordValue = {};
    try {
      for (const k of ['ocrEnabled', 'visionEnabled']) {
        if (typeof config[k] !== 'boolean') throw Error('辅助开关必须为布尔值。');
        partial[k] = config[k];
      }
      for (const [k, label, min, max] of fields) {
        const value =
          typeof config[k] === 'string' && config[k].trim() === '' ? NaN : Number(config[k]);
        if (!Number.isInteger(value) || value < min || value > max)
          throw Error(`${label}必须为 ${min}–${max} 的整数。`);
        partial[k] = value;
      }
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    invalidate();
    setResolution(null);
    return run('save-perception-config', partial, (result) => {
      if (!result?.config || result.mode !== 'paused')
        throw Error('配置回执未确认 paused；请刷新状态核对，不能推断已保存。');
      setConfig({ ...result.config });
      onConfig?.(result.config);
      configDirty.current = false;
      setStatus((current) => ({ ...current, config: result.config, mode: 'paused' }));
      notify('后端已回执保存并暂停；未恢复运行、未授权截图上传、未改变根能力许可。');
    });
  };
  const s = observation?.screen,
    image = s?.image;
  let imageUrl = '',
    overlayReason = '',
    overlays: Array<{ candidate: TargetCandidate; box: RectPx; point: RectPx }> = [];
  if (!s || !image) overlayReason = '缺少当前截图元数据；不叠加历史 / 原件图片。';
  else if (observation?.serial !== (deviceSerial ?? capabilities.serial))
    overlayReason = '画面不属于当前设备，请重新观察。';
  else if (
    observation?.sensitive ||
    s.protection?.secureWindow ||
    s.protection?.passwordEvidence === 'positive'
  )
    overlayReason = '受保护画面：不显示截图或叠加。';
  else if (
    !id(image.id) ||
    image.observationId !== s.observationId ||
    image.phoneActionable !== true ||
    !s.current ||
    !fresh(s.expiresAt) ||
    !Number.isFinite(Date.parse(image.capturedAt)) ||
    Date.now() - Date.parse(image.capturedAt) > maxAge ||
    Date.parse(image.capturedAt) > Date.now() + 5000
  )
    overlayReason = '截图来源 ID 无效、历史图片或观察已过期。';
  else if (
    typeof observation?.screenshot !== 'string' ||
    !/^iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(observation.screenshot)
  )
    overlayReason = '没有受控 PNG base64 截图；不加载路径、链接或其他图像格式。';
  else {
    imageUrl = 'data:image/png;base64,' + observation.screenshot;
    if (!resolution) overlayReason = '尚无当前定位；仅显示本次人工观察。';
    else if (binding || !uniqueIds) overlayReason = binding || '候选 ID 无效或重复，跳过叠加。';
    else
      try {
        overlays = candidates.map((candidate) => {
          if (candidateProblem(candidate, observation!)) throw Error('候选 ID / 坐标无效');
          const box = deviceRegionToImage(candidate.boundsPx, image, s.geometry),
            p = candidate.pointPx;
          const point = deviceRegionToImage(
            [p.x, p.y, p.x + 0.001, p.y + 0.001],
            image,
            s.geometry,
          );
          return { candidate, box, point };
        });
      } catch (e) {
        overlays = [];
        overlayReason = '坐标变换缺失 / 无效，跳过叠加：' + (e as Error).message;
      }
  }
  const readBusy = disabled || !!busy;
  return (
    <div className="stack" aria-label="屏幕感知诊断面板" aria-busy={!!busy}>
      <section className="group" aria-label="感知实际状态">
        <header>
          <h2>屏幕感知与语义目标</h2>
          <button type="button" disabled={readBusy} onClick={() => void readStatus()}>
            刷新感知状态
          </button>
        </header>
        <p className="help">
          默认只读，只在你点击后观察或定位屏幕，不会自动点击、接管或唤醒手机。
        </p>
        {disabled && <p role="status">面板已禁用，不发起任何请求。</p>}
        <div className="metrics">
          <div>
            <span>当前状态</span>
            <strong>{modeText(mode)}</strong>
          </div>
          <div>
            <span>手机无障碍桥</span>
            <strong>{bridgeSummary(access)}</strong>
          </div>
          <div>
            <span>本地识字 (OCR)</span>
            <strong>{ocrSummary(ocr)}</strong>
          </div>
          <div>
            <span>观察 / 定位</span>
            <strong>
              {typeof metrics.observations === 'number' || typeof metrics.resolutions === 'number'
                ? `${metrics.observations ?? 0} 次观察 · ${metrics.resolutions ?? 0} 次定位`
                : '暂无记录'}
            </strong>
          </div>
        </div>
        {capabilities.serial && (
          <p className="muted">
            当前设备：{text(capabilities.serial)} · 截图上传：
            {status?.dataConsent === true ? '已授权' : status?.dataConsent === false ? '未授权' : '未知'}
          </p>
        )}
        <details>
          <summary>技术详情与诊断参数</summary>
          <p>
            模式：<strong>{mode}</strong> · 主机实际加载版本：{text(status?.version)} · 实际选中设备：
            {text(capabilities.serial)}
          </p>
          <p>
            协议：{text(capabilities.uiProtocolVersion)} · 状态检测耗时：
            {text(capabilities.elapsedMs)} ms
          </p>
          <h3>Accessibility 实际设备组件</h3>
          <p>
            状态：
            {text(
              access.status,
              typeof capabilities.accessibility === 'string' ? capabilities.accessibility : '未知',
            )}{' '}
            · installed：{bool(access.installed)} · enabled：{bool(access.enabled)} · connected：
            {bool(access.connected)}
          </p>
          <p>
            设备安装版本：{text(access.versionName)} / {text(access.versionCode)} · build：
            {text(access.build)} · SDK：{text(access.sdk)} · 包：{text(access.package)} · 协议：
            {text(access.uiProtocolVersion)}
          </p>
          <small>
            源代码已编译不等于设备已安装 / 已启用 / 已连接。false
            与空、失败、未知分别显示；以下开关也不等于实际可用。
          </small>
          <div className="formgrid">
            {['retrieveWindowContent', 'interactiveWindows', 'gestures', 'screenshot'].map((k) => (
              <p key={k}>
                {k} 声明：{bool(obj(access.capabilities)[k])} · 实际可用：
                {bool(obj(access.available)[k])}
              </p>
            ))}
          </div>
          <p>
            截图通道状态：{text(access.screenshotStatus)} · OCR：{text(ocr.engine)} / ready{' '}
            {bool(ocr.ready)} · 中文：{bool(obj(ocr.languages).chi_sim)} · 英文：
            {bool(obj(ocr.languages).eng)} · {text(ocr.reason, '未提供降级原因')}
          </p>
          <p>
            图像比较：{text(imageComparison.engine)} / ready {bool(imageComparison.ready)} ·
            数据上传授权：{bool(status?.dataConsent)}
          </p>
          <p className="help">
            OCR 本地执行；视觉辅助复用现有模型路由，可能消耗已有模型预算并上传当前截图，仍受
            dataConsent 与根配置许可约束。视觉路由 / 剩余预算：
            {text(status?.visionStatus, '未知（本状态合同未提供实时额度或视觉路由探测）')}
            。未知不代表免费、已授权或就绪。
          </p>
          <div className="metrics">
            {[
              ['observations', '观察次数'],
              ['resolutions', '定位次数'],
              ['ocrCalls', 'OCR 调用'],
              ['ocrHits', 'OCR 命中'],
              ['visionCalls', '视觉调用'],
              ['ambiguous', '歧义'],
              ['unresolved', '未定位'],
              ['stale', '过期'],
              ['clicks', '点击'],
              ['unknown', '结果未知'],
              ['verified', '核验回执'],
              ['lastObservationMs', '最近观察 ms'],
              ['lastResolutionMs', '最近定位 ms'],
            ].map(([k, label]) => (
              <div key={k}>
                <span>{label}</span>
                <strong>{text(metrics[k])}</strong>
              </div>
            ))}
          </div>
          <details>
            <summary>最近后端诊断快照（非可操作帧）</summary>
            <pre>
              {json({
                lastObservation: status?.lastObservation,
                lastResolution: status?.lastResolution,
              })}
            </pre>
          </details>
        </details>
      </section>
      {busy && <p role="status">正在等待 {busy} 回执；单次提交锁定，请勿重复操作…</p>}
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
      <section className="group" aria-label="人工观察与定位">
        <h2>人工观察 / 定位测试（默认不点击）</h2>
        <div className="controls">
          <button type="button" disabled={readBusy} onClick={() => void observe()}>
            人工观察当前屏幕
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void resolve();
          }}
          noValidate
        >
          <label>
            目标描述（必填）
            <textarea
              maxLength={400}
              rows={2}
              value={draft.description}
              disabled={disabled}
              onChange={(e) => update({ description: e.target.value })}
            />
          </label>
          <div className="formgrid">
            {(
              [
                ['text', '精确文字（可选）'],
                ['context', '上下文（可选）'],
              ] as const
            ).map(([k, label]) => (
              <label key={k}>
                {label}
                <input
                  value={draft[k]}
                  maxLength={k === 'context' ? 400 : 240}
                  disabled={disabled}
                  onChange={(e) => update({ [k]: e.target.value })}
                />
              </label>
            ))}
          </div>
          <details>
            <summary>更多限定条件（控件 ID / 角色 / 区域，可选）</summary>
            <div className="formgrid">
              {(
                [
                  ['resourceId', 'resourceId（可选）'],
                  ['role', 'role（可选）'],
                  ['within', 'within JSON 设备像素矩形（可选）'],
                ] as const
              ).map(([k, label]) => (
                <label key={k}>
                  {label}
                  <input
                    value={draft[k]}
                    maxLength={240}
                    disabled={disabled}
                    onChange={(e) => update({ [k]: e.target.value })}
                  />
                </label>
              ))}
            </div>
          </details>
          <details>
            <summary>可选：点击后预期核验条件</summary>
            <div className="formgrid">
              <label>
                预期条件类型
                <select
                  value={draft.expectedKind}
                  disabled={disabled}
                  onChange={(e) => update({ expectedKind: e.target.value })}
                >
                  <option value="">不指定（不能推断业务成功）</option>
                  {['visible-text', 'package', 'activity', 'node-state'].map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </label>
              {draft.expectedKind && (
                <label>
                  预期核验值
                  <input
                    maxLength={240}
                    value={draft.expectedValue}
                    disabled={disabled}
                    onChange={(e) => update({ expectedValue: e.target.value })}
                  />
                </label>
              )}
              {draft.expectedKind === 'node-state' && (
                <>
                  <label>
                    预期节点 resourceId
                    <input
                      maxLength={240}
                      value={draft.expectedResourceId}
                      disabled={disabled}
                      onChange={(e) => update({ expectedResourceId: e.target.value })}
                    />
                  </label>
                  <label>
                    预期节点属性
                    <select
                      value={draft.expectedProperty}
                      disabled={disabled}
                      onChange={(e) => update({ expectedProperty: e.target.value })}
                    >
                      {['selected', 'checked', 'enabled'].map((k) => (
                        <option key={k}>{k}</option>
                      ))}
                    </select>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.expectedState}
                      disabled={disabled}
                      onChange={(e) => update({ expectedState: e.target.checked })}
                    />
                    预期节点状态为 true（取消为 false）
                  </label>
                </>
              )}
            </div>
          </details>
          <button
            type="submit"
            className="primary"
            disabled={readBusy || !draft.description.trim()}
          >
            仅定位目标（不点击）
          </button>
        </form>
        <small>
          无当前帧时，后端定位可能重新观察。仅提交本面板收到的观察
          ID；不接收图片、路径或用户指定的截图 ID。
        </small>
        {observation && (
          <>
            <p>
              当前画面：<strong>{observation.package}</strong> · 采集于 {shortTime(observation.observedAt)} ·{' '}
              {expired ? '已过期' : '当前有效'}
            </p>
            <details>
              <summary>查看本帧技术细节</summary>
              <p>
                观察设备：{observation.serial} · 应用：{observation.package} · Activity：
                {text(s?.activity)} · 观察 ID：{text(s?.observationId)} · 当前：{bool(s?.current)} ·{' '}
                {expired ? '已过期' : '有效性按下方时间和后端复核为准'}
              </p>
              <p>
                采集：{text(observation.observedAt)} · 到期：{text(s?.expiresAt)} · 窗口：
                {text(s?.windowId)} · 节点树：{text(s?.tree?.source, observation.uiSource)} /{' '}
                {text(s?.tree?.status)} · 树耗时 {text(s?.tree?.elapsedMs)} ms
              </p>
              <p>
                图像时间：{text(image?.capturedAt)} · 树时间：{text(s?.tree?.capturedAt)} · 来源时差：
                {text(observation.uiScreenshotSkewMs)} ms · 观察耗时：
                {text(observation.observationElapsedMs)} ms · 图像耗时：
                {text(observation.captureLatencyMs)} ms · OCR：{text(observation.ocr?.status)} /{' '}
                {text(observation.ocr?.elapsedMs)} ms · {text(observation.ocr?.reason, '')}
              </p>
              <p>
                图像年龄：{age(image?.capturedAt)} · 树年龄：{age(s?.tree?.capturedAt)} · OCR 年龄：
                {age(observation.ocr?.capturedAt)} · OCR 观察 / 图像：
                {text(observation.ocr?.observationId)} / {text(observation.ocr?.screenshotId)}
              </p>
              <p>
                快照年龄（本次渲染）：
                {Number.isFinite(Date.parse(observation.observedAt))
                  ? Math.max(0, Date.now() - Date.parse(observation.observedAt))
                  : '未知'}{' '}
                ms · 设备尺寸：{text(s?.geometry?.width)} × {text(s?.geometry?.height)} · 旋转：
                {text(s?.geometry?.rotation)} · 截图 ID：{text(image?.id)}
              </p>
              {array(s?.diagnostics).map((d, index) => (
                <p key={index} className="help">
                  {text(d.source)}：{text(d.status)} / {text(d.code, '无代码')} · {text(d.elapsedMs)}{' '}
                  ms · {text(d.reason, '未提供原因')}
                </p>
              ))}
            </details>
          </>
        )}
        {imageUrl && image && (
          <figure>
            <div style={{ position: 'relative', width: '100%', maxWidth: 600 }}>
              <img
                alt="本次人工观察的受控手机截图"
                src={imageUrl}
                width={image.width}
                height={image.height}
                style={{ display: 'block', width: '100%', height: 'auto' }}
              />
              {overlays.length > 0 && (
                <svg
                  aria-label="候选目标叠加（图片像素坐标）"
                  role="img"
                  viewBox={`0 0 ${image.width} ${image.height}`}
                  style={{
                    position: 'absolute',
                    inset: 0,
                    width: '100%',
                    height: '100%',
                    pointerEvents: 'none',
                  }}
                >
                  {overlays.map(({ candidate: c, box: b, point: p }, i) => (
                    <g key={c.id}>
                      <title>{`${i + 1}: ${c.description}`}</title>
                      <rect
                        x={b[0]}
                        y={b[1]}
                        width={b[2] - b[0]}
                        height={b[3] - b[1]}
                        fill="none"
                        stroke="var(--accent)"
                        strokeWidth={selected === c.id ? 4 : 2}
                      />
                      <circle
                        cx={(p[0] + p[2]) / 2}
                        cy={(p[1] + p[3]) / 2}
                        r={4}
                        fill="var(--accent)"
                      />
                      <text x={b[0]} y={Math.max(14, b[1])} fill="var(--accent)" fontSize={16}>
                        {i + 1}
                      </text>
                    </g>
                  ))}
                </svg>
              )}
            </div>
            <figcaption>
              只显示受控当前截图；叠加不提供操作权限，选择请使用下方候选按钮。
            </figcaption>
          </figure>
        )}
        {overlayReason && <p className="help">叠加说明：{overlayReason}</p>}
        {resolution && (
          <>
            <h3>
              定位结果：{resolutionSummary(resolution.status)}
              {typeof resolution.elapsedMs === 'number' ? `（耗时 ${resolution.elapsedMs} ms）` : ''}
            </h3>
            <details>
              <summary>查看定位技术详情</summary>
              <p>
                ID：{resolution.id} · 观察：{resolution.observationId} · 截图：
                {text(resolution.screenshotId)} · 耗时 {text(resolution.elapsedMs)} ms · 到期{' '}
                {text(resolution.expiresAt)}
              </p>
              <p>{array(resolution.diagnostics).join('；') || '未提供定位降级原因'}</p>
            </details>
            {resolution.status !== 'resolved' && (
              <p className="help">
                歧义、未定位、过期或不支持的结果只展示，不自动选择，不能点击。请修改约束重新定位。
              </p>
            )}
            {candidates.map((c, index) => (
              <article className="help" key={`${c.id}:${index}`}>
                <button
                  type="button"
                  disabled={
                    readBusy ||
                    !uniqueIds ||
                    !!binding ||
                    !!(observation && candidateProblem(c, observation))
                  }
                  aria-pressed={selected === c.id}
                  onClick={() => {
                    if (
                      !lock.current &&
                      !disabled &&
                      uniqueIds &&
                      !binding &&
                      observation &&
                      !candidateProblem(c, observation)
                    ) {
                      setSelected(c.id);
                      setConfirmation('');
                    }
                  }}
                >
                  选择候选 {index + 1}：{text(c.description, '未提供')}
                </button>
                <p>
                  文字：{array(c.labels).join(' / ') || '未提供'} · 来源：
                  {array(c.sources).join(' / ') || '未知'}
                </p>
                <details>
                  <summary>坐标与控件属性</summary>
                  <p>
                    role：{text(c.role)} · ID：{text(c.id)} · visible：{bool(c.visible)} · enabled：
                    {bool(c.enabled)} · clickable：{bool(c.clickable)} · bounds：{json(c.boundsPx)} ·
                    point：{json(c.pointPx)}
                  </p>
                  <p>
                    置信度（未校准，非真实概率）：
                    {array(c.confidenceInfo)
                      .map((v) => `${text(v.source)}=${text(v.value)}`)
                      .join(' / ') || '未知'}
                  </p>
                  <p>{array(c.diagnostics).join('；')}</p>
                </details>
              </article>
            ))}
          </>
        )}
        <div className="help">
          <h3>单次人工测试点击</h3>
          <p>
            {modeAllowed
              ? '当前模式仅允许提交人工测试请求，后端仍需复核许可。'
              : '需要人工接管（takeover）；paused 仅允许自有无害 UiDiagnosticActivity。running / stopped / emergency 均不可点击。请在已有控制区人工操作；此面板不切换模式。'}
          </p>
          <p>
            {binding ||
              candidateIssue ||
              (!sole
                ? '必须是唯一 resolved 候选，不能从歧义结果自动挑选。'
                : '请核对当前候选与执行权限。')}
          </p>
          <label className="check">
            <input
              type="checkbox"
              checked={!!key && confirmation === key && eligibility}
              disabled={readBusy || !eligibility || consumed.current === resolution?.id}
              onChange={(e) => {
                if (
                  !lock.current &&
                  !disabled &&
                  eligibility &&
                  consumed.current !== resolution?.id
                )
                  setConfirmation(e.target.checked ? key : '');
              }}
            />
            我明确确认仅点击当前所选候选一次（非权限绕过）
          </label>
          <button
            type="button"
            disabled={
              readBusy ||
              !eligibility ||
              !key ||
              confirmation !== key ||
              consumed.current === resolution?.id
            }
            onClick={() => void click()}
          >
            执行一次测试点击
          </button>
          <small>
            编辑、换帧、换定位、换 ID 或过期使确认失效。后端重新审查全部策略；失败 /
            迟到回执不能证明未派发，不自动重试，须重新观察定位。
          </small>
        </div>
        {receipt && (
          <details open>
            <summary>最近测试点击回执（不是业务成功声明）</summary>
            <pre>{json(receipt)}</pre>
          </details>
        )}
      </section>
      <section className="group" aria-label="感知辅助设置">
        <h2>感知辅助设置</h2>
        <p className="help">
          保存由后端暂停，不恢复运行。此处不配置模型端点 / API
          密钥，不授予截图、数据上传或其他根能力；根配置仍由已有设置管理。
        </p>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="formgrid">
            {(
              [
                ['ocrEnabled', '启用本地 OCR 辅助'],
                ['visionEnabled', '启用视觉辅助（现有模型预算 / 数据授权）'],
              ] as const
            ).map(([k, label]) => (
              <label className="check" key={k}>
                <input
                  type="checkbox"
                  checked={config[k] === true}
                  disabled={readBusy}
                  onChange={(e) => {
                    if (readBusy) return;
                    configDirty.current = true;
                    setConfig((current) => ({ ...current, [k]: e.target.checked }));
                    invalidate();
                  }}
                />
                {label}
              </label>
            ))}
            {fields.map(([k, label, min, max]) => (
              <label key={k}>
                {label}
                <input
                  type="number"
                  min={min}
                  max={max}
                  step={1}
                  value={config[k] ?? ''}
                  disabled={readBusy}
                  onChange={(e) => {
                    if (readBusy) return;
                    configDirty.current = true;
                    setConfig((current) => ({ ...current, [k]: e.target.value }));
                    invalidate();
                  }}
                />
                <small>
                  {min}–{max}；默认 {perceptionDefaults[k]}
                </small>
              </label>
            ))}
          </div>
          <button type="submit" disabled={readBusy || !status}>
            保存感知设置并暂停
          </button>
        </form>
      </section>
    </div>
  );
}
