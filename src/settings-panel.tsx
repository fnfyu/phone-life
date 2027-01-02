import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  Bell,
  Clock,
  Cpu,
  Download,
  Ear,
  Eye,
  HeartHandshake,
  Radio,
  RefreshCw,
  Save,
  Shield,
  Sliders,
  Smartphone,
  Sparkles,
  UserRound,
  Wrench,
} from 'lucide-react';
import type { Rpc, VisionCapability, ConfigDraft, BridgeStatus } from './settings-rpc.js';
import type { ModelEntry } from './model.js';
import type { VisionConfig, ProbeResult } from './vision-model.js';
import type { Config, Selection } from './types.js';
import { ModelSettings } from './model-settings.js';
import { Toggle } from './toggle.js';
import { reconcileDraft } from './settings-draft.js';
import { requestConfirm } from './confirm-dialog.js';

const deviceIdentity = (config: Pick<Config, 'serial' | 'adbPath' | 'pythonPath'>) =>
  JSON.stringify([config.serial, config.adbPath, config.pythonPath]);

const DASHSCOPE_V3_PRESETS = [
  { id: 'longanhuan_v3', label: '龙安欢 V3 · 元气少女（需 cosyvoice-v3-flash）' },
  { id: 'longhuhu_v3', label: '龙呼呼 V3 · 天真童声（需 cosyvoice-v3-flash）' },
  { id: 'longpaopao_v3', label: '龙泡泡 V3 · 泡泡音（需 cosyvoice-v3-flash）' },
  { id: 'longxian_v3', label: '龙仙 V3 · 可爱少女（需 cosyvoice-v3-flash）' },
] as const;

const MINIMAX_VOICE_PRESETS = [
  { id: 'female-shaonv', label: '清甜少女（female-shaonv）' },
  { id: 'female-tianmei', label: '甜美女性（female-tianmei）' },
  { id: 'cute_girl', label: '软萌萝莉（cute_girl）' },
  { id: 'lovely_girl', label: '元气可爱少女（lovely_girl）' },
] as const;

const KIE_SUNO_MODELS = ['V6', 'V6_MINI', 'V6_WILD', 'V5_5', 'V5'] as const;

const emptyVision: VisionConfig = {
  enabled: false,
  endpoint: '',
  model: '',
  apiKeyEnv: 'PHONE_LIFE_VISION_API_KEY',
  timeoutMs: 30000,
};

function normalizeSection(section?: string): string {
  if (!section) return 'sec-self';
  if (section === 'sec-rhythm') return 'sec-self';
  if (['sec-body', 'sec-sense', 'sec-social', 'sec-memory', 'sec-perm'].includes(section)) {
    return 'sec-perm';
  }
  if (['sec-self', 'sec-device', 'sec-mind'].includes(section)) return section;
  return 'sec-self';
}

type Props = {
  destination: { section: string } | null;
  active: boolean;
  savedConfig: Config;
  rpc: Rpc;
  onSaved: (config: Config) => void;
  refresh: () => Promise<void>;
  models: ModelEntry[];
  setModels: (models: ModelEntry[]) => void;
};

export function SettingsPanel({
  destination,
  active,
  savedConfig,
  rpc,
  onSaved,
  refresh,
  models,
  setModels,
}: Props) {
  const [config, setConfig] = useState<ConfigDraft>(savedConfig);
  const baseline = useRef<ConfigDraft>(savedConfig);
  const mounted = useRef(false);
  const pending = useRef(false);
  const bridgeRequest = useRef(0);
  const visionRequest = useRef(0);
  const visionBaseline = useRef<VisionConfig>(emptyVision);
  const [settingsTab, setSettingsTab] = useState('sec-self');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [devices, setDevices] = useState<any[]>([]);
  const [bridgeSnapshot, setBridgeSnapshot] = useState<
    { device: string; value: BridgeStatus } | undefined
  >(undefined);
  const [bridgeError, setBridgeError] = useState('');
  const deviceKey = deviceIdentity(savedConfig);
  const deviceDirty =
    config.serial !== savedConfig.serial ||
    config.adbPath !== savedConfig.adbPath ||
    config.pythonPath !== savedConfig.pythonPath;
  const bridgeStatus = bridgeSnapshot?.device === deviceKey ? bridgeSnapshot.value : undefined;
  const bridgeReady = bridgeStatus?.completed ? bridgeStatus : undefined;
  const [vision, setVision] = useState<VisionConfig>(emptyVision);
  const [visionSaved, setVisionSaved] = useState('');
  const [capability, setCapability] = useState<VisionCapability>('unknown');
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [probeConsent, setProbeConsent] = useState(false);
  const [notice, setNotice] = useState('');
  const [speechKeyInput, setSpeechKeyInput] = useState('');
  const [singingKeyInput, setSingingKeyInput] = useState('');
  const [charVoiceKeyInfo, setCharVoiceKeyInfo] = useState<{
    speech: { apiKeyConfigured: boolean; apiKeySource: 'env' | 'saved' | 'none'; ready: boolean };
    singing: { apiKeyConfigured: boolean; apiKeySource: 'env' | 'saved' | 'none'; ready: boolean };
    ready: boolean;
  } | null>(null);

  useEffect(() => {
    if (destination) setSettingsTab(normalizeSection(destination.section));
  }, [destination]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      ++bridgeRequest.current;
      ++visionRequest.current;
    };
  }, []);

  useEffect(() => {
    const previous = baseline.current;
    baseline.current = savedConfig;
    setConfig((current) => reconcileDraft<ConfigDraft>(current, previous, savedConfig));
  }, [savedConfig]);

  const run = async (fn: () => Promise<unknown>) => {
    if (!mounted.current || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
    } catch (err) {
      if (mounted.current) setError(String(err instanceof Error ? err.message : err));
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const persistConfig = async () => {
    const submitted = config;
    try {
      const saved: Config = await rpc('save-config', submitted);
      if (mounted.current) {
        if (deviceIdentity(saved) !== deviceKey) {
          ++bridgeRequest.current;
          setBridgeSnapshot(undefined);
          setBridgeError('');
          setDevices([]);
        }
        baseline.current = saved;
        setConfig((current) => reconcileDraft<ConfigDraft>(current, submitted, saved));
        onSaved(saved);
      }
    } catch (err) {
      try {
        await refresh();
      } catch {
        /* 保留保存错误 */
      }
      throw err;
    }
    await refresh();
  };

  const save = () =>
    run(async () => {
      await persistConfig();
      if (mounted.current) setNotice('已保存。自主活动已暂停，可在概览里重新启动。');
    });

  const refreshSettings = async (submitted?: VisionConfig) => {
    const request = ++visionRequest.current;
    const [result, cvStatus] = await Promise.all([
      rpc('vision-config'),
      rpc('character-voice-status').catch(() => null),
    ]);
    if (!mounted.current || request !== visionRequest.current) return;
    const previous = submitted ?? visionBaseline.current;
    visionBaseline.current = result.config;
    setVision((current: VisionConfig) => reconcileDraft(current, previous, result.config));
    setVisionSaved(JSON.stringify(result.config));
    setCapability(result.capability);
    if (cvStatus && cvStatus.speech && cvStatus.singing) {
      setCharVoiceKeyInfo({
        speech: {
          apiKeyConfigured: !!cvStatus.speech.apiKeyConfigured,
          apiKeySource: cvStatus.speech.apiKeySource ?? 'none',
          ready: !!cvStatus.speech.ready,
        },
        singing: {
          apiKeyConfigured: !!cvStatus.singing.apiKeyConfigured,
          apiKeySource: cvStatus.singing.apiKeySource ?? 'none',
          ready: !!cvStatus.singing.ready,
        },
        ready: !!cvStatus.ready,
      });
    }
  };

  const refreshBridge = async () => {
    const request = ++bridgeRequest.current;
    const device = deviceIdentity(baseline.current);
    try {
      const result = await rpc('bridge-status');
      if (
        mounted.current &&
        request === bridgeRequest.current &&
        device === deviceIdentity(baseline.current)
      ) {
        setBridgeSnapshot({ device, value: result });
        setBridgeError('');
      }
    } catch (e) {
      if (
        mounted.current &&
        request === bridgeRequest.current &&
        device === deviceIdentity(baseline.current)
      ) {
        setBridgeSnapshot(undefined);
        setBridgeError(e instanceof Error ? e.message : String(e));
      }
    }
  };

  useEffect(() => {
    if (!active) return;
    let current = true;
    if (!pending.current)
      void refreshSettings().catch((err) => {
        if (current && mounted.current) setError(String(err));
      });
    return () => {
      current = false;
      ++visionRequest.current;
    };
  }, [active]);

  useEffect(() => {
    setBridgeSnapshot(undefined);
    setBridgeError('');
    setDevices([]);
    if (!active) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (!document.hidden && !pending.current) await refreshBridge();
      if (current) timer = setTimeout(() => void poll(), 5000);
    };
    void poll();
    return () => {
      current = false;
      clearTimeout(timer);
      ++bridgeRequest.current;
    };
  }, [active, deviceKey]);

  const deviceOperation = async <T,>(operation: () => Promise<T>): Promise<T> => {
    const [outcome] = await Promise.allSettled([operation()]);
    if (!mounted.current) {
      if (outcome.status === 'rejected') throw outcome.reason;
      return outcome.value;
    }
    const [state] = await Promise.allSettled([refresh(), refreshBridge()]);
    if (outcome.status === 'rejected') throw outcome.reason;
    if (state.status === 'rejected') throw state.reason;
    return outcome.value;
  };

  const update = <K extends keyof ConfigDraft>(key: K, value: ConfigDraft[K]) =>
    setConfig((current) => ({ ...current, [key]: value }));

  const capabilityPrompts = {
    allowContinuousHearing:
      '允许在获得 Android 投影授权且自主运行时持续监听当前应用内部音轨（不使用麦克风）。确认开启？',
    allowAttachmentReading: '允许按需阅读个人素材库中的附件原件。确认开启？',
    allowNotificationAwareness:
      '允许读取所选应用的系统通知（还需在手机授予通知使用权）。确认开启？',
    allowInternalAudio: '允许按需采集应用内部播放音轨（需手机投影授权）。确认开启？',
    allowMediaSharing: '允许伙伴在已授权聊天中发送图片、文件和音频素材。确认开启？',
    allowAutoWake: '允许在设备无锁屏密码时自动唤醒屏幕。确认开启？',
    allowMediaObservation: '允许对视频/媒体内容进行稀疏截图观察。确认开启？',
    allowAppInstalls: '允许在已授权应用商店安装或更新应用。确认开启？',
    allowPurchases: '允许进入支付应用（每次付款/转账仍需单次审批，不自动输密码）。确认开启？',
    allowAutoMessages: '允许在 QQ/微信私聊与群聊自动发送普通文字消息。确认开启？',
    allowVoice: '允许本地听写与离线朗读（需安装语音桥接）。确认开启？',
    allowCharacterVoice:
      '允许将文字或歌词发送到云端说话（阿里云百炼 / MiniMax）与唱歌（kie.ai Suno / MiniMax）服务，按服务商计费。确认开启？',
    allowCloudVoice: '允许将所选音频上传至 Hugging Face 云端进行音色转换。确认开启？',
    allowSystemSettings: '允许伙伴自主调整手机系统设置与权限。确认开启？',
    allowDestructiveActions: '允许伙伴执行删除等可能无法恢复的操作。确认开启？',
    allowVisualActions: '允许根据真实画面自主进行点击、滑动、长按与手势。确认开启？',
  };

  const confirmCapability = (key: keyof typeof capabilityPrompts, enabled: boolean) => {
    if (!enabled) {
      update(key, enabled);
      return;
    }
    void requestConfirm(capabilityPrompts[key]).then((ok) => {
      if (ok && mounted.current) update(key, enabled);
    });
  };

  const setBudget = (key: keyof ConfigDraft['budget'], value: number | null) =>
    setConfig({ ...config, budget: { ...config.budget, [key]: value } });

  const option = (s: Selection | null) =>
    JSON.stringify(s ? { provider: s.provider, model: s.model } : null);

  const visionDirty = JSON.stringify(vision) !== visionSaved;
  const updateVision = <K extends keyof VisionConfig>(key: K, value: VisionConfig[K]) => {
    setVision({ ...vision, [key]: value });
    setProbe(null);
    setProbeConsent(false);
  };

  const socialQuietHours = config.socialQuietHours;
  const roleCardLen = (config.roleCard ?? '').length;
  const roleCardRatio = Math.min(100, Math.round((roleCardLen / 16000) * 100));
  const draftChanged = JSON.stringify(config) !== JSON.stringify(savedConfig);

  const sections = [
    {
      id: 'sec-self',
      label: '伙伴设定',
      hint: config.companionName || '名字、角色卡与节律',
      icon: UserRound,
      ready: !!config.companionName,
    },
    {
      id: 'sec-device',
      label: '设备连接',
      hint: config.serial ? `已绑 ${config.serial}` : '连接 Android 手机',
      icon: Smartphone,
      ready: !!(config.serial && config.dedicatedDeviceConfirmed && config.dataConsent),
    },
    {
      id: 'sec-mind',
      label: '模型与配额',
      hint: config.models.planning ? config.models.planning.model : '选择模型与每日限额',
      icon: Cpu,
      ready: !!config.models.planning,
    },
    {
      id: 'sec-perm',
      label: '权限与社交',
      hint: config.freeRoam ? '自由生活模式已开启' : '权限范围与消息社交',
      icon: Shield,
      ready: true,
    },
  ] as const;

  return (
    <div className="settings settings-studio" data-settings-panel hidden={!active}>
      {error && (
        <div className="error settings-banner" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="feedback settings-banner" role="status">
          {notice}
        </div>
      )}

      <div className="settings-layout">
        <nav className="setnav" aria-label="设置分组">
          {sections.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                className="setnav-item"
                aria-pressed={settingsTab === item.id}
                onClick={() => setSettingsTab(item.id)}
              >
                <span className="setnav-icon">
                  <Icon size={16} aria-hidden="true" />
                </span>
                <span className="setnav-copy">
                  <strong>{item.label}</strong>
                  <small>{item.hint}</small>
                </span>
                <span
                  className={'setnav-dot ' + (item.ready ? 'ok' : 'pending')}
                  aria-hidden="true"
                />
              </button>
            );
          })}
        </nav>

        <div className="settings-stage">
          {/* 1. 伙伴设定（含日记与休息节律） */}
          <section id="sec-self" className="group" hidden={settingsTab !== 'sec-self'}>
            <div className="settings-hero">
              <span className="hero-icon">
                <Sparkles size={20} />
              </span>
              <div>
                <h2>伙伴设定</h2>
                <p className="muted">她的名字、性格、角色卡，还有日记和休息节奏。</p>
              </div>
            </div>

            <div className="persona-preview-card">
              <div className="persona-avatar">{(config.companionName || '伴').slice(0, 1)}</div>
              <div className="persona-preview-meta">
                <strong>{config.companionName || '未命名伙伴'}</strong>
                <span>{config.companionRole || '尚未填写伙伴身份'}</span>
                <p>
                  {config.personality
                    ? config.personality.slice(0, 110) +
                      (config.personality.length > 110 ? '…' : '')
                    : '写写她说话的习惯和性格。'}
                </p>
              </div>
            </div>

            <div className="formgrid">
              <label>
                伙伴名字
                <input
                  value={config.companionName}
                  maxLength={80}
                  onChange={(e) => update('companionName', e.target.value)}
                />
              </label>
              <label>
                伙伴身份
                <input
                  value={config.companionRole}
                  maxLength={300}
                  onChange={(e) => update('companionRole', e.target.value)}
                />
              </label>
            </div>
            <label>
              行为风格
              <textarea
                rows={4}
                maxLength={4000}
                value={config.personality}
                onChange={(e) => update('personality', e.target.value)}
              />
            </label>
            <label>
              完整角色卡
              <textarea
                className="rolecard"
                rows={10}
                maxLength={16000}
                value={config.roleCard ?? ''}
                onChange={(e) => update('roleCard', e.target.value)}
              />
              <div className="char-meter">
                <div className="char-meter-fill" style={{ width: `${roleCardRatio}%` }} />
              </div>
              <small>{roleCardLen} / 16000 字</small>
            </label>

            <div className="subhead-row">
              <span className="icon-badge">
                <Clock size={15} />
              </span>
              <h3>日记与生活节律</h3>
            </div>
            <div className="formgrid">
              <label>
                日记保存位置
                <select
                  value={config.dailyJournalTarget ?? 'both'}
                  onChange={(e) =>
                    update('dailyJournalTarget', e.target.value as Config['dailyJournalTarget'])
                  }
                >
                  <option value="phone-notes">手机原子笔记</option>
                  <option value="local">Phone Life 本地日记</option>
                  <option value="both">手机原子笔记 + 本地副本</option>
                  <option value="off">关闭自动日记</option>
                </select>
              </label>
              <label>
                手机笔记应用包名
                <input
                  value={config.phoneNotesPackage ?? 'com.android.notes'}
                  onChange={(e) => update('phoneNotesPackage', e.target.value)}
                />
              </label>
              <label>
                自主休息上限（秒）
                <input
                  type="number"
                  min={30}
                  max={86400}
                  step={1}
                  disabled={busy}
                  value={config.maxRestSeconds ?? 120}
                  onChange={(e) => update('maxRestSeconds', Number(e.target.value))}
                />
              </label>
            </div>
            <small>默认每次最多休息 120 秒；缩短会提高互动频率。</small>
          </section>

          {/* 2. 设备连接（彻底去重，无原始 JSON） */}
          <section id="sec-device" className="group" hidden={settingsTab !== 'sec-device'}>
            <div className="settings-hero">
              <span className="hero-icon">
                <Smartphone size={20} />
              </span>
              <div>
                <h2>设备连接</h2>
                <p className="muted">绑定 Android 手机，管理桥接服务、系统授权与手机组件。</p>
              </div>
            </div>

            <div className="telemetry-trio" role="status">
              <div className={'telemetry-tile ' + (bridgeReady ? 'ok' : 'idle')}>
                <Radio size={16} />
                <div>
                  <small>桥接服务 · {savedConfig.serial || '未绑定'}</small>
                  <strong>
                    {bridgeReady
                      ? '在线'
                      : bridgeStatus
                        ? '暂不可用'
                        : '检测中'}
                  </strong>
                </div>
              </div>
              <div
                className={
                  'telemetry-tile ' +
                  (bridgeReady?.notifications.connected
                    ? 'ok'
                    : bridgeReady?.notifications.listenerGranted
                      ? 'warn'
                      : 'idle')
                }
              >
                <Bell size={16} />
                <div>
                  <small>通知访问</small>
                  <strong>
                    {!bridgeReady
                      ? '等待连接'
                      : !bridgeReady.notifications.listenerGranted
                        ? '未授权'
                        : bridgeReady.notifications.connected
                          ? '已连接'
                          : '已授权，未连接'}
                  </strong>
                </div>
              </div>
              <div
                className={'telemetry-tile ' + (bridgeReady?.capture.authorized ? 'ok' : 'idle')}
              >
                <Ear size={16} />
                <div>
                  <small>音轨授权</small>
                  <strong>
                    {!bridgeReady
                      ? '等待连接'
                      : bridgeReady.capture.authorized
                        ? '已授权'
                        : '未授权'}
                  </strong>
                </div>
              </div>
            </div>

            {bridgeError && (
              <p className="error" role="alert">
                桥接状态读取失败：{bridgeError}
              </p>
            )}

            <div className="formgrid">
              <label>
                设备序列号
                <input
                  value={config.serial}
                  placeholder="点击下方「检测设备」自动识别"
                  onChange={(e) => update('serial', e.target.value)}
                />
              </label>
            </div>

            <div className="controls">
              <button
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const device = deviceIdentity(baseline.current);
                    const result = await rpc('devices');
                    if (mounted.current && device === deviceIdentity(baseline.current)) {
                      const list = Array.isArray(result) ? result : [];
                      setDevices(list);
                      if (!list.length) setNotice('未检测到已连接的 Android 设备，请检查 USB 调试。');
                    }
                  })
                }
              >
                <Smartphone size={14} /> 检测设备
              </button>
              <button disabled={busy} onClick={() => run(refreshBridge)}>
                <RefreshCw size={14} /> 刷新连接状态
              </button>
            </div>

            {devices.length > 0 && (
              <div className="detected-devices">
                {devices.map((item, idx) => {
                  const serial = typeof item === 'string' ? item : item?.serial ?? item?.id ?? '';
                  const statusText = typeof item === 'object' ? item?.state || item?.status || '' : '';
                  const modelName = typeof item === 'object' ? item?.model || '' : '';
                  const activeSerial = serial && config.serial === serial;
                  return (
                    <button
                      key={serial || idx}
                      type="button"
                      className={'detected-device-card' + (activeSerial ? ' active' : '')}
                      onClick={() => {
                        if (serial) {
                          update('serial', serial);
                          setNotice(`已选中设备 ${serial}，请记得保存配置。`);
                        }
                      }}
                    >
                      <Smartphone size={16} />
                      <div>
                        <strong>{modelName || serial || '未知设备'}</strong>
                        <small>
                          {serial}
                          {statusText ? ` · ${statusText}` : ''}
                        </small>
                      </div>
                      <span className="device-pick-tag">{activeSerial ? '当前选中' : '点击选用'}</span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="rows">
              {Toggle({
                title: '已确认这是专用设备/账号，不承载重要个人数据',
                checked: config.dedicatedDeviceConfirmed,
                onChange: (v) => update('dedicatedDeviceConfirmed', v),
              })}
              {Toggle({
                title: '允许将必要手机截图与上下文发送给你配置的模型',
                checked: config.dataConsent,
                onChange: (v) => update('dataConsent', v),
              })}
            </div>

            <div className="subhead-row">
              <span className="icon-badge">
                <Download size={15} />
              </span>
              <h3>手机端授权与组件</h3>
            </div>
            {deviceDirty && <p className="muted">修改设备序列号后，请先点击底部保存配置再操作手机。</p>}
            <div className="controls">
              <button
                disabled={busy || deviceDirty}
                onClick={() =>
                  run(async () => {
                    await deviceOperation(() => rpc('bridge-settings', { page: 'notifications' }));
                    if (mounted.current) setNotice('已在手机打开通知授权页，请在手机上确认。');
                  })
                }
              >
                <Bell size={14} /> 打开手机通知授权
              </button>
              <button
                disabled={busy || deviceDirty}
                onClick={() =>
                  run(async () => {
                    await deviceOperation(() => rpc('bridge-settings', { page: 'capture' }));
                    if (mounted.current) setNotice('已在手机打开音轨授权页，请在手机上确认。');
                  })
                }
              >
                <Ear size={14} /> 打开手机音轨授权
              </button>
              <button
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    if (!(await requestConfirm('安装连续手势与辅助输入组件到当前手机？'))) return;
                    await persistConfig();
                    await deviceOperation(() => rpc('install-phone-bridge'));
                    if (mounted.current) {
                      setNotice('组件已安装，请在手机辅助功能设置中开启服务。');
                    }
                  })
                }
              >
                <Download size={14} /> 安装连续手势组件
              </button>
              <button
                disabled={busy || !config.allowVoice}
                onClick={() =>
                  run(async () => {
                    if (!(await requestConfirm('安装本地语音桥接组件到当前手机？'))) return;
                    await persistConfig();
                    await deviceOperation(() => rpc('install-voice-bridge'));
                    if (mounted.current) setNotice('内置语音桥接已安装。');
                  })
                }
              >
                <Download size={14} /> 安装内置语音桥接
              </button>
            </div>

            <details>
              <summary>
                <Wrench size={14} aria-hidden="true" /> 工具路径（ADB / Python）
              </summary>
              <div className="formgrid">
                <label>
                  ADB 路径
                  <input value={config.adbPath} onChange={(e) => update('adbPath', e.target.value)} />
                </label>
                <label>
                  Python 路径
                  <input
                    value={config.pythonPath}
                    onChange={(e) => update('pythonPath', e.target.value)}
                  />
                </label>
              </div>
            </details>
          </section>

          {/* 3. 模型与配额 */}
          <section id="sec-mind" className="group" hidden={settingsTab !== 'sec-mind'}>
            <div className="settings-hero">
              <span className="hero-icon">
                <Cpu size={20} />
              </span>
              <div>
                <h2>模型与配额</h2>
                <p className="muted">配置模型连接、选择大脑模型，并设置每日请求与费用上限。</p>
              </div>
            </div>

            <ModelSettings
              rpc={rpc}
              onRuntimeChange={refresh}
              onSaved={async () => {
                const [catalog, saved] = await Promise.allSettled([
                  rpc('models').then((value) => {
                    if (mounted.current) setModels(value);
                  }),
                  rpc('config').then((value) => {
                    if (mounted.current) onSaved(value);
                  }),
                ]);
                if (!mounted.current) return;
                if (catalog.status === 'rejected') throw catalog.reason;
                if (saved.status === 'rejected') throw saved.reason;
              }}
            />

            <div className="subhead-row">
              <span className="icon-badge">
                <Sparkles size={15} />
              </span>
              <h3>选择模型</h3>
            </div>
            <div className="formgrid routing-grid">
              {(
                [
                  ['planning', '规划模型'],
                  ['vision', '截图决策模型（可选）'],
                  ['summary', '摘要模型（可选）'],
                ] as const
              ).map(([key, label]) => (
                <label className="routing-card" key={key}>
                  {label}
                  <select
                    value={option(config.models[key])}
                    onChange={(e) => {
                      const selected = models.find((model) => option(model) === e.target.value);
                      update('models', {
                        ...config.models,
                        [key]: selected
                          ? { provider: selected.provider, model: selected.model }
                          : null,
                      });
                    }}
                  >
                    <option value="null">
                      {key === 'vision'
                        ? '沿用规划模型（推荐）'
                        : key === 'summary'
                          ? '沿用规划模型'
                          : '未选择'}
                    </option>
                    {models.map((m) => {
                      const providerLabel =
                        m.provider === 'api-subscription'
                          ? 'API 订阅'
                          : m.provider === 'antigravity-agy'
                            ? 'Antigravity'
                            : m.provider === 'openai-codex'
                              ? 'ChatGPT'
                              : m.provider;
                      const title =
                        m.name && m.name !== m.model ? m.name + ' · ' + m.model : m.model;
                      const vision =
                        m.vision === 'supported'
                          ? '含图像'
                          : m.vision === 'unsupported'
                            ? '纯文本'
                            : '图像未知';
                      return (
                        <option key={m.provider + ':' + m.model} value={option(m)}>
                          {providerLabel} · {title} · {vision}
                        </option>
                      );
                    })}
                  </select>
                </label>
              ))}
            </div>

            <div className="subhead-row">
              <span className="icon-badge">
                <Sliders size={15} />
              </span>
              <h3>每日配额</h3>
            </div>
            <div className="formgrid">
              {(
                [
                  ['requests', '每日请求上限'],
                  ['inputTokens', '每日输入 Token'],
                  ['outputTokens', '每日输出 Token'],
                  ['cny', '每日费用上限（元）'],
                  ['inputCnyPerMillion', '每百万输入价格'],
                  ['outputCnyPerMillion', '每百万输出价格'],
                ] as const
              ).map(([k, label]) => (
                <label key={k}>
                  {label}
                  <input
                    type="number"
                    min="0"
                    value={config.budget[k] ?? ''}
                    onChange={(e) =>
                      setBudget(k, e.target.value === '' ? null : Number(e.target.value))
                    }
                  />
                </label>
              ))}
            </div>

            <details>
              <summary>运行参数与独立视觉端点（高级）</summary>
              <div className="formgrid">
                {(
                  [
                    ['intervalSeconds', '活动间隔（秒）'],
                    ['actionTimeoutSeconds', '动作超时（秒）'],
                    ['maxGoalActions', '每目标动作上限'],
                    ['maxActiveMinutes', '连续活动分钟上限'],
                    ['minimumBattery', '最低电量（%）'],
                    ['maximumTemperature', '最高温度（°C）'],
                  ] as const
                ).map(([k, label]) => (
                  <label key={k}>
                    {label}
                    <input
                      type="number"
                      value={config[k]}
                      onChange={(e) => update(k, Number(e.target.value))}
                    />
                  </label>
                ))}
              </div>

              <h3>独立视觉端点（可选）</h3>
              <p className="muted">
                当前实测：
                <strong>
                  {!visionDirty && capability === 'supported'
                    ? '已通过真实 PNG 检测'
                    : '未启用或未检测'}
                </strong>
              </p>
              {Toggle({
                title: '启用独立视觉服务处理手机截屏',
                checked: vision.enabled,
                onChange: (v) => updateVision('enabled', v),
              })}
              <div className="formgrid">
                <label>
                  API 根地址
                  <input
                    type="url"
                    value={vision.endpoint}
                    placeholder="https://example.com/v1"
                    onChange={(e) => updateVision('endpoint', e.target.value)}
                  />
                </label>
                <label>
                  视觉模型 ID
                  <input
                    value={vision.model}
                    onChange={(e) => updateVision('model', e.target.value)}
                  />
                </label>
                <label>
                  API Key 环境变量名
                  <input
                    value={vision.apiKeyEnv}
                    onChange={(e) => updateVision('apiKeyEnv', e.target.value)}
                    autoComplete="off"
                  />
                </label>
                <label>
                  超时（毫秒）
                  <input
                    type="number"
                    min="1000"
                    max="120000"
                    value={vision.timeoutMs}
                    onChange={(e) => updateVision('timeoutMs', Number(e.target.value))}
                  />
                </label>
              </div>
              <div className="controls">
                <button
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      const submitted = vision;
                      ++visionRequest.current;
                      let result;
                      try {
                        result = await rpc('save-vision-config', submitted);
                      } catch (err) {
                        try {
                          await refresh();
                        } catch {}
                        throw err;
                      }
                      await refresh();
                      await refreshSettings(submitted);
                      if (!mounted.current) return;
                      setProbe(null);
                      setProbeConsent(false);
                      setNotice(
                        result.configured ? '视觉配置已保存，请执行一次检测后生效。' : '视觉配置已保存。',
                      );
                    })
                  }
                >
                  <Save size={14} /> 保存视觉配置
                </button>
              </div>
              {Toggle({
                title: '同意执行一次测试 PNG 视觉检测',
                checked: probeConsent,
                onChange: setProbeConsent,
                disabled: visionDirty || !vision.enabled,
              })}
              <button
                disabled={busy || !probeConsent || visionDirty || !vision.enabled}
                onClick={() =>
                  run(async () => {
                    setProbeConsent(false);
                    setProbe(null);
                    const result = await rpc('probe-vision');
                    const v = await rpc('vision-config');
                    if (!mounted.current) return;
                    setProbe(result);
                    setCapability(v.capability);
                    await refresh();
                  })
                }
              >
                <Eye size={14} /> 测试视觉连接
              </button>
              {probe && (
                <div role="status" className="feedback" style={{ marginTop: 10 }}>
                  <strong>{probe.ok ? '检测通过' : '检测未通过'}</strong> · {probe.message}
                </div>
              )}
            </details>
          </section>

          {/* 4. 权限与社交（整合自主行动、社交规则及冷门引擎配置） */}
          <section id="sec-perm" className="group" hidden={settingsTab !== 'sec-perm'}>
            <div className="settings-hero">
              <span className="hero-icon">
                <Shield size={20} />
              </span>
              <div>
                <h2>权限与社交</h2>
                <p className="muted">她能做什么、怎么发消息，还有一些高级感知能力。</p>
              </div>
            </div>

            <div className="master-override-box">
              {Toggle({
                title: '自由生活模式（全权授权这台手机）',
                help: '开启后放开应用范围与逐项审批，由她完全自主行动（系统密码与系统确认仍生效）。',
                risk: true,
                checked: !!config.freeRoam,
                onChange: (v) => {
                  if (!v) {
                    update('freeRoam', v);
                    return;
                  }
                  void requestConfirm(
                    '开启自由生活模式将放开应用层限制，她可自主在应用内操作。确认开启？',
                  ).then((ok) => {
                    if (ok && mounted.current) update('freeRoam', v);
                  });
                },
              })}
            </div>

            <details>
              <summary>分项权限与应用范围</summary>
              <div className="rows">
                {Toggle({
                  title: '允许在普通应用中自主浏览、输入和交流',
                  checked: config.everydayActions,
                  onChange: (v) => update('everydayActions', v),
                })}
                {Toggle({
                  title: '允许根据真实画面执行点击、滑动与手势',
                  disabled: busy,
                  checked: !!config.allowVisualActions,
                  onChange: (v) => confirmCapability('allowVisualActions', v),
                })}
                {Toggle({
                  title: '允许自动唤醒无密码锁屏设备',
                  disabled: busy,
                  checked: !!config.allowAutoWake,
                  onChange: (v) => confirmCapability('allowAutoWake', v),
                })}
                {Toggle({
                  risk: true,
                  title: '允许在应用商店安装或更新应用',
                  checked: config.allowAppInstalls,
                  onChange: (v) => confirmCapability('allowAppInstalls', v),
                })}
                {Toggle({
                  risk: true,
                  title: '允许进入支付宝（每笔付款仍单次审批）',
                  checked: config.allowPurchases,
                  onChange: (v) => confirmCapability('allowPurchases', v),
                })}
                {Toggle({
                  risk: true,
                  title: '允许调整手机系统设置与权限',
                  checked: !!config.allowSystemSettings,
                  onChange: (v) => confirmCapability('allowSystemSettings', v),
                })}
                {Toggle({
                  risk: true,
                  title: '允许执行删除等不可逆操作',
                  checked: !!config.allowDestructiveActions,
                  onChange: (v) => confirmCapability('allowDestructiveActions', v),
                })}
              </div>
              <div className="formgrid">
                {(
                  [
                    ['allowApps', '应用白名单（留空不限制）'],
                    ['denyApps', '禁止访问的应用'],
                    ['sensitiveApps', '敏感应用'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key}>
                    {label}
                    <textarea
                      rows={4}
                      value={config[key].join('\n')}
                      onChange={(e) => update(key, e.target.value.split(/\s+/).filter(Boolean))}
                    />
                    <small>每行一个包名</small>
                  </label>
                ))}
              </div>
            </details>

            <div className="subhead-row">
              <span className="icon-badge">
                <HeartHandshake size={15} />
              </span>
              <h3>消息与社交</h3>
            </div>
            <div className="rows">
              {Toggle({
                title: '允许通知感知',
                help: '收到所选应用通知时及时感知（需手机授予通知使用权）。',
                disabled: busy,
                checked: !!config.allowNotificationAwareness,
                onChange: (v) => confirmCapability('allowNotificationAwareness', v),
              })}
              {Toggle({
                title: '允许在 QQ/微信自动发送普通文字',
                checked: config.allowAutoMessages,
                onChange: (v) => confirmCapability('allowAutoMessages', v),
              })}
              {Toggle({
                title: '允许发送图片、文件与音频素材',
                disabled: busy,
                checked: !!config.allowMediaSharing,
                onChange: (v) => confirmCapability('allowMediaSharing', v),
              })}
              {Toggle({
                title: '启用社交静默时段',
                help: '静默时段内不自主发送聊天消息。',
                checked: socialQuietHours.enabled,
                onChange: (v) => {
                  if (!v) {
                    update('socialQuietHours', { ...socialQuietHours, enabled: v });
                    return;
                  }
                  void requestConfirm(
                    `启用 ${socialQuietHours.start}–${socialQuietHours.end} 社交静默时段？`,
                  ).then((ok) => {
                    if (ok && mounted.current)
                      setConfig((current) => ({
                        ...current,
                        socialQuietHours: { ...current.socialQuietHours, enabled: v },
                      }));
                  });
                },
              })}
            </div>

            <div className="formgrid">
              <label>
                静默开始
                <input
                  type="time"
                  disabled={busy}
                  value={socialQuietHours.start}
                  onChange={(e) =>
                    update('socialQuietHours', { ...socialQuietHours, start: e.target.value })
                  }
                />
              </label>
              <label>
                静默结束
                <input
                  type="time"
                  disabled={busy}
                  value={socialQuietHours.end}
                  onChange={(e) =>
                    update('socialQuietHours', { ...socialQuietHours, end: e.target.value })
                  }
                />
              </label>
              <label>
                社交冷却（秒）
                <input
                  type="number"
                  min="0"
                  max="86400"
                  disabled={busy}
                  value={config.socialCooldownSeconds ?? 60}
                  onChange={(e) => update('socialCooldownSeconds', Number(e.target.value))}
                />
              </label>
              <label>
                每小时最多发言
                <input
                  type="number"
                  min="1"
                  max="240"
                  disabled={busy}
                  value={config.socialHourlyLimit ?? 12}
                  onChange={(e) => update('socialHourlyLimit', Number(e.target.value))}
                />
              </label>
              <label>
                通知监听范围
                <select
                  disabled={busy}
                  value={config.notificationPackages === 'all' ? 'all' : 'selected'}
                  onChange={(e) =>
                    update(
                      'notificationPackages',
                      e.target.value === 'all'
                        ? 'all'
                        : config.notificationPackages === 'all'
                          ? ['com.tencent.mobileqq', 'com.tencent.mm']
                          : config.notificationPackages,
                    )
                  }
                >
                  <option value="selected">仅所选应用（默认 QQ / 微信）</option>
                  <option value="all">所有应用的系统通知</option>
                </select>
              </label>
            </div>
            {config.notificationPackages !== 'all' && (
              <label>
                通知应用包名
                <textarea
                  rows={2}
                  disabled={busy}
                  value={config.notificationPackages.join('\n')}
                  onChange={(e) =>
                    update('notificationPackages', e.target.value.split(/\s+/).filter(Boolean))
                  }
                />
              </label>
            )}

            <details>
              <summary>高级感知、声音与认知引擎配置</summary>
              <div className="rows">
                {Toggle({
                  title: '启用本地语义联想与记忆星图整理',
                  disabled: busy,
                  checked: config.cognition.enabled,
                  onChange: (v) => update('cognition', { ...config.cognition, enabled: v }),
                })}
                {Toggle({
                  title: '允许媒体稀疏截图观察',
                  disabled: busy,
                  checked: !!config.allowMediaObservation,
                  onChange: (v) => confirmCapability('allowMediaObservation', v),
                })}
                {Toggle({
                  title: '允许按需内部音轨采集',
                  disabled: busy,
                  checked: !!config.allowInternalAudio,
                  onChange: (v) => confirmCapability('allowInternalAudio', v),
                })}
                {Toggle({
                  title: '允许持续内部听觉',
                  disabled: busy,
                  checked: !!config.allowContinuousHearing,
                  onChange: (v) => confirmCapability('allowContinuousHearing', v),
                })}
                {Toggle({
                  title: '允许附件原件阅读',
                  disabled: busy,
                  checked: !!config.allowAttachmentReading,
                  onChange: (v) => confirmCapability('allowAttachmentReading', v),
                })}
                {Toggle({
                  title: '纳入手机图库与聊天保存的表情',
                  checked: config.phoneGalleryIndex !== false,
                  onChange: (v) => update('phoneGalleryIndex', v),
                })}
                {Toggle({
                  title: '允许本地语音听写与离线朗读',
                  checked: config.allowVoice,
                  onChange: (v) => confirmCapability('allowVoice', v),
                })}
                {Toggle({
                  title: '允许云端角色声音与唱歌（说话 + 唱歌）',
                  checked: !!config.allowCharacterVoice,
                  onChange: (v) => confirmCapability('allowCharacterVoice', v),
                })}
              </div>

              {config.allowCharacterVoice && (
                <div className="stack">
                  <h4>说话层（默认：阿里云百炼 CosyVoice）</h4>
                  <div className="formgrid">
                    <label>
                      说话服务商
                      <select
                        disabled={busy}
                        value={config.characterVoice?.speechProvider ?? 'dashscope'}
                        onChange={(e) => {
                          const next = e.target.value === 'minimax' ? 'minimax' : 'dashscope';
                          update('characterVoice', {
                            ...config.characterVoice,
                            speechProvider: next,
                            speechApiBase:
                              next === 'dashscope'
                                ? 'wss://dashscope.aliyuncs.com/api-ws/v1/inference'
                                : 'https://api.minimax.cn',
                            speechApiKeyEnv:
                              next === 'dashscope' ? 'DASHSCOPE_API_KEY' : 'MINIMAX_API_KEY',
                            speechModel:
                              next === 'dashscope' ? 'cosyvoice-v3.5-flash' : 'speech-2.8-hd',
                            voiceId: next === 'minimax' ? 'female-shaonv' : config.characterVoice?.voiceId ?? '',
                          });
                        }}
                      >
                        <option value="dashscope">阿里云百炼 CosyVoice</option>
                        <option value="minimax">MiniMax T2A</option>
                      </select>
                    </label>
                    <label>
                      说话模型
                      <input
                        disabled={busy}
                        maxLength={128}
                        value={config.characterVoice?.speechModel ?? 'cosyvoice-v3.5-flash'}
                        onChange={(e) =>
                          update('characterVoice', {
                            ...config.characterVoice,
                            speechModel: e.target.value,
                          })
                        }
                        placeholder="cosyvoice-v3.5-flash"
                      />
                    </label>
                    <label>
                      音色 ID（voice_id）
                      <input
                        disabled={busy}
                        maxLength={256}
                        value={config.characterVoice?.voiceId ?? ''}
                        onChange={(e) =>
                          update('characterVoice', {
                            ...config.characterVoice,
                            voiceId: e.target.value,
                          })
                        }
                        placeholder={
                          (config.characterVoice?.speechProvider ?? 'dashscope') === 'dashscope'
                            ? '填入百炼声音复刻/声音设计专属 voice_id'
                            : 'female-shaonv 或克隆音色 ID'
                        }
                      />
                    </label>
                    <label>
                      参考音色预设（可选）
                      <select
                        disabled={busy}
                        value=""
                        onChange={(e) => {
                          if (!e.target.value) return;
                          const isDashScope =
                            (config.characterVoice?.speechProvider ?? 'dashscope') === 'dashscope';
                          update('characterVoice', {
                            ...config.characterVoice,
                            voiceId: e.target.value,
                            ...(isDashScope && e.target.value.endsWith('_v3')
                              ? { speechModel: 'cosyvoice-v3-flash' }
                              : {}),
                          });
                        }}
                      >
                        <option value="">选择参考音色或手动填专属 ID</option>
                        {((config.characterVoice?.speechProvider ?? 'dashscope') === 'dashscope'
                          ? DASHSCOPE_V3_PRESETS
                          : MINIMAX_VOICE_PRESETS
                        ).map((preset) => (
                          <option key={preset.id} value={preset.id}>
                            {preset.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      说话服务地址（WebSocket / HTTPS）
                      <input
                        disabled={busy}
                        value={
                          config.characterVoice?.speechApiBase ??
                          'wss://dashscope.aliyuncs.com/api-ws/v1/inference'
                        }
                        onChange={(e) =>
                          update('characterVoice', {
                            ...config.characterVoice,
                            speechApiBase: e.target.value,
                          })
                        }
                      />
                    </label>
                    {(config.characterVoice?.speechProvider ?? 'dashscope') === 'dashscope' && (
                      <>
                        <label>
                          百炼业务空间 ID（可选）
                          <input
                            disabled={busy}
                            maxLength={128}
                            value={config.characterVoice?.speechWorkspace ?? ''}
                            onChange={(e) =>
                              update('characterVoice', {
                                ...config.characterVoice,
                                speechWorkspace: e.target.value,
                              })
                            }
                            placeholder="留空使用默认空间"
                          />
                        </label>
                        <label>
                          默认语气指令（instruction，可选）
                          <input
                            disabled={busy}
                            maxLength={300}
                            value={config.characterVoice?.speechInstruction ?? ''}
                            onChange={(e) =>
                              update('characterVoice', {
                                ...config.characterVoice,
                                speechInstruction: e.target.value,
                              })
                            }
                            placeholder="例如：用温柔软萌、略带撒娇的二次元少女语气说话"
                          />
                        </label>
                      </>
                    )}
                  </div>
                  {(config.characterVoice?.speechProvider ?? 'dashscope') === 'dashscope' &&
                    (config.characterVoice?.speechModel ?? '').includes('v3.5') &&
                    !(config.characterVoice?.voiceId ?? '').trim() && (
                      <small className="muted">
                        提示：cosyvoice-v3.5-flash 不含系统预置音色，请在阿里云百炼控制台通过“声音复刻”或“声音设计”创建专属音色后，把生成的 voice_id 填到上方。
                      </small>
                    )}
                  <div className="formgrid">
                    <label>
                      说话层 API Key（保存在本机，不回传浏览器）
                      <input
                        type="password"
                        disabled={busy}
                        value={speechKeyInput}
                        onChange={(e) => setSpeechKeyInput(e.target.value)}
                        placeholder={
                          charVoiceKeyInfo?.speech.apiKeyConfigured
                            ? charVoiceKeyInfo.speech.apiKeySource === 'env'
                              ? `已从环境变量 ${config.characterVoice?.speechApiKeyEnv ?? 'DASHSCOPE_API_KEY'} 读取`
                              : '已保存本机密钥（留空保持不变）'
                            : '输入阿里云百炼 DashScope API Key'
                        }
                      />
                    </label>
                    <label>
                      说话层密钥环境变量名
                      <input
                        disabled={busy}
                        maxLength={128}
                        value={config.characterVoice?.speechApiKeyEnv ?? 'DASHSCOPE_API_KEY'}
                        onChange={(e) =>
                          update('characterVoice', {
                            ...config.characterVoice,
                            speechApiKeyEnv: e.target.value,
                          })
                        }
                      />
                    </label>
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      disabled={busy || !speechKeyInput.trim()}
                      onClick={() =>
                        void run(async () => {
                          const res = await rpc('save-character-voice-key', {
                            scope: 'speech',
                            apiKey: speechKeyInput.trim(),
                          });
                          setCharVoiceKeyInfo(res);
                          setSpeechKeyInput('');
                          setNotice('说话层 API Key 已保存到本机。');
                          await refresh();
                        })
                      }
                    >
                      保存说话密钥
                    </button>
                    {charVoiceKeyInfo?.speech.apiKeySource === 'saved' && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            const res = await rpc('save-character-voice-key', {
                              scope: 'speech',
                              clear: true,
                            });
                            setCharVoiceKeyInfo(res);
                            setNotice('已清除本机保存的说话层密钥。');
                            await refresh();
                          })
                        }
                      >
                        清除本机说话密钥
                      </button>
                    )}
                    <small className="muted">
                      说话密钥：
                      {charVoiceKeyInfo?.speech.apiKeySource === 'env'
                        ? '环境变量已配置'
                        : charVoiceKeyInfo?.speech.apiKeySource === 'saved'
                          ? '已保存本机'
                          : '未配置'}
                    </small>
                  </div>

                  <h4>唱歌层（默认：本地翻唱 Seed-VC + 人声分离）</h4>
                  <div className="formgrid">
                    <label>
                      唱歌方式 / 服务商
                      <select
                        disabled={busy}
                        value={config.characterVoice?.singingProvider ?? 'local-cover'}
                        onChange={(e) => {
                          const next =
                            e.target.value === 'kie-suno'
                              ? 'kie-suno'
                              : e.target.value === 'minimax'
                                ? 'minimax'
                                : 'local-cover';
                          update('characterVoice', {
                            ...config.characterVoice,
                            singingProvider: next,
                            ...(next === 'kie-suno'
                              ? {
                                  singingApiBase: 'https://api.kie.ai',
                                  singingApiKeyEnv: 'KIE_API_KEY',
                                  musicModel: 'V6',
                                }
                              : next === 'minimax'
                                ? {
                                    singingApiBase: 'https://api.minimax.cn',
                                    singingApiKeyEnv: 'MINIMAX_API_KEY',
                                    musicModel: 'music-3.0',
                                  }
                                : {}),
                          });
                        }}
                      >
                        <option value="local-cover">本地翻唱（Seed-VC + HDemucs，免付费）</option>
                        <option value="kie-suno">kie.ai Suno（云端原创作曲）</option>
                        <option value="minimax">MiniMax Music（云端原创作曲）</option>
                      </select>
                    </label>
                    {(config.characterVoice?.singingProvider ?? 'local-cover') === 'local-cover' ? (
                      <>
                        <label>
                          翻唱参考音色文件路径（如 D:\path\to\reference.m4a）
                          <input
                            disabled={busy}
                            maxLength={1200}
                            value={config.characterVoice?.coverReferencePath ?? ''}
                            onChange={(e) =>
                              update('characterVoice', {
                                ...config.characterVoice,
                                coverReferencePath: e.target.value,
                              })
                            }
                            placeholder="留空则使用已上传的参考音色素材"
                          />
                        </label>
                        <label>
                          本地歌单目录（可选，伙伴可直接挑歌翻唱）
                          <input
                            disabled={busy}
                            maxLength={1200}
                            value={config.characterVoice?.coverSongDirectory ?? ''}
                            onChange={(e) =>
                              update('characterVoice', {
                                ...config.characterVoice,
                                coverSongDirectory: e.target.value,
                              })
                            }
                            placeholder="例如 D:\Songs（找不到本地歌时自动按歌名搜原曲）"
                          />
                        </label>
                        <label>
                          移调半音（-12 到 +12，默认 0）
                          <input
                            type="number"
                            disabled={busy}
                            min={-12}
                            max={12}
                            step={1}
                            value={config.characterVoice?.coverPitchShift ?? 0}
                            onChange={(e) =>
                              update('characterVoice', {
                                ...config.characterVoice,
                                coverPitchShift: Number(e.target.value),
                              })
                            }
                          />
                        </label>
                        <label>
                          单曲最长翻唱秒数（15–360）
                          <input
                            type="number"
                            disabled={busy}
                            min={15}
                            max={360}
                            step={15}
                            value={config.characterVoice?.coverMaxSeconds ?? 240}
                            onChange={(e) =>
                              update('characterVoice', {
                                ...config.characterVoice,
                                coverMaxSeconds: Number(e.target.value),
                              })
                            }
                          />
                        </label>
                      </>
                    ) : (
                      <>
                        <label>
                          唱歌模型
                          <input
                            list="pl-suno-models"
                            disabled={busy}
                            maxLength={128}
                            value={config.characterVoice?.musicModel ?? 'V6'}
                            onChange={(e) =>
                              update('characterVoice', {
                                ...config.characterVoice,
                                musicModel: e.target.value,
                              })
                            }
                            placeholder="V6"
                          />
                          <datalist id="pl-suno-models">
                            {KIE_SUNO_MODELS.map((m) => (
                              <option key={m} value={m} />
                            ))}
                          </datalist>
                        </label>
                        <label>
                          默认歌声风格（style）
                          <input
                            disabled={busy}
                            maxLength={300}
                            value={config.characterVoice?.singingStyle ?? ''}
                            onChange={(e) =>
                              update('characterVoice', {
                                ...config.characterVoice,
                                singingStyle: e.target.value,
                              })
                            }
                            placeholder="anime cute girl vocal, sweet melodic j-pop"
                          />
                        </label>
                        <label>
                          唱歌服务地址
                          <input
                            disabled={busy}
                            value={config.characterVoice?.singingApiBase ?? 'https://api.kie.ai'}
                            onChange={(e) =>
                              update('characterVoice', {
                                ...config.characterVoice,
                                singingApiBase: e.target.value,
                              })
                            }
                          />
                        </label>
                      </>
                    )}
                  </div>
                  {(config.characterVoice?.singingProvider ?? 'local-cover') === 'local-cover' ? (
                    <div className="toggle-list">
                      {Toggle({
                        title: '保留原曲伴奏（关闭为纯人声清唱，发微信/QQ语音条更清晰）',
                        disabled: busy,
                        checked: Boolean(config.characterVoice?.coverKeepAccompaniment),
                        onChange: (v) =>
                          update('characterVoice', {
                            ...config.characterVoice,
                            coverKeepAccompaniment: v,
                          }),
                      })}
                      {Toggle({
                        title: '自动移调适配参考音域（男声原唱转少女音推荐开启）',
                        disabled: busy,
                        checked: config.characterVoice?.coverAutoPitch !== false,
                        onChange: (v) =>
                          update('characterVoice', {
                            ...config.characterVoice,
                            coverAutoPitch: v,
                          }),
                      })}
                    </div>
                  ) : (
                    <>
                      <div className="formgrid">
                        <label>
                          唱歌层 API Key（保存在本机，不回传浏览器）
                          <input
                            type="password"
                            disabled={busy}
                            value={singingKeyInput}
                            onChange={(e) => setSingingKeyInput(e.target.value)}
                            placeholder={
                              charVoiceKeyInfo?.singing.apiKeyConfigured
                                ? charVoiceKeyInfo.singing.apiKeySource === 'env'
                                  ? `已从环境变量 ${config.characterVoice?.singingApiKeyEnv ?? 'KIE_API_KEY'} 读取`
                                  : '已保存本机密钥（留空保持不变）'
                                : '输入唱歌服务 API Key'
                            }
                          />
                        </label>
                        <label>
                          唱歌层密钥环境变量名
                          <input
                            disabled={busy}
                            maxLength={128}
                            value={config.characterVoice?.singingApiKeyEnv ?? 'KIE_API_KEY'}
                            onChange={(e) =>
                              update('characterVoice', {
                                ...config.characterVoice,
                                singingApiKeyEnv: e.target.value,
                              })
                            }
                          />
                        </label>
                      </div>
                      <div className="row">
                        <button
                          type="button"
                          disabled={busy || !singingKeyInput.trim()}
                          onClick={() =>
                            void run(async () => {
                              const res = await rpc('save-character-voice-key', {
                                scope: 'singing',
                                apiKey: singingKeyInput.trim(),
                              });
                              setCharVoiceKeyInfo(res);
                              setSingingKeyInput('');
                              setNotice('唱歌层 API Key 已保存到本机。');
                              await refresh();
                            })
                          }
                        >
                          保存唱歌密钥
                        </button>
                        {charVoiceKeyInfo?.singing.apiKeySource === 'saved' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              void run(async () => {
                                const res = await rpc('save-character-voice-key', {
                                  scope: 'singing',
                                  clear: true,
                                });
                                setCharVoiceKeyInfo(res);
                                setNotice('已清除本机保存的唱歌层密钥。');
                                await refresh();
                              })
                            }
                          >
                            清除本机唱歌密钥
                          </button>
                        )}
                        <small className="muted">
                          唱歌密钥：
                          {charVoiceKeyInfo?.singing.apiKeySource === 'env'
                            ? '环境变量已配置'
                            : charVoiceKeyInfo?.singing.apiKeySource === 'saved'
                              ? '已保存本机'
                              : '未配置'}
                        </small>
                      </div>
                    </>
                  )}

                  <h4>缓存与清理</h4>
                  <div className="formgrid">
                    <label>
                      说话缓存上限（条，LRU 淘汰）
                      <input
                        type="number"
                        disabled={busy}
                        min={10}
                        max={2000}
                        step={10}
                        value={config.characterVoice?.speechCacheLimit ?? 200}
                        onChange={(e) =>
                          update('characterVoice', {
                            ...config.characterVoice,
                            speechCacheLimit: Number(e.target.value),
                          })
                        }
                      />
                    </label>
                    <label>
                      歌曲久未用自动清理天数（0=永久）
                      <input
                        type="number"
                        disabled={busy}
                        min={0}
                        max={3650}
                        step={1}
                        value={config.characterVoice?.songCacheRetentionDays ?? 30}
                        onChange={(e) =>
                          update('characterVoice', {
                            ...config.characterVoice,
                            songCacheRetentionDays: Number(e.target.value),
                          })
                        }
                      />
                    </label>
                  </div>
                  <small className="muted">
                    在 QQ/微信按住发送语音条需使用新版内置手机桥接，请在「设备连接」重新安装内置手机组件。
                  </small>
                </div>
              )}

              <div className="formgrid">
                <label>
                  落点复看策略
                  <select
                    disabled={busy}
                    value={config.perception?.tapPreviewPolicy ?? 'smart'}
                    onChange={(e) =>
                      update('perception', {
                        ...config.perception,
                        tapPreviewPolicy: e.target.value as 'smart' | 'risk-only' | 'always',
                      })
                    }
                  >
                    <option value="smart">智能分级（推荐）</option>
                    <option value="risk-only">极速（仅高危/失手复看）</option>
                    <option value="always">每次操作前都复看</option>
                  </select>
                </label>
                <label>
                  内部音轨识别后端
                  <select
                    disabled={busy}
                    value={config.hearingAsr}
                    onChange={(e) =>
                      update('hearingAsr', e.target.value === 'local' ? 'local' : 'native')
                    }
                  >
                    <option value="native">手机原生离线识别</option>
                    <option value="local">主机本地 ASR</option>
                  </select>
                </label>
                <label>
                  音色转换服务
                  <select
                    disabled={busy}
                    value={config.voiceProvider ?? 'local'}
                    onChange={(e) =>
                      update(
                        'voiceProvider',
                        e.target.value === 'huggingface' ? 'huggingface' : 'local',
                      )
                    }
                  >
                    <option value="local">本机 Seed-VC</option>
                    <option value="huggingface">Hugging Face 云端</option>
                  </select>
                </label>
              </div>

              {config.voiceProvider === 'huggingface' && (
                <>
                  <label>
                    云端 Token 环境变量名
                    <input
                      disabled={busy}
                      maxLength={128}
                      value={config.voiceApiKeyEnv ?? 'HF_TOKEN'}
                      onChange={(e) => update('voiceApiKeyEnv', e.target.value)}
                    />
                  </label>
                  {Toggle({
                    title: '允许将所选音频上传到 Hugging Face 云端',
                    disabled: busy,
                    checked: !!config.allowCloudVoice,
                    onChange: (v) => confirmCapability('allowCloudVoice', v),
                  })}
                </>
              )}

              <div className="formgrid">
                {(
                  [
                    ['embeddingBatch', '每轮补建向量条数', 1, 128],
                    ['reflectionRequests', '每日额外认知整理次数', 0, 1000],
                    ['reflectionIntervalMinutes', '自动认知整理间隔（分钟）', 1, 1440],
                    ['contextChars', '联想上下文字符上限', 2000, 32000],
                  ] as const
                ).map(([key, label, min, max]) => (
                  <label key={key}>
                    {label}
                    <input
                      type="number"
                      disabled={busy}
                      min={min}
                      max={max}
                      step={1}
                      value={config.cognition[key]}
                      onChange={(e) =>
                        update('cognition', {
                          ...config.cognition,
                          [key]: Number(e.target.value),
                        })
                      }
                    />
                  </label>
                ))}
              </div>

              <div className="formgrid">
                <label>
                  认知模型 Python 路径
                  <input
                    disabled={busy}
                    maxLength={1200}
                    value={config.cognition.pythonPath}
                    onChange={(e) =>
                      update('cognition', { ...config.cognition, pythonPath: e.target.value })
                    }
                  />
                </label>
                <label>
                  本地语义模型目录
                  <input
                    disabled={busy}
                    maxLength={1200}
                    value={config.cognition.modelPath}
                    onChange={(e) =>
                      update('cognition', { ...config.cognition, modelPath: e.target.value })
                    }
                  />
                </label>
                {(
                  [
                    ['asrPythonPath', '本地 ASR Python 路径'],
                    ['asrModelPath', '本地 ASR 模型路径'],
                    ['readingPythonPath', '原件阅读 Python 路径'],
                    ['voicePythonPath', '音色处理 Python 路径'],
                    ['voiceWorkspace', '音色处理工作目录'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key}>
                    {label}
                    <input
                      disabled={busy}
                      maxLength={1200}
                      value={config[key] ?? ''}
                      onChange={(e) => update(key, e.target.value)}
                    />
                  </label>
                ))}
              </div>
            </details>
          </section>

          <div className={'savebar' + (draftChanged ? ' has-draft' : '')}>
            <div className="savebar-copy">
              {draftChanged && <span className="draft-pill">未保存更改</span>}
              <span className="muted">保存后生效，自主活动将自动暂停。</span>
            </div>
            <div className="savebar-actions">
              <button
                className="ghost-btn"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const result = await rpc('backup');
                    if (!mounted.current) return;
                    const path =
                      typeof result === 'object' && result && 'path' in result
                        ? String((result as any).path)
                        : '';
                    setNotice(path ? `数据备份已创建：${path}` : '数据备份已创建。');
                  })
                }
              >
                <Archive size={15} /> 创建备份
              </button>
              <button className="primary" disabled={busy} onClick={save}>
                <Save size={15} /> 保存配置
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
