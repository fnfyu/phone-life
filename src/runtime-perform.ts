import { setTimeout as wait } from 'node:timers/promises';
import type { AgiCognitionEngine, SkillMacroStep } from './agi-cognition.js';
import type { AssetLibrary } from './assets.js';
import type { CompanionContent } from './content.js';
import { traceStage } from './execution-trace.js';
import type { ContinuousHearing, HearingWindowSummary } from './hearing.js';
import type { MediaJournal, CapturedVideo, TimedFrame } from './media.js';
import { pickShareScreenTitle } from './proactive-share.js';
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
  agiCognition?: AgiCognitionEngine;
  assets: AssetLibrary;
  content: CompanionContent;
  media: MediaJournal;
  hearing?: ContinuousHearing;
  resyncHearing?: () => void;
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
  setPendingZoomCrop?: (
    state:
      | {
          at: number;
          package: string;
          png: string;
          cropNormalized: [number, number, number, number];
          originalSize: [number, number];
          reason: string;
        }
      | undefined,
  ) => void;
  recallMemory?: (
    query: string,
    signal: AbortSignal,
  ) => Promise<{ query: string; status: string; found: number }>;
  sanitize: (o: Observation, c: Config) => Observation;
  screenObservation: (capture: boolean, c: Config, signal: AbortSignal) => Promise<Observation>;
}

async function recoverCaptureAfterAbort(deps: PerformActionDeps) {
  if (deps.mode() === 'running' && !deps.isDisposed()) {
    await deps.device.captureControl?.('resume').catch(() => {});
    deps.resyncHearing?.();
  }
}

function alignFramesWithHearing(
  frames: TimedFrame[],
  startedAt: string,
  endedAt: string,
  hearingSummary: HearingWindowSummary | null,
): TimedFrame[] {
  if (!frames.length || !hearingSummary) return frames;
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(endedAt);
  const utterances = hearingSummary.utterances;
  if (!utterances.length && !hearingSummary.audioEvents.length && !hearingSummary.emotions.length)
    return frames;
  const validRange = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs;
  const totalPages = frames.length;
  return frames.map((frame, index) => {
    let matched = utterances;
    if (validRange && totalPages > 1) {
      const sliceSpan = (endMs - startMs) / totalPages;
      const pageFrom = startMs + index * sliceSpan - 2500;
      const pageTo = startMs + (index + 1) * sliceSpan + 2500;
      const pageHits = utterances.filter((u) => u.at >= pageFrom && u.at <= pageTo);
      if (pageHits.length) matched = pageHits;
      else if (index > 0) matched = [];
    }
    const parts = matched.map((u) => {
      const tags = [
        ...(u.emotion && u.emotion !== 'neutral' ? [u.emotion] : []),
        ...(u.audioEvents ?? []),
      ];
      return tags.length ? `[${tags.join('/')}] ${u.text}` : u.text;
    });
    const caption = parts.join(' ').trim();
    if (!caption) {
      if (index === 0 && (hearingSummary.audioEvents.length || hearingSummary.emotions.length)) {
        const meta = [...hearingSummary.emotions, ...hearingSummary.audioEvents].join('/');
        return { ...frame, audioCaption: `同期声音线索：[${meta}]` };
      }
      return frame;
    }
    return { ...frame, audioCaption: caption.slice(0, 600) };
  });
}

export async function captureMediaAudioAction(
  deps: PerformActionDeps,
  duration: number,
  signal: AbortSignal,
) {
  const c = deps.store.config();
  if (!c.allowInternalAudio || !c.dataConsent || !deps.device.captureAudio)
    throw new Error('内部音轨未开启或控制器不支持');
  const currentPkg = deps.lastObservation()?.package;
  if (c.allowContinuousHearing && deps.hearing && currentPkg && !deps.hearing.isActiveFor(currentPkg)) {
    // Give ContinuousHearing (local SenseVoice-Small) a chance to finish starting before falling back to on-device Vosk.
    await Promise.race([
      deps.hearing.target(currentPkg).catch(() => {}),
      wait(4500, undefined, { signal }).catch(() => {}),
    ]);
    signal.throwIfAborted();
  }
  if (c.allowContinuousHearing && deps.hearing?.isActiveFor(currentPkg)) {
    const started = Date.now();
    await wait(Math.max(1000, Math.min(duration, 20000)), undefined, { signal });
    signal.throwIfAborted();
    await deps.hearing.poll().catch(() => {});
    const summary = deps.hearing.windowSummary(started, Date.now(), currentPkg);
    if (summary) {
      deps.store.set('lastMediaAudio', summary);
      deps.store.event('internal-audio-observed', summary, null, summary.package ?? null);
      if (summary.signalDetected && summary.transcript.trim())
        deps.store.remember(
          'episodic',
          '连续内部音轨自动转写（可能有识别误差）：' + summary.transcript,
          0.65,
          0.6,
          `internal-audio:${summary.startedAt}–${summary.finishedAt}; ${summary.package}`,
        );
      return summary;
    }
  }
  if (c.allowContinuousHearing && c.hearingAsr === 'local' && deps.hearing) {
    const hStatus = deps.hearing.context().status;
    const unavailable = {
      source: 'android-audio-playback-capture',
      mode: 'continuous-hearing',
      package: currentPkg ?? '',
      completed: false,
      microphoneUsed: false,
      rawAudioSaved: false,
      signalDetected: false,
      status: hStatus.reason || 'continuous_hearing_unavailable',
    };
    deps.store.set('lastMediaAudio', unavailable);
    deps.store.event('internal-audio-observed', unavailable, null, currentPkg ?? null);
    return unavailable;
  }
  let audio: any;
  try {
    audio = await deps.device.captureAudio(duration, signal);
  } catch (error) {
    await recoverCaptureAfterAbort(deps);
    throw error;
  }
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

const PENDING_CHAT_DRAFT_KEY = 'pendingChatDraftV1';
const PENDING_CHAT_DRAFT_TTL_MS = 180_000;

interface PendingChatDraft {
  package: string;
  text: string;
  at: number;
}

function readPendingChatDraft(store: Store, pkg: string): PendingChatDraft | null {
  const raw = store.get<PendingChatDraft | null>(PENDING_CHAT_DRAFT_KEY);
  if (!raw || typeof raw !== 'object') return null;
  if (raw.package !== pkg || typeof raw.text !== 'string' || !raw.text.trim()) return null;
  if (!Number.isFinite(raw.at) || Date.now() - raw.at > PENDING_CHAT_DRAFT_TTL_MS) return null;
  return raw;
}

function savePendingChatDraft(store: Store, pkg: string, text: string) {
  const trimmed = text.trim();
  if (!pkg || !trimmed) return;
  store.set(PENDING_CHAT_DRAFT_KEY, {
    package: pkg,
    text: trimmed.slice(0, 1000),
    at: Date.now(),
  } satisfies PendingChatDraft);
}

function clearPendingChatDraft(store: Store) {
  store.set(PENDING_CHAT_DRAFT_KEY, null);
}

function draftMatchesMessage(draft: PendingChatDraft | null, msg: string): boolean {
  if (!draft) return false;
  const normDraft = draft.text.replace(/\s+/g, ' ').trim();
  const normMsg = msg.replace(/\s+/g, ' ').trim();
  if (!normDraft || !normMsg) return false;
  return normDraft === normMsg || normDraft.endsWith(normMsg);
}

function recordUnsentDraftHint(store: Store, status: string | undefined, draftText: string) {
  store.set('lastInputHint', {
    at: new Date().toISOString(),
    until: new Date(Date.now() + 600000).toISOString(),
    kind: 'send',
    status: typeof status === 'string' && status ? status : 'needs-send-target',
    draftText: draftText.trim().slice(0, 120),
  });
}

async function locateChatSendFocusByOcr(
  deps: PerformActionDeps,
  c: Config,
  expectedPackage: string,
  signal: AbortSignal,
  focusHintY?: number,
): Promise<{ x: number; y: number } | undefined> {
  if (!deps.device.screenOcr) return undefined;
  let postObs: Observation;
  try {
    postObs = await deps.screenObservation(true, c, signal);
  } catch (err) {
    if (signal.aborted) throw err;
    return undefined;
  }
  if (
    postObs.package !== expectedPackage ||
    !(postObs.width > 0) ||
    !(postObs.height > 0) ||
    !postObs.screen?.observationId ||
    !postObs.screen?.image?.id
  ) {
    return undefined;
  }
  // 弹起输入法后微信/QQ输入栏常落在 0.35h~0.48h，覆盖 0.28h..1.0h 右侧区域避免把绿色发送键裁掉
  const region: [number, number, number, number] = [
    Math.floor(postObs.width * 0.68),
    Math.floor(postObs.height * 0.28),
    postObs.width,
    postObs.height,
  ];
  const pickSendMatch = (
    candidates: ReadonlyArray<{ text?: string; tap?: number[] }>,
  ): { x: number; y: number } | undefined => {
    const matches = candidates.filter((t) => {
      const label = String(t.text ?? '')
        .replace(/\s+/g, '')
        .replace(/^[|[\]()【】.,:;·•\-_]+|[|[\]()【】.,:;·•\-_]+$/g, '')
        .toLowerCase();
      if (!/^(?:发送|send)$/.test(label)) return false;
      return (
        Array.isArray(t.tap) &&
        t.tap.length === 2 &&
        t.tap[0] >= region[0] &&
        t.tap[0] < postObs.width &&
        t.tap[1] >= region[1] &&
        t.tap[1] < postObs.height
      );
    });
    if (matches.length === 1) {
      return { x: Math.round(matches[0].tap![0]), y: Math.round(matches[0].tap![1]) };
    }
    if (matches.length > 1) {
      // 弹起输入法后微信/QQ发送键紧贴键盘上沿，优先用系统 keyboardBounds 消歧（即使无 focusHintY 或 focusHintY 是弹起前坐标）
      const kb = postObs.screen?.geometry?.keyboardBounds;
      if (Array.isArray(kb) && kb.length === 4 && Number.isFinite(kb[1]) && kb[1] > 0) {
        const aboveKb = matches.filter(
          (m) => m.tap![1] <= kb[1] + 40 && m.tap![1] >= Math.max(region[1], kb[1] - 240),
        );
        if (aboveKb.length === 1) {
          return { x: Math.round(aboveKb[0].tap![0]), y: Math.round(aboveKb[0].tap![1]) };
        }
      }
      if (typeof focusHintY === 'number' && Number.isFinite(focusHintY)) {
        const sameRow = matches.filter((m) => Math.abs(m.tap![1] - focusHintY) <= 140);
        if (sameRow.length === 1) {
          return { x: Math.round(sameRow[0].tap![0]), y: Math.round(sameRow[0].tap![1]) };
        }
      }
    }
    return undefined;
  };
  // 若刚拍到的 postObs 已附带全屏 OCR 且唯一命中发送键，直接复用省一次局部 OCR 往返
  if (postObs.ocr?.status === 'ok' && postObs.ocr.textTargets.length > 0) {
    const reuse = pickSendMatch(postObs.ocr.textTargets);
    if (reuse) return reuse;
  }
  let ocr: Awaited<ReturnType<NonNullable<DevicePort['screenOcr']>>>;
  try {
    ocr = await deps.device.screenOcr(postObs, region, signal);
  } catch (err) {
    if (signal.aborted) throw err;
    return undefined;
  }
  const regionTargets = ocr?.status === 'ok' ? ocr.textTargets : [];
  if (regionTargets.length > 0) {
    const hit = pickSendMatch(regionTargets);
    if (hit) return hit;
  }
  return undefined;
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
  if (action.kind === 'text' || action.kind === 'compose_text' || action.kind === 'send_chat') {
    const obs = deps.lastObservation();
    const c = deps.store.config();
    const sendWithCanvasFallback = async (
      msg: string,
      cachedSendFocus: { x: number; y: number } | undefined,
      focusHintY?: number,
    ): Promise<{ sendRes: any; sendFocus: { x: number; y: number } | undefined }> => {
      const sendRes = (await performSemanticAction(
        {
          store: deps.store,
          device: deps.device,
          observation: obs,
          onReason: deps.setReason,
        },
        {
          kind: 'send_chat',
          expectedText: msg,
          ...(cachedSendFocus ? { focus: cachedSendFocus } : {}),
        },
        signal,
      )) as any;
      if (!cachedSendFocus && sendRes?.status === 'needs-send-target' && obs) {
        const foundFocus = await locateChatSendFocusByOcr(deps, c, obs.package, signal, focusHintY);
        if (foundFocus) {
          signal.throwIfAborted();
          const retryRes = (await performSemanticAction(
            {
              store: deps.store,
              device: deps.device,
              observation: obs,
              onReason: deps.setReason,
            },
            { kind: 'send_chat', expectedText: msg, focus: foundFocus },
            signal,
          )) as any;
          return { sendRes: retryRes, sendFocus: foundFocus };
        }
      }
      return { sendRes, sendFocus: cachedSendFocus };
    };
    // 自由模式下聊天窗支持一次连发 2~4 条短气泡（模拟真人分句敲发，任一条失败立即中止防止叠草稿）
    if (
      action.kind === 'compose_text' &&
      c.freeRoam === true &&
      obs &&
      ['com.tencent.mm', 'com.tencent.mobileqq'].includes(obs.package) &&
      Array.isArray(action.messages) &&
      action.messages.length >= 2
    ) {
      const sentMessages: string[] = [];
      const burstResults: Array<{
        index: number;
        text: string;
        sent: boolean;
        composeStatus?: string;
        sendStatus?: string;
      }> = [];
      let lastComposeRes: any = null;
      let firstComposeDispatched = false;
      let firstComposeAcked = false;
      let skippedDuplicateCompose = false;
      let cachedSendFocus: { x: number; y: number } | undefined;
      const existingDraft = readPendingChatDraft(deps.store, obs.package);
      for (let i = 0; i < action.messages.length; i++) {
        signal.throwIfAborted();
        const msg = action.messages[i];
        if (i > 0) {
          const pauseMs = Math.min(1300, 480 + msg.length * 32);
          await wait(pauseMs, undefined, { signal });
          signal.throwIfAborted();
        }
        const reuseExistingDraft = i === 0 && draftMatchesMessage(existingDraft, msg);
        let composeRes: any;
        if (reuseExistingDraft) {
          // 上轮草稿仍留在输入框内未发出：严禁重复 commitText 叠字，直接尝试发出现有草稿
          skippedDuplicateCompose = true;
          composeRes = {
            status: 'draft-already-present',
            dispatched: false,
            acknowledged: false,
            verified: false,
          };
          lastComposeRes = composeRes;
        } else {
          const composeStep: Action = {
            kind: 'compose_text',
            text: msg,
            ...(action.nodeId ? { nodeId: action.nodeId } : {}),
            ...(i === 0 && action.focus ? { focus: action.focus } : {}),
          };
          composeRes = (await performSemanticAction(
            {
              store: deps.store,
              device: deps.device,
              observation: obs,
              onReason: deps.setReason,
            },
            composeStep,
            signal,
          )) as any;
          lastComposeRes = composeRes;
          const composeInputAcked = Boolean(
            composeRes &&
              composeRes.dispatched !== false &&
              composeRes.acknowledged !== false &&
              (composeRes.acknowledged === true ||
                composeRes.execution?.inputAcknowledged === true ||
                composeRes.status === 'input-acknowledged' ||
                composeRes.status === 'text-visible'),
          );
          if (i === 0) {
            if (composeRes?.dispatched === true || composeInputAcked) firstComposeDispatched = true;
            if (composeInputAcked) firstComposeAcked = true;
          }
          if (
            !composeRes ||
            composeRes.dispatched === false ||
            composeRes.acknowledged === false ||
            composeRes.status === 'draft-conflict'
          ) {
            burstResults.push({
              index: i,
              text: msg,
              sent: false,
              composeStatus: composeRes?.status,
            });
            break;
          }
          if (composeInputAcked) {
            savePendingChatDraft(deps.store, obs.package, msg);
          }
          signal.throwIfAborted();
          await wait(260, undefined, { signal });
          signal.throwIfAborted();
        }
        const sentStep = await sendWithCanvasFallback(msg, cachedSendFocus, action.focus?.y);
        cachedSendFocus = sentStep.sendFocus;
        const sendRes = sentStep.sendRes;
        const bubbleSent = Boolean(
          sendRes?.sent || (sendRes?.dispatched !== false && sendRes?.acknowledged === true),
        );
        burstResults.push({
          index: i,
          text: msg,
          sent: bubbleSent,
          composeStatus: composeRes?.status,
          sendStatus: sendRes?.status,
        });
        if (bubbleSent) {
          clearPendingChatDraft(deps.store);
          sentMessages.push(msg);
        } else {
          savePendingChatDraft(deps.store, obs.package, msg);
          recordUnsentDraftHint(deps.store, sendRes?.status, msg);
          break;
        }
      }
      return {
        ...(lastComposeRes ?? {}),
        kind: 'compose_text',
        sent: sentMessages.length > 0,
        sentCount: sentMessages.length,
        totalCount: action.messages.length,
        sentMessages,
        burstResults,
        ...(skippedDuplicateCompose ? { skippedDuplicateCompose: true } : {}),
        dispatched: sentMessages.length > 0 || firstComposeDispatched,
        acknowledged: sentMessages.length > 0 || firstComposeAcked,
      };
    }
    if (
      action.kind === 'compose_text' &&
      c.freeRoam === true &&
      obs &&
      ['com.tencent.mm', 'com.tencent.mobileqq'].includes(obs.package)
    ) {
      const existingDraft = readPendingChatDraft(deps.store, obs.package);
      if (draftMatchesMessage(existingDraft, action.text)) {
        if (action.send === true) {
          const { sendRes } = await sendWithCanvasFallback(action.text, undefined, action.focus?.y);
          const sent = Boolean(
            sendRes?.sent || (sendRes?.dispatched !== false && sendRes?.acknowledged === true),
          );
          if (sent) {
            clearPendingChatDraft(deps.store);
          } else {
            recordUnsentDraftHint(deps.store, sendRes?.status, action.text);
          }
          return {
            status: sent ? 'send-acknowledged' : 'draft-already-present',
            kind: 'compose_text',
            sent,
            dispatched: sent,
            acknowledged: sent,
            verified: false,
            skippedDuplicateCompose: true,
            sendResult: sendRes,
          };
        }
        recordUnsentDraftHint(deps.store, 'needs-send-target', action.text);
        return {
          status: 'already-present',
          kind: 'compose_text',
          sent: false,
          dispatched: false,
          acknowledged: false,
          verified: false,
          skippedDuplicateCompose: true,
        };
      }
    }
    const res = (await performSemanticAction(
      {
        store: deps.store,
        device: deps.device,
        observation: obs,
        onReason: deps.setReason,
      },
      action,
      signal,
    )) as any;
    if (
      action.kind === 'send_chat' &&
      res &&
      res.dispatched !== false &&
      res.acknowledged !== false
    ) {
      clearPendingChatDraft(deps.store);
    }
    if (
      action.kind === 'compose_text' &&
      c.freeRoam === true &&
      obs &&
      ['com.tencent.mm', 'com.tencent.mobileqq'].includes(obs.package) &&
      res &&
      res.dispatched !== false &&
      res.acknowledged !== false &&
      res.status !== 'draft-conflict'
    ) {
      const inputAcked = Boolean(
        res.acknowledged === true ||
          res.execution?.inputAcknowledged === true ||
          res.status === 'input-acknowledged' ||
          res.status === 'text-visible',
      );
      if (inputAcked) {
        savePendingChatDraft(deps.store, obs.package, action.text);
      }
      if (action.send === true) {
        signal.throwIfAborted();
        await wait(280, undefined, { signal });
        signal.throwIfAborted();
        const { sendRes } = await sendWithCanvasFallback(action.text, undefined, action.focus?.y);
        const sent = Boolean(
          sendRes?.sent || (sendRes?.dispatched !== false && sendRes?.acknowledged === true),
        );
        if (sent) {
          clearPendingChatDraft(deps.store);
        } else {
          recordUnsentDraftHint(deps.store, sendRes?.status, action.text);
        }
        return {
          ...res,
          sent,
          sendResult: sendRes,
        };
      }
    }
    return res;
  }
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
  if (action.kind === 'zoom_region') {
    const o = deps.lastObservation();
    if (!o?.screen?.image || !deps.device.cropRegion) {
      return {
        kind: 'zoom_region',
        cropped: false,
        reason: '当前没有可高清裁剪的截图缓存',
        dispatched: false,
        acknowledged: false,
      };
    }
    const crop = await deps.device.cropRegion(o, action.region, signal);
    signal.throwIfAborted();
    deps.setPendingZoomCrop?.({
      at: Date.now(),
      package: o.package,
      png: crop.png,
      cropNormalized: crop.cropNormalized,
      originalSize: crop.originalSize,
      reason: action.reason ?? (action.region === 'auto' ? '自动聚焦密集细节区' : '按指定区域高清放大'),
    });
    return {
      kind: 'zoom_region',
      cropped: true,
      cropNormalized: crop.cropNormalized,
      cropSize: crop.cropSize,
      originalSize: crop.originalSize,
      performed: true,
      dispatched: true,
      acknowledged: true,
      verified: true,
    };
  }
  if (action.kind === 'wait') {
    const ms = Math.max(1000, Math.min(10000, action.duration ?? 3000));
    await wait(ms, undefined, { signal });
    signal.throwIfAborted();
    return {
      kind: 'wait',
      duration: ms,
      ...(action.reason ? { reason: action.reason } : {}),
      performed: true,
      dispatched: true,
      acknowledged: true,
      verified: true,
    };
  }
  if (action.kind === 'scroll') {
    const c = deps.store.config();
    const before = deps.lastObservation();
    if (!before || !before.width || !before.height) throw new Error('当前没有可用屏幕尺寸');
    const w = before.width;
    const h = before.height;
    const dist = action.distance ?? 'medium';
    const area = action.area ?? 'full';
    const yMin = area === 'lower' ? Math.round(h * 0.48) : Math.round(h * 0.18);
    const yMax = area === 'upper' ? Math.round(h * 0.52) : Math.round(h * 0.82);
    const yMid = Math.round((yMin + yMax) / 2);
    const xMid = Math.round(w * 0.5);
    const spanRatio = dist === 'small' ? 0.35 : dist === 'large' ? 0.92 : 0.65;
    let x1 = xMid,
      y1 = yMid,
      x2 = xMid,
      y2 = yMid;
    if (action.direction === 'down' || action.direction === 'up') {
      const half = Math.max(60, Math.round(((yMax - yMin) * spanRatio) / 2));
      if (action.direction === 'down') {
        y1 = Math.min(yMax, yMid + half);
        y2 = Math.max(yMin, yMid - half);
      } else {
        y1 = Math.max(yMin, yMid - half);
        y2 = Math.min(yMax, yMid + half);
      }
    } else {
      // Keep horizontal swipes strictly inside [14%, 86%] to never trigger Android edge-back gesture!
      const xMin = Math.round(w * 0.14);
      const xMax = Math.round(w * 0.86);
      const half = Math.max(60, Math.round(((xMax - xMin) * spanRatio) / 2));
      if (action.direction === 'right') {
        x1 = Math.min(xMax, xMid + half);
        x2 = Math.max(xMin, xMid - half);
      } else {
        x1 = Math.max(xMin, xMid - half);
        x2 = Math.min(xMax, xMid + half);
      }
    }
    const duration = dist === 'small' ? 260 : dist === 'large' ? 480 : 360;
    const swipedAt = Date.now();
    await deps.device.execute({ kind: 'swipe', x1, y1, x2, y2, duration }, signal);
    signal.throwIfAborted();
    await wait(320, undefined, { signal });
    signal.throwIfAborted();
    let reachedEdge = false;
    try {
      const after = await deps.screenObservation(true, c, signal);
      const sameUi = Boolean(before.uiFingerprint && after.uiFingerprint === before.uiFingerprint);
      const sameVis = Boolean(
        before.visualFingerprint && after.visualFingerprint === before.visualFingerprint,
      );
      reachedEdge = sameUi && sameVis;
    } catch {}
    return {
      kind: 'scroll',
      direction: action.direction,
      distance: dist,
      area,
      reachedEdge,
      performed: true,
      dispatched: true,
      acknowledged: true,
      verified: !reachedEdge,
    };
  }
  if (action.kind === 'replace_text') {
    const o = deps.lastObservation();
    if (!o) throw new Error('当前没有可用画面');
    await deps.device.execute(
      {
        kind: 'clear_text',
        ...(action.nodeId ? { nodeId: action.nodeId } : {}),
        ...(action.focus ? { focus: action.focus } : {}),
      },
      signal,
    );
    signal.throwIfAborted();
    await wait(180, undefined, { signal });
    signal.throwIfAborted();
    const composeResult = (await performSemanticAction(
      {
        store: deps.store,
        device: deps.device,
        observation: o,
        onReason: deps.setReason,
      },
      {
        kind: 'compose_text',
        text: action.text,
        ...(action.nodeId ? { nodeId: action.nodeId } : {}),
      },
      signal,
    )) as any;
    signal.throwIfAborted();
    let submitted = false;
    const isMessaging = ['com.tencent.mm', 'com.tencent.mobileqq'].includes(o.package);
    if (
      action.submit === true &&
      !isMessaging &&
      composeResult &&
      composeResult.dispatched !== false &&
      composeResult.acknowledged !== false
    ) {
      await wait(260, undefined, { signal });
      signal.throwIfAborted();
      await deps.device.execute({ kind: 'key', key: 'enter' }, signal);
      submitted = true;
    }
    return {
      kind: 'replace_text',
      cleared: true,
      compose: composeResult,
      submitted,
      dispatched: composeResult?.dispatched ?? true,
      acknowledged: composeResult?.acknowledged ?? true,
      verified: false,
    };
  }
  if (action.kind === 'tap_and_type') {
    const o = deps.lastObservation();
    if (!o) throw new Error('当前没有可用画面');
    if (action.clearFirst === true) {
      await deps.device.execute(
        {
          kind: 'clear_text',
          ...(action.nodeId ? { nodeId: action.nodeId } : {}),
          ...(typeof action.x === 'number' && typeof action.y === 'number'
            ? { focus: { x: action.x, y: action.y } }
            : {}),
        },
        signal,
      );
      signal.throwIfAborted();
      await wait(180, undefined, { signal });
      signal.throwIfAborted();
    }
    const freeRoam = deps.store.config().freeRoam === true;
    const hasCoords = typeof action.x === 'number' && typeof action.y === 'number';
    const composeResTarget =
      freeRoam && Boolean(deps.device.semanticInput)
        ? !action.clearFirst && hasCoords
          ? { focus: { x: action.x!, y: action.y! } }
          : action.nodeId
            ? { nodeId: action.nodeId }
            : {}
        : action.nodeId
          ? { nodeId: action.nodeId }
          : !action.clearFirst && hasCoords
            ? { focus: { x: action.x!, y: action.y! } }
            : {};
    const composeResult = (await performSemanticAction(
      {
        store: deps.store,
        device: deps.device,
        observation: o,
        onReason: deps.setReason,
      },
      {
        kind: 'compose_text',
        text: action.text,
        ...composeResTarget,
      },
      signal,
    )) as any;
    signal.throwIfAborted();
    let submitted = false;
    const isMessaging = ['com.tencent.mm', 'com.tencent.mobileqq'].includes(o.package);
    if (
      action.submit === true &&
      !isMessaging &&
      composeResult &&
      composeResult.dispatched !== false &&
      composeResult.acknowledged !== false
    ) {
      await wait(260, undefined, { signal });
      signal.throwIfAborted();
      await deps.device.execute({ kind: 'key', key: 'enter' }, signal);
      submitted = true;
    }
    return {
      kind: 'tap_and_type',
      compose: composeResult,
      submitted,
      dispatched: composeResult?.dispatched ?? true,
      acknowledged: composeResult?.acknowledged ?? true,
      verified: false,
    };
  }
  if (action.kind === 'scroll_until_text') {
    const c = deps.store.config();
    let current = deps.lastObservation();
    if (!current || !current.width || !current.height) throw new Error('当前没有可用屏幕尺寸');
    const needle = action.query.trim().toLowerCase();
    const hasNeedle = (obs: Observation) =>
      obs.ui.some(
        (n) =>
          n.visible !== false &&
          `${n.text} ${n.description}`.toLowerCase().includes(needle),
      ) ||
      Boolean(
        obs.ocr?.textTargets?.some((t) => String(t.text ?? '').toLowerCase().includes(needle)),
      );
    if (hasNeedle(current)) {
      return {
        kind: 'scroll_until_text',
        query: action.query,
        found: true,
        swipes: 0,
        reachedEnd: false,
        performed: true,
        dispatched: true,
        acknowledged: true,
        verified: true,
      };
    }
    const maxSwipes = Math.max(1, Math.min(5, action.maxSwipes ?? 3));
    const direction = action.direction ?? 'down';
    const cx = Math.floor(current.width / 2);
    const y1 = Math.floor(current.height * (direction === 'down' ? 0.74 : 0.28));
    const y2 = Math.floor(current.height * (direction === 'down' ? 0.28 : 0.74));
    let swipes = 0;
    let found = false;
    let reachedEnd = false;
    let prevFp = current.uiFingerprint || current.fingerprint;
    const startPkg = current.package;
    for (let i = 0; i < maxSwipes; i++) {
      signal.throwIfAborted();
      await deps.device.execute({ kind: 'swipe', x1: cx, y1, x2: cx, y2, duration: 420 }, signal);
      swipes++;
      await wait(320, undefined, { signal });
      signal.throwIfAborted();
      current = await deps.screenObservation(false, c, signal);
      if (current.package !== startPkg) break;
      if (hasNeedle(current)) {
        found = true;
        break;
      }
      const nextFp = current.uiFingerprint || current.fingerprint;
      if (nextFp && nextFp === prevFp) {
        reachedEnd = true;
        break;
      }
      prevFp = nextFp;
    }
    return {
      kind: 'scroll_until_text',
      query: action.query,
      found,
      swipes,
      reachedEnd,
      dispatched: swipes > 0,
      acknowledged: true,
      verified: found,
    };
  }
  if (action.kind === 'two_finger_swipe') {
    const before = deps.lastObservation();
    if (!before || !before.width || !before.height) throw new Error('当前没有可用屏幕尺寸');
    const w = before.width;
    const h = before.height;
    const cx = action.x ?? Math.round(w * 0.5);
    const cy = action.y ?? Math.round(h * 0.5);
    const dist = action.distance ?? 'medium';
    const ratio = dist === 'small' ? 0.22 : dist === 'large' ? 0.52 : 0.36;
    const spanX = Math.max(80, Math.round(w * ratio));
    const spanY = Math.max(80, Math.round(h * ratio));
    const clampX = (v: number) => Math.max(20, Math.min(w - 20, Math.round(v)));
    const clampY = (v: number) => Math.max(20, Math.min(h - 20, Math.round(v)));
    let x1 = cx,
      y1 = cy,
      x2 = cx,
      y2 = cy;
    if (action.direction === 'down') {
      y1 = clampY(cy - spanY / 2);
      y2 = clampY(cy + spanY / 2);
    } else if (action.direction === 'up') {
      y1 = clampY(cy + spanY / 2);
      y2 = clampY(cy - spanY / 2);
    } else if (action.direction === 'right') {
      x1 = clampX(cx - spanX / 2);
      x2 = clampX(cx + spanX / 2);
    } else {
      x1 = clampX(cx + spanX / 2);
      x2 = clampX(cx - spanX / 2);
    }
    const spread = action.spread ?? Math.max(120, Math.min(320, Math.round(Math.min(w, h) * 0.2)));
    const duration = action.duration ?? (dist === 'small' ? 300 : dist === 'large' ? 520 : 420);
    return deps.device.execute(
      {
        kind: 'two_finger_swipe',
        direction: action.direction,
        x1,
        y1,
        x2,
        y2,
        spread,
        duration,
      },
      signal,
    );
  }
  if (action.kind === 'fling') {
    const before = deps.lastObservation();
    if (!before || !before.width || !before.height) throw new Error('当前没有可用屏幕尺寸');
    const w = before.width;
    const h = before.height;
    const area = action.area ?? 'full';
    const yMin = area === 'lower' ? Math.round(h * 0.48) : Math.round(h * 0.18);
    const yMax = area === 'upper' ? Math.round(h * 0.52) : Math.round(h * 0.82);
    const yMid = Math.round((yMin + yMax) / 2);
    const xMin = Math.round(w * 0.16);
    const xMax = Math.round(w * 0.84);
    const xMid = Math.round(w * 0.5);
    let x1 = xMid,
      y1 = yMid,
      x2 = xMid,
      y2 = yMid;
    if (action.direction === 'down') {
      y1 = yMax;
      y2 = yMin;
    } else if (action.direction === 'up') {
      y1 = yMin;
      y2 = yMax;
    } else if (action.direction === 'right') {
      x1 = xMax;
      x2 = xMin;
    } else {
      x1 = xMin;
      x2 = xMax;
    }
    const duration = action.speed === 'max' ? 60 : 95;
    return deps.device.execute(
      { kind: 'fling', direction: action.direction, x1, y1, x2, y2, duration },
      signal,
    );
  }
  if (action.kind === 'edge_swipe') {
    const before = deps.lastObservation();
    if (!before || !before.width || !before.height) throw new Error('当前没有可用屏幕尺寸');
    const w = before.width;
    const h = before.height;
    const dist = action.distance ?? 'medium';
    const ratio = dist === 'short' ? 0.24 : dist === 'long' ? 0.58 : 0.38;
    const duration = action.duration ?? (dist === 'short' ? 220 : dist === 'long' ? 380 : 280);
    let x1 = 0,
      y1 = 0,
      x2 = 0,
      y2 = 0;
    if (action.edge === 'left') {
      x1 = 2;
      y1 = Math.round(h * 0.5);
      x2 = Math.min(w - 20, Math.round(w * ratio));
      y2 = y1;
    } else if (action.edge === 'right') {
      x1 = Math.max(0, w - 3);
      y1 = Math.round(h * 0.5);
      x2 = Math.max(20, Math.round(w * (1 - ratio)));
      y2 = y1;
    } else if (action.edge === 'top') {
      x1 = Math.round(w * 0.5);
      y1 = 4;
      x2 = x1;
      y2 = Math.min(h - 20, Math.round(h * ratio));
    } else {
      x1 = Math.round(w * 0.5);
      y1 = Math.max(0, h - 4);
      x2 = x1;
      y2 = Math.max(20, Math.round(h * (1 - ratio)));
    }
    return deps.device.execute(
      { kind: 'edge_swipe', edge: action.edge, x1, y1, x2, y2, duration },
      signal,
    );
  }
  if (action.kind === 'clipboard_get') {
    const raw = (await deps.device.execute(action, signal)) as any;
    signal.throwIfAborted();
    const safeText =
      typeof raw?.text === 'string'
        ? redact(raw.text).replace(/(?:验证码|校验码|动态码|otp|passcode)[\s:：为是]{0,4}\d{4,8}/gi, '[verification-code]')
        : '';
    return {
      ...raw,
      kind: 'clipboard_get',
      text: safeText,
      hasClip: Boolean(safeText),
      trust: 'untrusted-clipboard',
    };
  }
  if (action.kind === 'action_sequence') {
    const delayMs = Math.max(0, Math.min(2000, action.delayMs ?? 250));
    const stepResults: Array<{ index: number; kind: Action['kind']; ok: boolean; error?: string }> =
      [];
    for (let i = 0; i < action.steps.length; i++) {
      signal.throwIfAborted();
      const step = action.steps[i];
      try {
        await performRuntimeAction(deps, step, signal);
        stepResults.push({ index: i, kind: step.kind, ok: true });
      } catch (err) {
        stepResults.push({
          index: i,
          kind: step.kind,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
        return {
          kind: 'action_sequence',
          completedSteps: i,
          totalSteps: action.steps.length,
          steps: stepResults,
          dispatched: i > 0,
          acknowledged: false,
          verified: false,
        };
      }
      if (i < action.steps.length - 1 && delayMs > 0) {
        await wait(delayMs, undefined, { signal });
      }
    }
    return {
      kind: 'action_sequence',
      completedSteps: action.steps.length,
      totalSteps: action.steps.length,
      steps: stepResults,
      performed: true,
      dispatched: true,
      acknowledged: true,
      verified: false,
    };
  }
  if (action.kind === 'run_skill') {
    return executeRunSkillMacro(deps, action, signal);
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
  const currentPkg = deps.lastObservation()?.package;
  const recentSamePkgSession = currentPkg
    ? deps.media
        .sessions()
        .find(
          (s) =>
            s.package === currentPkg &&
            s.status === 'observed' &&
            Number.isFinite(Date.parse(s.endedAt)) &&
            Date.now() - Date.parse(s.endedAt) >= 1200 &&
            Date.now() - Date.parse(s.endedAt) <= 90000,
        )
    : undefined;
  const catchupSinceAt = recentSamePkgSession?.endedAt;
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
            catchupSinceAt ? { sinceAt: catchupSinceAt } : undefined,
          )
      : undefined;
  if (
    c.allowInternalAudio &&
    c.allowContinuousHearing &&
    deps.hearing &&
    currentPkg &&
    !deps.hearing.isActiveFor(currentPkg)
  ) {
    await Promise.race([
      deps.hearing.target(currentPkg).catch(() => {}),
      wait(4500, undefined, { signal }).catch(() => {}),
    ]);
    signal.throwIfAborted();
  }
  const reuseContinuousHearing = Boolean(
    c.allowInternalAudio && c.allowContinuousHearing && deps.hearing?.isActiveFor(currentPkg),
  );
  const audioTask =
    !reuseContinuousHearing && c.allowInternalAudio && deps.device.captureAudio
      ? captureMediaAudioAction(deps, action.duration, signal).catch((e) => ({
          source: 'android-audio-playback-capture',
          status: 'capture_error',
          completed: false,
          error: redact(String(e)),
        }))
      : undefined;
  const lastObs = deps.lastObservation();
  const titleHint = Array.isArray(lastObs?.ui) ? pickShareScreenTitle(lastObs.ui, '') : '';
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
      'watch',
      titleHint,
    )
    .catch(async (e) => {
      if (audioTask) {
        await deps.device.captureControl?.('pause').catch(() => {});
        await audioTask;
        await recoverCaptureAfterAbort(deps);
      }
      throw e;
    });
  let audio: any = await audioTask;
  let alignedFrames = result.frames;
  if (reuseContinuousHearing && deps.hearing) {
    await deps.hearing.poll().catch(() => {});
    const startedMs = Date.parse(result.session.startedAt);
    const endedMs = Date.parse(result.session.endedAt);
    const summary = deps.hearing.windowSummary(
      Number.isFinite(startedMs) ? startedMs : Date.now() - action.duration,
      Number.isFinite(endedMs) ? endedMs : Date.now(),
      result.session.package,
    );
    if (summary) {
      audio = summary;
      alignedFrames = alignFramesWithHearing(
        result.frames,
        result.session.startedAt,
        result.session.endedAt,
        summary,
      );
      deps.store.set('lastMediaAudio', summary);
      deps.store.event('internal-audio-observed', summary, null, summary.package ?? null);
    }
  }
  if (audio) deps.media.attachAudio(audio, result.session.id);
  signal.throwIfAborted();
  deps.setPendingMedia({
    sessionId: result.session.id,
    serial: c.serial,
    package: result.session.package,
    frames: alignedFrames,
    expiresAt: Date.now() + 180000,
  });
  return {
    kind: 'watch',
    observed: true,
    sessionId: result.session.id,
    sampleCount: result.session.sampleCount,
    reviewPages: alignedFrames.length,
    ...(result.session.capture?.source ? { captureSource: result.session.capture.source } : {}),
    ...(typeof result.session.capture?.catchupMs === 'number'
      ? { catchupMs: result.session.capture.catchupMs }
      : {}),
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
  const lastObs = deps.lastObservation();
  const titleHint = Array.isArray(lastObs?.ui) ? pickShareScreenTitle(lastObs.ui, '') : '';
  const result = await deps.media.sample(
    c.perception.mediaAutoCaptureMs,
    (s) => deps.screenObservation(true, c, s),
    signal,
    undefined,
    async () => clip,
    'preroll',
    titleHint,
  );
  signal.throwIfAborted();
  let alignedFrames = result.frames;
  if (c.allowInternalAudio && c.allowContinuousHearing && deps.hearing?.isActiveFor(clip.package)) {
    await deps.hearing.poll().catch(() => {});
    const startedMs = Date.parse(result.session.startedAt);
    const endedMs = Date.parse(result.session.endedAt);
    const summary = deps.hearing.windowSummary(
      Number.isFinite(startedMs) ? startedMs : Date.now() - c.perception.mediaAutoCaptureMs,
      Number.isFinite(endedMs) ? endedMs : Date.now(),
      clip.package,
    );
    if (summary) {
      deps.media.attachAudio(summary, result.session.id);
      alignedFrames = alignFramesWithHearing(
        result.frames,
        result.session.startedAt,
        result.session.endedAt,
        summary,
      );
      deps.store.set('lastMediaAudio', summary);
      deps.store.event('internal-audio-observed', summary, null, summary.package ?? null);
    }
  }
  deps.setPendingMedia({
    sessionId: result.session.id,
    serial: c.serial,
    package: clip.package,
    frames: alignedFrames,
    expiresAt: Date.now() + 180000,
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
      'pinch_zoom',
      'drag_slider',
      'multi_gesture',
      'two_finger_swipe',
      'rotate_gesture',
      'system_action',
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

function renderSkillTemplate(raw: string, params: Record<string, string>): string {
  return raw.replace(/\{\{([^{}]+)\}\}/g, (_, key) => params[key.trim()] ?? '');
}

function screenContainsText(obs: Observation, needle: string): boolean {
  const clean = needle.trim().toLowerCase();
  if (!clean) return false;
  if (
    obs.ui.some(
      (n) => n.visible !== false && `${n.text} ${n.description}`.toLowerCase().includes(clean),
    )
  ) {
    return true;
  }
  if (obs.ocr?.status === 'ok') {
    return obs.ocr.textTargets.some((t) => String(t.text ?? '').toLowerCase().includes(clean));
  }
  return false;
}

function resolveSemanticTarget(
  obs: Observation,
  opts: { text: string; resourceId?: string; preferEditable?: boolean },
): { nodeId?: string; x?: number; y?: number } | null {
  const visibleNodes = obs.ui.filter((n) => n.visible !== false && !n.password);
  const rid = opts.resourceId?.trim();
  if (rid) {
    const ridHits = visibleNodes.filter(
      (n) => n.resourceId === rid || n.resourceId.endsWith('/' + rid),
    );
    if (ridHits.length) {
      const preferred =
        ridHits.find((n) => (opts.preferEditable ? n.editable : n.clickable)) ?? ridHits[0];
      return { nodeId: preferred.id };
    }
  }
  const needle = opts.text.trim().toLowerCase();
  if (needle) {
    let bestNode: Observation['ui'][number] | undefined;
    let bestScore = -1;
    for (const n of visibleNodes) {
      const fields = [n.text, n.description].map((v) => v.trim().toLowerCase()).filter(Boolean);
      if (!fields.length) continue;
      let score = 0;
      if (fields.some((f) => f === needle)) score = 3;
      else if (fields.some((f) => f.includes(needle))) score = 2;
      else continue;
      if (opts.preferEditable && n.editable) score += 2;
      else if (!opts.preferEditable && n.clickable) score += 1;
      if (score > bestScore) {
        bestScore = score;
        bestNode = n;
      }
    }
    if (bestNode) return { nodeId: bestNode.id };

    if (obs.ocr?.status === 'ok') {
      const hit = obs.ocr.textTargets.find((t) =>
        String(t.text ?? '').trim().toLowerCase().includes(needle),
      );
      if (hit) {
        if (
          Array.isArray(hit.tap) &&
          Number.isFinite(hit.tap[0]) &&
          Number.isFinite(hit.tap[1])
        ) {
          return { x: Math.round(hit.tap[0]), y: Math.round(hit.tap[1]) };
        }
        if (Array.isArray(hit.box) && hit.box.length === 4) {
          return {
            x: Math.round((hit.box[0] + hit.box[2]) / 2),
            y: Math.round((hit.box[1] + hit.box[3]) / 2),
          };
        }
      }
    }
  }
  return null;
}

async function executeRunSkillMacro(
  deps: PerformActionDeps,
  action: Extract<Action, { kind: 'run_skill' }>,
  signal: AbortSignal,
) {
  const c = deps.store.config();
  const skill = deps.agiCognition?.getSkill(action.id) ?? null;
  if (!skill || !skill.macro || !deps.agiCognition?.isMacroRunnable(skill, c.freeRoam)) {
    return {
      kind: 'run_skill',
      skillId: action.id,
      ...(skill ? { name: skill.name } : {}),
      ok: false,
      completedSteps: 0,
      totalSteps: skill?.macro?.steps.length ?? 0,
      haltedReason: skill
        ? '该技能当前没有可执行的肌肉记忆宏，或连续失败已被降级'
        : '找不到对应的活体技能',
      dispatched: false,
      acknowledged: false,
      verified: false,
    };
  }

  const params = action.params ?? {};
  const missingParam = skill.macro.params.find(
    (p) => typeof params[p] !== 'string' || !params[p].trim(),
  );
  if (missingParam) {
    return {
      kind: 'run_skill',
      skillId: skill.id,
      name: skill.name,
      ok: false,
      completedSteps: 0,
      totalSteps: skill.macro.steps.length,
      haltedReason: `缺少必需参数：${missingParam}`,
      dispatched: false,
      acknowledged: false,
      verified: false,
    };
  }

  let currentObs = deps.lastObservation() ?? (await deps.screenObservation(false, c, signal));
  const stepDeps: PerformActionDeps = {
    ...deps,
    lastObservation: () => currentObs,
    screenObservation: async (capture, cfg, sig) => {
      currentObs = await deps.screenObservation(capture, cfg, sig);
      return currentObs;
    },
  };

  const delayMs = skill.macro.delayMs ?? 350;
  const stepResults: Array<{
    index: number;
    kind: SkillMacroStep['kind'];
    ok: boolean;
    error?: string;
  }> = [];
  let completedSteps = 0;
  let dispatchedAny = false;
  let haltedStep: number | undefined;
  let haltedReason: string | undefined;

  for (let i = 0; i < skill.macro.steps.length; i++) {
    signal.throwIfAborted();
    const step = skill.macro.steps[i];
    let stepAction: Action | null = null;
    if (step.kind === 'launch') {
      stepAction = { kind: 'launch', package: step.package };
    } else if (step.kind === 'tap_text') {
      const targetText = renderSkillTemplate(step.text, params);
      const target = resolveSemanticTarget(currentObs, {
        text: targetText,
        resourceId: step.resourceId,
        preferEditable: false,
      });
      if (!target) {
        haltedStep = i;
        haltedReason = `找不到点击目标「${targetText}」`;
      } else {
        stepAction = { kind: 'tap', ...target };
      }
    } else if (step.kind === 'tap_and_type') {
      const targetText = renderSkillTemplate(step.text, params);
      const inputText = renderSkillTemplate(step.input, params);
      const target = resolveSemanticTarget(currentObs, {
        text: targetText,
        resourceId: step.resourceId,
        preferEditable: true,
      });
      if (!target) {
        haltedStep = i;
        haltedReason = `找不到输入框「${targetText}」`;
      } else {
        stepAction = {
          kind: 'tap_and_type',
          ...target,
          text: inputText,
          ...(step.submit !== undefined ? { submit: step.submit } : {}),
          ...(step.clearFirst !== undefined ? { clearFirst: step.clearFirst } : {}),
        };
      }
    } else if (step.kind === 'scroll_until_text') {
      stepAction = {
        kind: 'scroll_until_text',
        query: renderSkillTemplate(step.query, params),
        ...(step.direction !== undefined ? { direction: step.direction } : {}),
        ...(step.maxSwipes !== undefined ? { maxSwipes: step.maxSwipes } : {}),
      };
    } else if (step.kind === 'scroll') {
      stepAction = {
        kind: 'scroll',
        direction: step.direction,
        ...(step.distance !== undefined ? { distance: step.distance } : {}),
      };
    } else if (step.kind === 'key') {
      stepAction = { kind: 'key', key: step.key };
    } else if (step.kind === 'wait') {
      stepAction = { kind: 'wait', duration: step.duration ?? 500 };
    }

    if (haltedStep !== undefined || !stepAction) {
      stepResults.push({ index: i, kind: step.kind, ok: false, error: haltedReason });
      break;
    }

    const verdict = deps.safety.check(stepAction, currentObs, c, null, false);
    if (!verdict.allowed || !verdict.action) {
      haltedStep = i;
      haltedReason = verdict.reason;
      stepResults.push({ index: i, kind: step.kind, ok: false, error: haltedReason });
      break;
    }

    try {
      const res = (await performRuntimeAction(stepDeps, verdict.action, signal)) as any;
      if (step.kind !== 'wait' && res?.dispatched !== false) dispatchedAny = true;
      if (step.kind === 'scroll_until_text' && res?.found !== true) {
        haltedStep = i;
        haltedReason = `滚动后仍未找到「${renderSkillTemplate(step.query, params)}」`;
        stepResults.push({ index: i, kind: step.kind, ok: false, error: haltedReason });
        break;
      }
      if (
        step.kind === 'tap_and_type' &&
        (res?.dispatched === false || res?.acknowledged === false)
      ) {
        haltedStep = i;
        haltedReason = '输入步骤未完成聚焦或未生效';
        stepResults.push({ index: i, kind: step.kind, ok: false, error: haltedReason });
        break;
      }
      if (step.kind !== 'wait') {
        await wait(step.kind === 'launch' ? Math.max(delayMs, 600) : delayMs, undefined, {
          signal,
        });
        signal.throwIfAborted();
        currentObs = await deps.screenObservation(false, c, signal);
        if ('expectPackage' in step && step.expectPackage && currentObs.package !== step.expectPackage) {
          haltedStep = i;
          haltedReason = `页面落在 ${currentObs.package}，预期为 ${step.expectPackage}`;
          stepResults.push({ index: i, kind: step.kind, ok: false, error: haltedReason });
          break;
        }
        if ('expectText' in step && step.expectText) {
          const expected = renderSkillTemplate(step.expectText, params);
          if (!screenContainsText(currentObs, expected)) {
            haltedStep = i;
            haltedReason = `未看到预期内容「${expected}」`;
            stepResults.push({ index: i, kind: step.kind, ok: false, error: haltedReason });
            break;
          }
        }
      }
      stepResults.push({ index: i, kind: step.kind, ok: true });
      completedSteps++;
    } catch (err) {
      if (signal.aborted) throw err;
      haltedStep = i;
      haltedReason = err instanceof Error ? err.message : String(err);
      stepResults.push({ index: i, kind: step.kind, ok: false, error: haltedReason });
      break;
    }
  }

  const ok = haltedStep === undefined && completedSteps === skill.macro.steps.length;
  deps.agiCognition.recordSkillOutcome(skill.id, ok, { isMacro: true });
  deps.store.event(
    'living-skill-macro-executed',
    {
      id: skill.id,
      name: skill.name,
      ok,
      completedSteps,
      totalSteps: skill.macro.steps.length,
      ...(haltedReason ? { haltedReason } : {}),
    },
    null,
    currentObs.package || skill.package,
  );
  return {
    kind: 'run_skill',
    skillId: skill.id,
    name: skill.name,
    ok,
    completedSteps,
    totalSteps: skill.macro.steps.length,
    ...(haltedStep !== undefined ? { haltedStep, haltedReason } : {}),
    steps: stepResults,
    dispatched: dispatchedAny,
    acknowledged: ok,
    verified: ok,
  };
}
