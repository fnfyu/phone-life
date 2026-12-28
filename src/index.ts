import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGY_PROVIDER_ID, AgySubscriptionModel } from './agy-model.js';
import { API_SUBSCRIPTION_PROVIDER_ID, ApiSubscriptionModel } from './api-subscription.js';
import { createApplicationRpc } from './application-rpc.js';
import { AssetLibrary } from './assets.js';
import { CompanionContent } from './content.js';
import { Controller } from './controller.js';
import { DirectModel, ProviderSettings } from './direct-model.js';
import { LocalAsrProcess } from './hearing.js';
import { MemoryAccess } from './memory-access.js';
import { LocalMemoryEmbeddings } from './memory-embedding.js';
import { manageMemory } from './memory-management.js';
import { createModelRouter } from './model-router.js';
import { Runtime } from './runtime.js';
import { Store } from './store.js';
import { SubscriptionModel } from './subscription-model.js';
import { VisionModel, type VisionConfig } from './vision-model.js';
export interface ApplicationOptions {
  dataDirectory?: string;
}
const absoluteFile = (value: string | undefined) =>
  value && isAbsolute(value) && existsSync(value) ? resolve(value) : undefined;
const packageRoot = fileURLToPath(new URL('../', import.meta.url));
function systemPython() {
  return absoluteFile(process.env.PHONE_LIFE_PYTHON);
}
export function defaultDataDirectory() {
  return resolve(process.env.PHONE_LIFE_HOME ?? join(homedir(), '.phone-life'));
}
/** Owns the sole runtime. Autonomous activity waits for an explicit Start. */
export function createApplication(options: ApplicationOptions = {}) {
  const store = new Store(resolve(options.dataDirectory ?? defaultDataDirectory()));
  const memoryAccess = new MemoryAccess(store);
  if (store.get('mode') === 'running') store.set('mode', 'paused');
  if (store.get<boolean>('notificationAuthorized') || store.get<string>('notificationRecipient')) {
    store.set('notificationAuthorized', false);
    store.set('notificationRecipient', null);
  }
  const assets = new AssetLibrary(store),
    defaultReaderPython = join(
      packageRoot,
      '.venv-reading',
      process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
    ),
    readerPython = process.env.PHONE_LIFE_READING_PYTHON
      ? absoluteFile(process.env.PHONE_LIFE_READING_PYTHON)
      : (absoluteFile(defaultReaderPython) ?? systemPython());
  const officeNode = absoluteFile(process.env.PHONE_LIFE_LIBREOFFICE_NODE),
    officeCli = absoluteFile(process.env.PHONE_LIFE_LIBREOFFICE_CLI);
  const content = new CompanionContent(store, assets, {
    ...(readerPython ? { bundledPython: readerPython } : {}),
    ...(officeNode && officeCli
      ? { bundledLibreOffice: { node: officeNode, cli: officeCli } }
      : {}),
  });
  const asrConfig = store.config(),
    defaultAsrPython = join(
      packageRoot,
      '.venv-asr',
      process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
    ),
    asrPython = absoluteFile(asrConfig.asrPythonPath || defaultAsrPython),
    asrModel = asrConfig.asrModelPath ? absoluteFile(asrConfig.asrModelPath) : undefined,
    defaultAsrModel = join(
      packageRoot,
      '.venv-asr',
      'models',
      'faster-whisper-small',
      '536b0662742c02347bc0e980a01041f333bce120',
    ),
    defaultSenseVoiceDir = join(packageRoot, '.venv-asr', 'models', 'sensevoice-small'),
    senseVoiceReady =
      !asrModel &&
      ['model.int8.onnx', 'tokens.txt'].every((file) =>
        existsSync(join(defaultSenseVoiceDir, file)),
      ),
    asrModelRoot = asrModel ?? defaultAsrModel,
    asrModelReady =
      senseVoiceReady ||
      ['model.bin', 'config.json', 'tokenizer.json', 'vocabulary.txt'].every((file) =>
        existsSync(join(asrModelRoot, file)),
      ) ||
      (asrModel !== undefined &&
        ['model.int8.onnx', 'tokens.txt'].every((file) => existsSync(join(asrModelRoot, file))));
  const asrAdapter =
    asrPython && asrModelReady && (!asrConfig.asrModelPath || asrModel)
      ? new LocalAsrProcess({
          pythonPath: asrPython,
          ...(asrModel ? { modelPath: asrModel } : {}),
          language: 'zh',
        })
      : undefined;
  const desktopAsrAdapter =
    asrPython && asrModelReady && (!asrConfig.asrModelPath || asrModel)
      ? new LocalAsrProcess({
          pythonPath: asrPython,
          ...(asrModel ? { modelPath: asrModel } : {}),
          language: 'zh',
        })
      : undefined;
  const voiceBridgeApk = fileURLToPath(
    new URL('../assets/phone-life-voice-bridge.apk', import.meta.url),
  );
  const device = new Controller(
    () => store.config(),
    voiceBridgeApk,
    join(store.directory, 'assets'),
  );
  const providers = new ProviderSettings(store);
  const api = new DirectModel(providers),
    subscription = new SubscriptionModel(store),
    agy = new AgySubscriptionModel(store);
  const apiSubscription = new ApiSubscriptionModel(store, api);
  const selected = (s: { provider: string }) =>
    s.provider === AGY_PROVIDER_ID
      ? agy
      : s.provider === 'openai-codex'
        ? subscription
        : s.provider === API_SUBSCRIPTION_PROVIDER_ID
          ? apiSubscription
          : api;
  const model = {
    catalog: async () => {
      const settled = await Promise.allSettled([
        api.catalog(),
        subscription.catalog(),
        agy.catalog(),
        apiSubscription.catalog(),
      ]);
      const entries = settled.flatMap((result) =>
        result.status === 'fulfilled' ? result.value : [],
      );
      if (entries.length > 0) return entries;
      const failure = settled.find(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      if (failure) throw failure.reason;
      return [];
    },
    testConnection: (draft: unknown, signal: AbortSignal) => api.testConnection(draft, signal),
    resolve: (s: import('./types.js').Selection) => selected(s).resolve(s),
    visionReady: (s: import('./types.js').Selection | null) =>
      s ? selected(s).visionReady(s) : false,
    audioReady: (s: import('./types.js').Selection | null) => {
      if (!s) return false;
      const target = selected(s) as { audioReady?: (sel: import('./types.js').Selection) => boolean | Promise<boolean> };
      return target.audioReady ? target.audioReady(s) : false;
    },
    generate: (input: import('./model.js').GenerationInput) =>
      selected(input.selection).generate(input),
  };
  const vision = new VisionModel(() => store.get<VisionConfig>('visionConfig'));

  const brain = createModelRouter(
    model,
    vision,
    () => store.get<VisionConfig>('visionConfig')?.enabled === true,
  );
  let sharedEmbedding: { key: string; port: LocalMemoryEmbeddings } | null = null;
  const memoryEmbeddings = () => {
    const c = store.config().cognition;
    if (!c.enabled) {
      if (sharedEmbedding) {
        sharedEmbedding.port.close();
        sharedEmbedding = null;
      }
      return undefined;
    }
    const key = `${c.pythonPath}|${c.modelPath}`;
    if (sharedEmbedding && sharedEmbedding.key === key) {
      return sharedEmbedding.port;
    }
    sharedEmbedding?.port.close();
    const instance = new LocalMemoryEmbeddings({
      pythonPath: c.pythonPath,
      modelPath: c.modelPath,
    });
    const origClose = instance.close.bind(instance);
    instance.close = () => {
      if (sharedEmbedding?.port === instance) sharedEmbedding = null;
      origClose();
    };
    sharedEmbedding = { key, port: instance };
    return instance;
  };
  const runtime = new Runtime(store, device, brain, {
    assets,
    content,
    asrAdapter,
    desktopAsrAdapter,
    memoryEmbeddings,
  });
  const handler = createApplicationRpc({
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
  });
  runtime.startScheduler();
  let disposal: Promise<void> | undefined;
  const dispose = () =>
    (disposal ??= (async () => {
      try {
        await runtime.dispose();
      } finally {
        sharedEmbedding?.port.close();
        sharedEmbedding = null;
        subscription.dispose();
        agy.dispose();
        apiSubscription.dispose();
        store.close();
      }
    })());
  const memoryRpc = async (method: string, payload: any, signal: AbortSignal, token: string) => {
    const grant = memoryAccess.authorize(token, method);
    try {
      const value =
        method === 'memory-capabilities'
          ? { application: 'phone-life', version: '0.8.0', scopes: grant.scopes }
          : await manageMemory(runtime, method, payload, signal, 'external');
      memoryAccess.audit(grant.id, method, true);
      return { ok: true, value };
    } catch (error) {
      memoryAccess.audit(grant.id, method, false);
      throw error;
    }
  };
  return { store, runtime, providers, rpc: handler, memoryRpc, memoryAccess, dispose };
}
