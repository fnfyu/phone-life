import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { humanAppName } from './client-format.js';
import { computeTextOverlap } from './life-rhythm.js';
import { readMemoryRecord, writeMemoryRecord } from './memory-records.js';
import { cleanShareTitle } from './proactive-share.js';
import { Store, redact } from './store.js';
import type { Observation } from './types.js';

const WATCHED_VIDEOS_KEY = 'watchedVideosV1';
const MAX_WATCHED_VIDEOS = 60;
const WATCHED_TTL_MS = 14 * 24 * 3600_000;
const MERGE_SAME_STREAM_MS = 4 * 60_000;
const VIDEO_PACKAGE_RE =
  /piliplus|bili|aweme|douyin|tiktok|gifmaker|kuaishou|youtube|youku|qiyi|qqlive|mgtv|xigua|acfun|video|player/i;

export function isVideoPackage(pkg?: string): boolean {
  return typeof pkg === 'string' && VIDEO_PACKAGE_RE.test(pkg);
}

export interface WatchedVideoEntry {
  id: string;
  package: string;
  appName: string;
  title: string;
  hasScreenTitle: boolean;
  gist: string;
  watchedSeconds: number;
  watchCount: number;
  firstWatchedAt: string;
  lastWatchedAt: string;
  memoryId?: string;
}

function isGenericVideoTitle(title: string, pkg: string): boolean {
  const t = title.trim();
  if (!t) return true;
  if (t === '尚未读取的画面片段') return true;
  if (pkg && (t.startsWith(pkg) || t.startsWith(humanAppName(pkg)))) {
    return /的(?:视频|画面)(?:片段)?$/.test(t);
  }
  return /^[^\s]+ 的(?:视频|画面)(?:片段)?$/.test(t);
}

function firstCleanSampleTitle(samples: ReadonlyArray<{ text: string }>): string {
  for (const s of samples) {
    const cleaned = cleanShareTitle(s.text ?? '');
    if (cleaned) return cleaned;
  }
  return '';
}

function stripAiBoilerplate(raw: string): string {
  return redact(String(raw ?? ''))
    .replace(/\s+/g, ' ')
    .replace(/(?:^|[；;]\s*)分镜(?:页)?\s*\d+(?:\s*[–\-~至到]\s*\d+)?\s*[：:]\s*/g, '')
    .trim();
}

const VIDEO_CONTENT_SIGNAL_RE =
  /正片|画面|镜头|字幕|播出来|讲到|拍到|实机|视频里|视频讲|片段|短剧|剧情|展示|介绍|科普|讲解|对比|开场|片头|演示|手势舞|吃播|攻略|试玩/;

const NON_VIDEO_NAVIGATION_RE =
  /^(?:刚点完赞|搜出来了|首页终于出来了|点搜索|先点叉|关掉弹窗|先关掉|换个视频|划走|滑到底了|回到首页|返回上一页|退回列表|点开看看|先点开瞅两眼|别在这儿连点|点顶部搜索框|搜索框已经聚焦|黑封面上的播放键|这条已经播完|片尾都播完了|同一帧卡了)|(?:首页终于出来了|搜出来了|联想还蹦出|推荐里(?:没|全是)|为你多推点赞内容|先点叉关掉|关掉弹窗.*划走|还?卡在标题画面|播放键还亮着|点一下让它真跑起来|别在这儿连点.*搜索框|搜索框已经聚焦.*看看|片尾都播完了.*退回去|这条已经播完.*点开瞅瞅)/;

const ACTION_ONLY_CLAUSE_RE =
  /^(?:刚点完赞|搜出来了|滑到底了|点搜索|先点叉|关掉弹窗|先关掉|划走|换个视频|跳过|返回|点开看看|刚才看岔了|刚才评论区其实已经关过)$/;

function isPureLoadingChatter(gist: string): boolean {
  const t = gist.trim();
  if (t.length < 6) return true;
  if (
    /^(?:画面|正在加载|还在加载|加载中|黑屏|先等|稍等|点中了|按返回|关弹窗|等它出画面|点了播放键.*加载|当前仍停在.*封面|刚才那次观看没把画面推进|等了.*还在加载|还?卡在标题画面|黑封面上的播放键|别在这儿连点|搜索框已经聚焦|这条已经播完|片尾都播完了|同一帧卡了)/.test(
      t,
    ) &&
    t.length < 48
  ) {
    return true;
  }
  if (
    /(?:正在加载|还在加载|加载中|停在封面|还没开始播|等待画面|信号缓冲|先等它出画面|播放键还亮着|点一下让它真跑起来|点顶部搜索框|搜索框已经聚焦)/.test(
      t,
    ) &&
    t.length < 48
  ) {
    return true;
  }
  if (NON_VIDEO_NAVIGATION_RE.test(t) && !VIDEO_CONTENT_SIGNAL_RE.test(t)) {
    return true;
  }
  return false;
}

function stripLoadingClauses(raw: string): string {
  const cleaned = stripAiBoilerplate(raw);
  if (!cleaned) return '';
  const parts = cleaned
    .split(/[；;]+/)
    .map((p) => p.trim())
    .filter((p) => p && !isPureLoadingChatter(p));
  return parts.join('；').trim();
}

function shortClauseTitle(gist: string): string {
  const first = gist.split(/[。！？!?\n；;，,]/)[0]?.trim() ?? gist.trim();
  const title = first.slice(0, 24) || gist.slice(0, 24);
  return ACTION_ONLY_CLAUSE_RE.test(title) ? '' : title;
}

function formatWatchedAgo(iso: string, nowMs: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '最近';
  const diff = Math.max(0, nowMs - ms);
  if (diff < 5 * 60_000) return '刚刚';
  if (diff < 60 * 60_000) return `${Math.max(1, Math.round(diff / 60_000))}分钟前`;
  if (diff < 24 * 3600_000) return `${Math.max(1, Math.round(diff / 3600_000))}小时前`;
  const days = Math.max(1, Math.round(diff / (24 * 3600_000)));
  return days === 1 ? '昨天' : `${days}天前`;
}

function titleMatches(a: string, b: string): boolean {
  const na = a.toLowerCase().replace(/\s+/g, ' ').trim();
  const nb = b.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!na || !nb || na.length < 4 || nb.length < 4) return false;
  if (na === nb) return true;
  const shorter = Math.min(na.length, nb.length);
  if (shorter >= 6 && (na.includes(nb) || nb.includes(na))) return true;
  return computeTextOverlap(na, nb) >= 0.55;
}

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
    titleHint?: string,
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
        const resolvedTitle =
          cleanShareTitle(titleHint ?? '') ||
          firstCleanSampleTitle(samples) ||
          `${humanAppName(video.package) || video.package} 的视频`;
        Object.assign(session, {
          package: video.package,
          title: resolvedTitle,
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
        const fallbackTitle = cleanShareTitle(titleHint ?? '') || text.slice(0, 100);
        if (!i) session.title = fallbackTitle || `${humanAppName(o.package) || o.package} 的画面`;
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
  watchedEntries(): WatchedVideoEntry[] {
    const raw = this.store.get<WatchedVideoEntry[]>(WATCHED_VIDEOS_KEY);
    if (!Array.isArray(raw)) return [];
    const cutoff = Date.now() - WATCHED_TTL_MS;
    const cleaned: WatchedVideoEntry[] = [];
    for (const e of raw) {
      if (!isVideoPackage(e.package)) continue;
      if (!Number.isFinite(Date.parse(e.lastWatchedAt)) || Date.parse(e.lastWatchedAt) < cutoff)
        continue;
      if (isPureLoadingChatter(e.gist)) continue;
      const cleanedGist = stripLoadingClauses(e.gist);
      if (!cleanedGist || isPureLoadingChatter(cleanedGist)) continue;
      const normalizedEntry = cleanedGist !== e.gist ? { ...e, gist: cleanedGist } : e;
      if (normalizedEntry.hasScreenTitle) {
        const cleanedTitle = cleanShareTitle(normalizedEntry.title);
        if (!cleanedTitle) {
          const fallback = shortClauseTitle(normalizedEntry.gist);
          if (!fallback) continue;
          cleaned.push({
            ...normalizedEntry,
            hasScreenTitle: false,
            title: fallback,
          });
        } else if (cleanedTitle !== normalizedEntry.title) {
          cleaned.push({
            ...normalizedEntry,
            title: cleanedTitle,
          });
        } else {
          cleaned.push(normalizedEntry);
        }
      } else {
        if (ACTION_ONLY_CLAUSE_RE.test(String(normalizedEntry.title ?? '').trim())) continue;
        cleaned.push(normalizedEntry);
      }
    }
    return cleaned;
  }

  private saveWatchedEntries(entries: WatchedVideoEntry[]) {
    this.store.set(WATCHED_VIDEOS_KEY, entries.slice(0, MAX_WATCHED_VIDEOS));
  }

  private formatWatchedMemoryText(entry: WatchedVideoEntry): string {
    return entry.hasScreenTitle
      ? `在${entry.appName}看过《${entry.title}》：${entry.gist}`
      : `在${entry.appName}看过一条视频：${entry.gist}`;
  }

  private recordWatchedVideo(session: MediaSession, rawGist: string, screenTitle?: string) {
    const pkg = session.package || '';
    if (!isVideoPackage(pkg)) return;
    const gist = stripLoadingClauses(rawGist).slice(0, 180);
    if (!gist || isPureLoadingChatter(gist)) return;
    const appName = humanAppName(pkg) || pkg || '视频软件';
    const cleanedScreen = cleanShareTitle(screenTitle ?? '');
    const cleanedSession = !isGenericVideoTitle(session.title, pkg) ? cleanShareTitle(session.title) : '';
    const realTitle = cleanedScreen || cleanedSession;
    const hasScreenTitle = Boolean(realTitle);
    const nowIso = session.endedAt || new Date().toISOString();
    const nowMs = Date.parse(nowIso) || Date.now();
    const observedSec = Math.max(0, Math.round(session.observedSeconds || 0));

    const entries = this.watchedEntries();
    let idx = -1;
    if (hasScreenTitle) {
      idx = entries.findIndex(
        (e) => e.package === pkg && e.hasScreenTitle && titleMatches(e.title, realTitle),
      );
    }
    if (idx < 0) {
      idx = entries.findIndex((e) => {
        if (e.package !== pkg) return false;
        const lastMs = Date.parse(e.lastWatchedAt);
        if (!Number.isFinite(lastMs) || nowMs - lastMs > MERGE_SAME_STREAM_MS) return false;
        if (hasScreenTitle && e.hasScreenTitle) return titleMatches(e.title, realTitle);
        return true;
      });
    }

    let entry: WatchedVideoEntry;
    if (idx >= 0) {
      const prior = entries[idx];
      const priorGist = stripLoadingClauses(prior.gist);
      const mergedHasTitle = prior.hasScreenTitle || hasScreenTitle;
      const mergedTitle = hasScreenTitle ? realTitle : prior.title;
      const mergedGist = !priorGist
        ? gist
        : priorGist === gist || priorGist.includes(gist) || computeTextOverlap(priorGist, gist) >= 0.7
          ? priorGist.length >= gist.length
            ? priorGist
            : gist
          : `${priorGist}；${gist}`.slice(0, 180);
      entry = {
        ...prior,
        appName,
        title: mergedTitle,
        hasScreenTitle: mergedHasTitle,
        gist: mergedGist,
        watchedSeconds: prior.watchedSeconds + observedSec,
        watchCount: prior.watchCount + 1,
        lastWatchedAt: nowIso,
      };
      entries.splice(idx, 1);
      entries.unshift(entry);
    } else {
      const resolvedTitle = realTitle || shortClauseTitle(gist);
      if (!resolvedTitle) return;
      entry = {
        id: 'wvid:' + randomUUID().slice(0, 10),
        package: pkg,
        appName,
        title: resolvedTitle,
        hasScreenTitle,
        gist,
        watchedSeconds: observedSec,
        watchCount: 1,
        firstWatchedAt: session.startedAt || nowIso,
        lastWatchedAt: nowIso,
      };
      entries.unshift(entry);
    }

    const memoryText = this.formatWatchedMemoryText(entry);
    if (entry.memoryId) {
      try {
        const existing = readMemoryRecord(this.store, entry.memoryId);
        if (existing.record.content !== memoryText) {
          writeMemoryRecord(
            this.store,
            {
              action: 'UPDATE',
              id: entry.memoryId,
              expectedRevision: existing.record.revision,
              content: memoryText,
              importance: 0.65,
              confidence: 0.75,
              occurredAt: nowIso,
              operationId: 'watched-video-update:' + randomUUID(),
              evidence: [
                {
                  sourceId: `media:${session.id}`,
                  kind: 'observation',
                  text: memoryText,
                  occurredAt: nowIso,
                },
              ],
            },
            'system',
          );
        }
      } catch {
        const created = this.store.remember('episodic', memoryText, 0.65, 0.75, `watched-video:${entry.id}`);
        if (created?.record?.id) entry.memoryId = created.record.id;
      }
    } else {
      const created = this.store.remember('episodic', memoryText, 0.65, 0.75, `watched-video:${entry.id}`);
      if (created?.record?.id) entry.memoryId = created.record.id;
    }

    this.saveWatchedEntries(entries);
  }

  recordWatchedGist(
    sessionId: string,
    rawGist: string,
    screenTitle?: string,
    options?: { skipPrerollBrowse?: boolean },
  ) {
    const session = this.sessions().find((s) => s.id === sessionId);
    if (!session || session.status !== 'observed') return;
    const cleaned = stripAiBoilerplate(rawGist);
    if (!cleaned || isPureLoadingChatter(cleaned)) return;
    const cleanedScreen = cleanShareTitle(screenTitle ?? '');
    if (cleanedScreen && isGenericVideoTitle(session.title, session.package)) {
      session.title = cleanedScreen;
    }
    if (!session.summary) session.summary = cleaned.slice(0, 240);
    this.persist(session);
    if (options?.skipPrerollBrowse && session.trigger === 'preroll') return;
    this.recordWatchedVideo(session, cleaned, cleanedScreen);
  }

  watchedContext(pkg: string | undefined, visibleTexts: ReadonlyArray<string>, limit = 10) {
    const entries = this.watchedEntries();
    if (!entries.length) return null;
    const nowMs = Date.now();
    const screenStrings = [
      ...new Set(
        visibleTexts
          .map((t) => cleanShareTitle(t) || String(t ?? '').replace(/\s+/g, ' ').trim())
          .filter((t) => t.length >= 4 && t.length <= 100),
      ),
    ].slice(0, 30);

    const matchedOnScreen: Array<{ title: string; gist: string; when: string }> = [];
    const seenMatchedIds = new Set<string>();
    for (const entry of entries) {
      const matched = screenStrings.some((line) =>
        entry.hasScreenTitle
          ? titleMatches(entry.title, line)
          : computeTextOverlap(entry.gist, line) >= 0.6,
      );
      if (!matched || seenMatchedIds.has(entry.id)) continue;
      seenMatchedIds.add(entry.id);
      matchedOnScreen.push({
        title: entry.title,
        gist: entry.gist.slice(0, 100),
        when: formatWatchedAgo(entry.lastWatchedAt, nowMs),
      });
      if (matchedOnScreen.length >= 3) break;
    }

    if (!isVideoPackage(pkg) && matchedOnScreen.length === 0) return null;

    const samePkg = entries.filter((e) => e.package === pkg);
    const otherPkg = entries.filter((e) => e.package !== pkg);
    const ordered = [...samePkg, ...otherPkg].slice(0, Math.max(1, limit));
    return {
      ...(matchedOnScreen.length ? { matchedOnScreen } : {}),
      recent: ordered.map((e) => ({
        title: e.title,
        gist: e.gist.slice(0, 90),
        ...(e.package !== pkg ? { app: e.appName } : {}),
        watchedSeconds: e.watchedSeconds,
        when: formatWatchedAgo(e.lastWatchedAt, nowMs),
      })),
    };
  }

  reflect(
    id: string,
    summary: unknown,
    uncertainty: unknown,
    range?: { from: number; to: number },
    options?: { freeRoam?: boolean; screenTitle?: string },
  ) {
    const session = this.sessions().find((s) => s.id === id);
    if (!session || session.status !== 'observed') return;
    if (typeof summary !== 'string' || !summary.trim() || summary.length > 1800) return;
    const cleanedScreen = cleanShareTitle(options?.screenTitle ?? '');
    if (cleanedScreen && isGenericVideoTitle(session.title, session.package)) {
      session.title = cleanedScreen;
    }
    const cleanSummary = stripAiBoilerplate(summary);
    if (!cleanSummary) return;
    if (range) {
      session.reflections = [
        ...(session.reflections ?? []),
        {
          ...range,
          summary: cleanSummary,
          uncertainty: typeof uncertainty === 'string' ? redact(uncertainty) : '',
        },
      ];
      session.summary = [...new Set(session.reflections.map((r) => r.summary).filter(Boolean))]
        .join('；')
        .slice(0, 1800);
    } else session.summary = cleanSummary;
    const cleanUncertainty =
      typeof uncertainty === 'string' ? redact(uncertainty).trim().slice(0, 400) : '';
    session.uncertainty = options?.freeRoam
      ? cleanUncertainty
      : (session.evidence === 'decoded-video-keyframes'
          ? `连续采集后的关键帧；已呈现${session.presentedPages ?? 0}/${session.pageSampleCounts?.length ?? 0}页，丢弃${session.capture?.droppedFrames ?? 0}个变化帧。`
          : '仅依据离散帧和可见文字。') +
        (session.audio === 'internal-sample'
          ? '已对齐内部音轨采样。'
          : '未采集音轨或未获得有效音轨信号。') +
        (cleanUncertainty || '其余内容未知。');
    session.reflectionAt = new Date().toISOString();
    this.persist(session);
    this.recordWatchedVideo(session, cleanSummary, cleanedScreen);
  }
}
