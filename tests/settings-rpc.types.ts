import type { Config } from '../src/types.js';
import type { ModelEntry } from '../src/model.js';
import type { VisionConfig, ProbeResult } from '../src/vision-model.js';
import type { Rpc, SettingsResult } from '../src/settings-rpc.js';

// Compiled by tsc; never issues RPCs. Expected errors prevent a broad fallback from
// silently accepting malformed calls or erasing response types for known methods.
export async function checkSettingsContract(rpc: Rpc, config: Config, vision: VisionConfig) {
  const saved: Config = await rpc('save-config', config);
  const current: Config = await rpc('config');
  const models: ModelEntry[] = await rpc('models');
  const result: SettingsResult<'vision-config'> = await rpc('vision-config');
  const probe: ProbeResult = await rpc('probe-vision');
  await rpc('save-vision-config', vision);
  // @ts-expect-error save requires a payload
  await rpc('save-config');
  // @ts-expect-error partial config is not a complete browser save
  await rpc('save-config', { companionName: 'incomplete' });
  // @ts-expect-error config has no request body
  await rpc('config', { extra: true });
  // @ts-expect-error timeout must be numeric
  await rpc('save-vision-config', { ...vision, timeoutMs: '1000' });
  // @ts-expect-error provider settings require a list
  await rpc('save-provider-config', {});
  // @ts-expect-error subscription enablement must be boolean
  await rpc('save-subscription-config', { enabled: 'true', executablePath: '' });
  // @ts-expect-error the public provider response never exposes stored credentials
  (await rpc('provider-config'))[0].apiKey;
  // @ts-expect-error login result is not any
  const login: number = (await rpc('subscription-login')).authUrl;
  // @ts-expect-error models is not any
  const wrong: number = models[0].model;
  // @ts-expect-error config result is not any
  const invalid: string = (await rpc('config')).budget;
  // @ts-expect-error the server response must provide a capability
  const incomplete: SettingsResult<'save-vision-config'> = { configured: true };
  return { saved, current, models, result, probe };
}
