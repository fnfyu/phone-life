import { traceStage } from './execution-trace.js';
import type { TimedFrame } from './media.js';
import { memoryMetric } from './memory-records.js';
import type { GenerationInput } from './model.js';
import type { ModelPort } from './runtime-ports.js';
import type { Store } from './store.js';
import type { Config } from './types.js';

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
  }: DecisionModelRequest,
) {
  const selection = summary
    ? (c.models.summary ?? c.models.planning)
    : screenshot || frames?.length || attachmentImages?.length
      ? (c.models.vision ?? c.models.planning)
      : c.models.planning;
  if (!selection) throw new Error('未选择模型');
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
      ...(previewCrop ? { lowReasoning: true } : {}),
    });
    store.settle(reservation, r.inputTokens, r.outputTokens, r.usageKnown, c, r);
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
