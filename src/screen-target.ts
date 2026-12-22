import { createHash, randomUUID } from 'node:crypto';
import type { Observation, UiNode } from './types.js';
import { imageRegionToDevice } from './screen-geometry.js';
import {
  perceptionDefaults,
  type RectPx,
  type SemanticTarget,
  type TargetCandidate,
  type TargetResolution,
  type ScreenOcr,
  type ScreenSource,
  type PerceptionConfig,
} from './screen-types.js';
const norm = (v: string) =>
  v
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, '');
const plain = (v: unknown, max: number): v is string =>
  typeof v === 'string' &&
  !!v.trim() &&
  v.length <= max &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v);
const rect = (v: unknown): v is RectPx =>
  Array.isArray(v) &&
  v.length === 4 &&
  v.every((n) => Number.isFinite(n)) &&
  v[0] >= 0 &&
  v[1] >= 0 &&
  v[2] > v[0] &&
  v[3] > v[1];
const inside = (r: RectPx, w: number, h: number) => rect(r) && r[2] <= w && r[3] <= h;
const area = (r: RectPx) => Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1]);
const contains = (r: RectPx, x: number, y: number) =>
  x >= r[0] && x < r[2] && y >= r[1] && y < r[3];
const containsRect = (outer: RectPx, inner: RectPx) =>
  inner[0] >= outer[0] && inner[1] >= outer[1] && inner[2] <= outer[2] && inner[3] <= outer[3];
const overlap = (a: RectPx, b: RectPx) => {
  const intersection =
    Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
    Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  return intersection / Math.max(1, Math.min(area(a), area(b)));
};
const source = (n: UiNode): ScreenSource =>
  n.source?.startsWith('portal')
    ? 'portal'
    : n.source === 'accessibility'
      ? 'accessibility'
      : 'uiautomator';
const role = (n: UiNode) =>
  n.editable
    ? 'textbox'
    : /checkbox/i.test(n.className)
      ? 'checkbox'
      : /switch/i.test(n.className)
        ? 'switch'
        : /button/i.test(n.className)
          ? 'button'
          : /image/i.test(n.className)
            ? 'image'
            : n.clickable
              ? 'button'
              : 'text';
const roleMatches = (expected: string | undefined, n: UiNode) =>
  !expected ||
  norm(expected) === norm(role(n)) ||
  norm(expected) === norm(n.className) ||
  (expected === 'listitem' && n.clickable);

export const SCREEN_GROUNDING_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    observationId: { type: 'string' },
    screenshotId: { type: 'string' },
    exists: { type: 'boolean' },
    uncertainty: { type: 'string' },
    candidates: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          description: { type: 'string' },
          coordinateSpace: { type: 'string', enum: ['normalized'] },
          bounds: {
            type: 'array',
            items: { type: 'number', minimum: 0, maximum: 1 },
            minItems: 4,
            maxItems: 4,
          },
          role: {
            type: 'string',
            enum: ['button', 'textbox', 'checkbox', 'switch', 'image', 'text', 'link', 'listitem'],
          },
          visibleText: { type: 'string' },
        },
        required: ['description', 'coordinateSpace', 'bounds', 'role', 'visibleText'],
      },
      maxItems: 4,
    },
  },
  required: ['observationId', 'screenshotId', 'exists', 'uncertainty', 'candidates'],
};

export function parseSemanticTarget(value: unknown): SemanticTarget {
  if (typeof value === 'string') value = { description: value };
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('语义目标需要描述对象');
  const t = value as Record<string, any>;
  if (
    Object.keys(t).some(
      (k) =>
        ![
          'description',
          'text',
          'role',
          'resourceId',
          'context',
          'within',
          'package',
          'expected',
        ].includes(k),
    )
  )
    throw Error('语义目标不能携带已解析坐标、动作或权限');
  if (!plain(t.description, 400)) throw Error('语义目标描述无效');
  const out: SemanticTarget = { description: t.description.trim() };
  for (const key of ['text', 'role', 'resourceId', 'context', 'package'] as const)
    if (t[key] !== undefined) {
      if (!plain(t[key], key === 'context' ? 400 : 240)) throw Error('语义目标约束无效');
      out[key] = t[key].trim();
    }
  if (t.within !== undefined) {
    if (
      !rect(t.within) ||
      !t.within.every(Number.isInteger) ||
      t.within.some((x: number) => x > 20000)
    )
      throw Error('语义目标区域无效');
    out.within = [...t.within] as RectPx;
  }
  if (t.expected !== undefined) {
    const e = t.expected;
    if (
      !e ||
      typeof e !== 'object' ||
      Array.isArray(e) ||
      !['visible-text', 'package', 'activity', 'node-state'].includes(e.kind) ||
      !plain(e.value, 240) ||
      Object.keys(e).some((k) => !['kind', 'value', 'resourceId', 'property', 'state'].includes(k))
    )
      throw Error('结果核验条件无效');
    if (
      e.kind === 'node-state' &&
      (!plain(e.resourceId, 240) ||
        !['selected', 'checked', 'enabled'].includes(e.property) ||
        typeof e.state !== 'boolean')
    )
      throw Error('节点状态核验条件无效');
    out.expected = {
      kind: e.kind,
      value: e.value,
      ...(e.resourceId ? { resourceId: e.resourceId } : {}),
      ...(e.property ? { property: e.property } : {}),
      ...(typeof e.state === 'boolean' ? { state: e.state } : {}),
    };
  }
  return out;
}
export function decodeVisualTargets(
  o: Observation,
  intent: SemanticTarget,
  value: unknown,
): TargetCandidate[] {
  const s = o.screen!,
    image = s.image!;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('INVALID_GROUNDING');
  const r = value as Record<string, any>;
  if (
    Object.keys(r).some(
      (k) => !['observationId', 'screenshotId', 'exists', 'uncertainty', 'candidates'].includes(k),
    ) ||
    typeof r.exists !== 'boolean' ||
    typeof r.uncertainty !== 'string' ||
    r.uncertainty.length > 400 ||
    !Array.isArray(r.candidates) ||
    r.candidates.length > 8
  )
    throw Error('INVALID_GROUNDING');
  if (r.observationId !== s.observationId || r.screenshotId !== image.id)
    throw Error('GROUNDING_SOURCE_MISMATCH');
  if (!r.exists) {
    if (r.candidates.length) throw Error('CONTRADICTORY_GROUNDING');
    return [];
  }
  if (!r.candidates.length) throw Error('MISSING_GROUNDING_TARGET');
  return r.candidates.map((c: any, index: number) => {
    if (
      !c ||
      typeof c !== 'object' ||
      Array.isArray(c) ||
      Object.keys(c).some(
        (k) =>
          ![
            'description',
            'bounds',
            'point',
            'coordinateSpace',
            'confidence',
            'role',
            'visibleText',
            'uncertainty',
            'visible',
            'enabled',
            'occluded',
          ].includes(k),
      ) ||
      !plain(c.description, 240) ||
      !['normalized', 'normalized-1000', 'image-px'].includes(c.coordinateSpace) ||
      !['button', 'textbox', 'checkbox', 'switch', 'image', 'text', 'link', 'listitem'].includes(
        c.role,
      )
    )
      throw Error('INVALID_GROUNDING_CANDIDATE');
    if (
      c.confidence !== undefined &&
      (typeof c.confidence !== 'number' ||
        !Number.isFinite(c.confidence) ||
        c.confidence < 0 ||
        c.confidence > 1 ||
        c.confidence < 0.5)
    )
      throw Error('UNCERTAIN_GROUNDING');
    for (const k of ['visible', 'enabled', 'occluded'])
      if (c[k] !== undefined && typeof c[k] !== 'boolean') throw Error('INVALID_GROUNDING_STATE');
    if (c.visible === false || c.enabled === false || c.occluded === true)
      throw Error('UNAVAILABLE_GROUNDING_TARGET');
    if (
      (c.visibleText !== undefined &&
        (typeof c.visibleText !== 'string' || c.visibleText.length > 240)) ||
      (c.uncertainty !== undefined &&
        (typeof c.uncertainty !== 'string' || c.uncertainty.length > 400))
    )
      throw Error('INVALID_GROUNDING_TEXT');
    const scale =
      c.coordinateSpace === 'normalized' ? 1 : c.coordinateSpace === 'normalized-1000' ? 1000 : 0;
    const axis = (n: unknown, dimension: number) => {
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || (scale && n > scale))
        throw Error('INVALID_GROUNDING_COORDINATE');
      return scale ? (n / scale) * dimension : n;
    };
    let bounds: RectPx | undefined, point: { x: number; y: number } | undefined;
    if (c.bounds !== undefined) {
      if (!Array.isArray(c.bounds) || c.bounds.length !== 4) throw Error('INVALID_GROUNDING_BOX');
      bounds = [
        axis(c.bounds[0], image.width),
        axis(c.bounds[1], image.height),
        axis(c.bounds[2], image.width),
        axis(c.bounds[3], image.height),
      ];
    }
    if (c.point !== undefined) {
      if (
        !c.point ||
        typeof c.point !== 'object' ||
        Array.isArray(c.point) ||
        Object.keys(c.point).some((k) => !['x', 'y'].includes(k))
      )
        throw Error('INVALID_GROUNDING_POINT');
      point = { x: axis(c.point.x, image.width), y: axis(c.point.y, image.height) };
    }
    const mapped = imageRegionToDevice(image, s.geometry, bounds, point),
      box = mapped.boundsPx,
      p = mapped.pointPx;
    if (
      Math.min(box[2] - box[0], box[3] - box[1]) < 8 ||
      area(box) > o.width * o.height * 0.85 ||
      (intent.within && !contains(intent.within, p.x, p.y))
    )
      throw Error('GROUNDING_REGION_NOT_SUITABLE');
    const window = s.windows.find((w) => w.id === s.windowId);
    if (
      (window &&
        (!contains(window.bounds, p.x, p.y) ||
          s.windows.some(
            (w) => w.id !== window.id && w.layer > window.layer && contains(w.bounds, p.x, p.y),
          ))) ||
      (s.geometry.insets.known && !contains(s.geometry.safeBounds, p.x, p.y)) ||
      (s.geometry.keyboardBounds && contains(s.geometry.keyboardBounds, p.x, p.y))
    )
      throw Error('GROUNDING_TARGET_OCCLUDED');
    return {
      id: createHash('sha256')
        .update(s.observationId + ':vision:' + index + JSON.stringify(box))
        .digest('hex')
        .slice(0, 24),
      description: c.description,
      boundsPx: box,
      anchorBoundsPx: box,
      pointPx: p,
      windowId: s.windowId,
      role: c.role,
      labels: [c.visibleText || c.description],
      sources: ['vision'] as ScreenSource[],
      confidenceInfo: [
        { source: 'vision' as const, value: c.confidence, calibrated: false as const },
      ],
      visible: true,
      enabled: true,
      clickable: true,
      diagnostics: ['MODEL_CONFIDENCE_NOT_CALIBRATED', 'VISION_POSITION_NOT_PERMISSION'],
    };
  });
}

export interface TargetDependencies {
  now?: () => number;
  ocr?: (o: Observation, region: RectPx | undefined, signal?: AbortSignal) => Promise<ScreenOcr>;
  ground?: (o: Observation, intent: SemanticTarget, signal?: AbortSignal) => Promise<unknown>;
}
export interface TargetConstraints {
  ocr?: boolean;
  vision?: boolean;
  perception?: Partial<PerceptionConfig>;
}

/** Read-only resolver: it returns evidence-bound candidates; it cannot dispatch. */
export class ScreenTargetResolver {
  private readonly now: () => number;
  constructor(private readonly dependencies: TargetDependencies = {}) {
    this.now = dependencies.now ?? Date.now;
  }
  async resolveTarget(
    observation: Observation,
    value: SemanticTarget | string,
    constraints: TargetConstraints = {},
    signal?: AbortSignal,
  ): Promise<TargetResolution> {
    const started = this.now(),
      intent = parseSemanticTarget(value),
      o = observation,
      s = o.screen,
      p = { ...perceptionDefaults, ...constraints.perception };
    const result = (
      status: TargetResolution['status'],
      candidates: TargetCandidate[],
      diagnostics: string[],
    ): TargetResolution => ({
      id: randomUUID(),
      status,
      observationId: s?.observationId ?? '',
      deviceId: o.serial,
      appId: o.package,
      windowId: s?.windowId ?? '',
      windowFingerprint: s?.windowFingerprint ?? '',
      screenshotId: s?.image?.id,
      description: intent.description,
      intent,
      candidates,
      candidate: status === 'resolved' ? candidates[0] : undefined,
      diagnostics,
      resolvedAt: new Date(this.now()).toISOString(),
      expiresAt: s?.expiresAt ?? new Date(started).toISOString(),
      elapsedMs: this.now() - started,
    });
    signal?.throwIfAborted();
    if (!s || !s.current || this.now() > Date.parse(s.expiresAt))
      return result('stale', [], ['CURRENT_OBSERVATION_REQUIRED']);
    if (
      !o.connected ||
      !Number.isFinite(s.geometry.width) ||
      !Number.isFinite(s.geometry.height) ||
      s.geometry.width <= 0 ||
      s.geometry.height <= 0 ||
      s.geometry.width !== o.width ||
      s.geometry.height !== o.height ||
      s.geometry.rotation === null ||
      (intent.package && intent.package !== o.package)
    )
      return result('unresolved', [], ['DEVICE_OR_APP_GEOMETRY_UNAVAILABLE']);
    if (o.sensitive || s.protection.secureWindow)
      return result('unresolved', [], ['PROTECTED_SCREEN']);
    if (intent.within && !inside(intent.within, s.geometry.width, s.geometry.height))
      return result('unresolved', [], ['REGION_OUTSIDE_DISPLAY']);
    const nativeAge = this.now() - Date.parse(s.tree.capturedAt);
    const skew = s.image
      ? Math.abs(Date.parse(s.image.capturedAt) - Date.parse(s.tree.capturedAt))
      : 0;
    const candidates =
      nativeAge >= -5000 && nativeAge <= p.maxObservationAgeMs && skew <= p.maxSkewMs
        ? this.nativeCandidates(o, intent)
        : [];
    if (candidates.length && s.tree.status !== 'truncated')
      return result(
        candidates.length === 1 ? 'resolved' : 'ambiguous',
        candidates,
        candidates.length === 1 ? [] : ['MULTIPLE_NATIVE_TARGETS'],
      );
    const diagnostics: string[] = ['NO_UNIQUE_NATIVE_TARGET'];
    // A stale resourceId is a hint, not a hard stop: only when the model also named the
    // exact visible label may we relax the id and let OCR/vision find it on this page.
    let effective = intent;
    if (intent.resourceId && !candidates.length) {
      if (!intent.text) return result('unresolved', [], ['RESOURCE_ID_REQUIRES_CURRENT_NODE']);
      const relaxed = { ...intent };
      delete (relaxed as { resourceId?: string }).resourceId;
      effective = relaxed;
      diagnostics.push('RESOURCE_ID_NOT_FOUND_FELL_BACK_TO_TEXT');
    }
    if (!this.currentImage(o, p.maxObservationAgeMs))
      return result('unresolved', candidates, ['CURRENT_IMAGE_REQUIRED']);
    if (constraints.ocr !== false && p.ocrEnabled && this.dependencies.ocr) {
      try {
        const found = await this.dependencies.ocr(o, effective.within, signal);
        signal?.throwIfAborted();
        if (
          found.observationId !== s.observationId ||
          found.screenshotId !== s.image!.id ||
          this.now() > Date.parse(s.expiresAt) ||
          this.now() - Date.parse(found.capturedAt) > p.maxObservationAgeMs
        )
          return result('stale', [], ['OCR_SOURCE_STALE']);
        if (found.status === 'ok' && Array.isArray(found.textTargets)) {
          const words = this.ocrCandidates(o, effective, found);
          const merged = this.merge([...candidates, ...words]);
          if (words.length)
            return result(
              merged.length === 1 ? 'resolved' : 'ambiguous',
              merged,
              merged.length === 1 ? [...diagnostics] : ['MULTIPLE_TEXT_TARGETS', ...diagnostics],
            );
          // A successful OCR run whose words never matched the intent must be named;
          // otherwise "no native target" silently hides a read-but-not-matched page.
          diagnostics.push(
            'OCR_NO_MATCHING_TEXT',
            `OCR_WORDS_${(found.textTargets || []).length}_MATCHED_${words.length}`,
          );
        } else diagnostics.push('OCR_' + String(found.status).toUpperCase(), found.reason ?? '');
      } catch (error) {
        if (signal?.aborted) throw error;
        diagnostics.push('OCR_UNAVAILABLE');
      }
    }
    if (constraints.vision !== false && p.visionEnabled && this.dependencies.ground) {
      try {
        const raw = await this.dependencies.ground(o, effective, signal);
        signal?.throwIfAborted();
        if (!this.currentImage(o, p.maxObservationAgeMs) || this.now() > Date.parse(s.expiresAt))
          return result('stale', [], ['GROUNDING_SOURCE_STALE']);
        const visual = decodeVisualTargets(o, effective, raw);
        const merged = this.merge([...candidates, ...visual]);
        if (visual.length)
          return result(merged.length === 1 ? 'resolved' : 'ambiguous', merged, [
            ...(merged.length === 1
              ? ['VISION_IS_UNCALIBRATED_INFERENCE']
              : ['CONFLICTING_TARGET_CANDIDATES']),
            ...diagnostics,
          ]);
        diagnostics.push('VISUAL_TARGET_NOT_FOUND');
      } catch (error) {
        if (signal?.aborted) throw error;
        if (
          ['GROUNDING_SOURCE_MISMATCH', 'GROUNDING_SOURCE_STALE'].includes((error as Error).message)
        )
          return result('stale', [], [(error as Error).message]);
        // Provider timeout, route/vision unavailability and malformed output are different
        // operational situations; one generic code made real timelines unreadable.
        const name = (error as Error).name ?? '',
          message = String((error as Error).message);
        if (
          name === 'TimeoutError' ||
          name === 'AbortError' ||
          /timeout|timed?\s*out|超时/i.test(message)
        )
          diagnostics.push('GROUNDING_TIMEOUT');
        else if (
          /路由|visionReady|image capability|未确认图片|usage limit|rate.?limit|quota|429/i.test(
            message,
          )
        )
          diagnostics.push('GROUNDING_ROUTE_UNAVAILABLE', message.slice(0, 120));
        else {
          diagnostics.push('GROUNDING_INVALID_OR_UNAVAILABLE');
          const code = (error as { code?: string }).code;
          if (['MODEL_RESPONSE_FORMAT', 'EMPTY_RESPONSE', 'OUTPUT_TRUNCATED'].includes(code ?? ''))
            diagnostics.push('GROUNDING_RESPONSE_FORMAT');
          diagnostics.push(message.slice(0, 120));
        }
      }
    }
    return result(
      candidates.length ? 'ambiguous' : 'unresolved',
      candidates,
      diagnostics.filter(Boolean),
    );
  }
  intentForNode(o: Observation, id: string): SemanticTarget | undefined {
    const n = o.ui.find((n) => n.id === id);
    if (
      !n ||
      n.password ||
      n.enabled === false ||
      n.visible === false ||
      !(n.text || n.description || n.resourceId)
    )
      return;
    const label = n.text || n.description;
    const context = this.context(o, n).trim();
    return {
      description: ('点击当前控件 ' + (label || n.resourceId)).slice(0, 400),
      ...(label ? { text: label.slice(0, 240) } : {}),
      ...(n.resourceId ? { resourceId: n.resourceId } : {}),
      ...(context ? { context: context.slice(0, 400) } : {}),
    };
  }
  private currentImage(o: Observation, maxAge: number) {
    const s = o.screen,
      image = s?.image;
    if (
      !s ||
      !image ||
      !o.screenshot ||
      image.observationId !== s.observationId ||
      image.phoneActionable !== true ||
      !image.id ||
      image.width <= 0 ||
      image.height <= 0 ||
      !Number.isFinite(Date.parse(image.capturedAt))
    )
      return false;
    const age = this.now() - Date.parse(image.capturedAt);
    return (
      age >= -5000 &&
      age <= maxAge &&
      (!o.visualFingerprint || image.sha256 === o.visualFingerprint)
    );
  }
  private merge(candidates: TargetCandidate[]) {
    const out: TargetCandidate[] = [];
    for (const c of candidates) {
      const same = out.find(
        (v) =>
          v.windowId === c.windowId &&
          overlap(v.anchorBoundsPx, c.anchorBoundsPx) > 0.65 &&
          v.labels.some((a) => c.labels.some((b) => norm(a) && norm(a) === norm(b))),
      );
      if (same) {
        same.sources = [...new Set([...same.sources, ...c.sources])];
        same.confidenceInfo = [...same.confidenceInfo, ...c.confidenceInfo];
        if (!same.nodeId) same.labels = [...new Set([...same.labels, ...c.labels])];
      } else out.push({ ...c });
    }
    return out;
  }
  private ocrCandidates(
    o: Observation,
    intent: SemanticTarget,
    found: ScreenOcr,
  ): TargetCandidate[] {
    const s = o.screen!,
      out: TargetCandidate[] = [];
    const rows = found.textTargets
      .slice(0, 200)
      .filter(
        (row) =>
          plain(row.text, 240) &&
          Number.isFinite(row.confidence) &&
          row.confidence >= 60 &&
          row.confidence <= 100 &&
          inside(row.box, o.width, o.height),
      );
    const joined = [...rows],
      expected = norm(intent.text ?? '');
    // Join only close, aligned lines that spell the entire requested title exactly.
    for (const first of rows) {
      let text = norm(first.text);
      if (text.length < 4 || text === expected || !expected.startsWith(text)) continue;
      const parts = [first];
      for (let depth = 1; depth < 4; depth++) {
        const last = parts.at(-1)!,
          height = last.box[3] - last.box[1];
        const next = rows.filter(
          (row) =>
            !parts.includes(row) &&
            row.box[1] >= last.box[3] - height * 0.2 &&
            row.box[1] - last.box[3] <= height &&
            Math.abs(row.box[0] - first.box[0]) <= height * 1.5 &&
            expected.startsWith(text + norm(row.text)),
        );
        if (next.length !== 1) break;
        parts.push(next[0]);
        text += norm(next[0].text);
        if (text === expected) {
          const box: RectPx = [
            Math.min(...parts.map((r) => r.box[0])),
            first.box[1],
            Math.max(...parts.map((r) => r.box[2])),
            next[0].box[3],
          ];
          joined.push({
            text: parts.map((r) => r.text).join(' '),
            box,
            tap: [Math.floor((box[0] + box[2]) / 2), Math.floor((box[1] + box[3]) / 2)],
            confidence: Math.min(...parts.map((r) => r.confidence)),
          });
          break;
        }
      }
    }
    for (const row of joined) {
      if (!plain(row.text, 240) || !this.matching(intent, row.text)) continue;
      const b = row.box.map(Math.round) as RectPx,
        point = { x: Math.floor((b[0] + b[2]) / 2), y: Math.floor((b[1] + b[3]) / 2) };
      if (
        (intent.within && !contains(intent.within, point.x, point.y)) ||
        Math.min(b[2] - b[0], b[3] - b[1]) < 8
      )
        continue;
      if (intent.context) {
        const near = found.textTargets
          .filter(
            (r) =>
              inside(r.box, o.width, o.height) &&
              Math.abs((r.box[1] + r.box[3]) / 2 - point.y) < 140,
          )
          .map((r) => r.text)
          .join(' ');
        if (!norm(near).includes(norm(intent.context))) continue;
      }
      const window = s.windows.find((w) => w.id === s.windowId);
      if (
        (window &&
          (!contains(window.bounds, point.x, point.y) ||
            s.windows.some(
              (w) =>
                w.id !== window.id &&
                w.layer > window.layer &&
                contains(w.bounds, point.x, point.y),
            ))) ||
        (s.geometry.insets.known && !contains(s.geometry.safeBounds, point.x, point.y)) ||
        (s.geometry.keyboardBounds && contains(s.geometry.keyboardBounds, point.x, point.y))
      )
        continue;
      out.push({
        id: createHash('sha256')
          .update(s.observationId + ':ocr:' + JSON.stringify(b) + row.text)
          .digest('hex')
          .slice(0, 24),
        description: row.text,
        boundsPx: b,
        anchorBoundsPx: b,
        pointPx: point,
        windowId: s.windowId,
        role: 'text',
        labels: [row.text],
        sources: ['ocr'],
        confidenceInfo: [{ source: 'ocr', value: row.confidence, calibrated: false }],
        visible: true,
        enabled: true,
        clickable: true,
        diagnostics: ['OCR_POSITION_NOT_IDENTITY_OR_PERMISSION'],
      });
    }
    return this.merge(out).slice(0, 12);
  }
  private matching(intent: SemanticTarget, label: string, resourceId = '') {
    if (intent.resourceId && resourceId !== intent.resourceId) return false;
    const n = norm(label);
    if (!n) return !!intent.resourceId;
    if (intent.text) return n === norm(intent.text);
    const q = norm(
      intent.description
        .replace(/^(?:请|帮我|先|再)*(?:点击|点开|点|打开|进入|选择|找到|按下)?/, '')
        .replace(/(?:按钮|控件|选项|入口)$/, ''),
    );
    return n === q || (n.length >= 2 && q.includes(n));
  }
  private context(o: Observation, n: UiNode) {
    const parts = [n.text, n.description];
    let parent = n.parentId ? o.ui.find((p) => p.id === n.parentId) : undefined;
    for (let depth = 0; parent && depth < 3; depth++) {
      if (area(parent.bounds) > o.width * o.height * 0.3) break;
      parts.push(
        parent.text,
        parent.description,
        ...o.ui
          .filter((s) => s.parentId === parent!.id)
          .slice(0, 12)
          .flatMap((s) => [s.text, s.description]),
      );
      parent = parent.parentId ? o.ui.find((p) => p.id === parent!.parentId) : undefined;
    }
    return parts.join(' ');
  }
  private nativeCandidates(o: Observation, intent: SemanticTarget): TargetCandidate[] {
    const s = o.screen!,
      out: TargetCandidate[] = [],
      activePackage = s.windows.find((w) => w.id === s.windowId)?.package || o.package;
    if (['root-only', 'empty', 'unavailable'].includes(s.tree.status)) return out;
    for (const original of o.ui) {
      if (
        original.package !== activePackage ||
        (original.windowId !== undefined && original.windowId !== s.windowId) ||
        (original.observationId !== undefined && original.observationId !== s.observationId) ||
        original.password ||
        original.enabled === false ||
        original.visible === false ||
        !inside(original.bounds, o.width, o.height) ||
        !this.matching(intent, original.text || original.description, original.resourceId)
      )
        continue;
      if (intent.context && !norm(this.context(o, original)).includes(norm(intent.context)))
        continue;
      let node = original;
      for (let depth = 0; !node.clickable && node.parentId && depth < 4; depth++) {
        const parent = o.ui.find((n) => n.id === node.parentId);
        if (
          !parent ||
          parent.windowId !== original.windowId ||
          parent.package !== activePackage ||
          parent.enabled === false ||
          parent.visible === false ||
          parent.password ||
          !inside(parent.bounds, o.width, o.height) ||
          area(parent.bounds) > Math.max(area(original.bounds) * 12, o.width * o.height * 0.2)
        )
          break;
        node = parent;
      }
      if (!node.clickable || !roleMatches(intent.role, node)) continue;
      const bounds = [...node.bounds] as RectPx,
        anchor = [...original.bounds] as RectPx,
        point = {
          x: Math.floor((anchor[0] + anchor[2]) / 2),
          y: Math.floor((anchor[1] + anchor[3]) / 2),
        },
        windowId = node.windowId ?? s.windowId;
      if (
        (intent.within && !contains(intent.within, point.x, point.y)) ||
        Math.min(bounds[2] - bounds[0], bounds[3] - bounds[1]) < 8
      )
        continue;
      const window = s.windows.find((w) => w.id === windowId);
      if (
        window &&
        (!contains(window.bounds, point.x, point.y) ||
          s.windows.some(
            (w) =>
              w.id !== window.id && w.layer > window.layer && contains(w.bounds, point.x, point.y),
          ))
      )
        continue;
      const safe = s.geometry.safeBounds;
      if (
        (s.geometry.insets.known && !contains(safe, point.x, point.y)) ||
        (s.geometry.keyboardBounds && contains(s.geometry.keyboardBounds, point.x, point.y))
      )
        continue;
      const existing = out.find((c) => c.nodeId === node.id);
      if (existing) continue;
      // A clickable ancestor fully containing another same-label candidate's anchor is the
      // same visible row: keep the containing card (real result row), drop the snippet echo.
      const label = norm(original.text || original.description);
      const smallerEcho = out.find(
        (c) =>
          c.nodeId !== node.id &&
          label &&
          norm(c.labels[0] ?? '') === label &&
          containsRect(bounds, c.anchorBoundsPx),
      );
      if (smallerEcho) out.splice(out.indexOf(smallerEcho), 1);
      else if (
        out.some(
          (c) =>
            c.nodeId !== node.id &&
            label &&
            norm(c.labels[0] ?? '') === label &&
            containsRect(c.boundsPx, anchor),
        )
      )
        continue;
      out.push({
        id: createHash('sha256')
          .update(s.observationId + ':' + node.id)
          .digest('hex')
          .slice(0, 24),
        description: original.text || original.description || intent.description,
        boundsPx: bounds,
        anchorBoundsPx: anchor,
        pointPx: point,
        nodeId: node.id,
        nodeRef: node.nodeRef,
        windowId,
        role: role(node),
        labels: [
          original.text,
          original.description,
          node.text,
          node.description,
          node.resourceId,
        ].filter(Boolean),
        sources: [source(node)],
        confidenceInfo: [{ source: source(node), calibrated: false }],
        visible: true,
        enabled: true,
        clickable: true,
        diagnostics: node !== original ? ['CURRENT_CLICKABLE_ANCESTOR'] : [],
      });
    }
    return out.slice(0, 12);
  }
}
