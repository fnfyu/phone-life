import type { NoticeBatch } from './attention.js';
import type { HearingCommand } from './hearing.js';
import type { CapturedVideo } from './media.js';
import type { GenerationInput } from './model.js';
import type { RectPx, ScreenOcr, TargetExecution, TargetResolution } from './screen-types.js';
import type { TapPreviewImage } from './tap-practice.js';
import type { Action, Observation, Selection, SemanticSendRequest } from './types.js';

export interface ModelPort {
  generate(
    input: GenerationInput,
  ): Promise<{ text: string; inputTokens: number; outputTokens: number; usageKnown: boolean }>;
  resolve(selection: Selection): unknown;
  catalog(): unknown;
  visionReady?(selection: Selection | null): boolean | Promise<boolean>;
  audioReady?(selection: Selection | null): boolean | Promise<boolean>;
}
export interface TimelineStatus {
  active: boolean;
  source?: string;
  decodedFrames?: number;
  changeCount?: number;
  latestSha?: string | null;
  stableMs?: number;
  contentChangeCount?: number;
  contentLatestSha?: string | null;
  contentStableMs?: number;
  latestAgeMs?: number | null;
}

export interface DevicePort {
  timelineStatus?(signal?: AbortSignal): Promise<TimelineStatus | null>;
  startVideo?(
    duration: number,
    sensitivePackages: string[],
    signal?: AbortSignal,
    allowedSensitivePackages?: string[],
  ): { ready: Promise<void>; done: Promise<CapturedVideo> };
  captureVideo?(
    duration: number,
    sensitivePackages: string[],
    signal?: AbortSignal,
    allowedSensitivePackages?: string[],
    options?: number | { sinceAt?: string; lookbackMs?: number; maxFrames?: number },
  ): Promise<CapturedVideo>;
  renderTapPreview?(
    o: Observation,
    point: { x: number; y: number },
    signal?: AbortSignal,
  ): Promise<TapPreviewImage>;
  cropRegion?(
    o: Observation,
    region: 'auto' | [number, number, number, number],
    signal?: AbortSignal,
  ): Promise<{
    png: string;
    cropPx: [number, number, number, number];
    cropNormalized: [number, number, number, number];
    originalSize: [number, number];
    cropSize: [number, number];
    observationId: string;
    package: string;
  }>;
  stopFrames?(): Promise<void>;
  restoreAccessibility?(signal?: AbortSignal): Promise<any>;
  perceptionStatus?(signal?: AbortSignal): Promise<any>;
  screenOcr?(o: Observation, region?: RectPx, signal?: AbortSignal): Promise<ScreenOcr>;
  executeTarget?(
    target: TargetResolution,
    requestId: string,
    signal?: AbortSignal,
  ): Promise<TargetExecution>;
  settleTargetCancellation?(): Promise<void>;
  bridgeStatus?(signal?: AbortSignal): Promise<any>;
  bridgeNotifications?(after: number, signal?: AbortSignal): Promise<NoticeBatch>;
  bridgeConfigure?(enabled: boolean, signal?: AbortSignal): Promise<unknown>;
  captureAudio?(duration: number, signal?: AbortSignal): Promise<any>;
  captureControl?(action: 'pause' | 'resume' | 'revoke'): Promise<unknown>;
  scanPhoneAssets?(
    signal?: AbortSignal,
  ): Promise<{ items: { phonePath: string; filename: string; mime: string }[] }>;
  readPhoneAsset?(
    phonePath: string,
    signal?: AbortSignal,
  ): Promise<{ data: string; filename: string; phonePath: string }>;
  shareAsset?(
    filename: string,
    mime: string,
    target: 'qq' | 'wechat',
    signal?: AbortSignal,
  ): Promise<unknown>;
  sendVoiceMessage?(
    request: {
      filename: string;
      mime: string;
      x: number;
      y: number;
      offsetMs?: number;
      maxDurationMs?: number;
    },
    signal?: AbortSignal,
  ): Promise<any>;
  playAudio?(
    filename: string,
    mime: string,
    signal?: AbortSignal,
  ): Promise<any>;
  synthesizeAsset?(text: string, signal?: AbortSignal): Promise<{ data: string; filename: string }>;
  status(signal?: AbortSignal): Promise<Observation>;
  observe(
    screenshot: boolean,
    sensitive: string[],
    signal?: AbortSignal,
    allowedSensitive?: string[],
    options?: { postAction?: boolean; baselineVisualSha?: string; flashScanSinceMs?: number },
  ): Promise<Observation>;
  execute(a: Action, signal?: AbortSignal): Promise<unknown>;
  abort(reason?: string): void;
  semanticInput?(
    request: {
      text: string;
      nodeId?: string;
      focus?: { x: number; y: number };
      expectedPackage?: string;
      expectedFingerprint?: string;
      freeRoam?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<unknown>;
  semanticSend?(request: SemanticSendRequest, signal?: AbortSignal): Promise<unknown>;
  hearing?(
    command: HearingCommand,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<any>;
  apps?(signal?: AbortSignal): Promise<any[]>;
  prepareDevice?(
    allowInsecureUnlock: boolean,
    signal?: AbortSignal,
  ): Promise<{ ready: boolean; woke: boolean; dismissed: boolean; reason: string }>;
}
