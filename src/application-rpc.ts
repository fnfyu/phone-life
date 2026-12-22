import { fileURLToPath as memoryFilePath } from 'node:url';
import type { AgySubscriptionModel } from './agy-model.js';
import { cognitiveRpc } from './cognitive-rpc.js';
import { createContentHandlers } from './content-handlers.js';
import type { Controller } from './controller.js';
import type { DirectModel, ProviderSettings } from './direct-model.js';
import { createLifeHandlers } from './life-handlers.js';
import type { MemoryAccess } from './memory-access.js';
import { manageMemory, memoryMethods } from './memory-management.js';
import type { Runtime } from './runtime.js';
import { createSettingsHandlers } from './settings-handlers.js';
import type { SettingsResult } from './settings-rpc.js';
import { redact, type Store } from './store.js';
import type { SubscriptionModel } from './subscription-model.js';
import type { ApiSubscriptionModel } from './api-subscription.js';
import type { Mode } from './types.js';
import type { VisionModel } from './vision-model.js';

export function createApplicationRpc({
  store,
  runtime,
  device,
  providers,
  subscription,
  agy,
  apiSubscription,
  model,
  vision,
  memoryAccess,
}: {
  store: Store;
  runtime: Runtime;
  device: Controller;
  providers: ProviderSettings;
  subscription: SubscriptionModel;
  agy: AgySubscriptionModel;
  apiSubscription: ApiSubscriptionModel;
  vision: VisionModel;
  memoryAccess: MemoryAccess;
  model: Pick<DirectModel, 'catalog' | 'testConnection'>;
}) {
  const handlers = {
    ...createContentHandlers({ store, runtime }),
    ...createLifeHandlers({ store, runtime }),
    ...createSettingsHandlers({
      store,
      runtime,
      device,
      providers,
      subscription,
      agy,
      apiSubscription,
      model,
      vision,
    }),
  };
  const handler = async (method: string, payload: any, signal: AbortSignal) => {
    try {
      let value: unknown;
      const domainHandler = Object.hasOwn(handlers, method) ? handlers[method] : undefined;
      if (domainHandler) value = await domainHandler(payload, signal);
      else
        switch (method) {
          case 'state':
            value = runtime.snapshot();
            break;
          case 'cognition-status':
          case 'cognition-graph':
          case 'cognition-search':
          case 'cognition-explain':
          case 'cognition-revise':
          case 'cognition-forget':
          case 'cognition-index':
          case 'cognition-reflect':
          case 'memory-agent-status':
          case 'memory-agent-recall':
          case 'evolution-status':
          case 'evolution-reflect':
          case 'evolution-rollback':
          case 'evolution-rule-update':
          case 'self-iteration-status':
          case 'self-iteration-analyze':
          case 'self-iteration-verify':
          case 'self-iteration-apply':
          case 'self-iteration-rollback':
          case 'self-iteration-reject':
            value = await cognitiveRpc(runtime, method, payload, signal);
            break;
          case 'bridge-status':
            value = (await device.bridgeStatus(signal)) satisfies SettingsResult<'bridge-status'>;
            break;
          case 'bridge-settings': {
            if (!['notifications', 'capture'].includes(payload?.page))
              throw new Error('授权页面无效');
            runtime.control('paused');
            value = (await device.bridgeSettings(
              payload.page,
              signal,
            )) satisfies SettingsResult<'bridge-settings'>;
            break;
          }
          case 'prepare-device':
            value = await runtime.prepareForUi(signal);
            break;
          case 'wake':
            value = runtime.wake();
            break;
          case 'control':
            if (!['running', 'paused', 'takeover', 'emergency', 'stopped'].includes(payload?.mode))
              throw new Error('控制模式无效');
            value = runtime.control(payload.mode as Mode);
            break;
          case 'devices':
            value = await device.devices(signal);
            break;
          case 'apps':
            value = await device.apps(signal);
            break;
          case 'observe':
            value = await runtime.observeForUi(signal);
            break;
          case 'screen-status':
            value = await runtime.screenStatusForUi(signal);
            break;
          case 'screen-observe':
            value = { observation: await runtime.observeForUi(signal) };
            break;
          case 'screen-resolve':
            value = await runtime.screenResolveForUi(
              payload?.intent,
              payload?.observationId,
              signal,
            );
            break;
          case 'diagnostic-step':
            value = await runtime.diagnosticStepForUi(payload?.confirmation, signal);
            break;
          case 'screen-click':
            value = await runtime.screenClickForUi(payload, signal);
            break;
          case 'latest-observation':
            value = runtime.cachedObservation();
            break;
          case 'manual-action':
            value = await runtime.manualAction(
              payload?.action,
              payload?.confirmed === true,
              String(payload?.fingerprint ?? ''),
              signal,
              { serial: payload?.serial, observedAt: payload?.observedAt },
            );
            break;
          case 'install-phone-bridge': {
            runtime.control('paused');
            value = (await device.installPhoneBridge(
              signal,
            )) satisfies SettingsResult<'install-phone-bridge'>;
            const installedAt = new Date().toISOString();
            store.set('phoneBridgeInstalledAt', installedAt);
            store.event('phone-bridge-installed', value, null, 'com.dsh.phonelife.voice');
            break;
          }
          case 'install-voice-bridge': {
            if (!store.config().allowVoice) throw new Error('请先在原生设置页开启手机语音能力');
            runtime.control('paused');
            value = (await device.installVoiceBridge(
              signal,
            )) satisfies SettingsResult<'install-voice-bridge'>;
            const installedAt = new Date().toISOString();
            store.set('voiceBridgeInstalledAt', installedAt);
            store.set('phoneBridgeInstalledAt', installedAt);
            store.event('voice-bridge-installed', value, null, 'com.dsh.phonelife.voice');
            break;
          }
          case 'approvals':
            value = store.approvals();
            break;
          case 'approve':
            value = runtime.safety.approve(String(payload?.id), payload?.approved === true);
            break;
          case 'sensitive-grant': {
            if (
              typeof payload?.package !== 'string' ||
              typeof payload?.goalId !== 'string' ||
              !store.goals().some((g) => g.id === payload.goalId)
            )
              throw new Error('例外必须绑定已存在的活动');
            runtime.safety.grant(payload.package, payload.goalId);
            value = { granted: true, scope: 'activity-entry-only-no-model-export' };
            break;
          }
          case 'backup':
            value = await runtime.backup();
            break;

          case 'memory-access-list':
            value = memoryAccess.list();
            break;
          case 'memory-access-create':
            value = {
              ...memoryAccess.create(payload?.name, payload?.scopes, payload?.days ?? 7),
              command: process.execPath,
              script: memoryFilePath(new URL('../lib/memory-mcp.js', import.meta.url)),
            };
            break;
          case 'memory-access-revoke':
            value = memoryAccess.revoke(payload?.id);
            break;
          default:
            if (memoryMethods[method]) {
              value = await manageMemory(runtime, method, payload, signal);
              break;
            }
            throw new Error('未知 Phone Life 方法');
        }
      return { ok: true, value: JSON.parse(JSON.stringify(value ?? null)) };
    } catch (e) {
      return {
        ok: false,
        error: { code: 'phone-life/error', message: redact(String(e)), details: {} },
      };
    }
  };
  return handler;
}
