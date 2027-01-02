import { traceStage } from './execution-trace.js';
import type { TimedFrame } from './media.js';
import { memoryMetric } from './memory-records.js';
import { ModelCallError, type GenerationInput } from './model.js';
import type { ModelPort } from './runtime-ports.js';
import type { Store } from './store.js';
import type { Config, Selection } from './types.js';

const FALLBACK_TIMEOUT_THRESHOLD = 2;
const FALLBACK_COOLDOWN_MS = 5 * 60_000;

interface ModelTimeoutHealth {
  consecutiveTimeouts: number;
  cooldownUntil: number;
}

const modelHealthByStore = new WeakMap<Store, Map<string, ModelTimeoutHealth>>();

function getHealthMap(store: Store): Map<string, ModelTimeoutHealth> {
  let map = modelHealthByStore.get(store);
  if (!map) {
    map = new Map();
    modelHealthByStore.set(store, map);
  }
  return map;
}

function selectionKey(sel: Selection): string {
  return `${sel.provider}::${sel.model}`;
}

function isTransientTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = err instanceof ModelCallError ? err.code : String((err as any).code ?? '');
  if (code === 'QUOTA_EXCEEDED' || code === 'ABORTED') return false;
  if (code === 'MODEL_TIMEOUT') return true;
  const msg = String((err as any).message ?? '');
  return (
    (code === 'MODEL_CONNECTION_ERROR' || code === 'SUBSCRIPTION_REQUEST_FAILED') &&
    /超时|timeout|500|502|503|504|upstream error/i.test(msg)
  );
}

async function resolveFallbackSelection(
  primary: Selection,
  c: Config,
  model: ModelPort,
  needsVision: boolean,
): Promise<Selection | null> {
  const candidates: Selection[] = [];
  for (const cand of [c.models.planning, c.models.vision, c.models.summary]) {
    if (!cand) continue;
    if (cand.provider === primary.provider && cand.model === primary.model) continue;
    if (candidates.some((x) => x.provider === cand.provider && x.model === cand.model)) continue;
    candidates.push(cand);
  }
  for (const cand of candidates) {
    if (!needsVision) return cand;
    try {
      const ok = await model.visionReady?.(cand);
      if (ok) return cand;
    } catch {}
  }
  return null;
}

export interface DecisionModelRequest {
  prompt: string;
  conversationHistory?: GenerationInput['conversationHistory'];
  config: Config;
  signal: AbortSignal;
  formatCorrection?: string;
  screenshot?: string;
  summary?: boolean;
  temperature?: number;
  frames?: TimedFrame[];
  attachmentImages?: { ref: string; label: string; png: string }[];
  audioClips?: GenerationInput['audioClips'];
  previewCrop?: GenerationInput['previewCrop'];
  zoomCrop?: GenerationInput['zoomCrop'];
  onEarlyAction?: GenerationInput['onEarlyAction'];
  lowReasoning?: boolean;
  timeoutMs?: number;
}

export async function requestDecisionModel(
  store: Store,
  model: ModelPort,
  {
    prompt,
    conversationHistory,
    config: c,
    signal,
    formatCorrection = '',
    screenshot,
    summary = false,
    temperature,
    frames,
    attachmentImages,
    audioClips,
    previewCrop,
    zoomCrop,
    onEarlyAction,
    lowReasoning,
    timeoutMs,
  }: DecisionModelRequest,
) {
  const primarySelection = summary
    ? (c.models.summary ?? c.models.planning)
    : screenshot || frames?.length || attachmentImages?.length
      ? (c.models.vision ?? c.models.planning)
      : c.models.planning;
  if (!primarySelection) throw new Error('未选择模型');
  const needsVision = Boolean(screenshot || frames?.length || attachmentImages?.length);
  const healthMap = getHealthMap(store);
  const primaryKey = selectionKey(primarySelection);
  const primaryHealth = healthMap.get(primaryKey);
  let selection = primarySelection;
  let usingFallback = false;
  if (
    !summary &&
    !previewCrop &&
    c.freeRoam &&
    primaryHealth &&
    primaryHealth.cooldownUntil > Date.now()
  ) {
    const alt = await resolveFallbackSelection(primarySelection, c, model, needsVision);
    if (alt) {
      selection = alt;
      usingFallback = true;
    }
  }
  const modelStarted = performance.now();
  const actualPrompt =
    !summary && formatCorrection
      ? prompt +
        '\n上一次决策输出格式无效。原因：' +
        formatCorrection +
        '。请只返回一个完整JSON对象，不输出工具协议、前后说明或截断内容；只能依据本轮新观察决策，不重放旧动作。'
      : prompt;
  const maxOutputTokens = previewCrop ? 4096 : 8000;
  const historyBytes = (conversationHistory ?? []).reduce(
    (sum, m) => sum + new TextEncoder().encode(m.content).length,
    0,
  );
  const reservation = store.reserve(
    new TextEncoder().encode(actualPrompt).length +
      historyBytes +
      ((screenshot ? 1 : 0) +
        (frames?.length ?? 0) +
        (attachmentImages?.length ?? 0) +
        (previewCrop ? 1 : 0)) *
        16000 +
      1024,
    maxOutputTokens,
    c,
    { purpose: summary ? 'summary' : 'decision', provider: selection.provider, model: selection.model },
  );
  traceStage('model-input', {
    selection,
    promptChars: actualPrompt.length,
    promptBytes: new TextEncoder().encode(actualPrompt).length,
    historyTurns: conversationHistory?.length ?? 0,
    historyBytes,
    currentImages: screenshot ? 1 : 0,
    historyFrames: frames?.length ?? 0,
    attachmentImages: attachmentImages?.length ?? 0,
    audioClips: audioClips?.length ?? 0,
    previewImages: previewCrop ? 1 : 0,
    zoomImages: zoomCrop ? 1 : 0,
    summary,
  });
  try {
    const effectiveTimeoutMs =
      typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs >= 5000
        ? Math.round(timeoutMs)
        : !summary && !previewCrop && c.freeRoam
          ? frames?.length || attachmentImages?.length
            ? 120_000
            : 75_000
          : undefined;
    const r = await model.generate({
      selection,
      prompt: actualPrompt,
      ...(conversationHistory?.length ? { conversationHistory } : {}),
      screenshot,
      frames,
      attachmentImages,
      audioClips,
      previewCrop,
      zoomCrop,
      maxOutputTokens,
      ...(typeof temperature === 'number' ? { temperature } : {}),
      signal,
      jsonOnly: !summary,
      ...(!summary && !previewCrop ? { stream: true } : {}),
      ...(!summary && !previewCrop && onEarlyAction ? { onEarlyAction } : {}),
      ...(previewCrop || lowReasoning ? { lowReasoning: true } : {}),
      ...(effectiveTimeoutMs !== undefined ? { timeoutMs: effectiveTimeoutMs } : {}),
    });
    store.settle(reservation, r.inputTokens, r.outputTokens, r.usageKnown, c, r);
    if (!summary && !previewCrop) {
      const cur = healthMap.get(selectionKey(selection));
      if (cur) {
        cur.consecutiveTimeouts = 0;
        if (!usingFallback) cur.cooldownUntil = 0;
      }
    }
    memoryMetric(
      store,
      summary ? 'maintenance-model' : 'decision-model',
      modelStarted,
      1,
      actualPrompt.length,
      false,
      r,
    );
    return r.text;
  } catch (e) {
    const usage =
      e && typeof e === 'object' && 'usage' in e && e.usage && typeof e.usage === 'object'
        ? (e.usage as {
            inputTokens?: unknown;
            outputTokens?: unknown;
            usageKnown?: unknown;
            cachedInputTokens?: number;
            cacheWriteInputTokens?: number;
            reasoningOutputTokens?: number;
          })
        : undefined;
    const known =
      usage?.usageKnown === true &&
      typeof usage.inputTokens === 'number' &&
      Number.isFinite(usage.inputTokens) &&
      usage.inputTokens >= 0 &&
      typeof usage.outputTokens === 'number' &&
      Number.isFinite(usage.outputTokens) &&
      usage.outputTokens >= 0;
    store.settle(
      reservation,
      known ? (usage!.inputTokens as number) : 0,
      known ? (usage!.outputTokens as number) : 0,
      known,
      c,
      {
        cachedInputTokens: usage?.cachedInputTokens,
        cacheWriteInputTokens: usage?.cacheWriteInputTokens,
        reasoningOutputTokens: usage?.reasoningOutputTokens,
      },
    );
    if (!summary && !previewCrop && c.freeRoam && isTransientTimeoutError(e)) {
      const key = selectionKey(selection);
      const entry = healthMap.get(key) ?? { consecutiveTimeouts: 0, cooldownUntil: 0 };
      entry.consecutiveTimeouts += 1;
      if (!usingFallback && entry.consecutiveTimeouts >= FALLBACK_TIMEOUT_THRESHOLD) {
        const alt = await resolveFallbackSelection(primarySelection, c, model, needsVision);
        if (alt) {
          entry.cooldownUntil = Date.now() + FALLBACK_COOLDOWN_MS;
          store.event('model-timeout-fallback', {
            from: primarySelection,
            to: alt,
            consecutiveTimeouts: entry.consecutiveTimeouts,
            cooldownMs: FALLBACK_COOLDOWN_MS,
          });
        }
      }
      healthMap.set(key, entry);
    }
    memoryMetric(
      store,
      summary ? 'maintenance-model-failed' : 'decision-model-failed',
      modelStarted,
      1,
      actualPrompt.length,
      false,
      {
        inputTokens: known ? (usage!.inputTokens as number) : 0,
        outputTokens: known ? (usage!.outputTokens as number) : 0,
        usageKnown: known,
      },
    );
    throw e;
  }
}
