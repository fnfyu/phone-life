import type { SettingsResult } from './settings-rpc.js';
import { executionTrace, traceStage } from './execution-trace.js';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { isAbsolute } from 'node:path';
import type { Config, Observation, Action, SemanticSendRequest } from './types.js';
import {
  perceptionDefaults,
  type TargetResolution,
  type TargetExecution,
  type RectPx,
  type ScreenOcr,
} from './screen-types.js';
import { devicePointToImage } from './screen-geometry.js';
import type { TapPreviewImage } from './tap-practice.js';
import type { CapturedVideo } from './media.js';
import { isInstallerPackage, isSystemPackage } from './safety.js';

export function resolveExecuteTimeoutMs(action: Action | undefined, baseMs: number): number {
  const floor = Math.max(5000, Number.isFinite(baseMs) ? baseMs : 5000);
  if (!action) return floor;
  switch (action.kind) {
    case 'speak':
      return 150000;
    case 'listen':
      return 110000;
    case 'inspect':
      return 45000;
    case 'scroll_until_text':
      return Math.max(floor, 25000);
    case 'compose_text':
      if (Array.isArray(action.messages) && action.messages.length >= 2) {
        return Math.max(floor, 15000 + action.messages.length * 10000);
      }
      return Math.max(floor, 18000);
    case 'tap_and_type':
    case 'replace_text':
    case 'clear_text':
    case 'text':
    case 'send_chat':
      return Math.max(floor, 18000);
    case 'wait': {
      const waitMs = Math.min(20000, Math.max(0, Number(action.duration) || 1500));
      return Math.max(floor, waitMs + 5000);
    }
    case 'relaunch':
      return Math.max(floor, 15000);
    case 'launch':
      return Math.max(floor, action.closePackage ? 15000 : 10000);
    case 'close_app':
      return Math.max(floor, 10000);
    case 'action_sequence':
      return Math.max(floor, 25000);
    case 'multi_tap':
      return Math.max(floor, 12000);
    case 'multi_gesture':
    case 'two_finger_swipe':
    case 'rotate_gesture':
    case 'fling':
    case 'edge_swipe':
    case 'system_action':
    case 'set_orientation':
    case 'clipboard_set':
    case 'clipboard_get':
    case 'text_select':
    case 'drag_slider':
    case 'pinch_zoom':
    case 'gesture':
    case 'scroll':
    case 'swipe':
    case 'open_url':
      return Math.max(floor, 10000);
    default:
      return floor;
  }
}

export class Controller {
  private videoPeer?: Controller;
  private videoReady?: () => void;
  private videoOwner?: { serial: string; pid: string; origin: string };
  private child?: ChildProcessWithoutNullStreams;
  private targetRequest?: { id: string; serial: string };
  private targetCancel?: Promise<unknown>;
  private pending = new Map<string, { resolve: (x: any) => void; reject: (e: Error) => void }>();
  private counter = 0;
  private terminationUncertain = false;
  private noticePeer?: Controller;
  private hearingPeer?: Controller;
  private audioPeer?: Controller;
  private readQueue: Promise<unknown> = Promise.resolve();
  private hearingQueue: Promise<unknown> = Promise.resolve();
  private generation = 0;
  constructor(
    private configuration: () => Config,
    private readonly voiceBridgeApk?: string,
    private readonly assetRoot?: string,
  ) {}
  private start() {
    // The exit listener clears child once the process is confirmed gone; only a
    // still-unconfirmed child keeps the hard block, so a failed taskkill can self-recover.
    if (this.terminationUncertain) {
      if (this.child)
        throw new Error('无法确认旧设备进程树已终止；请检查并重启 Phone Life 后再操作');
      this.terminationUncertain = false;
    }
    if (this.child) return;
    const c = this.configuration();
    const script = fileURLToPath(new URL('../controller/server.py', import.meta.url));
    const child = spawn(
      c.pythonPath,
      ['-u', script, ...(isAbsolute(c.adbPath) ? ['--adb', c.adbPath] : [])],
      {
        stdio: 'pipe',
        windowsHide: true,
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          ...(this.voiceBridgeApk ? { PHONE_LIFE_VOICE_APK: this.voiceBridgeApk } : {}),
          ...(this.assetRoot ? { PHONE_LIFE_ASSET_ROOT: this.assetRoot } : {}),
          ...(c.tesseractPath ? { PHONE_LIFE_TESSERACT: c.tesseractPath } : {}),
          ...(c.tessdataPath ? { PHONE_LIFE_TESSDATA: c.tessdataPath } : {}),
        },
      },
    );
    this.child = child;
    createInterface({ input: child.stdout }).on('line', (line) => {
      try {
        const r = JSON.parse(line);
        if (r.id === null && r.ok === false) {
          this.rejectPending(
            Object.assign(new Error(r.error?.message ?? '控制器协议错误'), { code: r.error?.code }),
          );
          return;
        }
        if (r.event === 'video-owner') {
          if (r.serial !== c.serial || !/^\d+$/.test(r.pid) || !/^\d+$/.test(r.origin))
            throw Error('无效录像进程');
          this.videoOwner = { serial: r.serial, pid: r.pid, origin: r.origin };
          return;
        }
        if (r.event === 'video-ready') {
          this.videoReady?.();
          return;
        }
        const p = this.pending.get(String(r.id));
        if (!p) return;
        this.pending.delete(String(r.id));
        r.ok
          ? p.resolve(r.result)
          : p.reject(
              Object.assign(new Error(r.error?.message ?? '设备操作失败'), {
                code: r.error?.code,
                ...(typeof r.error?.dispatched === 'boolean'
                  ? { dispatched: r.error.dispatched }
                  : {}),
              }),
            );
      } catch {
        this.abort('控制服务返回无效协议');
      }
    });
    child.stderr.on('data', () => {});
    child.stdin.on('error', () => {
      if (this.child === child) this.abort('控制服务输入管道已关闭');
    });
    const settled = (reason: string) => {
      if (this.child !== child) return;
      this.child = undefined;
      this.rejectPending(reason);
    };
    child.on('error', () => settled('控制服务无法启动，请检查 Python 与 ADB'));
    child.on('exit', () => settled('控制服务已退出'));
  }
  async call<T>(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    const started = performance.now(),
      context = executionTrace.getStore(),
      traceId = context?.id;
    const record = (data: Record<string, unknown>) => {
      if (context) executionTrace.run(context, () => traceStage('controller', data));
    };
    params = { ...params, ...(traceId ? { traceId } : {}) };
    signal?.throwIfAborted();
    if (this.pending.size) throw new Error('手机控制互斥锁已占用');
    this.start();
    const id = String(++this.counter);
    const action = params.action as Action | undefined,
      c = this.configuration();
    // Observation includes UI acquisition/fallback, pixels and metadata, independently of input latency.
    const observationTimeoutMs = Math.max(
      c.actionTimeoutSeconds * 1000,
      30000,
      (c.perception ?? perceptionDefaults).uiautomatorTimeoutMs + 25000,
    );
    const timeoutMs =
      method === 'observe'
        ? observationTimeoutMs
        : method === 'apps'
          ? 15000
          : method === 'timeline-status'
            ? 2500
          : method === 'capture-video'
            ? Number(params.duration) * 3 + 15000
            : method === 'cancel-target'
              ? 4000
              : method === 'screen-ocr'
                ? 45000
                : method === 'perception-status'
                  ? 12000
                  : method === 'capture-audio'
                    ? 110000
                    : action?.kind === 'inspect'
                      ? 45000
                      : method === 'tts-export'
                        ? 150000
                        : method === 'asset-share'
                          ? 90000
                          : method === 'voice-message' || method === 'play-audio'
                            ? 120000
                          : method === 'capture-control'
                            ? 7000
                            : method.startsWith('hearing-')
                              ? 12000
                              : method.startsWith('bridge-')
                                ? 12000
                              : method === 'prepare-device'
                                ? 25000
                                : method.startsWith('install-')
                                  ? 125000
                                  : method === 'execute'
                                    ? resolveExecuteTimeoutMs(action, c.actionTimeoutSeconds * 1000)
                                    : action?.kind === 'speak'
                                      ? 150000
                                      : action?.kind === 'listen'
                                        ? 110000
                                        : method === 'semantic-input' || method === 'semantic-send'
                                          ? Math.max(c.actionTimeoutSeconds * 1000, 15000)
                                          : this.configuration().actionTimeoutSeconds * 1000;
    return new Promise<T>((resolve, reject) => {
      const nonDestructive = method === 'timeline-status';
      const timer = setTimeout(() => {
        const timeoutErr = Object.assign(
          new Error('设备操作超时：' + method + '（' + timeoutMs + ' ms）'),
          {
            code: 'CONTROLLER_TIMEOUT',
            method,
            timeoutMs,
          },
        );
        if (nonDestructive) {
          const entry = this.pending.get(id);
          if (entry) {
            this.pending.delete(id);
            entry.reject(timeoutErr);
          }
          return;
        }
        this.abort(timeoutErr);
      }, timeoutMs);
      const cancel = () => {
        if (nonDestructive) {
          const entry = this.pending.get(id);
          if (entry) {
            this.pending.delete(id);
            entry.reject(new Error('设备操作取消'));
          }
          return;
        }
        this.abort('设备操作取消');
      };
      signal?.addEventListener('abort', cancel, { once: true });
      const clean = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
      };
      this.pending.set(id, {
        resolve: (x) => {
          clean();
          record({
            method,
            elapsedMs: performance.now() - started,
            status: 'ok',
            entry: 'controller/server.py',
            timing: (x as any)?.timing,
            transport: (x as any)?.transport,
            traceId,
          });
          resolve(x);
        },
        reject: (e) => {
          clean();
          record({
            method,
            elapsedMs: performance.now() - started,
            status: 'failed',
            code: (e as any).code ?? 'CONTROLLER_ABORTED',
            timeoutMs,
            traceId,
          });
          reject(e);
        },
      });
      this.child!.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }
  private readBridge<T>(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T> {
    const generation = this.generation;
    const job = this.readQueue.then(() => {
      if (generation !== this.generation) throw new Error('桥接读取已取消');
      this.noticePeer ??= new Controller(this.configuration, this.voiceBridgeApk, this.assetRoot);
      return this.noticePeer.call<T>(
        method,
        { serial: this.configuration().serial, ...params },
        signal,
      );
    });
    this.readQueue = job.catch(() => {});
    return job;
  }
  bridgeStatus(signal?: AbortSignal) {
    return this.readBridge<SettingsResult<'bridge-status'>>('bridge-status', {}, signal);
  }
  bridgeConfigure(enabled: boolean, signal?: AbortSignal) {
    return this.readBridge(
      'bridge-config',
      {
        notificationsEnabled: enabled,
        notificationsPackages: this.configuration().notificationPackages ?? [
          'com.tencent.mobileqq',
          'com.tencent.mm',
        ],
      },
      signal,
    );
  }
  bridgeNotifications(after: number, signal?: AbortSignal) {
    return this.readBridge<any>('bridge-notifications', { after, limit: 50 }, signal);
  }
  bridgeSettings(page: 'notifications' | 'capture', signal?: AbortSignal) {
    return this.readBridge<SettingsResult<'bridge-settings'>>('bridge-settings', { page }, signal);
  }
  async captureControl(action: 'pause' | 'resume' | 'revoke') {
    const control = new Controller(this.configuration, this.voiceBridgeApk, this.assetRoot);
    try {
      return await control.call('capture-control', { serial: this.configuration().serial, action });
    } finally {
      control.abort();
    }
  }
  async captureAudio(duration: number, signal?: AbortSignal) {
    this.audioPeer ??= new Controller(this.configuration, this.voiceBridgeApk, this.assetRoot);
    try {
      return await this.audioPeer.call<any>(
        'capture-audio',
        { serial: this.configuration().serial, duration },
        signal,
      );
    } finally {
      if (signal?.aborted) await this.captureControl('pause').catch(() => {});
    }
  }
  hearing(
    command: 'hearing-start' | 'hearing-renew' | 'hearing-poll' | 'hearing-stop',
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    const generation = this.generation;
    const job = this.hearingQueue.then(() => {
      if (generation !== this.generation) throw new Error('听觉通道已取消');
      this.hearingPeer ??= new Controller(this.configuration, this.voiceBridgeApk, this.assetRoot);
      return this.hearingPeer.call<any>(
        command,
        { serial: this.configuration().serial, ...args },
        signal,
      );
    });
    this.hearingQueue = job.catch(() => {});
    return job;
  }
  async semanticInput(
    request: {
      text: string;
      nodeId?: string;
      focus?: { x: number; y: number };
      expectedPackage?: string;
      expectedFingerprint?: string;
      freeRoam?: boolean;
    },
    signal?: AbortSignal,
  ) {
    const c = this.configuration();
    const r = await this.call<any>(
      'semantic-input',
      { serial: c.serial, ...request, freeRoam: c.freeRoam === true },
      signal,
    );
    const e = r.execution ?? {};
    return {
      ...r,
      dispatched: e.textAttempted === true,
      acknowledged: e.inputAcknowledged === true,
      verified: e.verified === true,
      sent: false,
    };
  }
  async restoreAccessibility(signal?: AbortSignal) {
    signal?.throwIfAborted();
    const c = this.configuration();
    if (!c.dataConsent || !c.dedicatedDeviceConfirmed)
      return { status: 'not-authorized', ready: false };
    try {
      return await this.call<any>(
        'restore-accessibility',
        { serial: c.serial, authorized: true },
        signal,
      );
    } catch (error) {
      if (signal?.aborted) throw error;
      return {
        status: 'failed',
        ready: false,
        code: (error as { code?: string }).code ?? 'CONTROLLER_UNAVAILABLE',
      };
    }
  }
  async semanticSend(request: SemanticSendRequest, signal?: AbortSignal) {
    const c = this.configuration();
    const r = await this.call<any>(
      'semantic-send',
      { ...request, serial: c.serial, freeRoam: c.freeRoam === true },
      signal,
    );
    const e = r.execution ?? {};
    return {
      ...r,
      dispatched:
        typeof e.sendAttempted === 'boolean'
          ? e.sendAttempted
          : e.sendAcknowledged === true || e.phase === 'outcome-unverified',
      acknowledged: e.sendAcknowledged === true,
      verified: e.verified === true,
      deliveryVerified: false,
    };
  }
  scanPhoneAssets(signal?: AbortSignal) {
    return this.call<{ items: { phonePath: string; filename: string; mime: string }[] }>(
      'asset-list-phone',
      { serial: this.configuration().serial },
      signal,
    );
  }
  readPhoneAsset(phonePath: string, signal?: AbortSignal) {
    return this.call<{ data: string; filename: string; phonePath: string }>(
      'asset-read-phone',
      { serial: this.configuration().serial, phonePath },
      signal,
    );
  }
  shareAsset(filename: string, mime: string, target: 'qq' | 'wechat', signal?: AbortSignal) {
    return this.call(
      'asset-share',
      { serial: this.configuration().serial, filename, mime, target },
      signal,
    );
  }
  sendVoiceMessage(
    request: {
      filename: string;
      mime: string;
      x: number;
      y: number;
      offsetMs?: number;
      maxDurationMs?: number;
    },
    signal?: AbortSignal,
  ) {
    return this.call<any>(
      'voice-message',
      {
        serial: this.configuration().serial,
        filename: request.filename,
        mime: request.mime,
        x: request.x,
        y: request.y,
        ...(request.offsetMs !== undefined ? { offsetMs: request.offsetMs } : {}),
        ...(request.maxDurationMs !== undefined ? { maxDurationMs: request.maxDurationMs } : {}),
      },
      signal,
    );
  }
  playAudio(filename: string, mime: string, signal?: AbortSignal) {
    return this.call<any>(
      'play-audio',
      { serial: this.configuration().serial, filename, mime },
      signal,
    );
  }
  async synthesizeAsset(text: string, signal?: AbortSignal) {
    const meta = await this.call<any>(
      'tts-export',
      { serial: this.configuration().serial, text },
      signal,
    );
    if (!meta.completed) throw new Error('离线语音文件合成未完成：' + meta.status);
    const chunks: Buffer[] = [];
    let offset = 0;
    while (offset < meta.bytes) {
      signal?.throwIfAborted();
      const chunk = await this.call<any>(
        'tts-read',
        { serial: this.configuration().serial, audioId: meta.audioId, offset, count: 32768 },
        signal,
      );
      if (!chunk.completed || chunk.nextOffset <= offset || chunk.bytes !== meta.bytes)
        throw new Error('语音文件读取未确认');
      chunks.push(Buffer.from(chunk.base64, 'base64'));
      offset = chunk.nextOffset;
    }
    return { data: Buffer.concat(chunks).toString('base64'), filename: meta.audioId };
  }
  devices(signal?: AbortSignal) {
    return this.call<any[]>('devices', {}, signal);
  }
  renderTapPreview(o: Observation, point: { x: number; y: number }, signal?: AbortSignal) {
    return this.call<TapPreviewImage>(
      'tap-preview',
      {
        serial: o.serial,
        observationId: o.screen!.observationId,
        screenshotId: o.screen!.image!.id,
        point: devicePointToImage(point, o.screen!.image!, o.screen!.geometry),
      },
      signal,
    );
  }
  cropRegion(
    o: Observation,
    region: 'auto' | [number, number, number, number],
    signal?: AbortSignal,
  ) {
    return this.call<{
      png: string;
      cropPx: [number, number, number, number];
      cropNormalized: [number, number, number, number];
      originalSize: [number, number];
      cropSize: [number, number];
      observationId: string;
      package: string;
    }>(
      'crop-region',
      {
        serial: o.serial,
        observationId: o.screen!.observationId,
        screenshotId: o.screen!.image!.id,
        region,
      },
      signal,
    );
  }
  captureVideo(
    duration: number,
    sensitivePackages: string[],
    signal?: AbortSignal,
    allowedSensitivePackages: string[] = [],
    options?: number | { sinceAt?: string; lookbackMs?: number; maxFrames?: number },
  ) {
    const c = this.configuration();
    const opts = typeof options === 'number' ? { maxFrames: options } : (options ?? {});
    const maxFrames = Math.max(
      4,
      Math.min(
        c.perception.mediaCaptureMaxFrames,
        opts.maxFrames ?? 12,
      ),
    );
    return this.call<CapturedVideo>(
      'capture-video',
      {
        serial: c.serial,
        duration,
        maxFrames,
        bitRate: c.perception.mediaCaptureBitRate,
        dataConsent: c.dataConsent,
        freeRoam: c.freeRoam,
        sensitivePackages,
        allowedSensitivePackages,
        ...(opts.sinceAt ? { sinceAt: opts.sinceAt } : {}),
        ...(typeof opts.lookbackMs === 'number' ? { lookbackMs: opts.lookbackMs } : {}),
      },
      signal,
    );
  }
  startVideo(
    duration: number,
    sensitivePackages: string[],
    signal?: AbortSignal,
    allowedSensitivePackages: string[] = [],
  ) {
    if (this.videoPeer) throw new Error('已有视频片段正在采集');
    const peer = new Controller(this.configuration, this.voiceBridgeApk, this.assetRoot);
    this.videoPeer = peer;
    const context = executionTrace.getStore();
    let resolveReady!: () => void,
      rejectReady!: (e: unknown) => void,
      readySeen = false;
    const ready = new Promise<void>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    peer.videoReady = () => {
      readySeen = true;
      if (context)
        executionTrace.run(context, () =>
          traceStage('video-ready', {
            source: 'adb-screenrecord-h264',
            basis: 'first-h264-bitstream',
          }),
        );
      resolveReady();
    };
    // Pre-roll captures via standalone full-resolution screenrecord; cap to 8 frames (<=2 storyboards)
    // so the post-action model request stays well within vision API latency budgets.
    const done = peer
      .captureVideo(duration, sensitivePackages, signal, allowedSensitivePackages, 8)
      .then(
        (result) => {
          if (!readySeen) {
            const error = new Error('录制未报告视频流就绪');
            rejectReady(error);
            throw error;
          }
          return result;
        },
        (error) => {
          rejectReady(error);
          throw error;
        },
      )
      .finally(() => {
        peer.videoReady = undefined;
        peer.abort('视频片段已结束');
        if (this.videoPeer === peer) this.videoPeer = undefined;
      });
    return { ready, done };
  }
  status(signal?: AbortSignal) {
    return this.call<Observation>('status', { serial: this.configuration().serial }, signal);
  }
  apps(signal?: AbortSignal) {
    return this.call<any[]>('apps', { serial: this.configuration().serial }, signal);
  }
  prepareDevice(allowInsecureUnlock: boolean, signal?: AbortSignal) {
    return this.call<{ ready: boolean; woke: boolean; dismissed: boolean; reason: string }>(
      'prepare-device',
      { serial: this.configuration().serial, allowInsecureUnlock },
      signal,
    );
  }
  installPhoneBridge(signal?: AbortSignal) {
    return this.call<{ package: string; installed: boolean }>(
      'install-phone-bridge',
      { serial: this.configuration().serial },
      signal,
    );
  }
  installVoiceBridge(signal?: AbortSignal) {
    return this.installPhoneBridge(signal);
  }
  async observe(
    includeScreenshot: boolean,
    sensitivePackages: string[],
    signal?: AbortSignal,
    allowedSensitivePackages: string[] = [],
    options?: { postAction?: boolean; baselineVisualSha?: string; flashScanSinceMs?: number },
  ) {
    const c = this.configuration(),
      p = c.perception ?? perceptionDefaults,
      started = performance.now();
    const perception = {
      ocrEnabled: p.ocrEnabled,
      visionEnabled: p.visionEnabled,
      maxObservationAgeMs: p.maxObservationAgeMs,
      maxSkewMs: p.maxSkewMs,
      groundingTimeoutMs: p.groundingTimeoutMs,
      uiautomatorTimeoutMs: p.uiautomatorTimeoutMs,
      uiautomatorCooldownMs: p.uiautomatorCooldownMs,
    };
    const o = await this.call<Observation>(
      'observe',
      {
        serial: c.serial,
        includeScreenshot,
        sensitivePackages,
        allowedSensitivePackages,
        perception,
        ...(options?.postAction ? { postAction: true } : {}),
        ...(options?.baselineVisualSha ? { baselineVisualSha: options.baselineVisualSha } : {}),
        ...(typeof options?.flashScanSinceMs === 'number'
          ? { flashScanSinceMs: options.flashScanSinceMs }
          : {}),
        freeRoam: c.freeRoam === true,
        dataConsent: c.dataConsent === true,
      },
      signal,
    );
    if (o.timing) o.timing.controllerRoundTripMs = performance.now() - started;
    return o;
  }
  perceptionStatus(signal?: AbortSignal) {
    return this.call<any>('perception-status', { serial: this.configuration().serial }, signal);
  }
  screenOcr(observation: Observation, region?: RectPx, signal?: AbortSignal) {
    return this.call<ScreenOcr>(
      'screen-ocr',
      {
        serial: this.configuration().serial,
        observationId: observation.screen?.observationId,
        screenshotId: observation.screen?.image?.id,
        ...(region ? { region } : {}),
      },
      signal,
    );
  }
  async executeTarget(
    target: TargetResolution,
    requestId: string,
    signal?: AbortSignal,
  ): Promise<TargetExecution> {
    const serial = this.configuration().serial;
    this.targetRequest = { id: requestId, serial };
    try {
      return await this.call<TargetExecution>(
        'execute-target',
        { serial, requestId, target },
        signal,
      );
    } finally {
      if (this.targetRequest?.id === requestId) this.targetRequest = undefined;
    }
  }
  async stopFrames() {
    if (this.child && !this.pending.size) await this.call('stop-frames', {});
  }
  async timelineStatus(signal?: AbortSignal) {
    if (!this.child || this.pending.size) return { active: false };
    try {
      return await this.call<{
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
      }>('timeline-status', {}, signal);
    } catch {
      return { active: false };
    }
  }
  async settleTargetCancellation() {
    await this.targetCancel;
  }
  execute(action: Action, signal?: AbortSignal) {
    const c = this.configuration();
    const allowedSensitivePackages = [
      ...c.sensitiveApps,
      'com.android.settings',
      'com.android.systemui',
      'com.android.permissioncontroller',
      'com.google.android.permissioncontroller',
      'com.android.packageinstaller',
      'com.google.android.packageinstaller',
      'com.eg.android.AlipayGphone',
    ].filter(
      (pkg) =>
        !c.denyApps.includes(pkg) &&
        ((c.allowSystemSettings && isSystemPackage(pkg)) ||
          (c.allowAppInstalls && isInstallerPackage(pkg)) ||
          (c.allowPurchases && pkg === 'com.eg.android.AlipayGphone')),
    );
    return this.call('execute', { serial: c.serial, action, allowedSensitivePackages }, signal);
  }
  abort(reason: string | Error = '控制服务停止') {
    this.stopVideoOwner();
    const target = this.targetRequest;
    this.targetRequest = undefined;
    if (target) {
      const c = { ...this.configuration(), serial: target.serial };
      const cancel = new Controller(() => c, this.voiceBridgeApk, this.assetRoot);
      this.targetCancel = cancel
        .call('cancel-target', { serial: target.serial, requestId: target.id })
        .catch(() => {})
        .finally(() => cancel.abort());
    }
    this.generation++;
    const video = this.videoPeer;
    this.videoPeer = undefined;
    video?.abort(reason);
    this.noticePeer?.abort(reason);
    this.hearingPeer?.abort(reason);
    this.audioPeer?.abort(reason);
    const child = this.child;
    if (child?.pid) {
      if (process.platform === 'win32') {
        const result = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
          timeout: 10000,
        });
        if (result.status !== 0) {
          this.terminationUncertain = true;
          child.kill();
        }
      } else child.kill();
    }
    this.child = undefined;
    this.rejectPending(reason);
  }
  private stopVideoOwner() {
    const owner = this.videoOwner;
    this.videoOwner = undefined;
    if (!owner) return;
    const { pid, origin, serial } = owner;
    const script = `if [ "$(cut -d ' ' -f 22 /proc/${pid}/stat 2>/dev/null)" = "${origin}" ] && [ "$(cat /proc/${pid}/comm 2>/dev/null)" = screenrecord ]; then kill -INT ${pid}; fi`;
    spawnSync(this.configuration().adbPath, ['-s', serial, 'shell', script], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 2500,
    });
  }
  private rejectPending(reason: string | Error) {
    for (const p of this.pending.values())
      p.reject(typeof reason === 'string' ? new Error(reason) : reason);
    this.pending.clear();
  }
}
