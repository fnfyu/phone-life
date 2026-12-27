import type {
  AgySubscriptionConfig,
  AgySubscriptionStatus,
  AgyTestResult,
} from './agy-model.js';
import type { Config } from './types.js';
import type { ModelEntry } from './model.js';
import type { VisionConfig, ProbeResult } from './vision-model.js';
import type { ProviderConfig, ProviderTestResult, ProviderUpdate } from './direct-model.js';
import type { SubscriptionConfig } from './subscription-model.js';
import type { ModelUsageSummary } from './store.js';
import type { RuntimeTelemetryReport } from './telemetry-metrics.js';
import type {
  ApiSubscriptionStatus,
  ApiSubscriptionUpdate,
  ApiSubscriptionConfig,
} from './api-subscription.js';

// Cleared numeric inputs stay empty in the draft; the server validates before saving.
export type ConfigDraft = Omit<Config, 'budget'> & {
  budget: { [K in keyof Config['budget']]: Config['budget'][K] | null };
};

export type ProviderDraft = ProviderUpdate;
export type PublicProvider = ProviderConfig & { hasApiKey: boolean };
export type VisionCapability = 'supported' | 'unknown';
export type SubscriptionStatus = {
  config: SubscriptionConfig;
  signedIn: boolean;
  plan: string | null;
  detectedPath?: string;
  error?: string;
};

/** Validated by the controller's bridge protocol before it reaches the UI. */
export type BridgeStatus =
  | {
      status: 'completed';
      completed: true;
      notifications: {
        enabled: boolean;
        listenerGranted: boolean;
        connected: boolean;
        [key: string]: unknown;
      };
      capture: { authorized: boolean; active: boolean; paused: boolean; [key: string]: unknown };
      [key: string]: unknown;
    }
  | { status: string; completed: false };

export interface DoctorItem {
  id: 'model' | 'device' | 'python' | 'adb' | 'ocr';
  label: string;
  status: 'ok' | 'warn' | 'missing';
  detail: string;
  tab: 'settings' | 'perception';
}
export interface DoctorReport {
  ready: boolean;
  items: DoctorItem[];
}

/** The wire contract for settings. Domain validation remains on the server. */
export interface SettingsRpc {
  'bridge-status': { request: undefined; response: BridgeStatus };
  'bridge-settings': {
    request: { page: 'notifications' | 'capture' };
    response: {
      opened: boolean;
      page: 'notifications' | 'capture';
      authorizationGranted: false;
      requiresHumanConsent: true;
    };
  };
  'install-phone-bridge': { request: undefined; response: { package: string; installed: boolean } };
  'install-voice-bridge': { request: undefined; response: { package: string; installed: boolean } };
  config: { request: undefined; response: Config };
  'save-config': { request: ConfigDraft; response: Config };
  models: { request: undefined; response: ModelEntry[] };
  'vision-config': {
    request: undefined;
    response: { config: VisionConfig; capability: VisionCapability };
  };
  'save-vision-config': {
    request: VisionConfig;
    response: { configured: boolean; capability: VisionCapability };
  };
  'probe-vision': { request: undefined; response: ProbeResult };
  'provider-config': { request: undefined; response: PublicProvider[] };
  'save-provider-config': { request: ProviderDraft[]; response: PublicProvider[] };
  'test-provider': { request: ProviderDraft; response: ProviderTestResult };
  doctor: { request: undefined; response: DoctorReport };
  'subscription-status': { request: undefined; response: SubscriptionStatus };
  'save-subscription-config': { request: SubscriptionConfig; response: SubscriptionConfig };
  'subscription-login': { request: undefined; response: { authUrl: string } };
  'agy-status': { request: undefined; response: AgySubscriptionStatus };
  'save-agy-config': { request: AgySubscriptionConfig; response: AgySubscriptionConfig };
  'test-agy': { request: { model?: string } | undefined; response: AgyTestResult };
  'api-subscription-status': { request: undefined; response: ApiSubscriptionStatus };
  'save-api-subscription-config': {
    request: ApiSubscriptionUpdate;
    response: ApiSubscriptionConfig;
  };
  'refresh-api-subscription-models': { request: undefined; response: ApiSubscriptionStatus };
  'model-usage': { request: { limit?: number } | undefined; response: ModelUsageSummary };
  'runtime-telemetry': {
    request: { hours?: number } | undefined;
    response: RuntimeTelemetryReport;
  };
  'save-character-voice-key': {
    request: { scope: 'speech' | 'singing'; apiKey?: string | null; clear?: boolean };
    response: {
      speech: { apiKeyConfigured: boolean; apiKeySource: 'env' | 'saved' | 'none'; ready: boolean };
      singing: { apiKeyConfigured: boolean; apiKeySource: 'env' | 'saved' | 'none'; ready: boolean };
      ready: boolean;
    };
  };
}

export type SettingsResult<M extends keyof SettingsRpc> = SettingsRpc[M]['response'];
export type RpcArgs<M extends string> = M extends keyof SettingsRpc
  ? undefined extends SettingsRpc[M]['request']
    ? [payload?: SettingsRpc[M]['request']]
    : [payload: SettingsRpc[M]['request']]
  : [payload?: unknown];
// Other application interfaces retain their existing contract during this scoped migration.
export type RpcResult<M extends string> = M extends keyof SettingsRpc ? SettingsResult<M> : any;
export type Rpc = <M extends string>(method: M, ...args: RpcArgs<M>) => Promise<RpcResult<M>>;
export type RpcResponse<T> = { ok: true; value: T } | { ok: false; error: { message: string } };
