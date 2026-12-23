import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Award,
  BookOpen,
  Clock,
  Eye,
  Globe,
  Headphones,
  Image as ImageIcon,
  Layers,
  Map as MapIcon,
  Mic,
  MicOff,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from 'lucide-react';
import type {
  BiTemporalFact,
  CoreMemoryBlock,
  DreamRecord,
  EvalRunRecord,
  LivingSkill,
} from './agi-cognition.js';
import type { ProactiveShareItem } from './proactive-share.js';
import type { UiStateGraphSummary } from './ui-state-graph.js';
import type { VisualMemoryEntry } from './visual-memory.js';
import type { CompanionChatTurn, WorldFeed, WorldFeedKind } from './world-feeds.js';
import { humanAppName, humanDateTime } from './client-format.js';
import {
  DesktopCoListenLoop,
  DesktopVoiceLoop,
  type DesktopCoListenUpdate,
  type DesktopVoicePhase,
  speakDesktopReply,
  stopDesktopSpeech,
} from './desktop-voice-client.js';

type RpcFn = (method: string, payload?: any) => Promise<any>;

const STUDIO_VOICE_PHASE: Record<DesktopVoicePhase, string> = {
  idle: '',
  listening: '持续听音中…',
  'user-speaking': '正在听你说…',
  transcribing: '转写中…',
  thinking: '思考中…',
  'companion-speaking': '回复中（开口即可打断）',
};

const STUDIO_SHARE_LABEL: Record<ProactiveShareItem['kind'], string> = {
  'media-highlight': '精彩片段',
  scrapbook: '刚收藏',
  curiosity: '想和你聊',
  surprise: '新发现',
  'owner-contact': '有事找你',
};

function speakWithEmotion(text: string, prosody?: { rate?: number; pitch?: number }) {
  speakDesktopReply(text, prosody);
}

/** 概览页互动条：实时语音/文字直聊 + 双屏共处 + 透明悬浮桌宠开关 + 外部世界感知源 */
export function DesktopPresenceAndFeeds({
  rpc,
  busy,
  companionName: rawCompanionName,
}: {
  rpc: RpcFn;
  busy: boolean;
  companionName?: string;
}) {
  const companionName = (rawCompanionName || '').trim() || '小鲸鱼';
  const [chats, setChats] = useState<CompanionChatTurn[]>([]);
  const [shares, setShares] = useState<ProactiveShareItem[]>([]);
  const [replyingShare, setReplyingShare] = useState<ProactiveShareItem | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [listening, setListening] = useState(false);
  const [voicePhase, setVoicePhase] = useState<DesktopVoicePhase>('idle');
  const [desktopVoiceReady, setDesktopVoiceReady] = useState<boolean>(true);
  const [coListening, setCoListening] = useState(false);
  const [coListenSnippet, setCoListenSnippet] = useState<DesktopCoListenUpdate | null>(null);
  const [speakReply, setSpeakReply] = useState(true);
  const [autoCoPresence, setAutoCoPresence] = useState(false);
  const [petOpen, setPetOpen] = useState(false);
  const [notice, setNotice] = useState('');

  const [feeds, setFeeds] = useState<WorldFeed[]>([]);
  const [feedKind, setFeedKind] = useState<WorldFeedKind>('weather');
  const [feedName, setFeedName] = useState('');
  const [feedTarget, setFeedTarget] = useState('');
  const [feedBusy, setFeedBusy] = useState(false);

  const recognitionRef = useRef<any>(null);
  const voiceLoopRef = useRef<DesktopVoiceLoop | null>(null);
  const coListenRef = useRef<DesktopCoListenLoop | null>(null);
  const speakReplyRef = useRef(speakReply);
  speakReplyRef.current = speakReply;
  const replyingShareRef = useRef<ProactiveShareItem | null>(replyingShare);
  replyingShareRef.current = replyingShare;
  const desktop = (window as any).phoneLifeDesktop;

  const loadData = useCallback(async () => {
    try {
      const [history, feedList, shareList, st] = await Promise.all([
        rpc('desktop-chat-history', { limit: 16 }),
        rpc('world-feeds'),
        rpc('proactive-shares', { limit: 6 }).catch(() => []),
        rpc('state').catch(() => null),
      ]);
      if (Array.isArray(history)) setChats(history);
      if (Array.isArray(feedList)) setFeeds(feedList);
      if (Array.isArray(shareList)) setShares(shareList);
      if (st && typeof st.desktopVoiceReady === 'boolean') {
        setDesktopVoiceReady(st.desktopVoiceReady);
      }
      if (desktop?.isPetOverlayOpen) {
        setPetOpen(Boolean(await desktop.isPetOverlayOpen()));
      }
    } catch {}
  }, [rpc, desktop]);

  useEffect(() => {
    void loadData();
    const timer = setInterval(() => {
      void rpc('proactive-shares', { limit: 6 })
        .then((list) => {
          if (Array.isArray(list)) setShares(list);
        })
        .catch(() => {});
    }, 15_000);
    return () => clearInterval(timer);
  }, [loadData, rpc]);

  useEffect(() => {
    return () => {
      voiceLoopRef.current?.stop();
      coListenRef.current?.stop();
      try {
        recognitionRef.current?.stop?.();
      } catch {}
    };
  }, []);

  const toggleCoListen = async () => {
    if (coListenRef.current?.isRunning()) {
      coListenRef.current.stop();
      coListenRef.current = null;
      setCoListening(false);
      setCoListenSnippet(null);
      return;
    }
    setNotice('');
    const loop = new DesktopCoListenLoop({
      rpc,
      onState: (active) => setCoListening(active),
      onSnippet: (snippet) => setCoListenSnippet(snippet),
      onError: (msg) => setNotice('系统音频共听异常：' + msg),
    });
    coListenRef.current = loop;
    try {
      await loop.start();
    } catch (err) {
      coListenRef.current = null;
      setCoListening(false);
      setNotice('未能开启电脑音频共听：' + String(err instanceof Error ? err.message : err));
    }
  };

  const dismissShare = async (share: ProactiveShareItem) => {
    setShares((prev) => prev.map((s) => (s.id === share.id ? { ...s, status: 'dismissed' } : s)));
    if (replyingShare?.id === share.id) setReplyingShare(null);
    try {
      await rpc('proactive-share-ack', { id: share.id, status: 'dismissed' });
    } catch {}
  };

  const sendChat = async (
    content: string,
    channel: 'desktop-chat' | 'desktop-voice',
    extra?: { ownerEmotion?: string; proactiveShareId?: string },
  ) => {
    if (!content.trim() || sending || busy) return;
    setSending(true);
    setNotice('');
    const shareId = extra?.proactiveShareId ?? replyingShareRef.current?.id;
    try {
      const res = await rpc('desktop-chat', {
        text: content.trim(),
        channel,
        ...(extra?.ownerEmotion ? { ownerEmotion: extra.ownerEmotion } : {}),
        ...(shareId ? { proactiveShareId: shareId } : {}),
      });
      setText('');
      if (shareId) setReplyingShare(null);
      if (speakReplyRef.current && res?.reply) speakWithEmotion(res.reply, res.prosody);
      await loadData();
    } catch (err) {
      setNotice(String(err instanceof Error ? err.message : err));
    } finally {
      setSending(false);
    }
  };

  const toggleVoiceInput = async () => {
    if (voiceLoopRef.current?.isRunning()) {
      voiceLoopRef.current.stop();
      voiceLoopRef.current = null;
      setListening(false);
      setVoicePhase('idle');
      return;
    }
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      setVoicePhase('idle');
      return;
    }

    if (desktopVoiceReady) {
      setNotice('');
      const loop = new DesktopVoiceLoop({
        rpc,
        onPhase: (phase) => {
          setVoicePhase(phase);
          setListening(phase !== 'idle');
        },
        onUtterance: async (utterance, gen) => {
          const shareId = replyingShareRef.current?.id;
          const res = await rpc('desktop-chat', {
            text: utterance.text,
            channel: 'desktop-voice',
            ...(utterance.emotion ? { ownerEmotion: utterance.emotion } : {}),
            ...(shareId ? { proactiveShareId: shareId } : {}),
          });
          if (!loop.isRunning() || gen !== loop.currentGeneration()) return;
          if (shareId) setReplyingShare(null);
          await loadData();
          if (speakReplyRef.current && res?.reply) {
            speakDesktopReply(
              res.reply,
              res.prosody,
              () => loop.setCompanionSpeaking(true),
              () => loop.setCompanionSpeaking(false),
            );
          }
        },
        onError: (msg) => {
          setNotice('语音对讲异常：' + msg);
        },
      });
      voiceLoopRef.current = loop;
      try {
        await loop.start();
        setListening(true);
        return;
      } catch (err) {
        voiceLoopRef.current = null;
        setListening(false);
        setVoicePhase('idle');
        setNotice('无法开启麦克风：' + String(err instanceof Error ? err.message : err));
        return;
      }
    }

    const SpeechRec =
      (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRec) {
      setNotice('当前环境不支持语音识别，可直接打字聊天。');
      return;
    }
    const rec = new SpeechRec();
    rec.lang = 'zh-CN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (event: any) => {
      const transcript = event?.results?.[0]?.[0]?.transcript;
      if (transcript) {
        setText(transcript);
        void sendChat(transcript, 'desktop-voice');
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    rec.start();
  };

  const captureViaBrowser = async (): Promise<{ name: string; screenshotBase64: string }> => {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    try {
      const video = document.createElement('video');
      video.srcObject = stream;
      await video.play();
      const canvas = document.createElement('canvas');
      canvas.width = Math.min(1280, video.videoWidth || 1280);
      canvas.height = Math.round(canvas.width * ((video.videoHeight || 720) / (video.videoWidth || 1280)));
      const ctx = canvas.getContext('2d');
      ctx?.drawImage(video, 0, 0, canvas.width, canvas.height);
      return { name: '浏览器共享画面', screenshotBase64: canvas.toDataURL('image/png') };
    } finally {
      stream.getTracks().forEach((t) => t.stop());
    }
  };

  const triggerCoPresence = useCallback(async () => {
    if (sending) return;
    setSending(true);
    setNotice(`正在让${companionName}看一眼你的电脑屏幕（原图阅后即焚，不落盘）…`);
    try {
      const cap = desktop?.captureDesktopScreen
        ? await desktop.captureDesktopScreen()
        : await captureViaBrowser();
      const res = await rpc('desktop-copresence', {
        screenshotBase64: cap.screenshotBase64,
        windowHint: cap.name,
      });
      setNotice('');
      if (speakReply && res?.comment) speakWithEmotion(res.comment, res.prosody);
      await loadData();
    } catch (err) {
      setNotice('双屏共处未完成：' + String(err instanceof Error ? err.message : err));
    } finally {
      setSending(false);
    }
  }, [sending, desktop, rpc, speakReply, loadData]);

  useEffect(() => {
    if (!autoCoPresence || !desktop?.captureDesktopScreen) return;
    const timer = setInterval(() => {
      void triggerCoPresence();
    }, 15 * 60_000);
    return () => clearInterval(timer);
  }, [autoCoPresence, desktop, triggerCoPresence]);

  const handleTogglePet = async () => {
    if (desktop?.togglePetOverlay) {
      const open = await desktop.togglePetOverlay();
      setPetOpen(Boolean(open));
    } else {
      window.open('/?mode=pet', 'phone-life-pet', 'width=340,height=270');
    }
  };

  const handleAddFeed = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!feedName.trim() || feedBusy) return;
    setFeedBusy(true);
    try {
      const created = await rpc('world-feed-add', {
        kind: feedKind,
        name: feedName.trim(),
        target: feedTarget.trim() || (feedKind === 'github_trending' ? 'daily' : 'Beijing'),
      });
      setFeedName('');
      setFeedTarget('');
      if (created?.id) await rpc('world-feed-refresh', { id: created.id });
      await loadData();
    } catch (err) {
      setNotice(String(err instanceof Error ? err.message : err));
    } finally {
      setFeedBusy(false);
    }
  };

  return (
    <div className="studio-duo-grid">
      <section className="studio-card">
        <div className="section-heading">
          <div className="heading-with-icon">
            <span className="icon-badge">
              <Sparkles size={16} />
            </span>
            <div>
              <h2>实时语音对讲 & 双屏共处</h2>
              <small className="muted">同脑直聊、情绪语音播报、屏幕共处与桌面悬浮伴侣</small>
            </div>
          </div>
          <div className="controls compact-controls">
            <button
              type="button"
              className={'ghost-btn small-btn' + (petOpen ? ' active-pill' : '')}
              onClick={() => void handleTogglePet()}
            >
              {petOpen ? '关闭悬浮挂件' : '桌面悬浮伴侣'}
            </button>
            <button
              type="button"
              className="ghost-btn small-btn"
              title={speakReply ? '关闭语音播报' : '开启语音播报'}
              onClick={() =>
                setSpeakReply((v) => {
                  if (v) stopDesktopSpeech();
                  return !v;
                })
              }
            >
              {speakReply ? <Volume2 size={14} /> : <VolumeX size={14} />}
            </button>
          </div>
        </div>

        <div className="copresence-bar">
          <button
            type="button"
            className="primary small-btn"
            disabled={sending || busy}
            onClick={() => void triggerCoPresence()}
          >
            <Eye size={14} /> 看一眼我的电脑屏幕
          </button>
          <button
            type="button"
            className={'ghost-btn small-btn' + (coListening ? ' active-pill' : '')}
            disabled={!desktopVoiceReady}
            title="与她一起听电脑正在播放的视频或音乐（纯内存离线识别，不落盘）"
            onClick={() => void toggleCoListen()}
          >
            <Headphones size={14} /> {coListening ? '正在一起听电脑声音' : '一起听电脑声音'}
          </button>
          {desktop?.captureDesktopScreen && (
            <label className="inline-check">
              <input
                type="checkbox"
                checked={autoCoPresence}
                onChange={(e) => setAutoCoPresence(e.target.checked)}
              />
              每 15 分钟安静瞄一眼陪我
            </label>
          )}
        </div>

        {coListening && (
          <div className="colisten-strip">
            <Headphones size={13} />
            <span>
              {coListenSnippet?.text
                ? `刚才听到：${coListenSnippet.text}`
                : '正在安静听电脑声音，随时可以开口聊正在看/听的内容…'}
            </span>
          </div>
        )}

        {notice && <p className="studio-notice">{notice}</p>}

        {shares.filter((s) => s.status !== 'dismissed').slice(0, 2).length > 0 && (
          <div className="proactive-share-strip">
            {shares
              .filter((s) => s.status !== 'dismissed')
              .slice(0, 2)
              .map((share) => (
                <div
                  key={share.id}
                  className={
                    'proactive-share-card' +
                    (share.status === 'unread' ? ' unread' : '') +
                    (replyingShare?.id === share.id ? ' active' : '')
                  }
                >
                  {share.thumbnailDataUrl && (
                    <img
                      src={share.thumbnailDataUrl}
                      alt={share.title}
                      className="proactive-share-thumb"
                    />
                  )}
                  <div className="proactive-share-body">
                    <div className="dchat-meta">
                      <span>
                        {STUDIO_SHARE_LABEL[share.kind]}
                        {share.package ? ` · ${humanAppName(share.package)}` : ''}
                      </span>
                      <time>{humanDateTime(share.at)}</time>
                    </div>
                    <p>{share.message}</p>
                    <div className="proactive-share-actions">
                      <button
                        type="button"
                        className="ghost-btn small-btn"
                        onClick={() => setReplyingShare(share)}
                      >
                        <Sparkles size={12} /> 顺着聊
                      </button>
                      <button
                        type="button"
                        className="ghost-btn small-btn"
                        onClick={() => void dismissShare(share)}
                      >
                        收起
                      </button>
                    </div>
                  </div>
                </div>
              ))}
          </div>
        )}

        <div className="desktop-chat-stream">
          {chats.length === 0 ? (
            <p className="muted">点麦克风开口说话，或打字直接和{companionName}聊天吧。</p>
          ) : (
            chats.slice(-8).map((c) => (
              <div key={c.id} className={'dchat-bubble role-' + c.role}>
                <div className="dchat-meta">
                  <span>
                    {c.role === 'owner' ? '你' : companionName}
                    {c.channel === 'desktop-copresence' ? ' · 瞄了眼屏幕' : ''}
                    {c.mood ? ` · ${c.mood}` : ''}
                  </span>
                  <time>{humanDateTime(c.at)}</time>
                </div>
                <p>{c.text}</p>
              </div>
            ))
          )}
        </div>

        {(voicePhase !== 'idle' || replyingShare) && (
          <div className="reply-share-banner">
            {voicePhase !== 'idle' && (
              <span className="voice-phase-pill">{STUDIO_VOICE_PHASE[voicePhase]}</span>
            )}
            {replyingShare && (
              <span className="reply-share-tag">
                顺着聊：{replyingShare.title}
                <button
                  type="button"
                  className="icon-close-mini"
                  title="取消关联"
                  onClick={() => setReplyingShare(null)}
                >
                  <X size={11} />
                </button>
              </span>
            )}
          </div>
        )}

        <form
          className="notebox-input-row"
          onSubmit={(e) => {
            e.preventDefault();
            void sendChat(text, 'desktop-chat');
          }}
        >
          <button
            type="button"
            className={'ghost-btn small-btn' + (listening ? ' active-pill' : '')}
            title={listening ? '关闭语音对讲' : '开启实时语音对讲'}
            onClick={() => void toggleVoiceInput()}
          >
            {listening ? <MicOff size={14} /> : <Mic size={14} />}
          </button>
          <input
            type="text"
            maxLength={600}
            disabled={sending || busy}
            placeholder={
              listening
                ? '正在听你说话，开口就能聊…'
                : replyingShare
                  ? `聊聊「${replyingShare.title}」…`
                  : `直接和${companionName}聊两句…`
            }
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button
            type="submit"
            className="primary small-btn"
            disabled={sending || busy || !text.trim()}
          >
            <Send size={14} />
          </button>
        </form>
      </section>

      <section className="studio-card">
        <div className="section-heading">
          <div className="heading-with-icon">
            <span className="icon-badge">
              <Globe size={16} />
            </span>
            <div>
              <h2>外部世界感知源</h2>
              <small className="muted">只读天气、RSS 订阅与 GitHub 趋势，为她带来真实世界刺激</small>
            </div>
          </div>
        </div>

        <form className="feed-form" onSubmit={handleAddFeed}>
          <div className="notebox-kinds">
            {(
              [
                ['weather', '城市天气'],
                ['github_trending', 'GitHub 热门'],
                ['rss', 'RSS 订阅'],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={'tl-filter-chip' + (feedKind === k ? ' active' : '')}
                onClick={() => setFeedKind(k)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="feed-inputs">
            <input
              type="text"
              placeholder={
                feedKind === 'weather'
                  ? '名称（如：本地天气）'
                  : feedKind === 'github_trending'
                    ? '名称（如：开源每日趋势）'
                    : '名称（如：某个博客 / UP主）'
              }
              value={feedName}
              onChange={(e) => setFeedName(e.target.value)}
            />
            <input
              type="text"
              placeholder={
                feedKind === 'weather'
                  ? '城市（如 Beijing / Shanghai）'
                  : feedKind === 'github_trending'
                    ? '语言过滤（可留空或填 TypeScript）'
                    : 'https://.../rss.xml'
              }
              value={feedTarget}
              onChange={(e) => setFeedTarget(e.target.value)}
            />
            <button type="submit" className="primary small-btn" disabled={feedBusy || !feedName.trim()}>
              <Plus size={14} /> 添加
            </button>
          </div>
        </form>

        <div className="seed-list">
          {feeds.length === 0 ? (
            <p className="muted">还没有订阅外部感知源，可以加一个本地天气或 GitHub 热门试试。</p>
          ) : (
            feeds.map((f) => (
              <article key={f.id} className="seed-item">
                <div className="seed-head">
                  <strong>{f.name}</strong>
                  <div className="controls compact-controls">
                    <button
                      type="button"
                      className="ghost-btn small-btn"
                      title="立即拉取"
                      onClick={() =>
                        void rpc('world-feed-refresh', { id: f.id }).then(() => loadData())
                      }
                    >
                      <RefreshCw size={12} />
                    </button>
                    <button
                      type="button"
                      className="journal-del-btn"
                      title="删除"
                      onClick={() =>
                        void rpc('world-feed-delete', { id: f.id }).then(() => loadData())
                      }
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
                <p className={f.lastError ? 'error' : 'muted'}>
                  {f.lastError
                    ? `拉取失败：${f.lastError}`
                    : f.lastSummary || '等待首次拉取…'}
                </p>
              </article>
            ))
          )}
        </div>
      </section>
    </div>
  );
}

/** 记忆星图页下方：4 大 AGI 演进工作台（L1 核心记忆块 / 活体技能包 / 双时间事实图谱 / 梦境复盘与个人评测） */
export function AgiEvolutionStudio({ rpc }: { rpc: RpcFn }) {
  const [subTab, setSubTab] = useState<'core' | 'skills' | 'facts' | 'visual' | 'ui-graph' | 'dream-eval'>('core');
  const [blocks, setBlocks] = useState<CoreMemoryBlock[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [skills, setSkills] = useState<LivingSkill[]>([]);
  const [facts, setFacts] = useState<BiTemporalFact[]>([]);
  const [showHistorical, setShowHistorical] = useState(false);
  const [visuals, setVisuals] = useState<VisualMemoryEntry[]>([]);
  const [visualQuery, setVisualQuery] = useState('');
  const [uiGraph, setUiGraph] = useState<UiStateGraphSummary | null>(null);
  const [dreams, setDreams] = useState<DreamRecord[]>([]);
  const [evalRuns, setEvalRuns] = useState<EvalRunRecord[]>([]);
  const [working, setWorking] = useState(false);
  const [msg, setMsg] = useState('');

  // 新建事实表单
  const [factSubj, setFactSubj] = useState('');
  const [factPred, setFactPred] = useState('');
  const [factObj, setFactObj] = useState('');

  const loadAll = useCallback(async () => {
    try {
      const [b, s, f, v, g, d, e] = await Promise.all([
        rpc('core-memory-list'),
        rpc('agi-skills'),
        rpc('agi-facts', { includeHistorical: showHistorical }),
        rpc('visual-memories', { limit: 24, ...(visualQuery.trim() ? { query: visualQuery.trim() } : {}) }).catch(() => []),
        rpc('ui-state-graph', { limit: 10 }).catch(() => null),
        rpc('dreams-list'),
        rpc('eval-runs'),
      ]);
      if (Array.isArray(b)) {
        setBlocks(b);
        setDrafts((prev) => {
          const next = { ...prev };
          for (const item of b) if (next[item.slot] === undefined) next[item.slot] = item.content;
          return next;
        });
      }
      if (Array.isArray(s)) setSkills(s);
      if (Array.isArray(f)) setFacts(f);
      if (Array.isArray(v)) setVisuals(v);
      if (g && typeof g === 'object') setUiGraph(g);
      if (Array.isArray(d)) setDreams(d);
      if (Array.isArray(e)) setEvalRuns(e);
    } catch {}
  }, [rpc, showHistorical, visualQuery]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const saveBlock = async (slot: CoreMemoryBlock['slot']) => {
    setWorking(true);
    setMsg('');
    try {
      await rpc('core-memory-edit', { slot, mode: 'replace', content: drafts[slot] ?? '' });
      setMsg(`核心记忆槽位「${slot}」已更新。`);
      await loadAll();
    } catch (err) {
      setMsg(String(err instanceof Error ? err.message : err));
    } finally {
      setWorking(false);
    }
  };

  const addFact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!factSubj.trim() || !factPred.trim() || !factObj.trim()) return;
    setWorking(true);
    try {
      await rpc('agi-fact-upsert', {
        subject: factSubj.trim(),
        predicate: factPred.trim(),
        object: factObj.trim(),
      });
      setFactSubj('');
      setFactPred('');
      setFactObj('');
      setMsg('双时间线事实已写入（同属性旧事实已自动归档历史，不覆盖）。');
      await loadAll();
    } finally {
      setWorking(false);
    }
  };

  const triggerDream = async () => {
    setWorking(true);
    setMsg('正在离线执行反事实复盘与梦境整理…');
    try {
      const rec = await rpc('dream-run');
      setMsg(`复盘梦完成：提炼 ${rec.counterfactualLessons?.length ?? 0} 条反事实教训。`);
      await loadAll();
    } catch (err) {
      setMsg('做梦复盘失败：' + String(err instanceof Error ? err.message : err));
    } finally {
      setWorking(false);
    }
  };

  const triggerEval = async () => {
    setWorking(true);
    setMsg('正在基于真实历史经历自动出题并评测当前模型…');
    try {
      const run = await rpc('eval-run');
      setMsg(
        `基准评测完成（${run.modelTag}）：${run.passedQuestions}/${run.totalQuestions} 通过（${run.scorePct}%）。`,
      );
      await loadAll();
    } catch (err) {
      setMsg('评测失败：' + String(err instanceof Error ? err.message : err));
    } finally {
      setWorking(false);
    }
  };

  return (
    <section className="studio-card">
      <div className="section-heading">
        <div className="heading-with-icon">
          <span className="icon-badge">
            <Layers size={16} />
          </span>
          <div>
            <h2>认知与技能演进实验室</h2>
            <small className="muted">L1 核心记忆块 · 活体技能包 · 双时间事实图谱 · 夜间做梦与个人基准评测</small>
          </div>
        </div>
        <button type="button" className="ghost-btn small-btn" onClick={() => void loadAll()}>
          <RefreshCw size={13} /> 刷新
        </button>
      </div>

      <div className="tl-filter-bar" role="tablist">
        {(
          [
            ['core', 'L1 核心记忆块', BookOpen],
            ['skills', `活体技能包 (${skills.length})`, Wrench],
            ['facts', `双时间事实图谱 (${facts.length})`, Clock],
            ['visual', `视觉记忆相册 (${visuals.length})`, ImageIcon],
            ['ui-graph', `App 界面地图 (${uiGraph?.totalStates ?? 0})`, MapIcon],
            ['dream-eval', '做梦复盘 & 基准评测', Moon],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={'tl-filter-chip' + (subTab === id ? ' active' : '')}
            onClick={() => setSubTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {msg && <p className="studio-notice">{msg}</p>}

      {subTab === 'core' && (
        <div className="core-blocks-grid">
          {blocks.map((b) => (
            <div key={b.slot} className="core-block-card">
              <div className="seed-head">
                <strong>{b.title}</strong>
                <small className="muted">
                  {(drafts[b.slot] ?? b.content).length}/{b.maxChars} 字 · 由 {b.updatedBy} 更新
                </small>
              </div>
              <textarea
                rows={4}
                maxLength={b.maxChars}
                value={drafts[b.slot] ?? b.content}
                placeholder="她会在生活中自主维护这块核心记忆，你也可以直接补充…"
                onChange={(e) => setDrafts((prev) => ({ ...prev, [b.slot]: e.target.value }))}
              />
              <div className="core-block-foot">
                <span className="muted">{b.slot}</span>
                <button
                  type="button"
                  className="ghost-btn small-btn"
                  disabled={working}
                  onClick={() => void saveBlock(b.slot)}
                >
                  保存槽位
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {subTab === 'skills' && (
        <div className="seed-list">
          {skills.length === 0 ? (
            <p className="muted">
              还没有沉淀出活体技能包；她在手机里摸索出稳定步骤，或夜间做梦反事实复盘后会自动沉淀到这里。
            </p>
          ) : (
            skills.map((s) => (
              <article key={s.id} className="seed-item">
                <div className="seed-head">
                  <strong>
                    {s.name} <span className="event-app-tag">{humanAppName(s.package)}</span>
                  </strong>
                  <span className={'studio-pill ' + (s.status === 'proven' ? 'harvested' : '')}>
                    v{s.version} · {s.status} · {s.successCount}成/{s.failCount}败
                  </span>
                </div>
                <p className="muted">触发：{s.triggerCondition}</p>
                <div className="seed-angles">
                  {s.steps.map((st, idx) => (
                    <span key={idx} className="studio-chip">
                      {idx + 1}. {st}
                    </span>
                  ))}
                </div>
                {s.recoveryRules.length > 0 && (
                  <p className="seed-harvest">回退避坑：{s.recoveryRules.join('；')}</p>
                )}
              </article>
            ))
          )}
        </div>
      )}

      {subTab === 'facts' && (
        <div className="studio-stack">
          <form className="fact-form" onSubmit={addFact}>
            <input
              type="text"
              placeholder="主体（如：主人 / 小黑盒）"
              value={factSubj}
              onChange={(e) => setFactSubj(e.target.value)}
            />
            <input
              type="text"
              placeholder="关系（如：最近在玩 / 喜欢的歌）"
              value={factPred}
              onChange={(e) => setFactPred(e.target.value)}
            />
            <input
              type="text"
              placeholder="最新事实值"
              value={factObj}
              onChange={(e) => setFactObj(e.target.value)}
            />
            <button type="submit" className="primary small-btn" disabled={working}>
              录入/更新事实
            </button>
            <label className="inline-check">
              <input
                type="checkbox"
                checked={showHistorical}
                onChange={(e) => setShowHistorical(e.target.checked)}
              />
              显示历史失效事实
            </label>
          </form>

          <div className="seed-list">
            {facts.length === 0 ? (
              <p className="muted">还没有双时间线事实记录。</p>
            ) : (
              facts.map((f) => (
                <div key={f.id} className="seed-item">
                  <div className="seed-head">
                    <strong>
                      {f.subject} · {f.predicate} → {f.object}
                    </strong>
                    <span className={'studio-pill ' + (f.validTo ? 'dormant' : 'harvested')}>
                      {f.validTo ? `已过期 (${f.validTo.slice(0, 10)})` : `生效自 ${f.validFrom.slice(0, 10)}`}
                    </span>
                  </div>
                  {f.note && <p className="muted">{f.note}</p>}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {subTab === 'visual' && (
        <div className="studio-stack">
          <form
            className="fact-form"
            onSubmit={(e) => {
              e.preventDefault();
              void loadAll();
            }}
          >
            <input
              type="text"
              placeholder="按画面内容、话题、情绪或 App 检索视觉记忆…"
              value={visualQuery}
              onChange={(e) => setVisualQuery(e.target.value)}
            />
            <button type="submit" className="primary small-btn" disabled={working}>
              <Search size={13} /> 检索
            </button>
            {visualQuery && (
              <button
                type="button"
                className="ghost-btn small-btn"
                onClick={() => setVisualQuery('')}
              >
                清空
              </button>
            )}
          </form>
          {visuals.length === 0 ? (
            <p className="muted">还没有存下视觉记忆片段；她在刷视频、记手账或发现有趣画面时会自动收藏到这里。</p>
          ) : (
            <div className="visual-memory-grid">
              {visuals.map((v) => (
                <article key={v.id} className="visual-memory-card">
                  {v.imageDataUrl && (
                    <img src={v.imageDataUrl} alt={v.title} className="visual-memory-img" />
                  )}
                  <div className="visual-memory-body">
                    <div className="seed-head">
                      <strong>{v.title}</strong>
                      <button
                        type="button"
                        className="journal-del-btn"
                        title="删除这张视觉记忆"
                        onClick={() =>
                          void rpc('visual-memory-delete', { id: v.id }).then(() => loadAll())
                        }
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                    <p>{v.caption}</p>
                    <small className="muted">
                      {humanAppName(v.package)} · {v.mood} · {humanDateTime(v.at)}
                    </small>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'ui-graph' && (
        <div className="studio-stack">
          {!uiGraph || uiGraph.totalStates === 0 ? (
            <p className="muted">
              正在持续记录她的真实操作轨迹，积累页面跳转后会自动形成各 App 的可导航界面地图与卡点提示。
            </p>
          ) : (
            <>
              <div className="seed-angles">
                <span className="studio-chip">已记住界面：{uiGraph.totalStates}</span>
                <span className="studio-chip">已验证跳转边：{uiGraph.totalEdges}</span>
                {uiGraph.packages.map((p) => (
                  <span key={p.package} className="studio-chip">
                    {humanAppName(p.package)} · {p.states}页/{p.edges}边
                    {p.deadEnds > 0 ? ` · ${p.deadEnds}卡点` : ''}
                  </span>
                ))}
              </div>
              {uiGraph.bottlenecks.length > 0 && (
                <div className="seed-list">
                  <strong>近期卡点（已自动喂入夜间做梦复盘）</strong>
                  {uiGraph.bottlenecks.map((b, idx) => (
                    <div key={idx} className="seed-item">
                      <div className="seed-head">
                        <span>
                          [{humanAppName(b.package)}] {b.stateLabel} → {b.action}
                        </span>
                        <span className="studio-pill dormant">
                          尝试 {b.attempts} 次 · 变化率 {Math.round(b.changedRate * 100)}%
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {uiGraph.recentTransitions.length > 0 && (
                <div className="seed-list">
                  <strong>已验证有效跳转</strong>
                  {uiGraph.recentTransitions.map((t, idx) => (
                    <div key={idx} className="seed-item">
                      <div className="seed-head">
                        <span>
                          [{humanAppName(t.package)}] {t.from} —({t.action})→ {t.to}
                        </span>
                        <span className="studio-pill harvested">
                          {t.attempts}次 · {Math.round(t.changedRate * 100)}%
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {subTab === 'dream-eval' && (
        <div className="studio-duo-grid" style={{ marginTop: 0 }}>
          <div className="seed-item">
            <div className="seed-head">
              <strong>
                <Moon size={14} /> 夜间做梦与反事实复盘
              </strong>
              <button
                type="button"
                className="primary small-btn"
                disabled={working}
                onClick={() => void triggerDream()}
              >
                立即做一场复盘梦
              </button>
            </div>
            <div className="seed-list" style={{ marginTop: 10 }}>
              {dreams.length === 0 ? (
                <p className="muted">还没有梦境记录，点击右上角可立即基于近期意外轨迹做一次离线复盘。</p>
              ) : (
                dreams.slice(0, 5).map((d) => (
                  <article key={d.id} className="scrap-item">
                    <div className="seed-head">
                      <strong>{d.day} 的梦</strong>
                      <small className="muted">{d.modelTag}</small>
                    </div>
                    <p>{d.dreamNarrative}</p>
                    <blockquote className="scrap-quote">晨间念头：{d.morningSpark}</blockquote>
                    {d.counterfactualLessons.map((l, i) => (
                      <div key={i} className="muted" style={{ fontSize: 12 }}>
                        • [{humanAppName(l.package)}] {l.mistake} → {l.betterPath}
                      </div>
                    ))}
                  </article>
                ))
              )}
            </div>
          </div>

          <div className="seed-item">
            <div className="seed-head">
              <strong>
                <Award size={14} /> 个人长期智能基准集
              </strong>
              <button
                type="button"
                className="primary small-btn"
                disabled={working}
                onClick={() => void triggerEval()}
              >
                评测当前模型
              </button>
            </div>
            <div className="seed-list" style={{ marginTop: 10 }}>
              {evalRuns.length === 0 ? (
                <p className="muted">
                  点击“评测当前模型”将自动基于她的真实日记、双时间事实、核心记忆与技能出题打分，方便未来换新模型时纵向对比。
                </p>
              ) : (
                evalRuns.slice(0, 6).map((r) => (
                  <article key={r.id} className="scrap-item">
                    <div className="seed-head">
                      <strong>{r.modelTag}</strong>
                      <span className="studio-pill harvested">
                        {r.scorePct}% ({r.passedQuestions}/{r.totalQuestions})
                      </span>
                    </div>
                    <small className="muted">{humanDateTime(r.at)}</small>
                    {r.details.slice(0, 3).map((item) => (
                      <div key={item.id} className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                        {item.passed ? '✔' : '✖'} {item.question.slice(0, 34)}… → {item.answer.slice(0, 42)}
                      </div>
                    ))}
                  </article>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
