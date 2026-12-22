import { readFileSync } from 'node:fs';
import { extname, isAbsolute } from 'node:path';
import { ReadingLibrary, type ReadingOptions, type ReadingResult } from './reading.js';
import { VoiceStudio, type VoiceMode, type VoiceResult } from './voice-studio.js';
import {
  HuggingFaceVoiceStudio,
  HUGGINGFACE_VOICE_SPACE,
  type HuggingFaceVoiceResult,
} from './huggingface-voice.js';
import {
  CharacterVoiceService,
  type CharacterVoiceGenerationResult,
  type LocalCoverRunnerResult,
  type SingRequest,
} from './character-voice.js';
import type { Store } from './store.js';
import type { AssetLibrary, PersonalAsset } from './assets.js';

export interface ContentUpload {
  title: string;
  filename: string;
  data: Buffer;
  kind?: PersonalAsset['kind'];
  asVoiceReference?: boolean;
  referenceAuthorized?: boolean;
}
/** Owned originals and private reference selection. No arbitrary host paths,
 * model-route changes, budget changes, implicit playing or implicit sending. */
export interface ContentReadingStatus {
  assetId: string;
  documentId: string;
  coverage: ReadingResult['coverage'];
  nextCursor: string | null;
  complete: boolean;
  unsupported: ReadingResult['unsupported'];
  readAt: string;
  extractionOnly: true;
  understandingVerified: false;
}
export class CompanionContent {
  private reader?: { key: string; value: ReadingLibrary };
  private voice?: { key: string; value: VoiceStudio };
  readonly characterVoice: CharacterVoiceService;
  constructor(
    private readonly store: Store,
    readonly assets: AssetLibrary,
    private readonly options: {
      bundledPython?: string;
      bundledLibreOffice?: { node: string; cli: string };
      characterVoiceFetcher?: typeof globalThis.fetch;
      characterVoiceWsFactory?: (url: string, options: { headers: Record<string, string> }) => any;
      characterVoicePollIntervalMs?: number;
      characterVoiceLocalCoverRunner?: (
        payload: Record<string, unknown>,
        signal?: AbortSignal,
      ) => Promise<LocalCoverRunnerResult>;
    } = {},
  ) {
    this.characterVoice = new CharacterVoiceService(store, assets, {
      fetcher: options.characterVoiceFetcher,
      wsFactory: options.characterVoiceWsFactory,
      pollIntervalMs: options.characterVoicePollIntervalMs,
      localCoverRunner: options.characterVoiceLocalCoverRunner,
    });
  }
  characterVoiceStatus() {
    return this.characterVoice.status();
  }
  speakWithCharacter(
    title: string,
    text: string,
    emotion?: string,
    signal?: AbortSignal,
  ): Promise<CharacterVoiceGenerationResult> {
    return this.characterVoice.speak(title, text, emotion, signal);
  }
  singSong(
    req: SingRequest,
    signal?: AbortSignal,
  ): Promise<CharacterVoiceGenerationResult> {
    return this.characterVoice.sing(req, signal as unknown as string);
  }
  cleanupCharacterVoiceCache(force = false) {
    return this.characterVoice.cleanupCache({ force });
  }
  clearCharacterVoiceCache(scope: 'speech' | 'song' | 'all' = 'all') {
    return this.characterVoice.clearCache(scope);
  }
  clearCharacterVoiceError(scope: 'speech' | 'singing' | 'all' = 'all') {
    this.characterVoice.clearLastError(scope);
  }
  readingStatus(): ContentReadingStatus[] {
    return this.store.get<ContentReadingStatus[]>('contentReadingIndex') ?? [];
  }
  voiceStatus() {
    const c = this.store.config();
    const cloud = c.voiceProvider === 'huggingface';
    const tokenEnv = c.voiceApiKeyEnv || 'HF_TOKEN';
    const tokenConfigured = typeof process.env[tokenEnv] === 'string' && !!process.env[tokenEnv];
    return {
      engine: 'seed-vc',
      provider: cloud ? 'huggingface' : 'local',
      space: cloud ? HUGGINGFACE_VOICE_SPACE : null,
      localOnly: !cloud,
      enabled: c.allowVoice,
      cloudUploadAllowed: c.allowCloudVoice === true,
      apiKeyConfigured: cloud && tokenConfigured,
      referenceAssetId: c.voiceReferenceAssetId,
      needsReference: !c.voiceReferenceAssetId,
      configurationPresent: cloud ? c.allowCloudVoice === true : !!c.voiceWorkspace,
      modes: cloud ? ['singing'] : ['speech', 'singing'],
      singingNeedsSource: true,
      nativeVoiceBubble: false,
      lastResult: this.store.get('lastVoiceStudioResult') ?? null,
    };
  }
  async read(assetId: string, options: ReadingOptions = {}): Promise<ReadingResult> {
    const c = this.store.config();
    if (!c.dataConsent || !c.allowAttachmentReading) throw new Error('原件阅读或数据使用未开启');
    const chosen = c.readingPythonPath || c.pythonPath;
    const python = c.readingPythonPath
      ? c.readingPythonPath
      : isAbsolute(chosen)
        ? chosen
        : this.options.bundledPython;
    if (!python || !isAbsolute(python))
      throw new Error('缺少可信的捆绑阅读Python绝对路径；不会回退到PATH');
    const key = JSON.stringify([python, this.options.bundledLibreOffice]);
    if (this.reader?.key !== key)
      this.reader = {
        key,
        value: new ReadingLibrary(this.assets, {
          store: this.store,
          bundledPython: python,
          bundledLibreOffice: this.options.bundledLibreOffice,
        }),
      };
    const result = await this.reader!.value.read(assetId, options);
    if (!this.store.config().dataConsent || !this.store.config().allowAttachmentReading)
      throw new Error('读取期间授权改变，未交付原件内容');
    const status: ContentReadingStatus = {
      assetId,
      documentId: result.documentId,
      coverage: result.coverage,
      nextCursor: result.nextCursor,
      complete: result.complete,
      unsupported: result.unsupported,
      readAt: result.evidence.readAt,
      extractionOnly: true,
      understandingVerified: false,
    };
    this.store.set(
      'contentReadingIndex',
      [
        status,
        ...this.readingStatus().filter(
          (item) =>
            item.documentId !== result.documentId || item.coverage.scope !== result.coverage.scope,
        ),
      ].slice(0, 200),
    );
    return result;
  }
  async convert(
    sourceId: string,
    referenceId: string | undefined,
    mode: VoiceMode,
    signal?: AbortSignal,
  ): Promise<VoiceResult | HuggingFaceVoiceResult> {
    const c = this.store.config();
    if (!c.allowVoice || !c.dataConsent)
      return { status: 'unavailable', message: '声音处理或数据使用未开启' };
    if (referenceId && referenceId !== c.voiceReferenceAssetId)
      return {
        status: 'invalid-input',
        message: '模型不能替换主人确认的参考音色；请先由主人明确指定有权使用的本机声音素材',
      };
    const reference = c.voiceReferenceAssetId ?? undefined;
    if (!reference)
      return {
        status: 'needs-reference',
        message: '请提供有权使用的干净参考声音；不会自动替换为别人的音色',
      };
    if (c.voiceProvider === 'huggingface') {
      if (!c.allowCloudVoice) return { status: 'unavailable', message: '云端声音上传授权尚未开启' };
      const token = c.voiceApiKeyEnv ? process.env[c.voiceApiKeyEnv] : process.env.HF_TOKEN;
      const result = await new HuggingFaceVoiceStudio({
        assets: this.assets,
        ...(token ? { token } : {}),
      }).convert(sourceId, reference, mode, { signal });
      this.store.set('lastVoiceStudioResult', result);
      return result;
    }
    if (!c.voiceWorkspace || !isAbsolute(c.voiceWorkspace))
      return { status: 'unavailable', message: '请配置本机Seed-VC工作目录' };
    const key = JSON.stringify([c.voiceWorkspace, c.voicePythonPath]);
    if (this.voice?.key !== key)
      this.voice = {
        key,
        value: new VoiceStudio({
          assets: this.assets,
          workspace: c.voiceWorkspace,
          ...(c.voicePythonPath ? { pythonPath: c.voicePythonPath } : {}),
        }),
      };
    const result = await this.voice!.value.convert(sourceId, reference, mode, { signal });
    this.store.set('lastVoiceStudioResult', result);
    return result;
  }
  ingest(input: ContentUpload) {
    const c = this.store.config();
    if (!c.dataConsent) throw new Error('请先授权本机内容处理');
    if (input.asVoiceReference && input.referenceAuthorized !== true)
      throw new Error('请确认你有权使用这段参考声音');
    if (
      input.asVoiceReference &&
      !['.wav', '.mp3', '.m4a', '.flac', '.ogg', '.opus'].includes(
        extname(input.filename).toLowerCase(),
      )
    )
      throw new Error('参考音色必须是声音原件');
    const asset = this.assets.add({
      title: input.title,
      filename: input.filename,
      data: input.data,
      kind: input.asVoiceReference ? 'audio' : input.kind,
      origin: input.asVoiceReference ? 'owner-authorized-voice-reference' : 'owner-private-upload',
      shareable: false,
    });
    if (input.asVoiceReference)
      this.store.saveConfig({ ...this.store.config(), voiceReferenceAssetId: asset.id });
    return { asset, voiceReferenceAssetId: this.store.config().voiceReferenceAssetId };
  }
  preview(id: string) {
    if (!this.store.config().dataConsent) throw new Error('本机内容处理未授权');
    const { asset, path } = this.assets.path(id);
    return { mime: asset.mime, bytes: asset.bytes, data: readFileSync(path).toString('base64') };
  }
}
