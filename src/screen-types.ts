export type ScreenSource = 'accessibility' | 'portal' | 'uiautomator' | 'ocr' | 'vision';
export type RectPx = [number, number, number, number];
export interface ScreenWindow {
  id: string;
  package: string;
  type: string;
  layer: number;
  bounds: RectPx;
  active: boolean;
  focused: boolean;
  displayId?: number;
  rootStatus?: string;
}
export interface ScreenGeometry {
  width: number;
  height: number;
  rotation: 0 | 90 | 180 | 270 | null;
  displayId: number;
  insets: { left: number; top: number; right: number; bottom: number; known: boolean };
  safeBounds: RectPx;
  keyboardBounds?: RectPx;
}
export interface ScreenImage {
  id: string;
  observationId: string;
  capturedAt: string;
  source: 'adb-screencap' | 'adb-stream' | 'adb-hw-stream' | 'accessibility';
  width: number;
  height: number;
  sha256: string;
  phoneActionable: true;
  transform: { crop: RectPx; rotation: 0 | 90 | 180 | 270; scaleX: number; scaleY: number };
}
export interface SourceDiagnostic {
  source: string;
  status: string;
  code?: string;
  elapsedMs: number;
  reason?: string;
}
export interface ScreenSnapshot {
  protocolVersion: 1;
  observationId: string;
  windowId: string;
  windowFingerprint: string;
  structureFingerprint: string;
  activity: string;
  geometry: ScreenGeometry;
  windows: ScreenWindow[];
  tree: {
    source: 'accessibility' | 'portal' | 'uiautomator' | 'none';
    status: 'complete' | 'truncated' | 'root-only' | 'empty' | 'unavailable';
    capturedAt: string;
    elapsedMs: number;
    passwordEvidence: 'positive' | 'negative' | 'unknown';
    snapshotId?: string;
    serviceSessionId?: string;
    generation?: number;
    capturedElapsedMs?: number;
  };
  image?: ScreenImage;
  protection: {
    secureWindow: boolean;
    secureEvidence: 'system' | 'unknown';
    passwordEvidence: 'positive' | 'negative' | 'unknown';
  };
  diagnostics: SourceDiagnostic[];
  expiresAt: string;
  current: boolean;
}
export interface TargetExpectation {
  kind: 'visible-text' | 'package' | 'activity' | 'node-state';
  value: string;
  resourceId?: string;
  property?: 'selected' | 'checked' | 'enabled';
  state?: boolean;
}
export interface SemanticTarget {
  description: string;
  text?: string;
  role?: string;
  resourceId?: string;
  context?: string;
  within?: RectPx;
  package?: string;
  expected?: TargetExpectation;
}
export interface TargetCandidate {
  id: string;
  description: string;
  boundsPx: RectPx;
  anchorBoundsPx: RectPx;
  pointPx: { x: number; y: number };
  nodeId?: string;
  nodeRef?: string;
  windowId: string;
  role: string;
  labels: string[];
  sources: ScreenSource[];
  confidenceInfo: Array<{ source: ScreenSource; value?: number; calibrated: false }>;
  visible: boolean;
  enabled: boolean;
  clickable: boolean;
  diagnostics: string[];
}
export interface TargetResolution {
  id: string;
  status: 'resolved' | 'ambiguous' | 'stale' | 'unresolved';
  observationId: string;
  deviceId: string;
  appId: string;
  windowId: string;
  windowFingerprint: string;
  screenshotId?: string;
  description: string;
  intent: SemanticTarget;
  candidate?: TargetCandidate;
  candidates: TargetCandidate[];
  diagnostics: string[];
  resolvedAt: string;
  expiresAt: string;
  elapsedMs: number;
}
export interface ScreenOcr {
  observationId: string;
  screenshotId: string;
  capturedAt: string;
  elapsedMs: number;
  engine: string;
  status: 'ok' | 'unavailable' | 'failed' | 'stale';
  reason?: string;
  textTargets: Array<{ text: string; box: RectPx; tap: [number, number]; confidence: number }>;
  region?: RectPx;
  reusedFrom?: { observationId: string; capturedAt: string };
}
export interface ObservationTiming {
  metadataMs?: number;
  commands?: { operation: string; elapsedMs: number }[];
  controllerMs?: number;
  uiMs: number;
  captureAndTransferMs: number;
  imageEncodingMs: number;
  guardAndMetadataMs: number;
  totalMs: number;
  imageBytes: number;
  controllerRoundTripMs?: number;
  ocrMs?: number;
  timeline?: {
    timelineFrames: number;
    timelineBytes: number;
    changeCount: number;
    stableMs: number;
    latestAgeMs: number | null;
  };
}
export interface PerceptionConfig {
  mediaAutoCaptureEnabled: boolean;
  mediaAutoCaptureMs: number;
  mediaCaptureMaxFrames: number;
  mediaCaptureBitRate: number;
  tapPreviewEnabled: boolean;
  tapPreviewPolicy: 'smart' | 'risk-only' | 'always';
  tapPreviewFamiliarHits: number;
  tapPreviewMaxRounds: number;
  ocrEnabled: boolean;
  visionEnabled: boolean;
  maxObservationAgeMs: number;
  maxSkewMs: number;
  groundingTimeoutMs: number;
  uiautomatorTimeoutMs: number;
  uiautomatorCooldownMs: number;
}
export const perceptionDefaults: PerceptionConfig = {
  mediaAutoCaptureEnabled: true,
  mediaAutoCaptureMs: 10000,
  mediaCaptureMaxFrames: 48,
  mediaCaptureBitRate: 4000000,
  tapPreviewEnabled: true,
  tapPreviewPolicy: 'smart',
  tapPreviewFamiliarHits: 3,
  tapPreviewMaxRounds: 2,
  ocrEnabled: true,
  visionEnabled: true,
  maxObservationAgeMs: 15000,
  maxSkewMs: 5000,
  groundingTimeoutMs: 30000,
  uiautomatorTimeoutMs: 5000,
  uiautomatorCooldownMs: 15000,
};
export interface TargetExecution {
  status: string;
  dispatched: boolean | null;
  acknowledged: boolean;
  verified: false;
  deliveryVerified: false;
  requestId: string;
  transport?: string;
  diagnostics?: string[];
}
export interface PerceptionMetrics {
  observations: number;
  resolutions: number;
  resolved: number;
  ambiguous: number;
  stale: number;
  unresolved: number;
  ocrCalls: number;
  ocrHits: number;
  visionCalls: number;
  clicks: number;
  acknowledged: number;
  unknown: number;
  verified: number;
  notDispatched?: number;
  lastObservationMs?: number;
  lastResolutionMs?: number;
  ocrReuses?: number;
  visionReuses?: number;
  lastOcrMs?: number;
  lastVisionMs?: number;
  decisionCalls?: number;
  decisionVisionCalls?: number;
  lastDecisionModelMs?: number;
  lastDecisionParseMs?: number;
}
