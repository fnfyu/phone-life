import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AGY_PROVIDER_ID,
  detectAgyExecutable,
  type AgySubscriptionModel,
} from './agy-model.js';
import { saveCharacterVoiceKey } from './character-voice.js';
import { API_SUBSCRIPTION_PROVIDER_ID, type ApiSubscriptionModel } from './api-subscription.js';
import type { Controller } from './controller.js';
import { isLoopbackHost } from './direct-http.js';
import type { DirectModel, ProviderSettings } from './direct-model.js';
import type { Runtime } from './runtime.js';
import type { DoctorItem, SettingsResult } from './settings-rpc.js';
import type { Store } from './store.js';
import { computeRuntimeTelemetry } from './telemetry-metrics.js';
import { redact } from './store.js';
import { detectCodexExecutable, type SubscriptionModel } from './subscription-model.js';
import type { VisionConfig, VisionModel } from './vision-model.js';

const PACKAGE_ROOT = fileURLToPath(new URL('../', import.meta.url));

export function createSettingsHandlers({
  store,
  runtime,
  device,
  providers,
  subscription,
  agy,
  apiSubscription,
  vision,
  model,
}: {
  store: Store;
  runtime: Runtime;
  device: Controller;
  providers: ProviderSettings;
  subscription: SubscriptionModel;
  agy: AgySubscriptionModel;
  apiSubscription: ApiSubscriptionModel;
  vision: VisionModel;
  model: Pick<DirectModel, 'catalog' | 'testConnection'>;
}): Record<string, (payload: any, signal: AbortSignal) => Promise<unknown>> {
  return {
    config: async (payload, signal) => {
      let value: unknown;
      value = store.config() satisfies SettingsResult<'config'>;
      return value;
    },
    'save-config': async (payload, signal) => {
      let value: unknown;
      const previous = store.config();
      runtime.control('paused');
      const saved = store.saveConfig(payload) satisfies SettingsResult<'save-config'>;
      value = saved;
      if (
        saved.serial !== previous.serial ||
        saved.adbPath !== previous.adbPath ||
        saved.pythonPath !== previous.pythonPath
      )
        runtime.invalidateDeviceObservation();
      runtime.cognition.close();
      device.abort('配置已变化');
      try {
        await device.bridgeConfigure(store.config().allowNotificationAwareness, signal);
      } catch (e) {
        store.event('bridge-config-sync-error', {
          error: redact(String(e)),
          configSaved: true,
        });
      }
      return value;
    },
    'save-perception-config': async (payload, signal) => {
      let value: unknown;
      const allowed = [
        'ocrEnabled',
        'visionEnabled',
        'tapPreviewEnabled',
        'tapPreviewPolicy',
        'maxObservationAgeMs',
        'maxSkewMs',
        'groundingTimeoutMs',
        'uiautomatorTimeoutMs',
        'uiautomatorCooldownMs',
      ];
      if (
        !payload ||
        typeof payload !== 'object' ||
        Array.isArray(payload) ||
        Object.keys(payload).some((k) => !allowed.includes(k))
      )
        throw new Error('屏幕感知设置格式无效');
      runtime.control('paused');
      const c = store.saveConfig({
        ...store.config(),
        perception: { ...store.config().perception, ...payload },
      });
      value = { config: c.perception, mode: runtime.mode() };
      return value;
    },
    models: async (payload, signal) => {
      let value: unknown;
      value = (await model.catalog()) satisfies SettingsResult<'models'>;
      return value;
    },
    'provider-config': async (payload, signal) => {
      let value: unknown;
      value = providers.publicConfig() satisfies SettingsResult<'provider-config'>;
      return value;
    },
    'subscription-status': async (payload, signal) => {
      let value: unknown;
      const config = subscription.config();
      const detectedPath = detectCodexExecutable();
      if (!config.enabled)
        value = {
          config,
          signedIn: false,
          plan: null,
          detectedPath,
        } satisfies SettingsResult<'subscription-status'>;
      else
        try {
          value = {
            ...(await subscription.status()),
            detectedPath,
          } satisfies SettingsResult<'subscription-status'>;
        } catch (error) {
          value = {
            config,
            signedIn: false,
            plan: null,
            detectedPath,
            error: redact(error instanceof Error ? error.message : String(error)),
          } satisfies SettingsResult<'subscription-status'>;
        }
      return value;
    },
    'save-subscription-config': async (payload, signal) => {
      let value: unknown;
      runtime.control('paused');
      value = subscription.save(payload) satisfies SettingsResult<'save-subscription-config'>;
      return value;
    },
    'subscription-login': async (payload, signal) => {
      let value: unknown;
      value = (await subscription.login()) satisfies SettingsResult<'subscription-login'>;
      return value;
    },
    'agy-status': async () => {
      const config = agy.config();
      const detectedPath = detectAgyExecutable();
      if (!config.enabled)
        return {
          config,
          signedIn: false,
          modelCount: 0,
          version: null,
          detectedPath,
        } satisfies SettingsResult<'agy-status'>;
      try {
        return (await agy.status()) satisfies SettingsResult<'agy-status'>;
      } catch (error) {
        return {
          config,
          signedIn: false,
          modelCount: 0,
          version: null,
          detectedPath,
          error: redact(error instanceof Error ? error.message : String(error)),
        } satisfies SettingsResult<'agy-status'>;
      }
    },
    'save-agy-config': async (payload) => {
      runtime.control('paused');
      return agy.save(payload) satisfies SettingsResult<'save-agy-config'>;
    },
    'api-subscription-status': async () =>
      (await apiSubscription.status()) satisfies SettingsResult<'api-subscription-status'>,
    'model-usage': async (payload) =>
      store.modelUsage(
        typeof payload?.limit === 'number' ? payload.limit : undefined,
      ) satisfies SettingsResult<'model-usage'>,
    'runtime-telemetry': async (payload) =>
      computeRuntimeTelemetry(store, {
        hours: typeof payload?.hours === 'number' ? payload.hours : 24,
      }) satisfies SettingsResult<'runtime-telemetry'>,
    'refresh-api-subscription-models': async () =>
      (await apiSubscription.status()) satisfies SettingsResult<'refresh-api-subscription-models'>,
    'save-api-subscription-config': async (payload) => {
      runtime.control('paused');
      return apiSubscription.save(payload) satisfies SettingsResult<'save-api-subscription-config'>;
    },
    'test-agy': async (payload, signal) => {
      const c = store.config();
      const reservation = store.reserve(1000, 256, c, {
        purpose: 'connection-test',
        provider: AGY_PROVIDER_ID,
        model: typeof payload?.model === 'string' ? payload.model : '自动选择',
      });
      try {
        const result = (await agy.testConnection(
          typeof payload?.model === 'string' ? payload.model : undefined,
          signal,
        )) satisfies SettingsResult<'test-agy'>;
        store.settle(reservation, result.inputTokens, result.outputTokens, result.usageKnown, c, result);
        return result;
      } catch (e) {
        const u = e && typeof e === 'object' && 'usage' in e ? (e.usage as any) : undefined;
        store.settle(
          reservation,
          Number(u?.inputTokens) || 0,
          Number(u?.outputTokens) || 0,
          u?.usageKnown === true,
          c,
          u,
        );
        throw e;
      }
    },
    'save-provider-config': async (payload, signal) => {
      let value: unknown;
      runtime.control('paused');
      const saved = providers.save(payload);
      value = saved satisfies SettingsResult<'save-provider-config'>;
      if (!store.config().models.planning && saved.length) {
        const c = store.config();
        store.saveConfig({
          ...c,
          models: { ...c.models, planning: { provider: saved[0].id, model: saved[0].model } },
        });
      }
      return value;
    },
    'save-character-voice-key': async (payload) => {
      const scope = payload?.scope === 'singing' ? 'singing' : 'speech';
      const clear = payload?.clear === true;
      const apiKey = clear
        ? null
        : typeof payload?.apiKey === 'string'
          ? payload.apiKey
          : null;
      saveCharacterVoiceKey(store.directory, scope, apiKey);
      if (apiKey) runtime.content.clearCharacterVoiceError(scope);
      const status = runtime.content.characterVoiceStatus();
      return {
        speech: {
          apiKeyConfigured: status.speech.apiKeyConfigured,
          apiKeySource: status.speech.apiKeySource,
          ready: status.speech.ready,
        },
        singing: {
          apiKeyConfigured: status.singing.apiKeyConfigured,
          apiKeySource: status.singing.apiKeySource,
          ready: status.singing.ready,
        },
        ready: status.ready,
      } satisfies SettingsResult<'save-character-voice-key'>;
    },
    'test-provider': async (payload, signal) => {
      const c = store.config();
      const reservation = store.reserve(1000, 256, c, {
        purpose: 'connection-test',
        provider: typeof payload?.id === 'string' ? payload.id : '',
        model: typeof payload?.model === 'string' ? payload.model : '',
      });
      try {
        const result = (await model.testConnection(
          payload,
          signal,
        )) satisfies SettingsResult<'test-provider'>;
        store.settle(reservation, result.inputTokens, result.outputTokens, result.usageKnown, c, result);
        return result;
      } catch (e) {
        const u =
          e && typeof e === 'object' && 'usage' in e ? (e.usage as any) : undefined;
        store.settle(
          reservation,
          Number(u?.inputTokens) || 0,
          Number(u?.outputTokens) || 0,
          u?.usageKnown === true,
          c,
          u,
        );
        throw e;
      }
    },
    doctor: async () => {
      const c = store.config();
      const items: DoctorItem[] = [];
      const planning = c.models.planning;
      if (!planning) {
        items.push({
          id: 'model',
          label: '规划模型',
          status: 'missing',
          detail: '未选择规划模型，请先添加模型连接或启用 ChatGPT 订阅',
          tab: 'settings',
        });
      } else if (planning.provider === AGY_PROVIDER_ID) {
        const sub = agy.config();
        const ok = sub.enabled && Boolean(sub.executablePath) && existsSync(sub.executablePath);
        items.push({
          id: 'model',
          label: '规划模型',
          status: ok ? 'ok' : 'missing',
          detail: ok
            ? `Antigravity (agy) · ${planning.model}`
            : 'agy 订阅未启用或程序路径失效',
          tab: 'settings',
        });
      } else if (planning.provider === 'openai-codex') {
        const sub = subscription.config();
        const ok = sub.enabled && Boolean(sub.executablePath) && existsSync(sub.executablePath);
        items.push({
          id: 'model',
          label: '规划模型',
          status: ok ? 'ok' : 'missing',
          detail: ok ? `ChatGPT 订阅 · ${planning.model}` : 'Codex 订阅未启用或程序路径失效',
          tab: 'settings',
        });
      } else if (planning.provider === API_SUBSCRIPTION_PROVIDER_ID) {
        const state = apiSubscription.connectionState();
        items.push({
          id: 'model',
          label: '规划模型',
          status: state.enabled && state.hasCredential ? 'ok' : 'missing',
          detail:
            state.enabled && state.hasCredential
              ? `API 订阅 · ${planning.model}`
              : 'API 订阅未启用或缺少 API Key',
          tab: 'settings',
        });
      } else {
        const found = providers
          .configs()
          .find((p) => p.id === planning.provider && p.model === planning.model);
        if (!found) {
          items.push({
            id: 'model',
            label: '规划模型',
            status: 'missing',
            detail: '所选模型连接已不存在，请重新选择',
            tab: 'settings',
          });
        } else {
          const hasKey =
            Boolean(providers.credential(found)) ||
            isLoopbackHost(new URL(found.endpoint).hostname);
          items.push({
            id: 'model',
            label: '规划模型',
            status: hasKey ? 'ok' : 'missing',
            detail: hasKey
              ? `${found.name}（${found.model}${found.supportsImages ? ' · 含视觉' : ''}）`
              : `${found.name} 缺少 API 密钥或环境变量`,
            tab: 'settings',
          });
        }
      }

      const deviceMissing = [
        !c.serial ? '设备序列号' : '',
        !c.dedicatedDeviceConfirmed ? '专用设备确认' : '',
        !c.dataConsent ? '屏幕数据授权' : '',
      ].filter(Boolean);
      items.push({
        id: 'device',
        label: '设备与授权',
        status: deviceMissing.length ? 'missing' : 'ok',
        detail: deviceMissing.length ? '待补全：' + deviceMissing.join('、') : `已绑定 ${c.serial}`,
        tab: 'settings',
      });

      const bundledPython = join(
        PACKAGE_ROOT,
        'runtime/python',
        process.platform === 'win32' ? 'python.exe' : 'bin/python3',
      );
      const pythonOk = c.pythonPath
        ? existsSync(c.pythonPath)
        : existsSync(bundledPython);
      items.push({
        id: 'python',
        label: 'Python',
        status: pythonOk ? 'ok' : c.pythonPath ? 'missing' : 'warn',
        detail: c.pythonPath
          ? pythonOk
            ? '使用已配置路径'
            : '已配置的 Python 路径不存在'
          : pythonOk
            ? '使用内置 Python 运行时'
            : '未指定路径，将回退系统 PATH',
        tab: 'settings',
      });

      const bundledAdb = join(
        PACKAGE_ROOT,
        'tools/google-platform-tools',
        process.platform === 'win32' ? 'adb.exe' : 'adb',
      );
      const adbOk = c.adbPath ? existsSync(c.adbPath) : existsSync(bundledAdb);
      items.push({
        id: 'adb',
        label: 'ADB',
        status: adbOk ? 'ok' : c.adbPath ? 'missing' : 'warn',
        detail: c.adbPath
          ? adbOk
            ? '使用已配置路径'
            : '已配置的 ADB 路径不存在'
          : adbOk
            ? '使用工作区 platform-tools'
            : '未指定路径，将回退系统 PATH',
        tab: 'settings',
      });

      if (!c.perception.ocrEnabled) {
        items.push({
          id: 'ocr',
          label: '本地 OCR',
          status: 'ok',
          detail: '已关闭（可选）',
          tab: 'perception',
        });
      } else {
        const tessdataDir = c.tessdataPath || join(PACKAGE_ROOT, 'controller/tessdata-best');
        const hasChi = existsSync(join(tessdataDir, 'chi_sim.traineddata'));
        const hasTess = c.tesseractPath
          ? existsSync(c.tesseractPath)
          : process.platform === 'win32'
            ? existsSync('C:\\Program Files\\Tesseract-OCR\\tesseract.exe')
            : true;
        items.push({
          id: 'ocr',
          label: '本地 OCR',
          status: hasChi && hasTess ? 'ok' : 'warn',
          detail:
            hasChi && hasTess
              ? '中文语言数据就绪'
              : !hasTess
                ? '未检测到 Tesseract 可执行文件（可选）'
                : '缺少中文语言数据 chi_sim.traineddata（可选）',
          tab: 'perception',
        });
      }

      return {
        ready: items.every((item) => item.status !== 'missing'),
        items,
      } satisfies SettingsResult<'doctor'>;
    },
    'vision-config': async (payload, signal) => {
      let value: unknown;
      value = {
        config: store.get<VisionConfig>('visionConfig') ?? {
          enabled: false,
          endpoint: '',
          model: '',
          apiKeyEnv: 'PHONE_LIFE_VISION_API_KEY',
          timeoutMs: 30000,
        },
        capability: vision.capability(),
      } satisfies SettingsResult<'vision-config'>;
      return value;
    },
    'save-vision-config': async (payload, signal) => {
      let value: unknown;
      runtime.control('paused');
      if (
        typeof payload?.enabled !== 'boolean' ||
        typeof payload.endpoint !== 'string' ||
        typeof payload.model !== 'string' ||
        typeof payload.apiKeyEnv !== 'string'
      )
        throw new Error('视觉配置无效');
      store.set('visionConfig', payload);
      value = {
        configured: vision.configured(),
        capability: vision.capability(),
      } satisfies SettingsResult<'save-vision-config'>;
      return value;
    },
    'probe-vision': async (payload, signal) => {
      let value: unknown;
      const c = store.config();
      const reservation = store.reserve(2000, 80, c, { purpose: 'vision-probe' });
      try {
        const result = await vision.probe(signal);
        store.settle(reservation, result.inputTokens, result.outputTokens, result.usageKnown, c, result);
        value = result satisfies SettingsResult<'probe-vision'>;
      } catch (e) {
        store.settle(reservation, 0, 0, false, c);
        throw e;
      }
      return value;
    },
  };
}
