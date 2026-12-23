import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Eye,
  Home,
  ImagePlus,
  MessageCircle,
  Mic,
  MicOff,
  Send,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  DesktopVoiceLoop,
  speakDesktopReply,
  stopDesktopSpeech,
  type DesktopVoicePhase,
} from './desktop-voice-client.js';
import type { ProactiveShareItem } from './proactive-share.js';

type RpcFn = (method: string, payload?: any) => Promise<any>;
const AVATAR_STORAGE_KEY = 'phone-life-pet-avatar-v1';

const SHARE_KIND_LABEL: Record<ProactiveShareItem['kind'], string> = {
  'media-highlight': '刷到好玩视频',
  scrapbook: '新剪贴分享',
  curiosity: '突发奇想',
  surprise: '新鲜发现',
  'owner-contact': '想找你聊聊',
};

const VOICE_PHASE_LABEL: Record<DesktopVoicePhase, string> = {
  idle: '',
  listening: '全双工语音待命中（开口可随时打断）',
  'user-speaking': '正在听你说话…',
  transcribing: '本地听写中…',
  thinking: '让我想想…',
  'companion-speaking': '正在回应你（开口可插话）',
};

function moodAccent(mood: string): { ring: string; glow: string; badge: string } {
  if (/开心|兴奋|乐呵|好奇|雀跃/.test(mood)) {
    return { ring: '#34f5c5', glow: 'rgba(52,245,197,.42)', badge: '#6dfce0' };
  }
  if (/傲娇|腹黑|调皮|吐槽/.test(mood)) {
    return { ring: '#fb7185', glow: 'rgba(251,113,133,.40)', badge: '#fda4af' };
  }
  if (/困|懒|静谧|发呆|安静/.test(mood)) {
    return { ring: '#a78bfa', glow: 'rgba(167,139,250,.40)', badge: '#c4b5fd' };
  }
  return { ring: '#38bdf8', glow: 'rgba(56,189,248,.42)', badge: '#7dd3fc' };
}

/** 极简高级的星海小鲸鱼流体徽章（无自定义图片时作为精致默认外观）。 */
function MinimalWhaleEmblem({ sleeping }: { sleeping: boolean }) {
  return (
    <svg viewBox="0 0 100 100" className="pet-emblem-svg" aria-hidden="true">
      <defs>
        <linearGradient id="oceanOrb" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#0ea5e9" />
          <stop offset="55%" stopColor="#2563eb" />
          <stop offset="100%" stopColor="#6366f1" />
        </linearGradient>
        <linearGradient id="whaleBody" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#f8fafc" />
          <stop offset="100%" stopColor="#bae6fd" />
        </linearGradient>
      </defs>
      <circle cx="50" cy="50" r="46" fill="url(#oceanOrb)" />
      {/* 柔和海浪反光 */}
      <path
        d="M8 64 Q30 54 52 62 T94 58 L94 96 L8 96 Z"
        fill="rgba(255,255,255,0.12)"
      />
      {/* 星点 */}
      <circle cx="24" cy="24" r="1.8" fill="#e0f2fe" opacity="0.85" />
      <circle cx="76" cy="22" r="1.3" fill="#bae6fd" opacity="0.7" />
      <circle cx="68" cy="30" r="1" fill="#ffffff" opacity="0.6" />
      {/* 流畅圆润的极简小鲸鱼剪影 */}
      <g className="pet-whale-bob">
        <path
          d="M22 55 C22 38, 40 31, 56 36 C65 39, 70 46, 73 50 C78 46, 82 40, 86 38 C85 45, 82 50, 77 54 C82 56, 86 58, 88 62 C82 62, 76 60, 71 58 C65 65, 53 69, 39 68 C27 67, 22 62, 22 55 Z"
          fill="url(#whaleBody)"
        />
        {/* 腹部浅弧 */}
        <path
          d="M27 61 C36 65, 52 65, 62 60"
          fill="none"
          stroke="#7dd3fc"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
        {/* 喷水小星花 */}
        {!sleeping && (
          <g stroke="#e0f2fe" strokeWidth="2" strokeLinecap="round" fill="none" opacity="0.9">
            <path d="M46 31 Q43 22 37 22" />
            <path d="M46 31 Q49 22 55 22" />
          </g>
        )}
        {/* 眼睛 */}
        {sleeping ? (
          <path d="M34 51 Q37 54 40 51" fill="none" stroke="#1e3a8a" strokeWidth="2.2" strokeLinecap="round" />
        ) : (
          <>
            <circle cx="37" cy="51" r="2.7" fill="#0f172a" />
            <circle cx="38" cy="50" r="0.9" fill="#ffffff" />
          </>
        )}
      </g>
      {sleeping && (
        <text x="64" y="29" fontSize="11" fontWeight="700" fill="#e0f2fe" opacity="0.9">
          zZ
        </text>
      )}
    </svg>
  );
}

export function PetOverlay({ rpc }: { rpc: RpcFn }) {
  const [state, setState] = useState<any>(null);
  const companionName = String(state?.config?.companionName || '').trim() || '小鲸鱼';
  const [bubble, setBubble] = useState('在桌面角落安静陪着你~');
  const [mood, setMood] = useState('温柔');
  const [bubbleVisible, setBubbleVisible] = useState(true);
  const [chatOpen, setChatOpen] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [voiceOn, setVoiceOn] = useState(true);
  const [liveVoicePhase, setLiveVoicePhase] = useState<DesktopVoicePhase>('idle');
  const [activeShare, setActiveShare] = useState<ProactiveShareItem | null>(null);
  const [replyingShareId, setReplyingShareId] = useState<string | undefined>(undefined);
  const seenShareIdsRef = useRef<Set<string>>(new Set());
  const voiceLoopRef = useRef<DesktopVoiceLoop | null>(null);
  const voiceOnRef = useRef(voiceOn);
  voiceOnRef.current = voiceOn;
  const activeShareRef = useRef<ProactiveShareItem | null>(activeShare);
  activeShareRef.current = activeShare;
  const [customAvatar, setCustomAvatar] = useState<string>(() => {
    try {
      return window.localStorage.getItem(AVATAR_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const desktop = (window as any).phoneLifeDesktop;

  const refresh = useCallback(async () => {
    try {
      const st = await rpc('state');
      setState(st);
      if (st?.life?.mood) setMood(st.life.mood);
      const incomingShare: ProactiveShareItem | null = st?.proactiveShare ?? null;
      if (incomingShare && !seenShareIdsRef.current.has(incomingShare.id)) {
        seenShareIdsRef.current.add(incomingShare.id);
        setActiveShare(incomingShare);
        setBubbleVisible(true);
        if (incomingShare.mood) setMood(incomingShare.mood);
        if (voiceOnRef.current && liveVoicePhase === 'idle') {
          speakDesktopReply(incomingShare.message);
        }
      } else if (!incomingShare && activeShare && activeShare.status !== 'unread') {
        setActiveShare(null);
      }
      if (st?.life?.thought && !busy && !incomingShare && liveVoicePhase === 'idle') {
        setBubble(st.life.thought);
      }
    } catch {}
  }, [rpc, busy, activeShare, liveVoicePhase]);

  useEffect(() => {
    for (const el of [document.documentElement, document.body, document.getElementById('root')]) {
      if (el) {
        el.style.background = 'transparent';
        el.style.backgroundColor = 'transparent';
      }
    }
    void refresh();
    const timer = setInterval(() => void refresh(), 6000);
    return () => {
      clearInterval(timer);
    };
  }, [refresh]);

  useEffect(() => {
    return () => {
      voiceLoopRef.current?.stop();
    };
  }, []);

  const dismissShare = async (share: ProactiveShareItem) => {
    setActiveShare(null);
    if (replyingShareId === share.id) setReplyingShareId(undefined);
    try {
      await rpc('proactive-share-ack', { id: share.id, status: 'dismissed' });
    } catch {}
  };

  const toggleLiveVoice = async () => {
    if (voiceLoopRef.current?.isRunning()) {
      voiceLoopRef.current.stop();
      voiceLoopRef.current = null;
      setLiveVoicePhase('idle');
      return;
    }
    setBubbleVisible(true);
    const loop = new DesktopVoiceLoop({
      rpc,
      onPhase: (phase) => {
        setLiveVoicePhase(phase);
        if (phase === 'user-speaking') setBubble('嗯，我在听你说…');
        else if (phase === 'transcribing') setBubble('听清啦，稍等一秒…');
      },
      onBargeIn: () => {
        setBubble('我在听，你说~');
      },
      onUtterance: async (utterance, gen) => {
        setBubble(`「${utterance.text.slice(0, 42)}」`);
        const currentShare = activeShareRef.current;
        const res = await rpc('desktop-chat', {
          text: utterance.text,
          channel: 'desktop-voice',
          ...(utterance.emotion ? { ownerEmotion: utterance.emotion } : {}),
          ...(currentShare ? { proactiveShareId: currentShare.id } : {}),
        });
        if (!loop.isRunning() || gen !== loop.currentGeneration()) return;
        if (currentShare) setActiveShare(null);
        setBubble(res.reply);
        if (res.mood) setMood(res.mood);
        if (voiceOnRef.current && res.reply) {
          speakDesktopReply(
            res.reply,
            res.prosody,
            () => loop.setCompanionSpeaking(true),
            () => loop.setCompanionSpeaking(false),
          );
        }
      },
      onError: (msg) => {
        setBubble('语音对讲遇到点小问题：' + msg.slice(0, 56));
      },
    });
    voiceLoopRef.current = loop;
    try {
      await loop.start();
      setBubble('我在听呢，随时直接说就行~');
    } catch (err) {
      voiceLoopRef.current = null;
      setLiveVoicePhase('idle');
      setBubble('没打开麦克风：' + String(err instanceof Error ? err.message : err).slice(0, 56));
    }
  };

  const handlePickAvatar = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const url = typeof reader.result === 'string' ? reader.result : '';
      if (!url) return;
      // 压缩为 220px 方形头像存入 localStorage
      const img = new Image();
      img.onload = () => {
        const size = 220;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        const dataUrl = canvas.toDataURL('image/webp', 0.88);
        setCustomAvatar(dataUrl);
        try {
          window.localStorage.setItem(AVATAR_STORAGE_KEY, dataUrl);
        } catch {}
      };
      img.src = url;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const sendQuickChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || busy) return;
    const text = input.trim();
    const shareId = replyingShareId ?? activeShare?.id;
    setInput('');
    setBusy(true);
    setBubbleVisible(true);
    setBubble('让我想想…');
    try {
      const res = await rpc('desktop-chat', {
        text,
        channel: 'desktop-chat',
        ...(shareId ? { proactiveShareId: shareId } : {}),
      });
      if (shareId) {
        setActiveShare(null);
        setReplyingShareId(undefined);
      }
      setBubble(res.reply);
      if (res.mood) setMood(res.mood);
      if (voiceOn && res.reply) speakDesktopReply(res.reply, res.prosody);
    } catch (err) {
      setBubble('没连上模型：' + String(err instanceof Error ? err.message : err).slice(0, 56));
    } finally {
      setBusy(false);
    }
  };

  const glanceDesktop = async () => {
    if (busy) return;
    setBusy(true);
    setBubbleVisible(true);
    setBubble('瞄一眼你的屏幕…');
    try {
      if (!desktop?.captureDesktopScreen) {
        setBubble('请在 Electron 桌面端里使用一键看屏幕哦。');
        return;
      }
      const cap = await desktop.captureDesktopScreen();
      const res = await rpc('desktop-copresence', {
        screenshotBase64: cap.screenshotBase64,
        windowHint: cap.name,
      });
      setBubble(res.comment);
      if (res.mood) setMood(res.mood);
      if (voiceOn && res.comment) speakDesktopReply(res.comment, res.prosody);
    } catch (err) {
      setBubble('没看清：' + String(err instanceof Error ? err.message : err).slice(0, 56));
    } finally {
      setBusy(false);
    }
  };

  const sleeping = state?.phase === 'sleeping' || state?.lifeRhythm?.phase === 'late-night-calm';
  const accent = moodAccent(mood);

  return (
    <div
      className="pet-stage"
      style={
        {
          '--pet-ring': accent.ring,
          '--pet-glow': accent.glow,
          '--pet-badge': accent.badge,
        } as React.CSSProperties
      }
    >
      <style>{`
        html,body,#root{background:transparent!important;background-color:transparent!important;margin:0;padding:0;overflow:hidden}
        .pet-stage{
          width:100vw;height:100vh;box-sizing:border-box;padding:12px;
          display:flex;flex-direction:column;align-items:flex-end;justify-content:flex-end;gap:10px;
          font-family:'Segoe UI Variable','PingFang SC','Microsoft YaHei',sans-serif;
          color:#f8fafc;user-select:none;background:transparent;
        }
        .pet-cloud{
          max-width:292px;width:fit-content;min-width:168px;
          background:rgba(15,23,42,.74);
          border:1px solid rgba(255,255,255,.16);
          border-radius:18px 18px 4px 18px;
          padding:10px 13px;
          box-shadow:0 12px 32px rgba(2,6,23,.34),inset 0 1px 0 rgba(255,255,255,.12);
          backdrop-filter:blur(18px) saturate(140%);
          -webkit-app-region:drag;
          animation:pet-pop .25s ease;
        }
        .pet-cloud-top{
          display:flex;align-items:center;justify-content:space-between;gap:10px;
          font-size:11px;color:var(--pet-badge);margin-bottom:4px;letter-spacing:.02em;
        }
        .pet-cloud-dot{
          width:6px;height:6px;border-radius:50%;background:var(--pet-ring);
          display:inline-block;margin-right:5px;box-shadow:0 0 8px var(--pet-ring);
        }
        .pet-cloud p{
          margin:0;font-size:12.5px;line-height:1.55;color:#eef6fc;word-break:break-word;
          display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;
        }
        .pet-chat-bar{
          display:flex;gap:6px;margin-top:8px;-webkit-app-region:no-drag;
        }
        .pet-chat-bar input{
          flex:1;min-width:0;border-radius:999px;
          border:1px solid rgba(255,255,255,.18);
          background:rgba(15,23,42,.68);color:#fff;
          padding:5px 11px;font-size:12px;outline:none;
        }
        .pet-chat-bar input:focus{border-color:var(--pet-ring)}
        .pet-chat-bar button{
          width:26px;height:26px;border-radius:50%;border:0;
          background:var(--pet-ring);color:#041e19;cursor:pointer;
          display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;
        }
        .pet-dock{
          display:flex;align-items:center;gap:10px;
        }
        .pet-toolbar{
          display:flex;align-items:center;gap:5px;
          padding:5px 8px;border-radius:999px;
          background:rgba(15,23,42,.72);
          border:1px solid rgba(255,255,255,.14);
          backdrop-filter:blur(16px);
          box-shadow:0 8px 22px rgba(2,6,23,.28);
          opacity:0;transform:translateX(8px);pointer-events:none;
          transition:opacity .2s ease,transform .2s ease;
          -webkit-app-region:no-drag;
        }
        .pet-stage:hover .pet-toolbar,.pet-stage:focus-within .pet-toolbar{
          opacity:1;transform:translateX(0);pointer-events:auto;
        }
        .pet-tool-btn{
          width:26px;height:26px;border-radius:50%;border:0;
          background:transparent;color:#cbd5e1;
          display:inline-flex;align-items:center;justify-content:center;
          cursor:pointer;transition:background .15s,color .15s,transform .15s;
        }
        .pet-tool-btn:hover{
          background:rgba(255,255,255,.12);color:var(--pet-badge);transform:scale(1.08);
        }
        .pet-tool-btn.active{background:rgba(52,245,197,.22);color:#6dfce0}
        .pet-tool-btn.danger:hover{color:#fda4af}
        .pet-share-thumb{
          width:100%;max-height:112px;object-fit:cover;border-radius:10px;margin:6px 0;
          border:1px solid rgba(255,255,255,.14);display:block;-webkit-app-region:no-drag;
        }
        .pet-share-actions{
          display:flex;gap:6px;margin-top:7px;-webkit-app-region:no-drag;
        }
        .pet-share-btn{
          flex:1;border:1px solid rgba(255,255,255,.16);border-radius:999px;
          background:rgba(255,255,255,.08);color:#e2e8f0;padding:4px 9px;
          font-size:11px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:4px;
        }
        .pet-share-btn.primary{background:var(--pet-ring);color:#041e19;border-color:transparent;font-weight:600}
        .pet-voice-tag{font-size:10.5px;color:#6dfce0;margin-top:4px;opacity:.92}
        .pet-orb-wrap{
          position:relative;width:72px;height:72px;flex-shrink:0;
          cursor:grab;-webkit-app-region:drag;
          animation:pet-float 3.8s ease-in-out infinite;
        }
        .pet-orb-ring{
          width:72px;height:72px;border-radius:50%;padding:3px;box-sizing:border-box;
          background:linear-gradient(135deg,var(--pet-ring),rgba(167,139,250,.85));
          box-shadow:0 8px 24px var(--pet-glow),0 2px 8px rgba(0,0,0,.35);
          transition:transform .2s ease,box-shadow .2s ease;
        }
        .pet-orb-wrap:hover .pet-orb-ring{
          transform:scale(1.04);
          box-shadow:0 10px 30px var(--pet-glow),0 4px 12px rgba(0,0,0,.4);
        }
        .pet-orb-inner{
          width:100%;height:100%;border-radius:50%;overflow:hidden;
          background:rgba(15,23,42,.9);display:flex;align-items:center;justify-content:center;
        }
        .pet-avatar-img{width:100%;height:100%;object-fit:cover;display:block}
        .pet-emblem-svg{width:100%;height:100%;display:block}
        .pet-whale-bob{transform-origin:50px 52px;animation:pet-bob 3.2s ease-in-out infinite}
        @keyframes pet-float{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px)}}
        @keyframes pet-bob{0%,100%{transform:rotate(-2deg)}50%{transform:rotate(3deg)}}
        @keyframes pet-pop{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:translateY(0)}}
      `}</style>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={handlePickAvatar}
      />

      {bubbleVisible && (
        <div className="pet-cloud">
          <div className="pet-cloud-top">
            <span>
              <i className="pet-cloud-dot" />
              {activeShare
                ? `${companionName} · ${SHARE_KIND_LABEL[activeShare.kind]}`
                : `${companionName} · ${mood}`}
            </span>
            <button
              type="button"
              className="pet-tool-btn"
              style={{ width: 18, height: 18, WebkitAppRegion: 'no-drag' } as React.CSSProperties}
              title="收起气泡"
              onClick={() => {
                if (activeShare) void dismissShare(activeShare);
                setBubbleVisible(false);
              }}
            >
              <X size={11} />
            </button>
          </div>
          {activeShare ? (
            <>
              {activeShare.thumbnailDataUrl && (
                <img
                  src={activeShare.thumbnailDataUrl}
                  alt={activeShare.title}
                  className="pet-share-thumb"
                />
              )}
              <p>{activeShare.message}</p>
              <div className="pet-share-actions">
                <button
                  type="button"
                  className="pet-share-btn primary"
                  onClick={() => {
                    setReplyingShareId(activeShare.id);
                    setChatOpen(true);
                  }}
                >
                  <Sparkles size={11} /> 一起聊聊
                </button>
                <button
                  type="button"
                  className="pet-share-btn"
                  onClick={() => void dismissShare(activeShare)}
                >
                  知道了
                </button>
              </div>
            </>
          ) : (
            <p>{bubble}</p>
          )}
          {liveVoicePhase !== 'idle' && (
            <div className="pet-voice-tag">{VOICE_PHASE_LABEL[liveVoicePhase]}</div>
          )}
          {chatOpen && (
            <form className="pet-chat-bar" onSubmit={sendQuickChat}>
              <input
                type="text"
                placeholder={replyingShareId ? '聊聊这个画面…' : '说句话…'}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                disabled={busy}
              />
              <button type="submit" disabled={busy || !input.trim()}>
                <Send size={12} />
              </button>
            </form>
          )}
        </div>
      )}

      <div className="pet-dock">
        <div className="pet-toolbar" aria-label="快捷操作">
          <button
            type="button"
            className={'pet-tool-btn' + (liveVoicePhase !== 'idle' ? ' active' : '')}
            title={liveVoicePhase !== 'idle' ? '关闭实时语音对讲' : '开启实时语音对讲（随时插话）'}
            onClick={() => void toggleLiveVoice()}
          >
            {liveVoicePhase !== 'idle' ? <MicOff size={14} /> : <Mic size={14} />}
          </button>
          <button
            type="button"
            className="pet-tool-btn"
            title={`和${companionName}聊两句`}
            onClick={() => {
              setBubbleVisible(true);
              setChatOpen((v) => !v);
            }}
          >
            <MessageCircle size={14} />
          </button>
          <button
            type="button"
            className="pet-tool-btn"
            title="瞄一眼我的电脑屏幕（双屏共处）"
            disabled={busy}
            onClick={() => void glanceDesktop()}
          >
            <Eye size={14} />
          </button>
          <button
            type="button"
            className="pet-tool-btn"
            title={`更换${companionName}头像图片`}
            onClick={() => fileInputRef.current?.click()}
          >
            <ImagePlus size={14} />
          </button>
          <button
            type="button"
            className="pet-tool-btn"
            title={voiceOn ? '关闭语音朗读' : '开启语音朗读'}
            onClick={() => {
              setVoiceOn((v) => {
                if (v) stopDesktopSpeech();
                return !v;
              });
            }}
          >
            {voiceOn ? <Volume2 size={14} /> : <VolumeX size={14} />}
          </button>
          <button
            type="button"
            className="pet-tool-btn"
            title="打开 Phone Life 主窗口"
            onClick={() => {
              if (desktop?.openMainWindow) void desktop.openMainWindow();
              else window.open('/', '_blank');
            }}
          >
            <Home size={14} />
          </button>
          <button
            type="button"
            className="pet-tool-btn danger"
            title="关闭桌面悬浮伴侣"
            onClick={() => (desktop?.togglePetOverlay ? desktop.togglePetOverlay() : window.close())}
          >
            <X size={14} />
          </button>
        </div>

        <div
          className="pet-orb-wrap"
          title="拖动移动位置；双击切换气泡"
          onDoubleClick={() => setBubbleVisible((v) => !v)}
        >
          <div className="pet-orb-ring">
            <div className="pet-orb-inner">
              {customAvatar ? (
                <img src={customAvatar} alt={companionName} className="pet-avatar-img" />
              ) : (
                <MinimalWhaleEmblem sleeping={sleeping} />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
