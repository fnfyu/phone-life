import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { Store, redact } from './store.js';
import type { Observation } from './types.js';

export interface TimedFrame {
  at: string;
  screenshot: string;
  sampleCount?: number;
  audioCaption?: string;
}
export interface CapturedVideo {
  source:
    | 'adb-screenrecord-h264'
    | 'screen-timeline-slice'
    | 'screen-timeline-catchup'
    | 'adb-hw-timeline';
  package: string;
  startedAt: string;
  endedAt: string;
  timeBasis: string;
  decodedFrames: number;
  duplicateFrames: number;
  droppedFrames: number;
  encodedBytes: number;
  maxDecodeGapMs: number;
  catchupMs?: number;
  samples: { at: string; text: string; index: number; offsetMs: number }[];
  frames: TimedFrame[];
}
export interface MediaSession {
  id: string;
  title: string;
  package: string;
  startedAt: string;
  endedAt: string;
  sampleCount: number;
  observedSeconds: number;
  samples: { at: string; text: string }[];
  audio: 'not-captured' | 'internal-sample';
  audioEvidence?: Record<string, unknown>;
  evidence: 'sparse-frames-and-visible-text' | 'decoded-video-keyframes';
  trigger?: 'watch' | 'preroll';
  capture?: Omit<CapturedVideo, 'samples' | 'frames'>;
  pageSampleCounts?: number[];
  presentedPages?: number;
  reflections?: { from: number; to: number; summary: string; uncertainty: string }[];
  status: 'observed' | 'interrupted';
  summary?: string;
  uncertainty?: string;
  reflectionAt?: string;
}
/** Bounded temporal observation, not continuous video/audio understanding. Images stay in memory until the host call. */
export class MediaJournal {
  constructor(private readonly store: Store) {}
  sessions(): MediaSession[] {
    return this.store.get<MediaSession[]>('mediaSessions') ?? [];
  }
  recentContext(excludeId?: string) {
    return this.sessions()
      .filter((s) => s.id !== excludeId)
      .slice(0, 2)
      .map(({ samples, ...session }) => {
        const nonEmpty = samples.filter((sample) => sample.text.trim());
        return {
          ...session,
          samples: nonEmpty.slice(-8),
          samplesWithoutText: samples.length - nonEmpty.length,
        };
      });
  }
  context(id: string, from: number, to: number) {
    const s = this.sessions().find((s) => s.id === id);
    if (!s) return null;
    const counts = s.pageSampleCounts ?? Array(s.sampleCount).fill(1),
      start = counts.slice(0, from).reduce((a, b) => a + b, 0),
      end = counts.slice(0, to).reduce((a, b) => a + b, 0);
    return {
      ...s,
      reflections: undefined,
      samples: s.samples.slice(start, end),
      nextPage: from + 1,
      batchEnd: to,
      totalPages: counts.length,
      remainingPages: counts.length - to,
    };
  }
  private persist(session: MediaSession) {
    this.store.set(
      'mediaSessions',
      [session, ...this.sessions().filter((s) => s.id !== session.id)].slice(0, 100),
    );
  }
  async sample(
    duration: number,
    observe: (signal: AbortSignal) => Promise<Observation>,
    signal: AbortSignal,
    pause: (ms: number, signal: AbortSignal) => Promise<unknown> = (ms, s) =>
      wait(ms, undefined, { signal: s }),
    capture?: () => Promise<CapturedVideo>,
    trigger: 'watch' | 'preroll' = 'watch',
  ): Promise<{ session: MediaSession; frames: TimedFrame[] }> {
    if (!Number.isInteger(duration) || duration < 5000 || duration > 20000)
      throw new Error('观察片段为5000–20000毫秒');
    const session: MediaSession = {
      id: randomUUID(),
      title: '尚未读取的画面片段',
      package: '',
      startedAt: new Date().toISOString(),
      endedAt: '',
      sampleCount: 0,
      observedSeconds: 0,
      samples: [],
      audio: 'not-captured',
      evidence: 'sparse-frames-and-visible-text',
      trigger,
      status: 'interrupted',
    };
    const frames: TimedFrame[] = [];
    const start = performance.now();
    if (capture) {
      try {
        const video = await capture();
        signal.throwIfAborted();
        const { frames: pages, samples, ...metadata } = video;
        Object.assign(session, {
          package: video.package,
          title: video.package + ' 的视频片段',
          startedAt: video.startedAt,
          endedAt: video.endedAt,
          sampleCount: samples.length,
          samples,
          capture: metadata,
          evidence: 'decoded-video-keyframes',
          pageSampleCounts: pages.map((p) => p.sampleCount ?? 1),
          presentedPages: 0,
          status: 'observed',
        });
        session.observedSeconds = Math.max(
          0,
          (Date.parse(video.endedAt) - Date.parse(video.startedAt)) / 1000,
        );
        frames.push(...pages);
        return { session, frames };
      } finally {
        if (!session.endedAt) session.endedAt = new Date().toISOString();
        this.persist(session);
        this.store.event('media-sampled', {
          ...session,
          uncertainty: '连续视频解码后的选帧，不等于看完；未呈现页、丢弃帧与解码时间基准见元数据',
        });
      }
    }
    const window = AbortSignal.any([signal, AbortSignal.timeout(duration)]);
    try {
      for (let i = 0; i < 3; i++) {
        window.throwIfAborted();
        const remaining = start + (i * duration) / 3 - performance.now();
        if (remaining > 0) await pause(remaining, window);
        window.throwIfAborted();
        const o = await observe(window);
        window.throwIfAborted();
        if (o.sensitive || o.ui.some((n) => n.password) || !o.screenshot)
          throw new Error('媒体观察遇到敏感/无图像界面，停止采样');
        if (session.package && session.package !== o.package)
          throw new Error('观察期间应用变化，停止采样');
        session.package = o.package;
        const text = redact(
          o.ui
            .filter((n) => !n.editable)
            .map((n) => n.text || n.description)
            .filter(Boolean)
            .join(' · '),
        ).slice(0, 1000);
        if (!i) session.title = text.slice(0, 100) || `${o.package} 的画面片段`;
        session.samples.push({ at: o.observedAt, text });
        frames.push({ at: o.observedAt, screenshot: o.screenshot, sampleCount: 1 });
        session.sampleCount = frames.length;
      }
      session.pageSampleCounts = frames.map((f) => f.sampleCount ?? 1);
      session.presentedPages = 0;
      session.status = 'observed';
      return { session, frames };
    } finally {
      session.endedAt = new Date().toISOString();
      session.observedSeconds = Math.max(
        0,
        (Date.parse(session.endedAt) - Date.parse(session.startedAt)) / 1000,
      );
      this.persist(session);
      this.store.event('media-sampled', {
        ...session,
        summary: undefined,
        uncertainty: '仅离散采样画面与可见文字；未采集视频音轨，不能声称看完或听懂全部内容',
      });
    }
  }
  attachAudio(audio: Record<string, any>, id?: string) {
    if (audio?.source !== 'android-audio-playback-capture' || typeof audio.package !== 'string')
      return;
    const session = this.sessions().find(
      (s) =>
        (!id || s.id === id) &&
        s.package === audio.package &&
        s.status === 'observed' &&
        Date.now() - Date.parse(s.endedAt) < 120000,
    );
    if (!session) return;
    session.audioEvidence = audio;
    session.audio = audio.signalDetected === true ? 'internal-sample' : 'not-captured';
    this.persist(session);
  }
  presented(id: string, pages: number) {
    const session = this.sessions().find((s) => s.id === id);
    if (session) {
      session.presentedPages = Math.max(session.presentedPages ?? 0, pages);
      this.persist(session);
    }
  }
  reflect(
    id: string,
    summary: unknown,
    uncertainty: unknown,
    range?: { from: number; to: number },
  ) {
    const session = this.sessions().find((s) => s.id === id);
    if (!session || session.status !== 'observed') return;
    if (typeof summary !== 'string' || !summary.trim() || summary.length > 1800) return;
    if (range) {
      session.reflections = [
        ...(session.reflections ?? []),
        {
          ...range,
          summary: redact(summary),
          uncertainty: typeof uncertainty === 'string' ? redact(uncertainty) : '',
        },
      ];
      session.summary = session.reflections
        .map((r) => `分镜页${r.from + 1}–${r.to}：${r.summary}`)
        .join('\n')
        .slice(0, 1800);
    } else session.summary = redact(summary);
    session.uncertainty =
      (session.evidence === 'decoded-video-keyframes'
        ? `连续采集后的关键帧；已呈现${session.presentedPages ?? 0}/${session.pageSampleCounts?.length ?? 0}页，丢弃${session.capture?.droppedFrames ?? 0}个变化帧；原视频呈现时间不可得，时间标签为解码接收时间。`
        : '仅依据离散帧和可见文字。') +
      (session.audio === 'internal-sample'
        ? session.audioEvidence?.mode === 'continuous-hearing'
          ? '已对齐连续内部音轨自动转写（含情绪/声音事件线索），自动转写可能有误。'
          : '仅有单次内部音轨样本，自动转写可能有误。'
        : '未采集音轨或未获得有效音轨信号。') +
      (typeof uncertainty === 'string' ? redact(uncertainty).slice(0, 800) : '其余内容未知。');
    session.reflectionAt = new Date().toISOString();
    this.persist(session);
    this.store.remember(
      'episodic',
      `片段观察（非完整观看，${session.audio === 'internal-sample' ? '有内部音轨样本' : '无有效音轨'}）：${session.summary}\n局限：${session.uncertainty}`,
      0.65,
      0.65,
      `media:${id}; ${session.sampleCount} samples ${session.startedAt}–${session.endedAt}`,
    );
  }
}
