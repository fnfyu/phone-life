import type { AssetLibrary } from './assets.js';
import type { CompanionContent } from './content.js';
import { traceStage } from './execution-trace.js';
import type { MediaJournal, CapturedVideo } from './media.js';
import type { DevicePort, ModelPort } from './runtime-ports.js';
import type { PendingAttachmentState, PendingMediaState } from './runtime-prompt.js';
import type { Safety } from './safety.js';
import {
  type ScreenPerception,
  hasUnstructuredVisualContent,
  structuredTextSufficient,
} from './screen-perception.js';
import { performSemanticAction } from './semantic-actions.js';
import { type Store, redact } from './store.js';
import type { Action, Config, Mode, Observation } from './types.js';

export interface PreRollState {
  serial: string;
  done: Promise<void>;
  result?: CapturedVideo;
  error?: string;
}

export interface PerformActionDeps {
  store: Store;
  device: DevicePort;
  model: ModelPort;
  safety: Safety;
  assets: AssetLibrary;
  content: CompanionContent;
  media: MediaJournal;
  perception: ScreenPerception;
  mode: () => Mode;
  isDisposed: () => boolean;
  lastObservation: () => Observation | null;
  lastVisualTitle: () => string | undefined;
  setReason: (reason: string) => void;
  getPreRoll: () => PreRollState | undefined;
  setPreRoll: (state: PreRollState | undefined) => void;
  getPendingMedia: () => PendingMediaState | undefined;
  setPendingMedia: (state: PendingMediaState | undefined) => void;
  setPendingAttachment: (state: PendingAttachmentState | undefined) => void;
  setPendingTextTargets: (state: { at: number; targets: unknown[]; note: string } | null) => void;
  recallMemory?: (
    query: string,
    signal: AbortSignal,
  ) => Promise<{ query: string; status: string; found: number }>;
  sanitize: (o: Observation, c: Config) => Observation;
  screenObservation: (capture: boolean, c: Config, signal: AbortSignal) => Promise<Observation>;
}

export async function captureMediaAudioAction(
  deps: PerformActionDeps,
  duration: number,
  signal: AbortSignal,
) {
  const c = deps.store.config();
  if (!c.allowInternalAudio || !c.dataConsent || !deps.device.captureAudio)
    throw new Error('内部音轨未开启或控制器不支持');
  const audio = await deps.device.captureAudio(duration, signal);
  signal.throwIfAborted();
  if (
    !deps.store.config().allowInternalAudio ||
    !deps.store.config().dataConsent ||
    deps.store.config().serial !== c.serial
  )
    throw new Error('音轨授权或设备已变化');
  if (
    audio?.source !== 'android-audio-playback-capture' ||
    audio.microphoneUsed !== false ||
    audio.rawAudioSaved !== false
  )
    throw new Error('控制器没有提供内部音轨来源证据');
  deps.store.set('lastMediaAudio', audio);
  deps.store.event('internal-audio-observed', audio, null, audio.package ?? null);
  if (
    audio.completed === true &&
    audio.signalDetected === true &&
    typeof audio.transcript === 'string' &&
    audio.transcript.trim()
  )
    deps.store.remember(
      'episodic',
      '内部音轨自动转写（可能有识别误差）：' + audio.transcript,
      0.65,
      0.6,
      `internal-audio:${audio.startedAt}–${audio.finishedAt}; ${audio.package}`,
    );
  return audio;
}

export async function performRuntimeAction(
  deps: PerformActionDeps,
  action: Action,
  signal: AbortSignal,
) {
  if (action.kind === 'restore_accessibility') {
    if (!deps.device.restoreAccessibility)
      throw Object.assign(new Error('控制器未提供无障碍服务恢复'), { dispatched: false });
    const result = await deps.device.restoreAccessibility(signal);
    signal.throwIfAborted();
    deps.store.event(
      'accessibility-recovery',
      result,
      deps.store.activeGoal()?.id ?? null,
      deps.lastObservation()?.package,
    );
    return {
      ...result,
      dispatched: typeof result.changed === 'boolean' ? result.changed : null,
      acknowledged: result.ready === true,
      verified: false,
    };
  }
  if (action.kind === 'text' || action.kind === 'compose_text' || action.kind === 'send_chat')
    return performSemanticAction(
      {
        store: deps.store,
        device: deps.device,
        observation: deps.lastObservation(),
        onReason: deps.setReason,
      },
      action,
      signal,
    );
  if (action.kind === 'asset_scan') {
    if (!deps.store.config().phoneGalleryIndex) throw new Error('手机图库索引未开启');
    if (!deps.device.scanPhoneAssets) throw new Error('控制器不支持枚举素材');
    const result = await deps.device.scanPhoneAssets(signal);
    signal.throwIfAborted();
    deps.store.set('assetCandidates', result.items.slice(0, 80));
    deps.store.set('assetCandidatesAt', new Date().toISOString());
    return result;
  }
  if (action.kind === 'asset_create')
    return deps.assets.createText(action.title, action.text, action.tags);
  if (action.kind === 'asset_import') {
    if (!deps.store.config().phoneGalleryIndex) throw new Error('手机图库索引未开启');
    if (!deps.device.readPhoneAsset) throw new Error('控制器不支持收集素材');
    const file = await deps.device.readPhoneAsset(action.phonePath, signal);
    signal.throwIfAborted();
    const obsPkg = deps.lastObservation()?.package;
    const sourceApp =
      obsPkg === 'com.tencent.mobileqq'
        ? 'qq'
        : obsPkg === 'com.tencent.mm'
          ? 'wechat'
          : 'gallery';
    const captureKind =
      action.as === 'sticker'
        ? 'animated-sticker'
        : action.as === 'image'
          ? 'static-image'
          : 'original';
    return deps.assets.add({
      title: action.title,
      filename: file.filename,
      data: Buffer.from(file.data, 'base64'),
      kind: action.as,
      tags: action.tags,
      origin: 'phone-saved:' + file.phonePath,
      phonePath: file.phonePath,
      shareable: action.shareable,
      sourceApp,
      sourceConversation: deps.lastVisualTitle() || undefined,
      captureKind,
    });
  }
  if (action.kind === 'asset_synthesize') {
    if (deps.store.config().allowCharacterVoice) {
      const result = await deps.content.speakWithCharacter(
        action.title,
        action.text,
        action.emotion,
        signal,
      );
      signal.throwIfAborted();
      return {
        ...result,
        dispatched: result.ok,
        acknowledged: result.ok,
        verified: result.ok,
        sent: false,
        deliveryVerified: false,
      };
    }
    if (!deps.device.synthesizeAsset) throw new Error('控制器不支持合成语音文件');
    const file = await deps.device.synthesizeAsset(action.text, signal);
    signal.throwIfAborted();
    return deps.assets.add({
      title: action.title,
      filename: file.filename,
      data: Buffer.from(file.data, 'base64'),
      kind: 'audio',
      origin: 'offline-tts-creation; not chat voice bubble',
      shareable: true,
    });
  }
  if (action.kind === 'asset_sing') {
    const result = await deps.content.singSong(
      {
        title: action.title,
        lyrics: action.lyrics,
        style: action.style,
        songQuery: action.songQuery,
        sourceAssetId: action.sourceAssetId,
        pitchShift: action.pitchShift,
        keepAccompaniment: action.keepAccompaniment,
      },
      signal,
    );
    signal.throwIfAborted();
    return {
      ...result,
      dispatched: result.ok,
      acknowledged: result.ok,
      verified: result.ok,
      sent: false,
      deliveryVerified: false,
    };
  }
  if (action.kind === 'voice_message') {
    if (!deps.device.sendVoiceMessage) throw new Error('控制器不支持按住发送语音条');
    if (typeof action.x !== 'number' || typeof action.y !== 'number')
      throw new Error('缺少按住说话按钮坐标，请先定位语音按钮');
    const { asset } = deps.assets.path(action.id, true);
    if (asset.kind !== 'audio' || !asset.mime.startsWith('audio/'))
      throw new Error('只能发送个人音频素材作为语音条');
    const result = await deps.device.sendVoiceMessage(
      {
        filename: asset.filename,
        mime: asset.mime,
        x: action.x,
        y: action.y,
        offsetMs: action.offsetMs,
        maxDurationMs: action.maxDurationMs,
      },
      signal,
    );
    signal.throwIfAborted();
    return {
      ...result,
      assetId: asset.id,
      title: asset.title,
      dispatched: result?.dispatched ?? result?.status === 'completed',
      acknowledged: result?.status === 'completed',
      verified: false,
      deliveryVerified: false,
    };
  }
  if (action.kind === 'speak' && deps.store.config().allowCharacterVoice && deps.device.playAudio) {
    const gen = await deps.content.speakWithCharacter(
      action.text.trim().slice(0, 24) || '语音朗读',
      action.text,
      undefined,
      signal,
    );
    signal.throwIfAborted();
    if (!gen.ok)
      return {
        ...gen,
        dispatched: false,
        acknowledged: false,
        verified: false,
      };
    const { asset } = deps.assets.path(gen.assetId, false);
    const played = await deps.device.playAudio(asset.filename, asset.mime, signal);
    signal.throwIfAborted();
    return {
      ...played,
      assetId: gen.assetId,
      cached: gen.cached,
      durationMs: gen.durationMs,
      dispatched: played?.status === 'completed',
      acknowledged: played?.status === 'completed',
    };
  }
  if (action.kind === 'asset_share') {
    if (!deps.store.config().allowMediaSharing || !deps.device.shareAsset)
      throw new Error('素材发送能力未开启');
    const { asset } = deps.assets.path(action.id, true);
    return deps.device.shareAsset(asset.filename, asset.mime, action.target, signal);
  }
  if (action.kind === 'read_attachment') {
    const config = deps.store.config();
    if (!config.dataConsent || !config.allowAttachmentReading)
      throw new Error('原件阅读授权已关闭');
    const result = await deps.content.read(action.id, {
      ...(action.cursor !== undefined ? { cursor: action.cursor } : {}),
      limit: action.limit,
    });
    signal.throwIfAborted();
    const current = deps.store.config();
    if (
      current.serial !== config.serial ||
      !current.dataConsent ||
      !current.allowAttachmentReading
    )
      throw new Error('读取授权或设备上下文已变化，未交付结果');
    if (result.frames.length > 3) throw new Error('原件图像超出单次有界上限，未裁剪丢帧');
    const images = result.frames.map((frame) => ({
      ref: frame.ref,
      label: `Imported original attachment; source pixel crop ${frame.crop.x},${frame.crop.y},${frame.crop.width}x${frame.crop.height}; phoneActionable=false; not current-screen coordinates`,
      png: frame.data,
    }));
    let budget = 6000;
    const units = result.units.flatMap((unit) => {
      const text = typeof unit.text === 'string' ? unit.text : '';
      if (!text || budget <= 0) return [];
      const excerpt = text.slice(0, budget);
      budget -= excerpt.length;
      return [{ id: unit.id, label: unit.label, text: excerpt }];
    });
    deps.setPendingAttachment({
      assetId: action.id,
      serial: current.serial,
      images,
      units,
      expiresAt: Date.now() + 120000,
    });
    return { ...result, frames: result.frames.map(({ data, ...metadata }) => metadata) };
  }
  if (action.kind === 'voice_convert') {
    const result = await deps.content.convert(
      action.sourceId,
      action.referenceId,
      action.mode,
      signal,
    );
    signal.throwIfAborted();
    if (result.status === 'converted')
      return {
        ...result,
        dispatched: true,
        acknowledged: true,
        verified: true,
        sent: false,
        deliveryVerified: false,
      };
    return {
      ...result,
      dispatched: false,
      acknowledged: false,
      sent: false,
      deliveryVerified: false,
    };
  }
  if (action.kind === 'recall') {
    if (!deps.recallMemory) return { kind: 'recall', query: action.query, found: 0, status: 'unavailable' };
    const r = await deps.recallMemory(action.query, signal);
    return { kind: 'recall', ...r };
  }
  if (action.kind === 'inspect') {
    const r = (await deps.device.execute(action, signal)) as any;
    signal.throwIfAborted();
    const found: Array<unknown> = Array.isArray(r?.textTargets) ? r.textTargets.slice(0, 40) : [];
    deps.setPendingTextTargets({
      at: Date.now(),
      targets: found.map((t: any) => ({ text: t?.text, confidence: t?.confidence })),
      note: '上次inspect的历史文字线索，不是当前坐标；实际定位使用本轮observation.ocr或tap.target重新解析',
    });
    return { kind: 'inspect', found: found.length, engine: r?.engine ?? 'tesseract' };
  }
  if (action.kind === 'listen_media') {
    const audio = await captureMediaAudioAction(deps, action.duration, signal);
    deps.media.attachAudio(audio);
    return audio;
  }
  if (action.kind !== 'watch') return deps.device.execute(action, signal);

  const c = deps.store.config();
  if (
    !c.allowMediaObservation ||
    !c.dataConsent ||
    !(await deps.model.visionReady?.(c.models.vision ?? c.models.planning))
  )
    throw new Error('时序观察需要明确授权与支持图片的模型');
  deps.setPendingMedia(undefined);
  const preRoll = deps.getPreRoll();
  const captureVideo = preRoll
    ? async () => {
        await preRoll.done;
        signal.throwIfAborted();
        if (deps.getPreRoll() === preRoll) deps.setPreRoll(undefined);
        if (!preRoll.result) throw new Error(preRoll.error ?? '已采集片段被中止');
        return preRoll.result;
      }
    : deps.device.captureVideo
      ? () =>
          deps.device.captureVideo!(
            action.duration,
            deps.safety.observedSensitivePackages(c),
            signal,
            deps.safety.allowedSensitivePackages(c),
          )
      : undefined;
  const audioTask =
    c.allowInternalAudio && deps.device.captureAudio
      ? captureMediaAudioAction(deps, action.duration, signal).catch((e) => ({
          source: 'android-audio-playback-capture',
          status: 'capture_error',
          completed: false,
          error: redact(String(e)),
        }))
      : undefined;
  const result = await deps.media
    .sample(
      action.duration,
      async (s) => {
        const current = deps.store.config();
        if (current.serial !== c.serial || !current.allowMediaObservation || !current.dataConsent)
          throw new Error('观察授权或绑定设备已变化');
        const status = await deps.device.status(s);
        if (!deps.safety.canObserve(status.package, current))
          throw new Error('当前应用不允许媒体观察');
        return deps.sanitize(
          await deps.device.observe(
            true,
            deps.safety.observedSensitivePackages(current),
            s,
            deps.safety.allowedSensitivePackages(current),
          ),
          current,
        );
      },
      signal,
      undefined,
      captureVideo,
    )
    .catch(async (e) => {
      if (audioTask) {
        await deps.device.captureControl?.('pause').catch(() => {});
        await audioTask;
      }
      throw e;
    });
  const audio = await audioTask;
  if (audio) deps.media.attachAudio(audio, result.session.id);
  signal.throwIfAborted();
  deps.setPendingMedia({
    sessionId: result.session.id,
    serial: c.serial,
    package: result.session.package,
    frames: result.frames,
    expiresAt: Date.now() + 120000,
  });
  return {
    kind: 'watch',
    observed: true,
    sessionId: result.session.id,
    sampleCount: result.session.sampleCount,
    reviewPages: result.frames.length,
    audio: audio ?? 'not-captured',
    scope:
      result.session.evidence +
      '; captured is not presented or understood; audio only if separately evidenced',
  };
}

const STATIC_PREROLL_QUIET_PACKAGES = new Set([
  'com.tencent.mobileqq',
  'com.tencent.mm',
  'com.android.notes',
  'com.vivo.notes',
  'com.miui.notes',
  'com.bbk.launcher2',
  'com.android.launcher',
  'com.android.launcher3',
  'com.android.settings',
]);
const MEDIA_INTENT_RE = /播放|开始|观看|小游戏|同意|视频|直播|试玩|play|start|video|watch|game/i;
const PREROLL_FAILURE_COOLDOWN_MS = 5 * 60 * 1000;

export async function armMediaPreRoll(
  deps: PerformActionDeps,
  action: Action,
  o: Observation,
  signal: AbortSignal,
) {
  const c = deps.store.config();
  if (
    !deps.device.startVideo ||
    !c.perception.mediaAutoCaptureEnabled ||
    !c.allowMediaObservation ||
    !c.dataConsent ||
    deps.getPreRoll() ||
    deps.getPendingMedia() ||
    // 普通滑动(swipe)信息流/评论区不触发10秒预录，避免无意义48帧分镜与45s超时卡顿
    !['tap', 'long_press', 'gesture'].includes(action.kind)
  )
    return;
  const cooldownUntil = deps.store.get<number>('mediaPrerollCooldownUntil') ?? 0;
  if (Number.isFinite(cooldownUntil) && cooldownUntil > Date.now()) return;
  const label =
    action.kind === 'tap' ? [action.target?.description, action.target?.text].join(' ') : '';
  const explicitMediaIntent = MEDIA_INTENT_RE.test(label);
  // 聊天/笔记/桌面等静态应用除非显式点到视频/播放入口，否则不启动自动录屏
  if (STATIC_PREROLL_QUIET_PACKAGES.has(o.package) && !explicitMediaIntent) return;
  // 非显式媒体意图时，若页面已具备足够结构化文字，或属于常见图文社区且非视频控件，跳过预录
  if (structuredTextSufficient(o) && !hasUnstructuredVisualContent(o) && !explicitMediaIntent)
    return;
  if (
    !explicitMediaIntent &&
    o.package === 'com.max.xiaoheihe' &&
    !o.ui.some((n) => /video|player|播放|视频/i.test(`${n.resourceId} ${n.className} ${n.text} ${n.description}`))
  )
    return;
  const job = deps.device.startVideo(
    c.perception.mediaAutoCaptureMs,
    deps.safety.observedSensitivePackages(c),
    signal,
    deps.safety.allowedSensitivePackages(c),
  );
  const state: PreRollState = {
    serial: c.serial,
    done: Promise.resolve(),
  };
  deps.setPreRoll(state);
  deps.store.set('lastMediaCapture', {
    status: 'recording',
    at: new Date().toISOString(),
    trigger: 'before-visual-action',
  });
  const failed = (error: unknown) => {
    if (deps.getPreRoll() !== state || deps.isDisposed()) return;
    state.error = redact(String(error));
    const fails = (deps.store.get<number>('mediaPrerollConsecutiveFailures') ?? 0) + 1;
    deps.store.set('mediaPrerollConsecutiveFailures', fails);
    if (fails >= 2) {
      deps.store.set('mediaPrerollCooldownUntil', Date.now() + PREROLL_FAILURE_COOLDOWN_MS);
    }
    deps.store.set('lastMediaCapture', {
      status: 'failed',
      at: new Date().toISOString(),
      reason: state.error,
      consecutiveFailures: fails,
    });
    deps.store.event('media-preroll-failed', { reason: state.error, consecutiveFailures: fails });
  };
  state.done = job.done.then((result) => {
    if (deps.getPreRoll() === state && !deps.isDisposed()) {
      state.result = result;
      deps.store.set('mediaPrerollConsecutiveFailures', 0);
      deps.store.set('mediaPrerollCooldownUntil', 0);
    }
  }, failed);
  try {
    await job.ready;
    signal.throwIfAborted();
    traceStage('media-preroll', { status: 'ready-before-action', actionKind: action.kind });
  } catch (error) {
    if (signal.aborted) throw error;
    failed(error);
    if (deps.getPreRoll() === state) deps.setPreRoll(undefined);
  }
}

export async function collectMediaPreRoll(
  deps: PerformActionDeps,
  c: Config,
  signal: AbortSignal,
) {
  const state = deps.getPreRoll();
  if (!state || deps.getPendingMedia()) return;
  if (state.error || state.serial !== c.serial) {
    deps.setPreRoll(undefined);
    return;
  }
  const clip = state.result;
  if (!clip) return;
  deps.setPreRoll(undefined);
  const rapid = clip.samples.some(
    (s, i) => i >= 3 && s.offsetMs - clip.samples[i - 3].offsetMs <= 1500,
  );
  deps.store.set('lastMediaCapture', {
    status: 'captured',
    at: new Date().toISOString(),
    source: clip.source,
    samples: clip.samples.length,
    rapid,
    droppedFrames: clip.droppedFrames,
  });
  if (clip.samples.length < 2) {
    traceStage('media-preroll', { status: 'quiet', samples: clip.samples.length });
    return;
  }
  const result = await deps.media.sample(
    c.perception.mediaAutoCaptureMs,
    (s) => deps.screenObservation(true, c, s),
    signal,
    undefined,
    async () => clip,
    'preroll',
  );
  signal.throwIfAborted();
  deps.setPendingMedia({
    sessionId: result.session.id,
    serial: c.serial,
    package: clip.package,
    frames: result.frames,
    expiresAt: Date.now() + 120000,
  });
  traceStage('media-preroll', {
    status: 'queued',
    sessionId: result.session.id,
    samples: clip.samples.length,
    pages: result.frames.length,
  });
}

export async function recordAccessibilityFailureOutcome(
  deps: PerformActionDeps,
  kind: Action['kind'] | 'observe',
  failed: boolean,
  signal: AbortSignal,
) {
  if (
    !deps.device.restoreAccessibility ||
    ![
      'observe',
      'tap',
      'long_press',
      'swipe',
      'gesture',
      'text',
      'compose_text',
      'send_chat',
      'speak',
      'listen',
      'watch',
      'listen_media',
      'asset_share',
      'asset_synthesize',
      'voice_message',
    ].includes(kind)
  )
    return;
  const c = deps.store.config();
  if (
    !c.dataConsent ||
    !c.dedicatedDeviceConfirmed ||
    signal.aborted ||
    deps.mode() !== 'running'
  )
    return;
  const saved = deps.store.get<{
    serial: string;
    operations: number;
    observations: number;
    checkedAt: number;
  }>('accessibilityFailuresV1');
  const state =
    saved?.serial === c.serial
      ? saved
      : { serial: c.serial, operations: 0, observations: 0, checkedAt: 0 };
  const scope = kind === 'observe' ? 'observations' : 'operations';
  if (!failed && state[scope] === 0) return;
  state[scope] = failed ? Math.min(3, state[scope] + 1) : 0;
  deps.store.set('accessibilityFailuresV1', state);
  if (state[scope] < 3 || Date.now() - state.checkedAt < 60000) return;
  state.checkedAt = Date.now();
  state.operations = 0;
  state.observations = 0;
  deps.store.set('accessibilityFailuresV1', state);
  let recovery: any;
  try {
    recovery = await deps.device.restoreAccessibility(signal);
    signal.throwIfAborted();
  } catch (error) {
    if (signal.aborted) throw error;
    recovery = {
      status: 'failed',
      ready: false,
      code: (error as { code?: string }).code ?? 'CONTROLLER_UNAVAILABLE',
    };
  }
  if (recovery.changed === true) deps.perception.clear();
  deps.store.event(
    'accessibility-recovery',
    {
      ...recovery,
      trigger: 'repeated-operation-failure',
      consecutiveFailures: 3,
      operation: kind,
    },
    deps.store.activeGoal()?.id ?? null,
    deps.lastObservation()?.package,
  );
  return recovery;
}
