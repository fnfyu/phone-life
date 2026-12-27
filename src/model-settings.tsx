import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  ExternalLink,
  KeyRound,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  Wifi,
  XCircle,
  Zap,
} from 'lucide-react';
import type { AgySubscriptionConfig, AgySubscriptionStatus } from './agy-model.js';
import type { ApiSubscriptionConfig, ApiSubscriptionStatus } from './api-subscription.js';
import type { Rpc, ProviderDraft, PublicProvider, SubscriptionStatus } from './settings-rpc.js';
import type { SubscriptionConfig } from './subscription-model.js';
import { reconcileDraft } from './settings-draft.js';
import { ModelUsagePanel } from './model-usage-panel.js';

type Connection = ProviderDraft & Partial<Pick<PublicProvider, 'hasApiKey'>>;
type FeedbackScope = 'subscription' | 'agy' | 'api' | 'providers';
type ConnectionTestState =
  | { state: 'testing' }
  | { state: 'ok'; text: string }
  | { state: 'error'; text: string };

interface ProviderPreset {
  label: string;
  name: string;
  endpoint: string;
  model: string;
  supportsImages: boolean;
  apiKeyEnv: string;
}

const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    label: '添加 Gemini',
    name: 'Gemini',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    supportsImages: true,
    apiKeyEnv: 'GEMINI_API_KEY',
  },
  {
    label: '添加 OpenAI',
    name: 'OpenAI',
    endpoint: 'https://api.openai.com/v1',
    model: 'gpt-4.1-mini',
    supportsImages: true,
    apiKeyEnv: 'OPENAI_API_KEY',
  },
  {
    label: '添加 DeepSeek',
    name: 'DeepSeek',
    endpoint: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    supportsImages: false,
    apiKeyEnv: 'DEEPSEEK_API_KEY',
  },
];

const emptySubscription: SubscriptionConfig = { enabled: false, executablePath: '' };
const emptyAgySubscription: AgySubscriptionConfig = { enabled: false, executablePath: '' };
const emptyApiSubscription: ApiSubscriptionConfig = {
  enabled: false,
  endpoint: '',
  apiKeyEnv: '',
  timeoutMs: 180000,
};
const emptyApiAccount = {
  hasApiKey: false,
  keySource: 'none' as ApiSubscriptionStatus['keySource'],
  gatewayEndpoint: 'http://127.0.0.1:8326/v1',
  gatewayAvailable: false,
  models: [] as ApiSubscriptionStatus['models'],
  error: '',
};
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function ModelSettings({
  rpc,
  onSaved,
  onRuntimeChange,
}: {
  rpc: Rpc;
  onSaved: () => Promise<void>;
  onRuntimeChange: () => Promise<void>;
}) {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [busy, setBusy] = useState(false);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [loadError, setLoadError] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [feedbackScope, setFeedbackScope] = useState<FeedbackScope | null>(null);
  const [subscription, setSubscription] = useState<SubscriptionConfig>(emptySubscription);
  const [subscriptionSaved, setSubscriptionSaved] = useState<SubscriptionConfig | null>(null);
  const [account, setAccount] = useState<{
    signedIn: boolean;
    plan: string | null;
    detectedPath: string;
  }>({
    signedIn: false,
    plan: null,
    detectedPath: '',
  });
  const [loginUrl, setLoginUrl] = useState('');
  const [agy, setAgy] = useState<AgySubscriptionConfig>(emptyAgySubscription);
  const [agySaved, setAgySaved] = useState<AgySubscriptionConfig | null>(null);
  const [agyAccount, setAgyAccount] = useState<
    Pick<AgySubscriptionStatus, 'signedIn' | 'modelCount' | 'version' | 'detectedPath'>
  >({ signedIn: false, modelCount: 0, version: null, detectedPath: '' });
  const [agyTestState, setAgyTestState] = useState<ConnectionTestState | null>(null);
  const [apiSub, setApiSub] = useState<ApiSubscriptionConfig>(emptyApiSubscription);
  const [apiSubSaved, setApiSubSaved] = useState<ApiSubscriptionConfig | null>(null);
  const [apiSubKey, setApiSubKey] = useState('');
  const [clearApiSubKey, setClearApiSubKey] = useState(false);
  const [apiAccount, setApiAccount] = useState(emptyApiAccount);
  const [testStates, setTestStates] = useState<Record<string, ConnectionTestState>>({});
  const mounted = useRef(false);
  const pending = useRef(false);
  const lifetime = useRef(0);
  const providerRequest = useRef(0);
  const subscriptionRequest = useRef(0);
  const subscriptionRevision = useRef(0);
  const agyRequest = useRef(0);
  const apiRequest = useRef(0);
  const subscriptionBaseline = useRef<SubscriptionConfig>(emptySubscription);
  const agyBaseline = useRef<AgySubscriptionConfig>(emptyAgySubscription);
  const apiBaseline = useRef<ApiSubscriptionConfig>(emptyApiSubscription);
  const subscriptionDirty = JSON.stringify(subscription) !== JSON.stringify(subscriptionSaved);
  const agyDirty = JSON.stringify(agy) !== JSON.stringify(agySaved);
  const apiDirty =
    JSON.stringify(apiSub) !== JSON.stringify(apiSubSaved) ||
    Boolean(apiSubKey) ||
    clearApiSubKey;
  const subscriptionUnsaved = subscriptionSaved !== null && subscriptionDirty;
  const agyUnsaved = agySaved !== null && agyDirty;
  const apiUnsaved = apiSubSaved !== null && apiDirty;

  const loadProviders = async () => {
    const request = ++providerRequest.current;
    setLoadState('loading');
    setLoadError('');
    try {
      const rows = await rpc('provider-config');
      if (!mounted.current || request !== providerRequest.current) return;
      setConnections(rows);
      setLoadState('ready');
    } catch (error) {
      if (!mounted.current || request !== providerRequest.current) return;
      setLoadError(messageOf(error));
      setLoadState('failed');
    }
  };

  const acceptSubscription = (
    saved: SubscriptionConfig,
    previous = subscriptionBaseline.current,
  ) => {
    subscriptionBaseline.current = saved;
    setSubscriptionSaved(saved);
    setSubscription((current) => reconcileDraft(current, previous, saved));
  };

  const readSubscription = async () => {
    const request = ++subscriptionRequest.current;
    const status = await rpc('subscription-status');
    if (!mounted.current || request !== subscriptionRequest.current) return;
    acceptSubscription(status.config);
    setAccount({
      signedIn: status.signedIn,
      plan: status.plan,
      detectedPath: status.detectedPath ?? '',
    });
    if (status.error) throw new Error(status.error);
  };

  const acceptAgy = (saved: AgySubscriptionConfig, previous = agyBaseline.current) => {
    agyBaseline.current = saved;
    setAgySaved(saved);
    setAgy((current) => reconcileDraft(current, previous, saved));
  };

  const readAgy = async () => {
    const request = ++agyRequest.current;
    const status = await rpc('agy-status');
    if (!mounted.current || request !== agyRequest.current) return;
    acceptAgy(status.config);
    setAgyAccount({
      signedIn: status.signedIn,
      modelCount: status.modelCount,
      version: status.version,
      detectedPath: status.detectedPath,
    });
    if (status.error) throw new Error(status.error);
  };
  const acceptApi = (saved: ApiSubscriptionConfig, previous = apiBaseline.current) => {
    apiBaseline.current = saved;
    setApiSubSaved(saved);
    setApiSub((current) => reconcileDraft(current, previous, saved));
  };
  const readApi = async () => {
    const request = ++apiRequest.current;
    const status = await rpc('api-subscription-status');
    if (!mounted.current || request !== apiRequest.current) return;
    acceptApi(status.config);
    setApiAccount({
      hasApiKey: status.hasApiKey,
      keySource: status.keySource,
      gatewayEndpoint: status.gatewayEndpoint,
      gatewayAvailable: status.gatewayAvailable,
      models: status.models,
      error: status.error ?? '',
    });
  };

  useEffect(() => {
    mounted.current = true;
    const generation = ++lifetime.current;
    void loadProviders();
    void readSubscription().catch((error) => {
      if (
        mounted.current &&
        generation === lifetime.current &&
        subscriptionRequest.current === initialRequest
      ) {
        setFeedbackScope('subscription');
        setError(messageOf(error));
      }
    });
    void readAgy().catch(() => {});
    void readApi().catch(() => {});
    const initialRequest = subscriptionRequest.current;
    return () => {
      mounted.current = false;
      ++lifetime.current;
      ++providerRequest.current;
      ++subscriptionRequest.current;
      ++agyRequest.current;
      ++apiRequest.current;
    };
  }, []);

  const run = async (
    action: (current: () => boolean, refreshRuntime: () => Promise<void>) => Promise<void>,
    pauses = false,
    scope: FeedbackScope = 'providers',
  ) => {
    if (!mounted.current || pending.current) return;
    pending.current = true;
    setBusy(true);
    setFeedbackScope(scope);
    setError('');
    setMessage('');
    const generation = lifetime.current;
    const current = () => mounted.current && generation === lifetime.current;
    const failures: string[] = [];
    let runtimeRefresh: Promise<void> | undefined;
    const refreshRuntime = () =>
      (runtimeRefresh ??= Promise.resolve()
        .then(() => (current() ? onRuntimeChange() : undefined))
        .catch((error) => {
          failures.push(messageOf(error));
        }));
    try {
      await action(current, refreshRuntime);
    } catch (error) {
      failures.unshift(messageOf(error));
    }
    if (pauses) await refreshRuntime();
    pending.current = false;
    if (current()) {
      setError(failures.join('；'));
      setBusy(false);
    }
  };

  const update = <K extends keyof Connection>(index: number, key: K, value: Connection[K]) => {
    const targetId = connections[index]?.id;
    setConnections((rows) => rows.map((row, i) => (i === index ? { ...row, [key]: value } : row)));
    if (targetId)
      setTestStates((prev) => {
        if (!prev[targetId]) return prev;
        const next = { ...prev };
        delete next[targetId];
        return next;
      });
  };

  const addConnection = (preset?: ProviderPreset) =>
    setConnections((rows) => [
      ...rows,
      {
        id: crypto.randomUUID(),
        name: preset?.name ?? '新模型',
        endpoint: preset?.endpoint ?? '',
        model: preset?.model ?? '',
        supportsImages: preset?.supportsImages ?? false,
        apiKeyEnv: preset?.apiKeyEnv ?? '',
        timeoutMs: 60000,
        proxyUrl: '',
      },
    ]);

  const testConnection = async (connection: Connection) => {
    if (!mounted.current || testStates[connection.id]?.state === 'testing') return;
    const generation = lifetime.current;
    setTestStates((prev) => ({ ...prev, [connection.id]: { state: 'testing' } }));
    try {
      const result = await rpc('test-provider', connection);
      if (!mounted.current || generation !== lifetime.current) return;
      const tags = [
        `${result.latencyMs}ms`,
        result.supportsImagesTested ? '已验证图片输入' : '纯文本',
        ...(result.proxyUsed ? ['经代理'] : []),
      ];
      const preview = result.replyPreview ? ` · 回复：${result.replyPreview}` : '';
      setTestStates((prev) => ({
        ...prev,
        [connection.id]: { state: 'ok', text: `连接正常（${tags.join('，')}）${preview}` },
      }));
    } catch (error) {
      if (!mounted.current || generation !== lifetime.current) return;
      setTestStates((prev) => ({
        ...prev,
        [connection.id]: { state: 'error', text: messageOf(error) },
      }));
    }
  };

  const updateSubscription = <K extends keyof SubscriptionConfig>(
    key: K,
    value: SubscriptionConfig[K],
  ) => {
    ++subscriptionRevision.current;
    setLoginUrl('');
    setSubscription((current) => {
      const next = { ...current, [key]: value };
      if (key === 'enabled' && value === true && !next.executablePath && account.detectedPath)
        next.executablePath = account.detectedPath;
      return next;
    });
  };

  const save = () =>
    run(async (current, refreshRuntime) => {
      const submitted = connections;
      const saved = await rpc('save-provider-config', submitted);
      if (!current()) return;
      void refreshRuntime();
      const previousById = new Map(submitted.map((row) => [row.id, row]));
      const savedById = new Map(saved.map((row) => [row.id, row]));
      setConnections((rows) =>
        rows.map((row) => {
          const previous = previousById.get(row.id);
          const next = savedById.get(row.id);
          return previous && next ? reconcileDraft<Connection>(row, previous, next) : row;
        }),
      );
      setMessage('模型连接已保存，自主活动已暂停。请在下方选择规划模型并保存常规配置。');
      await onSaved();
    }, true, 'providers');

  const updateAgy = <K extends keyof AgySubscriptionConfig>(
    key: K,
    value: AgySubscriptionConfig[K],
  ) => {
    setAgyTestState(null);
    setAgy((current) => {
      const next = { ...current, [key]: value };
      if (key === 'enabled' && value === true && !next.executablePath && agyAccount.detectedPath)
        next.executablePath = agyAccount.detectedPath;
      return next;
    });
  };

  const agyAction = (action: 'save' | 'refresh') =>
    run(async (current, refreshRuntime) => {
      ++agyRequest.current;
      if (action === 'save') {
        const submitted = agy;
        const saved = await rpc('save-agy-config', submitted);
        if (!current()) return;
        void refreshRuntime();
        acceptAgy(saved, submitted);
        setAgyTestState(null);
        setAgyAccount((prev) => ({ ...prev, signedIn: false, modelCount: 0 }));
        setMessage('Antigravity (agy) 订阅连接已保存，自主活动已暂停。');
      }
      if (!current()) return;
      const results = await Promise.allSettled([readAgy(), onSaved()]);
      const failure = results.find((result) => result.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
    }, action === 'save', 'agy');

  const testAgy = async () => {
    if (!mounted.current || agyTestState?.state === 'testing') return;
    const generation = lifetime.current;
    setAgyTestState({ state: 'testing' });
    try {
      const result = await rpc('test-agy');
      if (!mounted.current || generation !== lifetime.current) return;
      const tags = [
        result.model,
        `${result.latencyMs}ms`,
        result.supportsImagesTested ? '已验证图片输入' : '纯文本',
      ];
      const preview = result.replyPreview ? ` · 回复：${result.replyPreview}` : '';
      setAgyTestState({ state: 'ok', text: `连接正常（${tags.join('，')}）${preview}` });
    } catch (error) {
      if (!mounted.current || generation !== lifetime.current) return;
      setAgyTestState({ state: 'error', text: messageOf(error) });
    }
  };
  const updateApiSub = <K extends keyof ApiSubscriptionConfig>(
    key: K,
    value: ApiSubscriptionConfig[K],
  ) => {
    setApiAccount((prev) => ({ ...prev, error: '' }));
    setApiSub((current) => ({ ...current, [key]: value }));
  };
  const fillGetItForFree = () => {
    setApiAccount((prev) => ({ ...prev, error: '' }));
    setApiSub((current) => ({
      ...current,
      enabled: true,
      endpoint: apiAccount.gatewayEndpoint,
    }));
    setApiSubKey('');
    setClearApiSubKey(false);
  };
  const apiAction = (action: 'save' | 'refresh') =>
    run(async (current, refreshRuntime) => {
      ++apiRequest.current;
      if (action === 'save') {
        const submitted = apiSub;
        const submittedKey = apiSubKey;
        const submittedClear = clearApiSubKey;
        const saved = await rpc('save-api-subscription-config', {
          ...submitted,
          ...(submittedKey ? { apiKey: submittedKey } : {}),
          ...(submittedClear ? { clearApiKey: true } : {}),
        });
        if (!current()) return;
        void refreshRuntime();
        acceptApi(saved, submitted);
        setApiSubKey((value) => (value === submittedKey ? '' : value));
        setClearApiSubKey((value) => (value === submittedClear ? false : value));
        setMessage('API 订阅已保存，自主活动已暂停。请在下方选择规划模型并保存常规配置。');
      }
      if (!current()) return;
      const results = await Promise.allSettled([readApi(), onSaved()]);
      const failure = results.find((result) => result.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
    }, action === 'save', 'api');

  const subscriptionAction = (action: 'save' | 'login' | 'refresh') =>
    run(async (current, refreshRuntime) => {
      ++subscriptionRequest.current;
      if (action === 'login') {
        const revision = subscriptionRevision.current;
        const result = await rpc('subscription-login');
        if (current() && revision === subscriptionRevision.current) setLoginUrl(result.authUrl);
        return;
      }
      if (action === 'save') {
        const submitted = subscription;
        const saved = await rpc('save-subscription-config', submitted);
        if (!current()) return;
        void refreshRuntime();
        acceptSubscription(saved, submitted);
        setLoginUrl('');
        setAccount((prev) => ({ ...prev, signedIn: false, plan: null }));
        setMessage('订阅连接已保存，自主活动已暂停。');
      }
      if (!current()) return;
      const results = await Promise.allSettled([readSubscription(), onSaved()]);
      const failure = results.find((result) => result.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
    }, action === 'save', 'subscription');

  const apiSavedEnabled = apiSubSaved ? apiSubSaved.enabled : apiSub.enabled;
  const apiConnected = apiSavedEnabled && !apiAccount.error && apiAccount.models.length > 0;
  const apiKeyPlaceholder =
    apiAccount.keySource === 'saved'
      ? '已保存，留空保留'
      : apiAccount.keySource === 'env'
        ? '由环境变量提供，留空沿用'
        : apiAccount.keySource === 'get-it-for-free'
          ? '使用 Get It For Free 本机密钥，可留空'
          : '填写 API Key';
  const apiKeyHint =
    apiAccount.keySource === 'get-it-for-free'
      ? '已检测到 DeepSeek 的 Get It For Free 插件网关，直接读取其本机密钥；填写新密钥可覆盖。'
      : apiAccount.gatewayAvailable
      ? '已检测到本机 Get It For Free 网关密钥；填入其 API 地址后可直接选用插件中的模型。'
        : '填写服务的 API 地址与 Key 后会读取可用模型；本机回环服务可留空 Key。';

  return (
    <div className="model-studio" aria-busy={busy}>
      <div className="subhead-row">
        <span className="icon-badge">
          <Cpu size={15} />
        </span>
        <h3>模型连接</h3>
      </div>

      <div className="subscription-grid">
        <fieldset className={'provider-card sub-card' + (account.signedIn ? ' connected' : '')}>
          <legend>
            <Zap size={14} aria-hidden="true" /> ChatGPT 订阅
          </legend>
          <div className="provider-status-bar">
            <span className={'status-pill ' + (account.signedIn ? 'ok' : 'idle')} role="status">
              {account.signedIn ? (
                <CheckCircle2 size={13} aria-hidden="true" />
              ) : (
                <Wifi size={13} aria-hidden="true" />
              )}
              {account.signedIn
                ? `${account.plan === 'plus' ? 'Plus' : (account.plan ?? 'ChatGPT')} · 已登录`
                : '未连接 ChatGPT 账户'}
            </span>
            {subscriptionUnsaved && (
              <span className="status-pill dirty" role="status">
                未保存 · 请点击保存
              </span>
            )}
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={subscription.enabled}
              onChange={(e) => updateSubscription('enabled', e.target.checked)}
            />
            使用 ChatGPT 账户
          </label>
          <label>
            Codex 程序路径
            <input
              value={subscription.executablePath}
              placeholder={
                account.detectedPath ||
                'C:\\Users\\你的用户名\\AppData\\Local\\OpenAI\\Codex\\bin\\...\\codex.exe'
              }
              onChange={(e) => updateSubscription('executablePath', e.target.value)}
            />
            {account.detectedPath && subscription.executablePath.trim() !== account.detectedPath && (
              <div className="inline-detect-hint">
                <small>检测到本机路径：{account.detectedPath}</small>
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() => updateSubscription('executablePath', account.detectedPath)}
                >
                  填入此路径
                </button>
              </div>
            )}
          </label>
          {feedbackScope === 'subscription' && error && (
            <p role="alert" className="error">
              <XCircle size={14} /> {error}
            </p>
          )}
          {feedbackScope === 'subscription' && message && (
            <p role="status" className="feedback">
              {message}
            </p>
          )}
          <div className="controls">
            <button
              className={subscriptionUnsaved ? 'primary' : undefined}
              disabled={busy}
              onClick={() => subscriptionAction('save')}
            >
              <Save size={14} /> 保存订阅连接
            </button>
            <button
              disabled={busy || !subscription.enabled || subscriptionDirty}
              onClick={() => subscriptionAction('login')}
            >
              <ExternalLink size={14} /> 登录 ChatGPT
            </button>
            <button
              disabled={busy || !subscription.enabled || subscriptionDirty}
              onClick={() => subscriptionAction('refresh')}
            >
              <RefreshCw size={14} /> 刷新账户与模型
            </button>
          </div>
          {loginUrl && !subscriptionDirty && (
            <a className="external-link-pill" href={loginUrl} target="_blank" rel="noreferrer">
              <ExternalLink size={13} /> 打开 ChatGPT 登录页面
            </a>
          )}
        </fieldset>

        <fieldset className={'provider-card sub-card' + (agyAccount.signedIn ? ' connected' : '')}>
          <legend>
            <Sparkles size={14} aria-hidden="true" /> Antigravity / Gemini 订阅（agy CLI）
          </legend>
          <div className="provider-status-bar">
            <span className={'status-pill ' + (agyAccount.signedIn ? 'ok' : 'idle')} role="status">
              {agyAccount.signedIn ? (
                <CheckCircle2 size={13} aria-hidden="true" />
              ) : (
                <Wifi size={13} aria-hidden="true" />
              )}
              {agyAccount.signedIn
                ? `已连接${agyAccount.version ? ` v${agyAccount.version}` : ''} · ${agyAccount.modelCount} 个可用模型`
                : '未连接 Antigravity CLI'}
            </span>
            {agyUnsaved && (
              <span className="status-pill dirty" role="status">
                未保存 · 请点击保存
              </span>
            )}
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={agy.enabled}
              onChange={(e) => updateAgy('enabled', e.target.checked)}
            />
            使用 Antigravity / Gemini 订阅（复用本机 agy 账号额度）
          </label>
          <label>
            agy 程序路径
            <input
              value={agy.executablePath}
              placeholder={
                agyAccount.detectedPath || 'C:\\Users\\你的用户名\\AppData\\Local\\agy\\bin\\agy.exe'
              }
              onChange={(e) => updateAgy('executablePath', e.target.value)}
            />
            {agyAccount.detectedPath && agy.executablePath.trim() !== agyAccount.detectedPath && (
              <div className="inline-detect-hint">
                <small>检测到本机路径：{agyAccount.detectedPath}</small>
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() => updateAgy('executablePath', agyAccount.detectedPath)}
                >
                  填入此路径
                </button>
              </div>
            )}
          </label>
          {feedbackScope === 'agy' && error && (
            <p role="alert" className="error">
              <XCircle size={14} /> {error}
            </p>
          )}
          {feedbackScope === 'agy' && message && (
            <p role="status" className="feedback">
              {message}
            </p>
          )}
          {agyTestState?.state === 'ok' && (
            <p role="status" className="test-badge ok">
              <CheckCircle2 size={14} /> {agyTestState.text}
            </p>
          )}
          {agyTestState?.state === 'error' && (
            <p role="alert" className="error">
              <XCircle size={14} /> {agyTestState.text}
            </p>
          )}
          <div className="controls">
            <button
              className={agyUnsaved ? 'primary' : undefined}
              disabled={busy}
              onClick={() => agyAction('save')}
            >
              <Save size={14} /> 保存 agy 订阅
            </button>
            <button
              disabled={busy || !agy.enabled || agyDirty}
              onClick={() => agyAction('refresh')}
            >
              <RefreshCw size={14} /> 刷新 agy 模型
            </button>
            <button
              disabled={busy || !agy.enabled || agyDirty || agyTestState?.state === 'testing'}
              onClick={() => void testAgy()}
            >
            <Wifi size={14} /> {agyTestState?.state === 'testing' ? '正在测试…' : '测试 agy 连接'}
            </button>
          </div>
        </fieldset>

        <fieldset className={'provider-card sub-card' + (apiConnected ? ' connected' : '')}>
          <legend>
            <KeyRound size={14} aria-hidden="true" /> API 订阅（API URL + API Key）
          </legend>
          <div className="provider-status-bar">
            <span className={'status-pill ' + (apiConnected ? 'ok' : 'idle')} role="status">
              {apiConnected ? (
                <CheckCircle2 size={13} aria-hidden="true" />
              ) : (
                <Wifi size={13} aria-hidden="true" />
              )}
              {!apiSavedEnabled
                ? '未启用'
                : apiAccount.error
                  ? '模型目录读取失败'
                  : apiAccount.models.length
                    ? '已连接 · ' + apiAccount.models.length + ' 个模型'
                    : '尚未读取到模型'}
            </span>
            {apiUnsaved && (
              <span className="status-pill dirty" role="status">
                未保存 · 请点击保存
              </span>
            )}
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={apiSub.enabled}
              onChange={(e) => updateApiSub('enabled', e.target.checked)}
            />
            启用 API 订阅
          </label>
          <label>
            API 订阅地址
            <input
              type="url"
              value={apiSub.endpoint}
              placeholder={apiAccount.gatewayEndpoint}
              onChange={(e) => updateApiSub('endpoint', e.target.value)}
            />
          </label>
          <label>
            API Key
            <input
              type="password"
              autoComplete="new-password"
              value={apiSubKey}
              placeholder={apiKeyPlaceholder}
              onChange={(e) => setApiSubKey(e.target.value)}
            />
            <small>{apiKeyHint}</small>
          </label>
          {apiAccount.keySource === 'saved' && (
            <label className="check">
              <input
                type="checkbox"
                checked={clearApiSubKey}
                onChange={(e) => setClearApiSubKey(e.target.checked)}
              />
              清除本机保存的 API Key
            </label>
          )}
          {feedbackScope === 'api' && error && (
            <p role="alert" className="error">
              <XCircle size={14} /> {error}
            </p>
          )}
          {feedbackScope === 'api' && message && (
            <p role="status" className="feedback">
              {message}
            </p>
          )}
          {apiAccount.error && (
            <p role="alert" className="error">
              <XCircle size={14} /> {apiAccount.error}
            </p>
          )}
          <div className="controls">
            <button
              className={apiUnsaved ? 'primary' : undefined}
              disabled={busy}
              onClick={() => apiAction('save')}
            >
              <Save size={14} /> 保存 API 订阅
            </button>
            <button
              disabled={busy || !apiSub.enabled || apiDirty}
              onClick={() => apiAction('refresh')}
            >
              <RefreshCw size={14} /> 刷新 API 模型
            </button>
            <button disabled={busy} onClick={fillGetItForFree}>
              <Sparkles size={14} /> 填入 Get It For Free 网关
            </button>
          </div>
        </fieldset>
      </div>

      <ModelUsagePanel rpc={rpc} />

      <p className="muted provider-hint">
        API 连接使用兼容 Chat Completions 的服务。API 地址填写基础路径，例如
        https://api.deepseek.com/v1；模型 ID 使用服务商提供的名称。
      </p>

      {(feedbackScope === null || feedbackScope === 'providers') && error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {(feedbackScope === null || feedbackScope === 'providers') && message && (
        <p role="status" className="feedback">
          {message}
        </p>
      )}
      {loadError && (
        <p role="alert" className="error">
          {loadError}
        </p>
      )}

      {loadState === 'loading' ? (
        <p className="muted">正在读取模型连接…</p>
      ) : loadState === 'failed' ? (
        <button disabled={busy} onClick={loadProviders}>
          <RefreshCw size={14} /> 重新读取模型连接
        </button>
      ) : (
        <>
          {connections.length === 0 && !subscription.enabled && !agy.enabled && !apiSub.enabled && (
            <p className="help">先添加一个模型连接，保存后即可选择规划模型。</p>
          )}
          <div className="provider-list">
            {connections.map((c, index) => {
              const testState = testStates[c.id];
              return (
                <fieldset className="provider-card api-card" key={c.id}>
                  <legend>
                    <KeyRound size={14} aria-hidden="true" /> {c.name || '模型连接'}
                    <span className="legend-tag">{c.supportsImages ? '多模态' : '文本'}</span>
                  </legend>
                  <div className="formgrid">
                    <label>
                      连接名称
                      <input
                        value={c.name}
                        maxLength={120}
                        onChange={(e) => update(index, 'name', e.target.value)}
                      />
                    </label>
                    <label>
                      API 基础地址
                      <input
                        type="url"
                        value={c.endpoint}
                        placeholder="https://api.example.com/v1"
                        onChange={(e) => update(index, 'endpoint', e.target.value)}
                      />
                    </label>
                    <label>
                      模型 ID
                      <input
                        value={c.model}
                        maxLength={240}
                        onChange={(e) => update(index, 'model', e.target.value)}
                      />
                    </label>
                    <label>
                      API 密钥
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={c.apiKey ?? ''}
                        placeholder={c.hasApiKey ? '已设置，留空保留' : '本机无密钥服务可留空'}
                        onChange={(e) => update(index, 'apiKey', e.target.value)}
                      />
                      <small>保存在本机数据目录，不回传到浏览器。</small>
                    </label>
                    <label>
                      密钥环境变量（可选）
                      <input
                        value={c.apiKeyEnv}
                        placeholder="PHONE_LIFE_API_KEY"
                        onChange={(e) => update(index, 'apiKeyEnv', e.target.value)}
                      />
                      <small>已设置的环境变量优先于本机保存的密钥。</small>
                    </label>
                    <label>
                      请求超时（毫秒）
                      <input
                        type="number"
                        min={1000}
                        max={600000}
                        value={c.timeoutMs}
                        onChange={(e) => update(index, 'timeoutMs', Number(e.target.value))}
                      />
                    </label>
                    <label>
                      代理地址（可选）
                      <input
                        type="url"
                        value={c.proxyUrl ?? ''}
                        placeholder="留空自动读取 HTTPS_PROXY，例 http://127.0.0.1:7890"
                        onChange={(e) => update(index, 'proxyUrl', e.target.value)}
                      />
                    </label>
                  </div>
                  <div className="provider-checks">
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={c.supportsImages}
                        onChange={(e) => update(index, 'supportsImages', e.target.checked)}
                      />
                      这个模型支持图片输入
                    </label>
                    {c.hasApiKey && (
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={c.clearApiKey === true}
                          onChange={(e) => update(index, 'clearApiKey', e.target.checked)}
                        />
                        清除本机保存的密钥
                      </label>
                    )}
                  </div>
                  {testState?.state === 'ok' && (
                    <p role="status" className="test-badge ok">
                      <CheckCircle2 size={14} /> {testState.text}
                    </p>
                  )}
                  {testState?.state === 'error' && (
                    <p role="alert" className="error">
                      <XCircle size={14} /> {testState.text}
                    </p>
                  )}
                  <div className="controls">
                    <button
                      disabled={busy || testState?.state === 'testing'}
                      onClick={() => void testConnection(c)}
                    >
                      <Wifi size={14} /> {testState?.state === 'testing' ? '正在测试…' : '测试连接'}
                    </button>
                    <button
                      className="subtle-danger-btn"
                      onClick={() => {
                        setConnections((rows) => rows.filter((_, i) => i !== index));
                        setTestStates((prev) => {
                          if (!prev[c.id]) return prev;
                          const next = { ...prev };
                          delete next[c.id];
                          return next;
                        });
                      }}
                    >
                      <Trash2 size={14} /> 移除此连接
                    </button>
                  </div>
                </fieldset>
              );
            })}
          </div>
          <div className="controls preset-toolbar">
            {PROVIDER_PRESETS.map((preset) => (
              <button
                key={preset.name}
                className="preset-pill"
                disabled={connections.length >= 20}
                onClick={() => addConnection(preset)}
              >
                <Plus size={14} /> {preset.label}
              </button>
            ))}
            <button disabled={connections.length >= 20} onClick={() => addConnection()}>
              <Plus size={14} /> 添加模型连接
            </button>
            <button className="primary" disabled={busy} onClick={save}>
              <Save size={14} /> {busy ? '正在保存…' : '保存模型连接'}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
