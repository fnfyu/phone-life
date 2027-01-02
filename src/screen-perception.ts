import { traceStage } from './execution-trace.js';
import type { Action, Config, Observation } from './types.js';
import type { Store } from './store.js';
import { createHash } from 'node:crypto';
import {
  ScreenTargetResolver,
  decodeVisualTargets,
  type TargetDependencies,
} from './screen-target.js';
import type {
  PerceptionMetrics,
  TargetResolution,
  SemanticTarget,
  RectPx,
  ScreenOcr,
} from './screen-types.js';
export interface ScreenDevice {
  screenOcr?: (o: Observation, region?: RectPx, signal?: AbortSignal) => Promise<ScreenOcr>;
  perceptionStatus?: (signal?: AbortSignal) => Promise<any>;
}
const initial = (): PerceptionMetrics => ({
  observations: 0,
  resolutions: 0,
  resolved: 0,
  ambiguous: 0,
  stale: 0,
  unresolved: 0,
  ocrCalls: 0,
  ocrHits: 0,
  visionCalls: 0,
  clicks: 0,
  acknowledged: 0,
  unknown: 0,
  verified: 0,
});
/** The one Runtime's read-only preparation/diagnostic module. Resolution data
 * never calls a phone action and never changes an owner permission. */
export class ScreenPerception {
  private metrics: PerceptionMetrics;
  private frames = new Map<string, Observation>();
  private resolutions = new Map<string, TargetResolution>();
  private lastObservation?: Record<string, unknown>;
  private lastResolution?: Record<string, unknown>;
  private resolver: ScreenTargetResolver;
  private ocrCache = new Map<string, { result: ScreenOcr; expires: number }>();
  private visionCache = new Map<string, { result: Record<string, unknown>; expires: number }>();
  constructor(
    private store: Store,
    private device: ScreenDevice,
    private config: () => Config,
    ground: NonNullable<TargetDependencies['ground']>,
  ) {
    this.ground = ground;
    this.metrics = { ...initial(), ...store.get<Partial<PerceptionMetrics>>('screenMetricsV1') };
    this.resolver = new ScreenTargetResolver({
      ocr: (o, region, signal) => this.readOcr(o, region, signal),
      ground: (o, intent, signal) => this.readVision(o, intent, signal),
    });
  }
  private save() {
    this.store.set('screenMetricsV1', this.metrics);
  }
  private recognitionKey(o: Observation, request: unknown): string | undefined {
    const s = o.screen,
      c = this.config(),
      image = s?.image,
      at = Date.now();
    if (
      !c.dataConsent ||
      !o.connected ||
      o.sensitive ||
      !s?.current ||
      s.protection.secureWindow ||
      (!c.freeRoam && s.protection.passwordEvidence === 'positive') ||
      !image ||
      !o.screenshot ||
      !image.phoneActionable ||
      image.observationId !== s.observationId ||
      !Number.isFinite(Date.parse(s.expiresAt)) ||
      !Number.isFinite(Date.parse(image.capturedAt)) ||
      at >= Date.parse(s.expiresAt) ||
      at - Date.parse(image.capturedAt) > c.perception.maxObservationAgeMs ||
      Date.parse(image.capturedAt) > at + 5000
    )
      return;
    // Only derived recognition is reusable. Fresh IDs and device authority stay with o.
    return createHash('sha256')
      .update(o.screenshot)
      .update(
        JSON.stringify({
          serial: o.serial,
          package: o.package,
          activity: s.activity,
          window: s.windowId,
          windowFingerprint: s.windowFingerprint,
          structure: s.structureFingerprint,
          geometry: s.geometry,
          tree: [s.tree.source, s.tree.status, s.tree.passwordEvidence],
          protection: s.protection,
          image: [image.width, image.height, image.transform],
          config: [
            c.serial,
            c.dataConsent,
            c.perception,
            c.models,
            c.tesseractPath,
            c.tessdataPath,
          ],
          request,
        }),
      )
      .digest('hex');
  }
  private trimCache(cache: Map<string, unknown>) {
    while (cache.size > 3) cache.delete(cache.keys().next().value!);
  }
  private async readOcr(o: Observation, region?: RectPx, signal?: AbortSignal): Promise<ScreenOcr> {
    signal?.throwIfAborted();
    const s = o.screen!,
      key = this.recognitionKey(o, { ocr: region ?? null }),
      cached = key ? this.ocrCache.get(key) : undefined;
    if (cached && cached.expires > Date.now()) {
      traceStage('ocr', {
        status: 'reused',
        reason: 'unchanged-valid-image',
        observationId: s.observationId,
        reusedFrom: cached.result.observationId,
        elapsedMs: 0,
      });
      this.metrics.ocrReuses = (this.metrics.ocrReuses ?? 0) + 1;
      this.metrics.lastOcrMs = 0;
      this.save();
      return {
        ...structuredClone(cached.result),
        observationId: s.observationId,
        screenshotId: s.image!.id,
        capturedAt: s.image!.capturedAt,
        elapsedMs: 0,
        reusedFrom: {
          observationId: cached.result.observationId,
          capturedAt: cached.result.capturedAt,
        },
      };
    }
    if (!this.device.screenOcr) throw Error('SCREEN_OCR_UNAVAILABLE');
    const started = performance.now();
    this.metrics.ocrCalls++;
    try {
      const r = await this.device.screenOcr(o, region, signal);
      signal?.throwIfAborted();
      if (
        r.status === 'ok' &&
        r.observationId === s.observationId &&
        r.screenshotId === s.image?.id
      ) {
        if (r.textTargets.length) this.metrics.ocrHits++;
        if (key) {
          this.ocrCache.set(key, { result: structuredClone(r), expires: Date.parse(s.expiresAt) });
          this.trimCache(this.ocrCache);
        }
      }
      return r;
    } finally {
      this.metrics.lastOcrMs = performance.now() - started;
      traceStage('ocr', {
        status: 'called',
        reason: 'supplemental-observation',
        elapsedMs: this.metrics.lastOcrMs,
        observationId: s.observationId,
      });
      this.save();
    }
  }
  private async readVision(o: Observation, intent: SemanticTarget, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const s = o.screen!,
      key = this.recognitionKey(o, { vision: intent }),
      cached = key ? this.visionCache.get(key) : undefined;
    if (cached && cached.expires > Date.now()) {
      traceStage('grounding', {
        status: 'reused',
        reason: 'unchanged-valid-image-and-intent',
        observationId: s.observationId,
        elapsedMs: 0,
      });
      this.metrics.visionReuses = (this.metrics.visionReuses ?? 0) + 1;
      this.metrics.lastVisionMs = 0;
      this.save();
      return {
        ...structuredClone(cached.result),
        observationId: s.observationId,
        screenshotId: s.image!.id,
      };
    }
    const started = performance.now();
    this.metrics.visionCalls++;
    let completed = false;
    try {
      const raw = await this.ground(o, intent, signal);
      signal?.throwIfAborted();
      decodeVisualTargets(o, intent, raw);
      if (key) {
        this.visionCache.set(key, {
          result: structuredClone(raw) as Record<string, unknown>,
          expires: Date.parse(s.expiresAt),
        });
        this.trimCache(this.visionCache);
      }
      completed = true;
      return raw;
    } finally {
      this.metrics.lastVisionMs = performance.now() - started;
      traceStage('grounding', {
        status: completed ? 'completed' : 'failed',
        reason: 'no-reliable-structured-or-text-target',
        observationId: s.observationId,
        elapsedMs: this.metrics.lastVisionMs,
      });
      this.save();
    }
  }
  observe(o: Observation) {
    const s = o.screen;
    this.metrics.observations++;
    this.metrics.lastObservationMs = o.observationElapsedMs;
    this.lastObservation = {
      observationId: s?.observationId,
      package: o.package,
      windowId: s?.windowId,
      activity: s?.activity,
      geometry: s?.geometry,
      tree: s?.tree,
      diagnostics: s?.diagnostics,
      image: s?.image,
      timing: o.timing,
      uiScreenshotSkewMs: o.uiScreenshotSkewMs,
      capturedAt: o.capturedAt ?? o.observedAt,
      sensitive: o.sensitive === true,
    };
    if (s) {
      this.frames.set(s.observationId, o);
      while (this.frames.size > 3) this.frames.delete(this.frames.keys().next().value!);
    }
    this.save();
    return o;
  }
  async enrich(
    o: Observation,
    signal?: AbortSignal,
    expected?: SemanticTarget['expected'],
    supplementalOcr = true,
    visionReady = false,
  ) {
    this.observe(o);
    const c = this.config(),
      s = o.screen;
    if (
      !s?.image ||
      !s.current ||
      o.sensitive ||
      s.protection.secureWindow ||
      !c.dataConsent ||
      !c.perception.ocrEnabled ||
      !this.device.screenOcr
    )
      return o;
    if (!supplementalOcr) {
      traceStage('ocr', {
        status: 'skipped',
        reason: 'visual-tap-preview-does-not-use-ocr',
        observationId: s.observationId,
      });
      if (o.timing) o.timing.ocrMs = 0;
      return o;
    }
    if (c.freeRoam && visionReady && !expected && s.tree.status !== 'unavailable') {
      traceStage('ocr', {
        status: 'skipped',
        reason: 'vision-model-with-tree-skips-supplemental-ocr',
        observationId: s.observationId,
      });
      if (o.timing) o.timing.ocrMs = 0;
      return o;
    }
    if (structuredTextSufficient(o, expected)) {
      traceStage('ocr', {
        status: 'skipped',
        reason: 'structured-information-sufficient',
        observationId: s.observationId,
      });
      if (o.timing) o.timing.ocrMs = 0;
      return o;
    }
    const started = performance.now();
    try {
      const r = await this.readOcr(o, undefined, signal);
      signal?.throwIfAborted();
      if (r.observationId === s.observationId && r.screenshotId === s.image.id) {
        o = { ...o, ocr: r };
        this.frames.set(s.observationId, o);
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      o = {
        ...o,
        ocr: {
          observationId: s.observationId,
          screenshotId: s.image.id,
          capturedAt: s.image.capturedAt,
          elapsedMs: 0,
          engine: 'local-tesseract',
          status: 'unavailable',
          reason: 'OCR_UNAVAILABLE',
          textTargets: [],
        },
      };
    }
    if (o.timing) o.timing.ocrMs = performance.now() - started;
    this.save();
    return o;
  }
  async resolve(o: Observation, intent: SemanticTarget | string, signal?: AbortSignal) {
    const c = this.config();
    this.metrics.resolutions++;
    const resolver = o.ocr
      ? new ScreenTargetResolver({
          ocr: async () => o.ocr!,
          ground: (frame, t, s) => this.readVision(frame, t, s),
        })
      : this.resolver;
    const r = await resolver.resolveTarget(
      o,
      intent,
      {
        perception: c.perception,
        ocr: c.perception.ocrEnabled,
        vision: c.perception.visionEnabled,
      },
      signal,
    );
    traceStage('target-resolution', { resolution: r });
    if (r.status === 'resolved' && !r.candidate?.sources.includes('vision'))
      traceStage('grounding', {
        status: 'skipped',
        reason: r.candidate?.sources.includes('ocr')
          ? 'ocr-target-resolved'
          : 'structured-target-resolved',
        observationId: o.screen?.observationId,
      });
    this.metrics[r.status]++;
    this.metrics.lastResolutionMs = r.elapsedMs;
    this.lastResolution = {
      id: r.id,
      status: r.status,
      observationId: r.observationId,
      windowId: r.windowId,
      elapsedMs: r.elapsedMs,
      sources: r.candidate?.sources ?? [],
      diagnostics: r.diagnostics,
      candidateCount: r.candidates.length,
    };
    this.resolutions.set(r.id, r);
    while (this.resolutions.size > 8)
      this.resolutions.delete(this.resolutions.keys().next().value!);
    this.save();
    return r;
  }
  private ground!: NonNullable<TargetDependencies['ground']>;
  intentForNode(o: Observation, id: string) {
    return this.resolver.intentForNode(o, id);
  }
  frame(id: string) {
    return this.frames.get(id);
  }
  resolution(id: string) {
    return this.resolutions.get(id);
  }
  consume(id: string) {
    const r = this.resolutions.get(id);
    this.resolutions.delete(id);
    return r;
  }
  recordNoDispatch() {
    this.metrics.notDispatched = (this.metrics.notDispatched ?? 0) + 1;
    this.save();
  }
  recordDecision(modelMs: number, parseMs: number, vision: boolean) {
    this.metrics.decisionCalls = (this.metrics.decisionCalls ?? 0) + 1;
    if (vision) this.metrics.decisionVisionCalls = (this.metrics.decisionVisionCalls ?? 0) + 1;
    this.metrics.lastDecisionModelMs = modelMs;
    this.metrics.lastDecisionParseMs = parseMs;
    this.save();
  }
  recordExecution(ack: boolean, verified = false) {
    this.metrics.clicks++;
    if (ack) this.metrics.acknowledged++;
    if (verified) this.metrics.verified++;
    else this.metrics.unknown++;
    this.save();
  }
  status() {
    return {
      metrics: { ...this.metrics },
      lastObservation: this.lastObservation,
      lastResolution: this.lastResolution,
    };
  }
  clear() {
    this.frames.clear();
    this.resolutions.clear();
    this.ocrCache.clear();
    this.visionCache.clear();
    this.lastObservation = undefined;
    this.lastResolution = undefined;
  }
}

/** Compact model context, never raw XML, opaque device refs or an entire tree. */
export function hasUnstructuredVisualContent(o: Observation) {
  return o.ui.some(
    (n) =>
      n.visible !== false &&
      !n.editable &&
      /WebView|SurfaceView|TextureView|ImageView|Canvas|(?:^|[.$])View$/.test(n.className ?? '') &&
      (n.bounds[2] - n.bounds[0]) * (n.bounds[3] - n.bounds[1]) > o.width * o.height * 0.03,
  );
}
export function structuredTextSufficient(o: Observation, expected?: SemanticTarget['expected']) {
  const s = o.screen;
  if (!expected && hasUnstructuredVisualContent(o)) return false;
  if (!s?.current || s.tree.status !== 'complete') return false;
  if (expected?.kind === 'package' || expected?.kind === 'activity') return true;
  const visible = o.ui.filter((n) => n.visible !== false && !n.password);
  const labels = visible.flatMap((n) => [n.text, n.description]).filter(Boolean);
  if (expected?.kind === 'visible-text')
    return labels.some((text) =>
      text.normalize('NFKC').toLowerCase().includes(expected.value.normalize('NFKC').toLowerCase()),
    );
  // Without an explicit expected condition, an IME overlay (e.g. a lone "Switch" bar
  // from another package) or a single isolated input box does not prove the foreground
  // canvas/chat screen is readable without a screenshot.
  const foreground = visible.filter((n) => !o.package || !n.package || n.package === o.package);
  const readableForegroundLabels = new Set(
    foreground
      .filter((n) => !n.editable)
      .flatMap((n) => [n.text, n.description])
      .map((t) => t.trim())
      .filter((t) => t.length > 0 && t.toLowerCase() !== 'switch'),
  );
  if (readableForegroundLabels.size === 0) return false;
  const foregroundLabels = new Set(
    foreground
      .flatMap((n) => [n.text, n.description])
      .map((t) => t.trim())
      .filter((t) => t.length > 0 && t.toLowerCase() !== 'switch'),
  );
  return foregroundLabels.size >= 2;
}
export function screenContext(o: Observation, includePasswordNodes = false) {
  const s = o.screen;
  const focusedEditor = o.ui.find(
    (n) => n.visible !== false && !n.password && n.editable && n.focused,
  );
  const keyboardBounds = s?.geometry?.keyboardBounds;
  const inputState =
    keyboardBounds || focusedEditor
      ? {
          keyboardVisible: Boolean(keyboardBounds),
          ...(keyboardBounds ? { keyboardBounds } : {}),
          ...(focusedEditor
            ? {
                focusedEditor: {
                  id: focusedEditor.id,
                  text: (focusedEditor.text || '').slice(0, 80),
                  bounds: focusedEditor.bounds,
                },
              }
            : {}),
        }
      : undefined;
  return {
    ...(inputState ? { inputState } : {}),
    screen: s
      ? {
          observationId: s.observationId,
          activity: s.activity,
          geometry: {
            width: s.geometry.width,
            height: s.geometry.height,
            rotation: s.geometry.rotation,
            displayId: s.geometry.displayId,
          },
          tree: { status: s.tree.status, source: s.tree.source, capturedAt: s.tree.capturedAt },
          image: s.image
            ? {
                width: s.image.width,
                height: s.image.height,
                transform: s.image.transform,
                capturedAt: s.image.capturedAt,
                source: s.image.source,
              }
            : undefined,
          protection: s.protection,
          expiresAt: s.expiresAt,
          current: s.current,
        }
      : undefined,
    ui: o.ui
      .filter(
        (n) =>
          (includePasswordNodes || !n.password) &&
          n.visible !== false &&
          (n.text || n.description || n.clickable || n.editable),
      )
      .sort((a, b) => Number(b.clickable || b.editable) - Number(a.clickable || a.editable))
      .slice(0, o.screenshot ? (includePasswordNodes ? 32 : 48) : 64)
      .map((n) => {
        const cls = n.className?.split('.').at(-1);
        const compactResourceId =
          includePasswordNodes &&
          o.package &&
          n.resourceId?.startsWith(o.package + ':id/')
            ? 'id/' + n.resourceId.slice(o.package.length + 4)
            : n.resourceId;
        const rawText = (n.text || '').trim();
        const rawDesc = (n.description || '').trim();
        const label = `${rawText} ${rawDesc}`.trim();
        const isStuckZeroSeekbar =
          (rawText === '0%' ||
            rawDesc === '0%' ||
            /(?:进度条|progress).*0%|0%.*(?:进度条|progress)/i.test(label)) &&
          (/SeekBar|ProgressBar|Slider|View/i.test(cls || '') ||
            /seek|progress|slider|进度/i.test(`${n.resourceId || ''} ${label}`));
        const playbackStatsRe =
          /^(?:播放(?:量|数)?[\s:：]*\d[\d.,]*(?:\s*[万千亿kKmM])?|\d[\d.,]*(?:\s*[万千亿kKmM])?\s*(?:次)?播放)(?:\s|$|[·•,，|/弹幕])/i;
        const isPlaybackStatsRow =
          !isStuckZeroSeekbar && (playbackStatsRe.test(rawText) || playbackStatsRe.test(rawDesc));
        const hint = isStuckZeroSeekbar
          ? '该0%进度条是自定义播放器无障碍树的假读数，没有参考意义（播着、暂停、播完都可能显示0%），判断播放状态请完全忽略它，只看连续画面、音轨或真实时间码'
          : isPlaybackStatsRow
            ? '这是视频播放量/简介统计栏，不是播放器播放/暂停键；控制播放请用视频画面双击或媒体键'
            : undefined;
        return {
          id: n.id,
          ...(n.text ? { text: n.text.slice(0, includePasswordNodes ? 110 : 140) } : {}),
          ...(n.description && n.description !== n.text
            ? { description: n.description.slice(0, includePasswordNodes ? 110 : 140) }
            : {}),
          ...(compactResourceId ? { resourceId: compactResourceId } : {}),
          className: cls,
          bounds: n.bounds,
          ...(n.clickable ? { clickable: true } : {}),
          ...(n.editable ? { editable: true } : {}),
          ...(n.focused ? { focused: true } : {}),
          ...(n.enabled === false ? { enabled: false } : {}),
          ...(n.selected ? { selected: true } : {}),
          ...(n.checked ? { checked: true } : {}),
          ...(n.parentId ? { parentId: n.parentId } : {}),
          ...(hint ? { hint } : {}),
        };
      }),
    ocr: o.ocr
      ? {
          status: o.ocr.status,
          reason: o.ocr.reason,
          capturedAt: o.ocr.capturedAt,
          coordinateSpace: 'device-px',
          textTargets: o.ocr.textTargets
            .map((t, index) => ({ id: 'ocr-' + index, ...t }))
            .filter(
              (t) =>
                !o.ui.some(
                  (n) =>
                    n.visible !== false &&
                    !n.password &&
                    (n.text === t.text || n.description === t.text) &&
                    t.tap[0] >= n.bounds[0] &&
                    t.tap[0] < n.bounds[2] &&
                    t.tap[1] >= n.bounds[1] &&
                    t.tap[1] < n.bounds[3],
                ),
            )
            .slice(0, o.screenshot && includePasswordNodes ? 45 : 80),
        }
      : undefined,
  };
}
