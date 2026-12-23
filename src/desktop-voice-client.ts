/**
 * Full-duplex hands-free desktop voice loop backed by local offline SenseVoice-Small ASR.
 * Captures 16 kHz mono Int16LE PCM in memory (never written to disk), performs lightweight
 * energy+hangover VAD, and supports immediate barge-in (speaking cancels companion TTS).
 */
export type DesktopVoicePhase =
  | 'idle'
  | 'listening'
  | 'user-speaking'
  | 'transcribing'
  | 'thinking'
  | 'companion-speaking';

export interface DesktopVoiceUtterance {
  text: string;
  emotion?: string;
  audioEvents?: string[];
  latencyMs?: number | null;
}

export interface DesktopVoiceOptions {
  rpc: (method: string, payload?: any) => Promise<any>;
  onPhase?: (phase: DesktopVoicePhase) => void;
  onLevel?: (level: number) => void;
  onBargeIn?: () => void;
  onUtterance: (utterance: DesktopVoiceUtterance, generation: number) => Promise<void>;
  onError?: (message: string) => void;
}

const TARGET_RATE = 16000;
const ONSET_RMS = 0.018;
const CONTINUE_RMS = 0.011;
const HANGOVER_MS = 850;
const MIN_SPEECH_MS = 320;
const MAX_UTTERANCE_MS = 16000;
const PRE_ROLL_CHUNKS = 4;

function downsampleToInt16(input: Float32Array, inputRate: number): Int16Array {
  if (inputRate === TARGET_RATE) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    }
    return out;
  }
  const ratio = inputRate / TARGET_RATE;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j++) {
      sum += input[j];
      count++;
    }
    const sample = Math.max(-1, Math.min(1, count > 0 ? sum / count : input[start] || 0));
    out[i] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
  }
  return out;
}

function int16ChunksToBase64(chunks: Int16Array[]): string {
  let totalSamples = 0;
  for (const c of chunks) totalSamples += c.length;
  const bytes = new Uint8Array(totalSamples * 2);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(new Uint8Array(c.buffer, c.byteOffset, c.byteLength), offset);
    offset += c.byteLength;
  }
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + step)));
  }
  return btoa(binary);
}

export function stopDesktopSpeech() {
  try {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  } catch {}
}

export function speakDesktopReply(
  text: string,
  prosody?: { rate?: number; pitch?: number },
  onStart?: () => void,
  onEnd?: () => void,
) {
  try {
    if (typeof window === 'undefined' || !('speechSynthesis' in window) || !text.trim()) {
      onEnd?.();
      return;
    }
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'zh-CN';
    u.rate = prosody?.rate ?? 1.03;
    u.pitch = prosody?.pitch ?? 1.05;
    u.onstart = () => onStart?.();
    u.onend = () => onEnd?.();
    u.onerror = () => onEnd?.();
    window.speechSynthesis.speak(u);
  } catch {
    onEnd?.();
  }
}

export class DesktopVoiceLoop {
  private active = false;
  private generation = 0;
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private preRoll: Int16Array[] = [];
  private speechChunks: Int16Array[] = [];
  private inSpeech = false;
  private onsetFrames = 0;
  private speechStartedAt = 0;
  private lastVoiceAt = 0;
  private phase: DesktopVoicePhase = 'idle';

  constructor(private readonly options: DesktopVoiceOptions) {}

  isRunning() {
    return this.active;
  }

  currentGeneration() {
    return this.generation;
  }

  setCompanionSpeaking(speaking: boolean) {
    if (!this.active) return;
    if (speaking) {
      this.setPhase('companion-speaking');
    } else if (this.phase === 'companion-speaking' || this.phase === 'thinking') {
      this.setPhase('listening');
    }
  }

  private setPhase(next: DesktopVoicePhase) {
    if (this.phase === next) return;
    this.phase = next;
    this.options.onPhase?.(next);
  }

  async start(): Promise<void> {
    if (this.active) return;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('当前环境不支持麦克风音频采集');
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
      video: false,
    });
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    const ctx: AudioContext = new AudioCtx();
    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);

    this.stream = stream;
    this.ctx = ctx;
    this.source = source;
    this.processor = processor;
    this.active = true;
    this.preRoll = [];
    this.speechChunks = [];
    this.inSpeech = false;
    this.onsetFrames = 0;
    this.setPhase('listening');

    processor.onaudioprocess = (event) => {
      if (!this.active) return;
      const input = event.inputBuffer.getChannelData(0);
      let sumSq = 0;
      for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
      const rms = Math.sqrt(sumSq / Math.max(1, input.length));
      this.options.onLevel?.(Math.min(1, rms * 12));
      const pcm = downsampleToInt16(input, ctx.sampleRate);
      const now = Date.now();

      if (!this.inSpeech) {
        this.preRoll.push(pcm);
        if (this.preRoll.length > PRE_ROLL_CHUNKS) this.preRoll.shift();
        if (rms >= ONSET_RMS) {
          this.onsetFrames++;
          if (this.onsetFrames >= 2) {
            // Instant barge-in: cancel companion speech and invalidate stale in-flight turns!
            const wasBusy =
              this.phase === 'companion-speaking' ||
              this.phase === 'thinking' ||
              (typeof window !== 'undefined' && window.speechSynthesis?.speaking);
            if (wasBusy) {
              stopDesktopSpeech();
              this.generation++;
              this.options.onBargeIn?.();
            }
            this.inSpeech = true;
            this.onsetFrames = 0;
            this.speechStartedAt = now;
            this.lastVoiceAt = now;
            this.speechChunks = [...this.preRoll];
            this.preRoll = [];
            this.setPhase('user-speaking');
          }
        } else {
          this.onsetFrames = 0;
        }
        return;
      }

      this.speechChunks.push(pcm);
      if (rms >= CONTINUE_RMS) this.lastVoiceAt = now;

      const elapsed = now - this.speechStartedAt;
      const silence = now - this.lastVoiceAt;
      if (silence >= HANGOVER_MS || elapsed >= MAX_UTTERANCE_MS) {
        const captured = this.speechChunks;
        this.speechChunks = [];
        this.inSpeech = false;
        this.onsetFrames = 0;
        if (elapsed >= MIN_SPEECH_MS && captured.length > 0) {
          void this.flushUtterance(captured);
        } else {
          this.setPhase('listening');
        }
      }
    };

    source.connect(processor);
    // Connect through a muted gain node so ScriptProcessorNode ticks without speaker feedback.
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    processor.connect(silentGain);
    silentGain.connect(ctx.destination);
  }

  private async flushUtterance(chunks: Int16Array[]) {
    const gen = ++this.generation;
    this.setPhase('transcribing');
    try {
      const pcmBase64 = int16ChunksToBase64(chunks);
      const res = await this.options.rpc('desktop-voice-transcribe', { pcmBase64 });
      if (!this.active || gen !== this.generation) return;
      const text = typeof res?.text === 'string' ? res.text.trim() : '';
      if (!text) {
        this.setPhase('listening');
        return;
      }
      this.setPhase('thinking');
      await this.options.onUtterance(
        {
          text,
          emotion: res.emotion,
          audioEvents: res.audioEvents,
          latencyMs: res.latencyMs,
        },
        gen,
      );
      if (this.active && gen === this.generation && this.phase === 'thinking') {
        this.setPhase('listening');
      }
    } catch (err) {
      if (this.active && gen === this.generation) {
        this.options.onError?.(String(err instanceof Error ? err.message : err));
        this.setPhase('listening');
      }
    }
  }

  stop() {
    this.active = false;
    this.generation++;
    this.inSpeech = false;
    this.preRoll = [];
    this.speechChunks = [];
    stopDesktopSpeech();
    try {
      this.processor?.disconnect();
    } catch {}
    try {
      this.source?.disconnect();
    } catch {}
    try {
      void this.ctx?.close();
    } catch {}
    try {
      this.stream?.getTracks().forEach((t) => t.stop());
    } catch {}
    this.processor = null;
    this.source = null;
    this.ctx = null;
    this.stream = null;
    this.setPhase('idle');
    this.options.onLevel?.(0);
  }
}

export interface DesktopCoListenUpdate {
  text: string;
  emotion?: string;
  audioEvents?: string[];
  at: string;
}

export interface DesktopCoListenOptions {
  rpc: (method: string, payload?: any) => Promise<any>;
  onSnippet?: (update: DesktopCoListenUpdate) => void;
  onState?: (active: boolean) => void;
  onError?: (message: string) => void;
}

const COLISTEN_RMS_FLOOR = 0.008;
const COLISTEN_WINDOW_MS = 6500;
const COLISTEN_MIN_ACTIVE_MS = 1200;

/**
 * Optional Windows desktop system-audio loopback co-listening (WASAPI via Electron displayMedia).
 * Captures 16 kHz mono Int16LE PCM purely in memory, drops video immediately, slices active audio
 * segments, and sends to local offline SenseVoice-Small via `desktop-colisten-ingest`.
 */
export class DesktopCoListenLoop {
  private active = false;
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private chunks: Int16Array[] = [];
  private activeMs = 0;
  private windowStartedAt = 0;
  private inflight = false;

  constructor(private readonly options: DesktopCoListenOptions) {}

  isRunning() {
    return this.active;
  }

  async start(): Promise<void> {
    if (this.active) return;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getDisplayMedia) {
      throw new Error('当前环境不支持桌面系统音频采集');
    }
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: true,
    });
    // Immediately release video tracks — co-listening only needs system audio!
    for (const vt of stream.getVideoTracks()) {
      vt.stop();
      stream.removeTrack(vt);
    }
    const audioTracks = stream.getAudioTracks();
    if (!audioTracks.length) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error('未获取到系统音频轨道（请在共享音频选项中勾选共享系统音频）');
    }

    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    const ctx: AudioContext = new AudioCtx();
    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);

    this.stream = stream;
    this.ctx = ctx;
    this.source = source;
    this.processor = processor;
    this.active = true;
    this.chunks = [];
    this.activeMs = 0;
    this.windowStartedAt = Date.now();
    this.options.onState?.(true);

    audioTracks[0].onended = () => {
      if (this.active) this.stop();
    };

    processor.onaudioprocess = (event) => {
      if (!this.active) return;
      const input = event.inputBuffer.getChannelData(0);
      const frameMs = (input.length / ctx.sampleRate) * 1000;
      let sumSq = 0;
      for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
      const rms = Math.sqrt(sumSq / Math.max(1, input.length));
      if (rms >= COLISTEN_RMS_FLOOR) {
        this.activeMs += frameMs;
      }
      this.chunks.push(downsampleToInt16(input, ctx.sampleRate));

      const now = Date.now();
      if (now - this.windowStartedAt >= COLISTEN_WINDOW_MS) {
        const captured = this.chunks;
        const hadSignal = this.activeMs >= COLISTEN_MIN_ACTIVE_MS;
        this.chunks = [];
        this.activeMs = 0;
        this.windowStartedAt = now;
        if (hadSignal && !this.inflight && captured.length) {
          void this.flush(captured);
        }
      }
    };

    source.connect(processor);
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    processor.connect(silentGain);
    silentGain.connect(ctx.destination);
  }

  private async flush(chunks: Int16Array[]) {
    this.inflight = true;
    try {
      const pcmBase64 = int16ChunksToBase64(chunks);
      const res = await this.options.rpc('desktop-colisten-ingest', { pcmBase64 });
      if (!this.active) return;
      if (res?.snippet?.text) {
        this.options.onSnippet?.(res.snippet);
      }
    } catch (err) {
      if (this.active) {
        this.options.onError?.(String(err instanceof Error ? err.message : err));
      }
    } finally {
      this.inflight = false;
    }
  }

  stop() {
    this.active = false;
    this.chunks = [];
    this.activeMs = 0;
    try {
      this.processor?.disconnect();
    } catch {}
    try {
      this.source?.disconnect();
    } catch {}
    try {
      void this.ctx?.close();
    } catch {}
    try {
      this.stream?.getTracks().forEach((t) => t.stop());
    } catch {}
    this.processor = null;
    this.source = null;
    this.ctx = null;
    this.stream = null;
    this.options.onState?.(false);
    void this.options.rpc('desktop-colisten-clear').catch(() => {});
  }
}
