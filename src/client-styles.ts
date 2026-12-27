export const clientCss = `
@keyframes pl-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}
@keyframes pl-breathe{0%,100%{transform:scale(1);opacity:.42}50%{transform:scale(1.14);opacity:.78}}
@keyframes pl-pulse{0%,100%{box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 32%,transparent)}50%{box-shadow:0 0 0 8px color-mix(in srgb,var(--accent) 8%,transparent)}}
@keyframes pl-eq{0%,100%{height:4px}50%{height:12px}}
@keyframes pl-float{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px)}}
@keyframes pl-shimmer{0%{background-position:0% 50%}50%{background-position:100% 50%}100%{background-position:0% 50%}}

.ambient-canvas{position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:0}

/* ========== THEME TOKENS: DEFAULT NEBULA (星夜极光) ========== */
.pl{
  --bg:#080c16;
  --bg-deep:#050810;
  --panel:rgba(14,21,36,.72);
  --panel-solid:#101828;
  --panel-elev:rgba(22,33,56,.78);
  --line:rgba(148,179,214,.16);
  --line-bright:rgba(148,179,214,.32);
  --text:#eef6fc;
  --muted:#8ea4be;
  --accent:#34f5c5;
  --accent-bright:#6dfce0;
  --accent-2:#38bdf8;
  --accent-3:#a78bfa;
  --accent-ink:#041e19;
  --soft:rgba(52,245,197,.12);
  --hero:linear-gradient(135deg,rgba(16,28,48,.84),rgba(13,20,38,.78));
  --danger:#fb7185;
  --warn:#fbbf24;
  --ok:#34d399;
  --glow-1:rgba(52,245,197,.14);
  --glow-2:rgba(167,139,250,.14);
  --dot-ink:rgba(148,179,214,.09);
  --bar-dawn:#fbbf24;--bar-day:#34f5c5;--bar-dusk:#fb7185;--bar-night:#818cf8;
  --graph-edge:rgba(148,179,214,.38);--graph-history:#f59e0b;
  --shadow:0 14px 36px rgba(0,0,0,.38),inset 0 1px 0 rgba(255,255,255,.07);
  --shadow-hover:0 20px 48px rgba(0,0,0,.52),inset 0 1px 0 rgba(255,255,255,.12);
  --serif:'Noto Serif SC','Songti SC','STSong','Georgia','Microsoft YaHei',serif;
  --sans:'Segoe UI Variable','Segoe UI','PingFang SC','Microsoft YaHei',system-ui,sans-serif;
  --mono:'JetBrains Mono','Cascadia Code','Consolas',monospace;
  color-scheme:dark;
  position:relative;
  z-index:1;
  display:grid;
  grid-template-columns:258px minmax(0,1fr);
  height:100dvh;
  width:100%;
  margin:0;
  padding:0;
  box-sizing:border-box;
  font:15px/1.6 var(--sans);
  letter-spacing:.01em;
  color:var(--text);
  background:radial-gradient(900px circle at 12% 0%,var(--glow-1),transparent 58%),radial-gradient(820px circle at 92% 8%,var(--glow-2),transparent 56%),var(--bg);
  overflow:hidden;
}

/* ========== THEME: SAKURA (暮霞浮光) ========== */
.pl[data-theme=sakura],.pl[data-theme=auto][data-tod=dusk]{
  --bg:#140d1a;
  --bg-deep:#0c0711;
  --panel:rgba(30,20,40,.72);
  --panel-solid:#20152b;
  --panel-elev:rgba(44,28,58,.78);
  --line:rgba(244,180,206,.17);
  --line-bright:rgba(251,146,180,.34);
  --text:#fdf2f8;
  --muted:#c4a6bc;
  --accent:#fb7185;
  --accent-bright:#fda4af;
  --accent-2:#fbbf24;
  --accent-3:#c084fc;
  --accent-ink:#240812;
  --soft:rgba(251,113,133,.14);
  --hero:linear-gradient(135deg,rgba(45,24,52,.84),rgba(28,16,38,.78));
  --glow-1:rgba(251,113,133,.18);
  --glow-2:rgba(251,191,36,.13);
  --bar-dawn:#fcd34d;--bar-day:#fb7185;--bar-dusk:#f97316;--bar-night:#c084fc;
  color-scheme:dark;
}

/* ========== THEME: CYBER (霓虹幻境) ========== */
.pl[data-theme=cyber]{
  --bg:#06070e;
  --bg-deep:#030409;
  --panel:rgba(12,15,29,.76);
  --panel-solid:#0d1020;
  --panel-elev:rgba(20,24,46,.84);
  --line:rgba(34,211,238,.20);
  --line-bright:rgba(244,63,94,.42);
  --text:#f0f9ff;
  --muted:#8da2c6;
  --accent:#22d3ee;
  --accent-bright:#67e8f9;
  --accent-2:#f43f5e;
  --accent-3:#c084fc;
  --accent-ink:#041b24;
  --soft:rgba(34,211,238,.14);
  --hero:linear-gradient(135deg,rgba(14,22,46,.88),rgba(24,12,38,.82));
  --glow-1:rgba(34,211,238,.18);
  --glow-2:rgba(244,63,94,.16);
  --bar-dawn:#f43f5e;--bar-day:#22d3ee;--bar-dusk:#e879f9;--bar-night:#818cf8;
  color-scheme:dark;
}

/* ========== THEME: PORCELAIN (晨露玉瓷) ========== */
.pl[data-theme=porcelain],
.pl[data-theme=auto][data-tod=dawn],
.pl[data-theme=auto][data-tod=day]{
  --bg:#f3f0e8;
  --bg-deep:#eae5d9;
  --panel:rgba(255,255,252,.80);
  --panel-solid:#ffffff;
  --panel-elev:rgba(255,255,255,.94);
  --line:rgba(30,52,44,.12);
  --line-bright:rgba(15,118,110,.30);
  --text:#1c2d27;
  --muted:#5c6e66;
  --accent:#0f766e;
  --accent-bright:#14b8a6;
  --accent-2:#d97706;
  --accent-3:#6366f1;
  --accent-ink:#ffffff;
  --soft:rgba(15,118,110,.10);
  --hero:linear-gradient(135deg,rgba(240,249,246,.92),rgba(253,247,237,.88));
  --danger:#dc2626;
  --warn:#d97706;
  --ok:#059669;
  --glow-1:rgba(20,184,166,.13);
  --glow-2:rgba(217,119,6,.11);
  --dot-ink:rgba(15,118,110,.08);
  --bar-dawn:#d97706;--bar-day:#0f766e;--bar-dusk:#e11d48;--bar-night:#6366f1;
  --graph-edge:rgba(30,52,44,.32);--graph-history:#d97706;
  --shadow:0 10px 30px rgba(24,44,36,.07),inset 0 1px 0 rgba(255,255,255,.8);
  --shadow-hover:0 16px 40px rgba(24,44,36,.12),inset 0 1px 0 #fff;
  color-scheme:light;
}

.pl *{box-sizing:border-box}
.pl [hidden]{display:none!important}
.pl h1{font-size:24px;margin:0;font-weight:650}
.pl h2{font-size:17px;margin:0 0 12px;font-weight:650;letter-spacing:-.01em}
.pl h3{font-size:15px;margin:18px 0 10px;font-weight:600}
.pl p{margin:6px 0}
.pl small,.pl .muted{color:var(--muted)}
.pl small{display:block;font-size:12.5px;line-height:1.55}
.pl :focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.pl ::-webkit-scrollbar{width:8px;height:8px}
.pl ::-webkit-scrollbar-track{background:transparent}
.pl ::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--muted) 28%,transparent);border-radius:99px}
.pl ::-webkit-scrollbar-thumb:hover{background:color-mix(in srgb,var(--accent) 48%,transparent)}

/* ========== CONTROLS & INPUTS ========== */
.pl button,.pl input,.pl select,.pl textarea{
  font:inherit;
  border:1px solid var(--line);
  border-radius:12px;
  background:color-mix(in srgb,var(--panel-solid) 78%,transparent);
  color:var(--text);
  padding:9px 14px;
  min-height:40px;
  max-width:100%;
  transition:background .18s ease,border-color .18s ease,box-shadow .2s ease,transform .15s ease,color .18s ease;
}
.pl button{
  display:inline-flex;
  align-items:center;
  justify-content:center;
  gap:7px;
  cursor:pointer;
  font-size:13.5px;
  font-weight:550;
  white-space:normal;
}
.pl button:hover:not(:disabled){
  background:var(--soft);
  border-color:color-mix(in srgb,var(--accent) 55%,var(--line));
  transform:translateY(-1px);
}
.pl button:active:not(:disabled){transform:translateY(0) scale(.985)}
.pl button:disabled{opacity:.48;cursor:not-allowed;transform:none}
.pl button[aria-pressed=true],.pl .primary{
  background:linear-gradient(135deg,var(--accent),var(--accent-2));
  color:var(--accent-ink);
  border-color:transparent;
  font-weight:650;
  box-shadow:0 6px 20px color-mix(in srgb,var(--accent) 32%,transparent);
}
.pl .primary:hover:not(:disabled){
  filter:brightness(1.07);
  box-shadow:0 10px 26px color-mix(in srgb,var(--accent) 44%,transparent);
  color:var(--accent-ink);
}
.pl .ghost-btn{
  background:color-mix(in srgb,var(--panel-solid) 55%,transparent);
  border-color:var(--line-bright);
  color:var(--text);
}
.pl .ghost-btn:hover:not(:disabled){background:var(--soft);border-color:var(--accent)}
.pl .small-btn{min-height:34px;padding:5px 11px;font-size:12.5px;border-radius:10px}
.pl .subtle-danger-btn{
  color:var(--danger);
  border-color:color-mix(in srgb,var(--danger) 35%,var(--line));
  background:color-mix(in srgb,var(--danger) 8%,transparent);
}
.pl .subtle-danger-btn:hover:not(:disabled){
  background:color-mix(in srgb,var(--danger) 18%,transparent);
  border-color:var(--danger);
}
.pl .text-button{
  background:transparent;
  border:0;
  padding:4px 8px;
  min-height:32px;
  color:var(--accent);
  font-size:12.5px;
  box-shadow:none;
}
.pl .text-button:hover:not(:disabled){background:var(--soft);transform:none}

.pl input,.pl select,.pl textarea{width:100%;min-width:0}
.pl input:focus,.pl select:focus,.pl textarea:focus{
  border-color:var(--accent);
  box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 18%,transparent);
  outline:none;
}
.pl select option{background:var(--panel-solid);color:var(--text)}
.pl textarea{resize:vertical}
.pl label{display:flex;flex-direction:column;gap:6px;margin:10px 0;font-size:13.5px;font-weight:500}
.pl .check{flex-direction:row;align-items:center;gap:10px;cursor:pointer}
.pl .check input{width:18px;height:18px;min-height:18px;accent-color:var(--accent);margin:0;flex:none}
.pl .controls{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:14px 0}
.pl .compact-controls{margin:0}
.pl .inline-select{flex-direction:row;align-items:center;gap:8px;margin:0;font-size:12.5px}
.pl .inline-select select{width:auto;min-height:34px;padding:4px 10px;font-size:12.5px}

/* ========== SIDEBAR NAVIGATION RAIL ========== */
.pl .sidebar{
  display:flex;
  flex-direction:column;
  min-height:0;
  overflow:auto;
  padding:20px 14px 16px;
  border-right:1px solid var(--line);
  background:color-mix(in srgb,var(--panel) 92%,transparent);
  backdrop-filter:blur(26px) saturate(160%);
  -webkit-backdrop-filter:blur(26px) saturate(160%);
}
.pl.is-desktop .brand{-webkit-app-region:drag}
.pl .brand{
  display:flex;
  gap:12px;
  align-items:center;
  padding:6px 8px 10px;
  text-decoration:none;
  color:var(--text);
  flex-shrink:0;
}
.pl .brand-mark{
  position:relative;
  display:grid;
  place-items:center;
  width:42px;
  height:42px;
  border-radius:14px 14px 14px 5px;
  background:linear-gradient(135deg,var(--accent),var(--accent-2),var(--accent-3));
  background-size:200% 200%;
  animation:pl-shimmer 8s ease infinite;
  color:var(--accent-ink);
  font-family:var(--serif);
  font-size:24px;
  font-weight:700;
  box-shadow:0 8px 22px color-mix(in srgb,var(--accent) 34%,transparent);
}
.pl .brand-copy{display:flex;flex-direction:column;line-height:1.2}
.pl .brand-copy strong{font-size:17px;letter-spacing:-.02em}
.pl .brand-copy small{font-size:11px;letter-spacing:.08em;margin-top:2px;color:var(--muted)}

.pl .main-nav{display:flex;flex-direction:column;gap:3px;margin:16px 0}
.pl .nav-label{
  font-size:10.5px;
  letter-spacing:.16em;
  text-transform:uppercase;
  color:var(--muted);
  padding:0 12px;
  margin:14px 0 5px;
  opacity:.82;
}
.pl .nav-label:first-child{margin-top:0}
.pl .main-nav button{
  position:relative;
  justify-content:space-between;
  width:100%;
  min-height:40px;
  padding:8px 12px;
  border-color:transparent;
  background:transparent;
  color:var(--muted);
  box-shadow:none;
  font-weight:500;
}
.pl .nav-btn-left{display:inline-flex;align-items:center;gap:10px;min-width:0}
.pl .nav-icon{display:grid;place-items:center;width:24px;height:24px;border-radius:8px;background:transparent;transition:background .18s,color .18s}
.pl .main-nav button:hover:not(:disabled){background:color-mix(in srgb,var(--soft) 80%,transparent);color:var(--text);transform:none}
.pl .main-nav button[aria-pressed=true]{
  background:linear-gradient(90deg,color-mix(in srgb,var(--accent) 18%,transparent),color-mix(in srgb,var(--accent-2) 8%,transparent));
  color:var(--accent-bright);
  border-color:color-mix(in srgb,var(--accent) 28%,transparent);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.08);
  font-weight:650;
}
.pl[data-theme=porcelain] .main-nav button[aria-pressed=true],
.pl[data-theme=auto][data-tod=day] .main-nav button[aria-pressed=true],
.pl[data-theme=auto][data-tod=dawn] .main-nav button[aria-pressed=true]{
  color:var(--accent);
}
.pl .main-nav button[aria-pressed=true]::before{
  content:'';position:absolute;left:3px;top:9px;bottom:9px;width:3px;border-radius:99px;
  background:linear-gradient(180deg,var(--accent),var(--accent-2));
  box-shadow:0 0 10px var(--accent);
}
.pl .main-nav button[aria-pressed=true] .nav-icon{
  background:color-mix(in srgb,var(--accent) 16%,transparent);
}
.pl .nav-badge{
  font-size:11px;font-weight:700;padding:1px 7px;border-radius:99px;
  background:var(--danger);color:#fff;box-shadow:0 0 10px color-mix(in srgb,var(--danger) 55%,transparent);
}
.pl .more-nav{
  margin-top:10px;
  border:1px solid var(--line);
  border-radius:14px;
  background:color-mix(in srgb,var(--bg-deep) 45%,transparent);
  padding:2px 6px 6px;
}
.pl .more-nav summary{
  display:flex;align-items:center;gap:8px;font-size:12px;letter-spacing:.06em;
  color:var(--muted);padding:8px 8px;min-height:36px;cursor:pointer;list-style:none;
}
.pl .more-nav summary::-webkit-details-marker{display:none}
.pl .more-nav button{min-height:36px;padding:6px 10px;font-size:13px}
.pl .nav-divider{height:1px;background:var(--line);margin:12px 8px}

.pl .sidebar-footer{margin-top:auto;display:flex;flex-direction:column;gap:10px;padding-top:14px;border-top:1px solid var(--line)}
.pl .presence-card{
  display:flex;align-items:center;gap:10px;padding:10px;border-radius:14px;
  background:color-mix(in srgb,var(--panel-elev) 70%,transparent);
  border:1px solid var(--line);
}
.pl .presence-orb{
  display:grid;place-items:center;width:36px;height:36px;border-radius:12px;flex:none;
  background:linear-gradient(135deg,color-mix(in srgb,var(--accent) 26%,var(--panel-solid)),color-mix(in srgb,var(--accent-3) 26%,var(--panel-solid)));
  border:1px solid color-mix(in srgb,var(--accent) 36%,var(--line));
  font-family:var(--serif);font-size:17px;font-weight:700;color:var(--accent-bright);
}
.pl .presence-orb.live{animation:pl-pulse 2.6s ease-in-out infinite}
.pl .presence-meta{min-width:0;display:flex;flex-direction:column;gap:2px}
.pl .presence-meta strong{font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pl .presence-line{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--muted)}
.pl .status-dot{width:7px;height:7px;border-radius:50%;background:var(--muted);flex:none}
.pl .status-dot.active{background:var(--accent);box-shadow:0 0 8px var(--accent)}

.pl .theme-toggle{
  width:100%;justify-content:space-between;min-height:36px;padding:6px 12px;font-size:12.5px;
  color:var(--text);background:color-mix(in srgb,var(--panel-solid) 60%,transparent);
}
.pl .theme-dot{width:9px;height:9px;border-radius:50%;flex:none;box-shadow:0 0 8px currentColor}

/* ========== WORKSPACE & TOP COMMAND BAR ========== */
.pl .workspace{
  display:flex;
  flex-direction:column;
  min-width:0;
  min-height:0;
  overflow:auto;
  scrollbar-gutter:stable;
  background-image:radial-gradient(var(--dot-ink) 1px,transparent 1px);
  background-size:26px 26px;
}
.pl .topbar{
  position:sticky;
  top:0;
  z-index:20;
  display:flex;
  justify-content:space-between;
  align-items:center;
  gap:16px;
  padding:14px 32px;
  background:color-mix(in srgb,var(--bg) 72%,transparent);
  backdrop-filter:blur(22px) saturate(160%);
  -webkit-backdrop-filter:blur(22px) saturate(160%);
  border-bottom:1px solid var(--line);
}
.pl.is-desktop .topbar{-webkit-app-region:drag}
.pl.is-desktop .topbar button,
.pl.is-desktop .topbar input,
.pl.is-desktop .theme-picker-wrap{-webkit-app-region:no-drag}
.pl .topbar-left{min-width:0}
.pl .eyebrow{color:var(--muted);font-size:11.5px;letter-spacing:.1em;margin:0 0 2px}
.pl .topbar h1{
  font-family:var(--serif);
  font-size:21px;
  line-height:1.3;
  white-space:nowrap;
  overflow:hidden;
  text-overflow:ellipsis;
}
.pl .cmd-trigger{
  width:100%;
  justify-content:space-between;
  min-height:38px;
  padding:6px 12px;
  font-size:12.5px;
  color:var(--muted);
  border-radius:999px;
  background:color-mix(in srgb,var(--panel-solid) 65%,transparent);
}
.pl .cmd-trigger span{flex:1;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pl .cmd-trigger kbd{
  font:600 10.5px var(--mono);
  padding:2px 6px;
  border-radius:6px;
  background:color-mix(in srgb,var(--line) 80%,transparent);
  color:var(--text);
}
.pl .topbar-actions{display:flex;align-items:center;gap:8px;flex-shrink:0}
.pl .icon-pill{
  width:36px;height:36px;min-height:36px;padding:0;border-radius:11px;
  background:color-mix(in srgb,var(--panel-solid) 65%,transparent);
  color:var(--muted);
}
.pl .icon-pill.lit{color:var(--accent);border-color:color-mix(in srgb,var(--accent) 42%,var(--line))}
.pl .theme-picker-wrap{position:relative}
.pl .theme-popover{
  position:absolute;right:0;top:44px;min-width:168px;padding:6px;border-radius:14px;
  background:var(--panel-solid);border:1px solid var(--line-bright);
  box-shadow:var(--shadow-hover);display:grid;gap:3px;z-index:40;
}
.pl .theme-option{
  justify-content:flex-start;min-height:34px;padding:6px 10px;border:0;background:transparent;
  font-size:13px;color:var(--text);box-shadow:none;
}
.pl .theme-option.active{background:var(--soft);color:var(--accent)}
.pl .theme-option svg:last-child{margin-left:auto}
.pl .live-pill{
  min-height:36px;padding:6px 12px;border-radius:999px;font-size:12.5px;font-weight:600;
}
.pl .live-pill.running{
  background:color-mix(in srgb,var(--ok) 18%,transparent);
  border-color:color-mix(in srgb,var(--ok) 45%,transparent);
  color:var(--ok);
}
.pl .live-pill.paused{
  background:color-mix(in srgb,var(--accent) 14%,transparent);
  border-color:color-mix(in srgb,var(--accent) 36%,transparent);
  color:var(--accent);
}
.pl .emergency{
  min-height:36px;padding:6px 14px;border-radius:999px;font-size:12.5px;font-weight:650;
  color:var(--danger);
  background:color-mix(in srgb,var(--danger) 12%,var(--panel-solid));
  border-color:color-mix(in srgb,var(--danger) 42%,transparent);
}
.pl .emergency:hover:not(:disabled){
  background:var(--danger);color:#fff;border-color:var(--danger);
  box-shadow:0 6px 20px color-mix(in srgb,var(--danger) 40%,transparent);
}
.pl .win-controls{
  display:flex;align-items:center;gap:4px;margin-left:6px;padding-left:10px;
  border-left:1px solid var(--line);
}
.pl .win-btn{
  width:32px;height:32px;min-height:32px;padding:0;border-radius:9px;border-color:transparent;
  background:transparent;color:var(--muted);
}
.pl .win-btn:hover:not(:disabled){background:var(--soft);color:var(--text);transform:none}
.pl .win-btn.pinned{color:var(--accent);background:var(--soft)}
.pl .win-btn.quit:hover:not(:disabled){background:rgba(244,63,94,.18);color:var(--danger)}
.pl .win-btn.close:hover:not(:disabled){background:var(--danger);color:#fff}

/* ========== MAIN PAGE CONTENT & GLASS SECTIONS ========== */
.pl .page-content{max-width:1380px;width:100%;margin:0 auto;padding:24px 32px 48px;min-width:0}
.pl section{
  border-radius:22px;
  padding:24px;
  background:var(--panel);
  border:1px solid var(--line);
  box-shadow:var(--shadow);
  backdrop-filter:blur(22px) saturate(155%);
  -webkit-backdrop-filter:blur(22px) saturate(155%);
  min-width:0;
}
.pl section+section{margin-top:20px}
.pl .stack{display:grid;gap:20px}
.pl .stack section+section{margin-top:0}
.pl .grid{display:grid;grid-template-columns:minmax(260px,380px) minmax(0,1fr);gap:20px}
.pl .formgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr));gap:14px}

.pl .section-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px;flex-wrap:wrap}
.pl .section-heading h2{margin:0}
.pl .heading-with-icon{display:flex;align-items:center;gap:10px}
.pl .icon-badge{
  display:grid;place-items:center;width:32px;height:32px;border-radius:10px;flex:none;
  background:linear-gradient(135deg,color-mix(in srgb,var(--accent) 22%,transparent),color-mix(in srgb,var(--accent-2) 14%,transparent));
  border:1px solid color-mix(in srgb,var(--accent) 30%,transparent);
  color:var(--accent);
}
.pl .subhead-row{display:flex;align-items:center;gap:10px;margin:22px 0 12px}
.pl .subhead-row h3{margin:0}

.pl .error{
  background:color-mix(in srgb,var(--danger) 16%,var(--panel-solid));
  border:1px solid color-mix(in srgb,var(--danger) 45%,transparent);
  color:var(--text);
  padding:12px 16px;
  border-radius:14px;
  margin-bottom:14px;
  overflow-wrap:anywhere;
}
.pl .feedback{
  background:color-mix(in srgb,var(--accent) 12%,var(--panel-solid));
  border:1px solid color-mix(in srgb,var(--accent) 36%,transparent);
  border-left:4px solid var(--accent);
  padding:12px 16px;
  border-radius:14px;
  margin-bottom:14px;
  font-size:13.5px;
}
.pl .help{
  background:color-mix(in srgb,var(--panel-elev) 75%,transparent);
  border:1px solid var(--line);
  border-radius:14px;
  padding:14px 16px;
  font-size:13.5px;
  line-height:1.7;
}
.pl .loading-status{font-size:12px;color:var(--accent);margin:0 0 10px}
.pl .empty{color:var(--muted);padding:28px 16px;text-align:center;font-size:13.5px}
.pl .boot-card{display:grid;place-items:center;gap:12px;padding:64px 20px;color:var(--muted)}
.pl .spin{animation:pl-spin 1s linear infinite}
.pl .spin-slow{animation:pl-spin 6s linear infinite}
.pl .prose{
  font-family:var(--serif);
  font-size:15.5px;
  line-height:1.9;
  white-space:pre-wrap;
  overflow-wrap:anywhere;
  padding-left:14px;
  border-left:2px solid color-mix(in srgb,var(--accent) 42%,var(--line));
}
.pl pre{
  font:12.5px/1.6 var(--mono);
  white-space:pre-wrap;
  overflow-wrap:anywhere;
  background:color-mix(in srgb,var(--bg-deep) 86%,transparent);
  border:1px solid var(--line);
  padding:12px 14px;
  border-radius:12px;
  max-height:320px;
  overflow:auto;
}
.pl details{
  margin-top:14px;
  border:1px solid var(--line);
  border-radius:14px;
  padding:6px 14px 10px;
  background:color-mix(in srgb,var(--bg-deep) 35%,transparent);
}
.pl summary{
  display:flex;align-items:center;gap:8px;cursor:pointer;
  min-height:38px;padding:6px 0;font-size:13.5px;font-weight:550;color:var(--muted);
}
.pl summary:hover{color:var(--text)}
.pl audio{display:block;width:100%;margin:12px 0}
.pl .attachment-frame{display:block;max-width:100%;max-height:70vh;object-fit:contain;margin:12px auto;border-radius:12px}
.pl figure{margin:16px 0}
.pl .screen{aspect-ratio:9/16;display:flex;align-items:center;justify-content:center;background:#070a10;border-radius:14px;overflow:hidden;border:1px solid var(--line)}
.pl .screen img{width:100%;height:100%;object-fit:contain}
.pl .metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(136px,1fr));gap:12px;margin:14px 0}
.pl .metrics>div{padding:12px 14px;border-radius:14px;background:color-mix(in srgb,var(--panel-elev) 72%,transparent);border:1px solid var(--line)}
.pl .metrics span{font-size:11.5px;color:var(--muted);display:block}
.pl .metrics strong{display:block;font-size:19px;margin-top:4px;overflow-wrap:anywhere}

/* ========== BENTO COMMAND CENTER DASHBOARD ========== */
.pl .dashboard{display:grid;gap:20px}
.pl .dashboard section{margin:0}

.pl .companion-card{
  position:relative;
  display:grid;
  grid-template-columns:minmax(0,1fr) 264px;
  align-items:center;
  gap:28px;
  padding:32px 36px;
  background:var(--hero);
  border:1px solid color-mix(in srgb,var(--accent) 26%,var(--line));
  overflow:hidden;
  min-height:290px;
}
.pl .companion-mesh{
  position:absolute;inset:-40% -10% auto auto;width:460px;height:460px;border-radius:50%;
  background:radial-gradient(circle,color-mix(in srgb,var(--accent) 20%,transparent),color-mix(in srgb,var(--accent-3) 12%,transparent) 48%,transparent 72%);
  pointer-events:none;
}
.pl .companion-copy{position:relative;z-index:1;min-width:0}
.pl .companion-kicker{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px}
.pl .kicker-tag{
  display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--accent);
  background:var(--soft);border:1px solid color-mix(in srgb,var(--accent) 28%,transparent);
  padding:3px 10px;border-radius:999px;font-weight:550;
}
.pl .companion-copy h2{font-size:14px;color:var(--muted);margin:0 0 8px;font-weight:500}
.pl .mode-badge{
  display:inline-flex;align-items:center;gap:7px;font-size:11.5px;font-weight:650;
  padding:3px 11px;border-radius:999px;
  background:color-mix(in srgb,var(--panel-solid) 80%,transparent);
  border:1px solid var(--line-bright);color:var(--text);
}
.pl .mode-dot{width:7px;height:7px;border-radius:50%;background:var(--muted)}
.pl .mode-badge.running{border-color:color-mix(in srgb,var(--ok) 55%,transparent);color:var(--ok)}
.pl .mode-badge.running .mode-dot{background:var(--ok);box-shadow:0 0 8px var(--ok)}
.pl .mode-badge.emergency{border-color:var(--danger);color:var(--danger)}
.pl .mode-badge.emergency .mode-dot{background:var(--danger)}
.pl .mini-eq{display:inline-flex;align-items:flex-end;gap:2px;height:12px;margin-left:2px}
.pl .mini-eq i{display:block;width:2px;border-radius:2px;background:currentColor;animation:pl-eq .9s ease-in-out infinite}
.pl .mini-eq i:nth-child(2){animation-delay:.22s}
.pl .mini-eq i:nth-child(3){animation-delay:.44s}

.pl .activity-title{
  font-family:var(--serif);
  font-size:30px;
  line-height:1.38;
  font-weight:650;
  letter-spacing:-.02em;
  margin:0 0 14px;
  overflow-wrap:anywhere;
}
.pl .thought-card{
  position:relative;
  display:flex;
  gap:10px;
  padding:14px 18px;
  border-radius:16px;
  background:color-mix(in srgb,var(--panel-solid) 62%,transparent);
  border:1px solid var(--line);
  max-width:64ch;
}
.pl .thought-mark{font-family:var(--serif);font-size:32px;line-height:1;color:var(--accent);opacity:.65}
.pl .thought{font-size:14.5px;line-height:1.8;white-space:pre-wrap;overflow-wrap:anywhere;margin:0}
.pl .companion-meta{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
.pl .meta-chip{
  font-size:12px;color:var(--muted);padding:3px 10px;border-radius:999px;
  background:color-mix(in srgb,var(--bg-deep) 55%,transparent);border:1px solid var(--line);
}
.pl .hero-cta{padding-inline:20px;min-height:42px}

.pl .companion-orbit{
  position:relative;display:grid;place-items:center;min-height:242px;isolation:isolate;color:var(--accent);
}
.pl .orbit-aura{
  position:absolute;width:196px;height:196px;border-radius:50%;
  background:radial-gradient(circle,color-mix(in srgb,var(--accent) 34%,transparent),color-mix(in srgb,var(--accent-2) 16%,transparent) 52%,transparent 72%);
  z-index:-2;opacity:.45;
}
.pl .companion-orbit[data-live=true] .orbit-aura{animation:pl-breathe 4.8s ease-in-out infinite}
.pl .orbit{position:absolute;border-radius:50%;z-index:-1}
.pl .orbit-outer{width:242px;height:242px;border:1px dotted color-mix(in srgb,var(--accent-3) 34%,transparent)}
.pl .orbit-one{width:200px;height:200px;border:1px dashed color-mix(in srgb,var(--accent) 44%,transparent)}
.pl .orbit-two{width:154px;height:154px;border:1px solid color-mix(in srgb,var(--accent-2) 32%,transparent)}
.pl .orbit-dot{
  position:absolute;top:-4px;left:50%;width:8px;height:8px;margin-left:-4px;border-radius:50%;
  background:var(--accent-bright);box-shadow:0 0 12px var(--accent-bright);
}
.pl .orbit-outer .orbit-dot{background:var(--accent-3);box-shadow:0 0 12px var(--accent-3);width:6px;height:6px;margin-left:-3px;top:-3px}
.pl .orbit-two .orbit-dot{top:auto;bottom:-4px;background:var(--accent-2);box-shadow:0 0 12px var(--accent-2)}
.pl .companion-orbit[data-live=true] .orbit-outer{animation:pl-spin 56s linear infinite}
.pl .companion-orbit[data-live=true] .orbit-one{animation:pl-spin 28s linear infinite reverse}
.pl .companion-orbit[data-live=true] .orbit-two{animation:pl-spin 18s linear infinite}
.pl .companion-initial{
  display:grid;place-items:center;width:112px;height:112px;border-radius:36px 42px 36px 14px;
  background:linear-gradient(150deg,var(--panel-elev),color-mix(in srgb,var(--soft) 80%,var(--panel-solid)));
  border:1px solid color-mix(in srgb,var(--accent) 38%,var(--line));
  box-shadow:0 16px 40px color-mix(in srgb,var(--accent) 22%,transparent),inset 0 1px 0 rgba(255,255,255,.22);
  font-family:var(--serif);font-size:44px;font-weight:700;color:var(--accent-bright);
  animation:pl-float 6s ease-in-out infinite;
}
.pl .orbit-caption{
  position:absolute;bottom:-2px;font-size:12px;padding:4px 14px;border-radius:999px;
  background:color-mix(in srgb,var(--panel-solid) 88%,transparent);
  border:1px solid color-mix(in srgb,var(--accent) 32%,var(--line));color:var(--text);
}

/* ========== DOCTOR STRIP ========== */
.pl .doctor-strip{padding:14px 20px;border-radius:18px}
.pl .doctor-head{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.pl .doctor-title{display:flex;align-items:center;gap:10px;font-size:14px}
.pl .doctor-icon{display:grid;place-items:center;width:28px;height:28px;border-radius:9px}
.pl .doctor-icon.ok{background:color-mix(in srgb,var(--ok) 18%,transparent);color:var(--ok)}
.pl .doctor-icon.warn{background:color-mix(in srgb,var(--warn) 18%,transparent);color:var(--warn)}
.pl .doctor-pills{display:flex;gap:8px;flex-wrap:wrap}
.pl .doctor-pill{
  min-height:30px;padding:4px 12px;border-radius:999px;font-size:12.5px;
  background:color-mix(in srgb,var(--panel-solid) 70%,transparent);
}
.pl .pill-indicator{width:7px;height:7px;border-radius:50%;background:currentColor}
.pl .doctor-pill.ok{color:var(--ok);border-color:color-mix(in srgb,var(--ok) 36%,transparent)}
.pl .doctor-pill.warn{color:var(--warn);border-color:color-mix(in srgb,var(--warn) 44%,transparent)}
.pl .doctor-pill.missing{color:var(--danger);border-color:color-mix(in srgb,var(--danger) 44%,transparent)}
.pl .doctor-detail{margin:8px 0 0;font-size:12.5px}

/* ========== 4 BENTO KPI CARDS ========== */
.pl .dashboard-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px}
.pl .stat-card{
  position:relative;display:flex;flex-direction:column;align-items:flex-start;justify-content:space-between;
  text-align:left;padding:18px 20px;border-radius:20px;min-height:132px;
  background:var(--panel);border:1px solid var(--line);box-shadow:var(--shadow);
  color:var(--text);overflow:hidden;
}
.pl .stat-card::after{
  content:'';position:absolute;inset:auto 0 0 0;height:3px;opacity:.7;transition:opacity .2s;
}
.pl .stat-card.tone-emerald::after{background:linear-gradient(90deg,#34f5c5,#38bdf8)}
.pl .stat-card.tone-cyan::after{background:linear-gradient(90deg,#38bdf8,#818cf8)}
.pl .stat-card.tone-rose::after{background:linear-gradient(90deg,#fb7185,#f472b6)}
.pl .stat-card.tone-amber::after{background:linear-gradient(90deg,#fbbf24,#fb923c)}
.pl .stat-card:hover:not(:disabled){
  transform:translateY(-3px);box-shadow:var(--shadow-hover);border-color:var(--line-bright);
  background:var(--panel-elev);
}
.pl .stat-top{width:100%;display:flex;align-items:center;justify-content:space-between}
.pl .stat-icon{
  display:grid;place-items:center;width:34px;height:34px;border-radius:11px;
  background:var(--soft);color:var(--accent);
}
.pl .stat-card.tone-cyan .stat-icon{color:var(--accent-2);background:color-mix(in srgb,var(--accent-2) 14%,transparent)}
.pl .stat-card.tone-rose .stat-icon{color:#fb7185;background:rgba(251,113,133,.14)}
.pl .stat-card.tone-amber .stat-icon{color:#fbbf24;background:rgba(251,191,36,.14)}
.pl .stat-arrow{color:var(--muted);transition:transform .2s,color .2s}
.pl .stat-card:hover .stat-arrow{transform:translate(2px,-2px);color:var(--accent)}
.pl .stat-label{font-size:12.5px;color:var(--muted);margin-top:10px}
.pl .stat-num{display:flex;align-items:baseline;gap:6px;margin-top:2px}
.pl .stat-num strong{font-size:30px;font-weight:700;letter-spacing:-.03em;font-variant-numeric:tabular-nums}

/* ========== DASHBOARD VISUALIZATIONS ========== */
.pl .dashboard-grid{display:grid;grid-template-columns:minmax(0,1.62fr) minmax(300px,1fr);gap:20px;align-items:stretch}
.pl .segmented{
  display:inline-flex;padding:3px;border-radius:11px;gap:3px;
  background:color-mix(in srgb,var(--bg-deep) 70%,transparent);border:1px solid var(--line);
}
.pl .segmented button{
  min-height:28px;padding:4px 12px;font-size:12px;border:0;background:transparent;color:var(--muted);
  border-radius:8px;box-shadow:none;
}
.pl .segmented button[aria-pressed=true]{
  background:var(--panel-solid);color:var(--text);box-shadow:0 2px 8px rgba(0,0,0,.22);
}
.pl .viz-chart-shell{margin:12px 0 6px;min-height:208px}
.pl .viz-radar-shell{min-height:238px}
.pl .viz-tooltip{
  display:flex;flex-direction:column;gap:2px;padding:9px 12px;border-radius:12px;
  background:var(--panel-solid);border:1px solid var(--line-bright);
  box-shadow:var(--shadow-hover);font-size:12px;color:var(--text);
}
.pl .viz-tooltip span{color:var(--muted)}
.pl .radar-legend{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:8px}
.pl .radar-chip{
  display:flex;justify-content:space-between;align-items:center;padding:6px 10px;border-radius:10px;
  background:color-mix(in srgb,var(--bg-deep) 55%,transparent);border:1px solid var(--line);font-size:11.5px;
}
.pl .radar-chip span{color:var(--muted)}
.pl .radar-chip strong{color:var(--accent);font-variant-numeric:tabular-nums}

.pl .activity-selection{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;margin:6px 0 12px}
.pl .activity-selection select{width:auto;min-height:34px;padding:4px 10px;font-size:12px}
.pl .event-list{display:grid;gap:12px;margin:12px 0}
.pl .event-item{
  display:grid;grid-template-columns:46px minmax(0,1fr);gap:12px;padding:10px 12px;border-radius:12px;
  background:color-mix(in srgb,var(--bg-deep) 44%,transparent);border:1px solid var(--line);
}
.pl .event-item time{font:600 11.5px var(--mono);color:var(--accent);padding-top:2px}
.pl .event-item strong{font-size:13.5px}
.pl .event-item p{margin:3px 0 0;font-size:12.5px;color:var(--muted)}

.pl .budget-card{display:flex;flex-direction:column}
.pl .budget-ring{position:relative;width:164px;height:164px;margin:8px auto}
.pl .budget-ring svg{width:100%;height:100%;filter:drop-shadow(0 6px 18px color-mix(in srgb,var(--accent) 26%,transparent))}
.pl .budget-ring circle{fill:none;stroke-width:8.5}
.pl .ring-halo{stroke:color-mix(in srgb,var(--accent) 12%,transparent);stroke-width:2!important;stroke-dasharray:4 6}
.pl .ring-track{stroke:color-mix(in srgb,var(--line) 85%,transparent)}
.pl .ring-value{stroke-linecap:round;transition:stroke-dasharray .45s ease}
.pl .ring-value.near-limit{stroke:var(--danger)}
.pl .budget-ring>div{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center}
.pl .budget-ring strong{font-size:34px;font-weight:700;letter-spacing:-.03em;font-variant-numeric:tabular-nums}
.pl .budget-ring strong span{font-size:15px}
.pl .budget-total{text-align:center;font-size:12.5px;margin-bottom:16px}
.pl .budget-total strong{font-size:18px}
.pl .budget-total span{color:var(--muted)}
.pl .token-usage{display:grid;gap:14px;margin:10px 0 18px}
.pl .token-usage>div>div{display:flex;justify-content:space-between;font-size:12px;color:var(--muted);margin-bottom:5px}
.pl .token-usage strong{color:var(--text);font-variant-numeric:tabular-nums}
.pl meter{appearance:none;display:block;width:100%;height:7px;border:0;border-radius:99px;background:color-mix(in srgb,var(--line) 90%,transparent);overflow:hidden}
.pl meter::-webkit-meter-bar{background:color-mix(in srgb,var(--line) 90%,transparent);border:0;border-radius:99px}
.pl meter::-webkit-meter-optimum-value{background:linear-gradient(90deg,var(--accent),var(--accent-2));border-radius:99px}
.pl .cost-line{display:flex;align-items:center;justify-content:space-between;gap:10px;padding-top:14px;border-top:1px solid var(--line);margin-top:auto;font-size:12.5px;color:var(--muted)}
.pl .cost-line strong{color:var(--text);font-size:14px}

.pl .plan-stack{display:grid;gap:12px}
.pl .plan-preview{
  position:relative;padding:14px 16px;border-radius:14px;
  background:color-mix(in srgb,var(--bg-deep) 44%,transparent);border:1px solid var(--line);
}
.pl .plan-preview h3{margin:2px 0 6px;padding-right:76px;font-size:14.5px}
.pl .plan-preview p{font-size:13px;color:var(--muted);margin:0}
.pl .plan-status{
  position:absolute;top:14px;right:14px;font-size:11px;font-weight:600;
  padding:2px 9px;border-radius:999px;background:var(--soft);color:var(--accent);
}
.pl .current-goal{
  margin-top:14px;padding:12px 16px;border-radius:14px;
  background:linear-gradient(90deg,var(--soft),transparent);
  border:1px solid color-mix(in srgb,var(--accent) 28%,transparent);
  border-left:3px solid var(--accent);
}

/* ========== 3D PHONE TELEMETRY STAGE ========== */
.pl .device-preview{display:grid;grid-template-columns:116px minmax(0,1fr);gap:20px;align-items:center;margin:14px 0}
.pl .mini-phone{
  position:relative;width:116px;aspect-ratio:9/18.5;border-radius:22px;
  border:5px solid #283244;background:#070a10;overflow:hidden;
  display:grid;place-items:center;
  box-shadow:0 16px 34px rgba(0,0,0,.44),0 0 0 1px rgba(255,255,255,.14);
  transform:perspective(600px) rotateY(-6deg);transition:transform .35s ease;
}
.pl .device-card:hover .mini-phone{transform:perspective(600px) rotateY(0deg) scale(1.02)}
.pl .phone-notch{position:absolute;top:6px;left:50%;width:32px;height:5px;margin-left:-16px;border-radius:99px;background:rgba(255,255,255,.22);z-index:2}
.pl .phone-glare{position:absolute;inset:0;background:linear-gradient(125deg,rgba(255,255,255,.12),transparent 42%);pointer-events:none;z-index:1}
.pl .mini-phone img{width:100%;height:100%;object-fit:contain}
.pl .phone-placeholder{display:flex;flex-direction:column;align-items:center;gap:6px;font-size:11px;color:#8fa3b8;text-align:center;padding:8px}
.pl .pkg-pill{
  font:500 12px var(--mono);color:var(--accent);padding:4px 10px;border-radius:9px;
  background:color-mix(in srgb,var(--bg-deep) 65%,transparent);border:1px solid var(--line);
  margin:4px 0 12px;overflow-wrap:anywhere;
}
.pl .telemetry-bars{display:grid;gap:10px;margin-bottom:10px}
.pl .telemetry-head{display:flex;justify-content:space-between;align-items:center;font-size:12px;margin-bottom:4px}
.pl .telemetry-head span{display:inline-flex;align-items:center;gap:5px;color:var(--muted)}
.pl .telemetry-track{height:6px;border-radius:99px;background:color-mix(in srgb,var(--line) 90%,transparent);overflow:hidden}
.pl .telemetry-fill{height:100%;border-radius:99px;transition:width .4s ease}
.pl .telemetry-fill.ok{background:linear-gradient(90deg,var(--ok),var(--accent))}
.pl .telemetry-fill.low{background:var(--danger)}
.pl .telemetry-fill.cool{background:linear-gradient(90deg,var(--accent-2),var(--accent-3))}
.pl .telemetry-fill.warm{background:linear-gradient(90deg,var(--warn),var(--danger))}
.pl .device-reason{font-size:12px;border-top:1px solid var(--line);padding-top:12px;margin-top:12px;color:var(--muted)}

/* ========== STUDIO TWO-COLUMN SETTINGS ========== */
.pl .settings-studio{max-width:1180px;margin:0 auto}
.pl .settings-layout{display:grid;grid-template-columns:248px minmax(0,1fr);gap:22px;align-items:start}
.pl .setnav{
  position:sticky;top:86px;display:flex;flex-direction:column;gap:5px;
  padding:14px;border-radius:20px;background:var(--panel);border:1px solid var(--line);
  box-shadow:var(--shadow);backdrop-filter:blur(20px);margin:0;
}
.pl .setnav-group-label{font-size:10.5px;letter-spacing:.16em;color:var(--muted);padding:2px 10px 6px}
.pl .setnav-item{
  width:100%;justify-content:flex-start;text-align:left;padding:9px 10px;border-radius:13px;
  border-color:transparent;background:transparent;color:var(--text);box-shadow:none;gap:10px;
}
.pl .setnav-item:hover:not(:disabled){background:var(--soft);transform:none}
.pl .setnav-item[aria-pressed=true]{
  background:linear-gradient(90deg,color-mix(in srgb,var(--accent) 20%,transparent),color-mix(in srgb,var(--accent-2) 10%,transparent));
  border-color:color-mix(in srgb,var(--accent) 34%,transparent);
  color:var(--accent-bright);
  box-shadow:none;
}
.pl[data-theme=porcelain] .setnav-item[aria-pressed=true],
.pl[data-theme=auto][data-tod=day] .setnav-item[aria-pressed=true],
.pl[data-theme=auto][data-tod=dawn] .setnav-item[aria-pressed=true]{color:var(--accent)}
.pl .setnav-icon{
  display:grid;place-items:center;width:30px;height:30px;border-radius:9px;flex:none;
  background:color-mix(in srgb,var(--bg-deep) 55%,transparent);color:var(--muted);
}
.pl .setnav-item[aria-pressed=true] .setnav-icon{background:var(--soft);color:var(--accent)}
.pl .setnav-copy{display:flex;flex-direction:column;min-width:0;flex:1}
.pl .setnav-copy strong{font-size:13.5px;line-height:1.2}
.pl .setnav-copy small{font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}
.pl .setnav-dot{width:7px;height:7px;border-radius:50%;flex:none}
.pl .setnav-dot.ok{background:var(--ok);box-shadow:0 0 8px var(--ok)}
.pl .setnav-dot.pending{background:var(--warn)}
.pl .advanced-menu{margin-top:8px;padding:4px 0 0;border:0;border-top:1px solid var(--line);border-radius:0;background:transparent}
.pl .advanced-menu summary{padding:8px 10px 6px;font-size:11.5px;letter-spacing:.1em}
.pl .advanced-list{display:flex;flex-direction:column;gap:4px}

.pl .settings-stage{display:flex;flex-direction:column;gap:18px;min-width:0}
.pl .settings-hero{display:flex;align-items:flex-start;gap:14px;margin-bottom:18px;padding-bottom:16px;border-bottom:1px solid var(--line)}
.pl .hero-icon{
  display:grid;place-items:center;width:44px;height:44px;border-radius:14px;flex:none;
  background:linear-gradient(135deg,color-mix(in srgb,var(--accent) 26%,transparent),color-mix(in srgb,var(--accent-3) 20%,transparent));
  border:1px solid color-mix(in srgb,var(--accent) 34%,transparent);
  color:var(--accent-bright);
}
.pl .settings-hero h2{margin:0 0 4px;font-size:19px}

.pl .persona-preview-card{
  display:flex;align-items:center;gap:16px;padding:16px 20px;border-radius:16px;margin-bottom:18px;
  background:linear-gradient(120deg,color-mix(in srgb,var(--accent) 12%,var(--panel-solid)),color-mix(in srgb,var(--accent-3) 10%,var(--panel-solid)));
  border:1px solid color-mix(in srgb,var(--accent) 24%,var(--line));
}
.pl .persona-avatar{
  display:grid;place-items:center;width:58px;height:58px;border-radius:20px 24px 20px 8px;flex:none;
  background:linear-gradient(135deg,var(--accent),var(--accent-2));color:var(--accent-ink);
  font-family:var(--serif);font-size:28px;font-weight:700;
}
.pl .persona-preview-meta{min-width:0}
.pl .persona-preview-meta strong{display:block;font-size:17px}
.pl .persona-preview-meta span{font-size:12px;color:var(--accent)}
.pl .persona-preview-meta p{font-size:13px;color:var(--muted);margin:4px 0 0}
.pl .rolecard{min-height:240px;line-height:1.75}
.pl .char-meter{height:5px;border-radius:99px;background:var(--line);overflow:hidden;margin:6px 0 2px}
.pl .char-meter-fill{height:100%;border-radius:99px;background:linear-gradient(90deg,var(--accent),var(--accent-2));transition:width .25s}

.pl .telemetry-trio{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-bottom:16px}
.pl .telemetry-tile{
  display:flex;align-items:center;gap:12px;padding:12px 14px;border-radius:14px;
  background:color-mix(in srgb,var(--bg-deep) 48%,transparent);border:1px solid var(--line);
}
.pl .telemetry-tile.ok{border-color:color-mix(in srgb,var(--ok) 40%,transparent);color:var(--ok)}
.pl .telemetry-tile.warn{border-color:color-mix(in srgb,var(--warn) 44%,transparent);color:var(--warn)}
.pl .telemetry-tile strong{display:block;font-size:13px;color:var(--text)}

.pl .master-override-box{
  border-radius:16px;padding:4px 14px;margin-bottom:14px;
  background:color-mix(in srgb,var(--warn) 8%,transparent);
  border:1px solid color-mix(in srgb,var(--warn) 34%,transparent);
}

/* ========== TOGGLE SWITCHES ========== */
.pl .rows{display:flex;flex-direction:column;gap:8px;margin:12px 0}
.pl .row{border-bottom:1px solid var(--line);padding:14px 0;overflow-wrap:anywhere}
.pl .row:last-child{border-bottom:0}
.pl .toggle-row{
  display:flex;flex-direction:row;gap:16px;align-items:center;margin:0;padding:13px 16px;
  border:1px solid var(--line);border-radius:14px;
  background:color-mix(in srgb,var(--bg-deep) 36%,transparent);cursor:pointer;
}
.pl .toggle-row.is-on{
  border-color:color-mix(in srgb,var(--accent) 34%,var(--line));
  background:color-mix(in srgb,var(--accent) 7%,transparent);
}
.pl .toggle-row.risk{
  border-left:3px solid var(--warn);
}
.pl .rowtext{display:flex;flex-direction:column;gap:4px;flex:1;min-width:0}
.pl .toggle-title-line{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pl .rowtext strong{font-size:14px;font-weight:600}
.pl .risk-pill{
  display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:650;
  padding:1px 8px;border-radius:999px;
  background:color-mix(in srgb,var(--warn) 18%,transparent);color:var(--warn);
}
.pl .row input[type=checkbox][role=switch]{
  appearance:none;-webkit-appearance:none;flex:none;width:48px;height:26px;min-height:26px;
  border-radius:999px;border:1px solid var(--line-bright);
  background:color-mix(in srgb,var(--bg-deep) 85%,transparent);
  position:relative;cursor:pointer;padding:0;
}
.pl .row input[type=checkbox][role=switch]::after{
  content:'';position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;
  background:var(--muted);transition:transform .2s cubic-bezier(.34,1.56,.64,1),background .18s;
}
.pl .row input[type=checkbox][role=switch]:checked{
  background:linear-gradient(135deg,var(--accent),var(--accent-2));border-color:transparent;
  box-shadow:0 0 12px color-mix(in srgb,var(--accent) 36%,transparent);
}
.pl .row input[type=checkbox][role=switch]:checked::after{transform:translateX(22px);background:var(--accent-ink)}

/* ========== MODEL STUDIO CARDS ========== */
.pl .subscription-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin-bottom:16px}
.pl .provider-list{display:grid;gap:14px}
.pl fieldset.provider-card{
  border:1px solid var(--line);border-radius:18px;padding:18px;margin:0;min-width:0;
  background:color-mix(in srgb,var(--bg-deep) 44%,transparent);
}
.pl fieldset.provider-card.connected{border-color:color-mix(in srgb,var(--ok) 44%,transparent)}
.pl fieldset.provider-card legend{
  display:inline-flex;align-items:center;gap:7px;padding:3px 12px;border-radius:999px;
  font-size:13px;font-weight:650;background:var(--panel-solid);border:1px solid var(--line);
}
.pl .legend-tag{font-size:11px;color:var(--accent);padding:1px 7px;border-radius:99px;background:var(--soft)}
.pl .provider-status-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px}
.pl .status-pill{
  display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:550;
  padding:3px 10px;border-radius:999px;border:1px solid var(--line);
}
.pl .status-pill.ok{color:var(--ok);border-color:color-mix(in srgb,var(--ok) 40%,transparent);background:color-mix(in srgb,var(--ok) 10%,transparent)}
.pl .status-pill.idle{color:var(--muted);background:color-mix(in srgb,var(--panel-solid) 60%,transparent)}
.pl .status-pill.dirty{color:var(--warn);border-color:color-mix(in srgb,var(--warn) 44%,transparent);background:color-mix(in srgb,var(--warn) 12%,transparent)}
.pl .inline-detect-hint{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:2px}
.pl .inline-detect-hint small{margin:0;flex:1;min-width:180px}
.pl .test-badge.ok{
  display:flex;align-items:center;gap:8px;padding:9px 12px;border-radius:11px;font-size:12.5px;
  color:var(--ok);background:color-mix(in srgb,var(--ok) 12%,transparent);
  border:1px solid color-mix(in srgb,var(--ok) 32%,transparent);
}
.pl .external-link-pill{
  display:inline-flex;align-items:center;gap:6px;margin-top:6px;font-size:13px;color:var(--accent);
}
.pl .provider-checks{display:flex;flex-wrap:wrap;gap:16px;margin:6px 0}
.pl .preset-toolbar{padding-top:8px}
.pl .preset-pill{border-style:dashed}
.pl .routing-card{padding:12px 14px;border-radius:14px;background:color-mix(in srgb,var(--bg-deep) 44%,transparent);border:1px solid var(--line)}
.pl .routing-card select{height:42px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pl .usage-panel{margin:16px 0;padding:18px 20px;border:1px solid var(--line);border-radius:18px;background:color-mix(in srgb,var(--bg-deep) 44%,transparent)}
.pl .usage-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap}
.pl .usage-head .subhead-row{margin:0}
.pl .usage-head p{margin:4px 0 0;font-size:12.5px}
.pl .usage-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-top:14px}
.pl .usage-metrics>div{display:grid;gap:4px;padding:11px 13px;border-radius:13px;border:1px solid var(--line);background:color-mix(in srgb,var(--panel-solid) 55%,transparent)}
.pl .usage-metrics span{font-size:11.5px;color:var(--muted)}
.pl .usage-metrics strong{font-size:17px;font-variant-numeric:tabular-nums}
.pl .usage-last{margin-top:12px;padding:13px 15px;border-radius:13px;border:1px solid color-mix(in srgb,var(--accent) 30%,var(--line));background:color-mix(in srgb,var(--accent) 5%,transparent)}
.pl .usage-last-title{font-size:11.5px;color:var(--muted);margin-bottom:5px}
.pl .usage-last-tokens{font-size:15px;font-weight:650;font-variant-numeric:tabular-nums}
.pl .usage-last-meta{margin-top:4px;font-size:12px;color:var(--muted);overflow-wrap:anywhere}
.pl .usage-note{font-size:12px;margin:9px 0 0}
.pl .usage-history{margin-top:12px}
.pl .usage-history summary{cursor:pointer;color:var(--muted);font-size:12.5px}
.pl .usage-rows{display:grid;gap:7px;margin-top:9px}
.pl .usage-row{padding:9px 12px;border-radius:11px;background:color-mix(in srgb,var(--panel-solid) 45%,transparent);border:1px solid var(--line)}
.pl .usage-row>div{display:grid;gap:3px}
.pl .usage-row strong{font-size:12.5px}
.pl .usage-row span{font-size:11.5px;color:var(--muted);line-height:1.55;overflow-wrap:anywhere}

/* ========== STICKY FLOATING SAVE DOCK ========== */
.pl .savebar{
  position:sticky;bottom:14px;z-index:10;
  display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;
  padding:14px 20px;border-radius:18px;
  background:color-mix(in srgb,var(--panel-solid) 92%,transparent);
  border:1px solid var(--line-bright);
  backdrop-filter:blur(22px);
  box-shadow:var(--shadow-hover);
}
.pl .savebar.has-draft{border-color:color-mix(in srgb,var(--accent) 52%,transparent)}
.pl .savebar-copy{display:flex;align-items:center;gap:10px;flex:1;min-width:200px;flex-wrap:wrap}
.pl .draft-pill{
  font-size:11px;font-weight:700;padding:2px 9px;border-radius:999px;
  background:var(--accent);color:var(--accent-ink);
}
.pl .savebar-actions{display:flex;gap:10px;flex-wrap:wrap}

/* ========== JOURNAL, TIMELINE & APPROVAL BANNER ========== */
.pl .event-app-tag{
  display:inline-block;
  margin-left:8px;
  font-size:11px;
  font-weight:550;
  padding:1px 8px;
  border-radius:999px;
  background:var(--soft);
  color:var(--accent);
  vertical-align:middle;
}
.pl .approval-banner{
  margin-bottom:20px;
  padding:16px 20px;
  border-radius:18px;
  border:1px solid color-mix(in srgb,var(--danger) 42%,var(--line));
  background:color-mix(in srgb,var(--danger) 8%,var(--panel));
}
.pl .approval-banner-head{margin-bottom:10px}
.pl .approval-banner-list{display:grid;gap:10px}
.pl .approval-banner-item{
  display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;
  padding:12px 14px;border-radius:14px;
  background:color-mix(in srgb,var(--panel-solid) 78%,transparent);
  border:1px solid var(--line);
}
.pl .approval-banner-item strong{font-size:13.5px}
.pl .approval-banner-item p{margin:3px 0 0;font-size:13px;color:var(--muted)}

.pl .journal-grid{display:grid;gap:16px;margin-top:14px}
.pl .journal-entry{
  display:block;padding:20px 22px;border-radius:18px;border:1px solid var(--line);
  background:color-mix(in srgb,var(--bg-deep) 42%,transparent);
  transition:border-color .18s,background .18s;
}
.pl .journal-entry:hover{border-color:color-mix(in srgb,var(--accent) 28%,var(--line))}
.pl .entry-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px}
.pl .entry-head h3{margin:0}
.pl .journal-title-group{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.pl .journal-del-btn{
  width:32px;height:32px;min-height:32px;padding:0;border-radius:9px;
  border-color:transparent;background:transparent;color:var(--muted);opacity:.65;
}
.pl .journal-del-btn:hover:not(:disabled){
  opacity:1;color:var(--danger);background:color-mix(in srgb,var(--danger) 14%,transparent);
  border-color:color-mix(in srgb,var(--danger) 35%,transparent);transform:none;
}
.pl .journal-compose{
  margin:14px 0 18px;padding:16px 18px;border-radius:16px;
  background:color-mix(in srgb,var(--panel-elev) 72%,transparent);
  border:1px solid color-mix(in srgb,var(--accent) 26%,var(--line));
}
.pl .journal-compose-bar{display:flex;gap:10px;align-items:center;margin-top:10px}
.pl .journal-compose-bar input{flex:1}
.pl .entry-meta{display:inline-flex;align-items:center;gap:6px;margin-top:10px}
.pl .mood-pill,.pl .risk-badge{
  display:inline-flex;align-items:center;gap:5px;font-size:11.5px;font-weight:600;
  padding:2px 10px;border-radius:999px;background:var(--soft);color:var(--accent);
}
.pl .risk-badge{background:color-mix(in srgb,var(--danger) 16%,transparent);color:var(--danger)}

/* ========== KEY ACTIVITY TIMELINE ========== */
.pl .tl-filter-bar{display:flex;gap:8px;flex-wrap:wrap;margin:6px 0 20px}
.pl .tl-filter-chip{
  min-height:32px;padding:4px 13px;border-radius:999px;font-size:12.5px;font-weight:500;
  color:var(--muted);background:color-mix(in srgb,var(--bg-deep) 48%,transparent);
  border:1px solid var(--line);box-shadow:none;
}
.pl .tl-filter-chip:hover:not(:disabled){color:var(--text);background:var(--soft);transform:none}
.pl .tl-filter-chip.active{
  color:var(--accent-ink);background:linear-gradient(135deg,var(--accent),var(--accent-2));
  border-color:transparent;font-weight:650;
}
.pl .tl-groups{display:grid;gap:24px}
.pl .tl-day-header{
  display:flex;align-items:center;gap:10px;margin-bottom:14px;
  font-size:13px;font-weight:650;color:var(--text);
}
.pl .tl-day-header small{
  font-size:11px;padding:1px 8px;border-radius:99px;
  background:var(--soft);color:var(--accent);
}
.pl .tl-rail{
  position:relative;display:grid;gap:12px;padding-left:30px;
}
.pl .tl-rail::before{
  content:'';position:absolute;left:11px;top:12px;bottom:12px;width:2px;border-radius:99px;
  background:linear-gradient(180deg,color-mix(in srgb,var(--accent) 46%,transparent),var(--line));
}
.pl .tl-node{position:relative}
.pl .tl-dot{
  position:absolute;left:-30px;top:14px;width:24px;height:24px;border-radius:50%;
  display:grid;place-items:center;
  background:var(--panel-solid);border:1.5px solid var(--accent);color:var(--accent);
  box-shadow:0 0 12px color-mix(in srgb,var(--accent) 32%,transparent);
}
.pl .tl-cat-social .tl-dot{border-color:#38bdf8;color:#38bdf8;box-shadow:0 0 12px rgba(56,189,248,.35)}
.pl .tl-cat-reflection .tl-dot{border-color:#fb7185;color:#fb7185;box-shadow:0 0 12px rgba(251,113,133,.35)}
.pl .tl-cat-status .tl-dot{border-color:var(--muted);color:var(--muted);box-shadow:none}
.pl .tl-card{
  padding:14px 18px;border-radius:16px;border:1px solid var(--line);
  background:color-mix(in srgb,var(--bg-deep) 44%,transparent);
  transition:border-color .18s;
}
.pl .tl-card:hover{border-color:color-mix(in srgb,var(--accent) 34%,var(--line))}
.pl .tl-card-head{
  display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;
}
.pl .tl-card-head strong{font-size:14px;font-weight:600}
.pl .tl-card-meta{display:inline-flex;align-items:center;gap:8px}
.pl .tl-card-meta time{font:600 11.5px var(--mono);color:var(--muted)}
.pl .tl-summary{margin:6px 0 0;font-size:13.5px;line-height:1.65;color:var(--muted)}

/* ========== VISUAL LONG-TERM MEMORY ATLAS ========== */
.pl .nb-overview-card{padding:20px 24px}
.pl .nb-head-row{
  display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;
}
.pl .nb-sub{margin:2px 0 0;font-size:12.5px}
.pl .nb-head-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.pl .nb-search-form{display:flex;align-items:center;gap:8px}
.pl .nb-search-wrap{
  display:inline-flex;align-items:center;gap:7px;padding:0 11px;min-height:36px;
  border-radius:999px;border:1px solid var(--line);
  background:color-mix(in srgb,var(--bg-deep) 60%,transparent);color:var(--muted);
  min-width:220px;
}
.pl .nb-search-wrap:focus-within{
  border-color:var(--accent);
  box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 16%,transparent);
}
.pl .nb-search-wrap input{
  border:0;background:transparent;padding:4px 2px;min-height:32px;font-size:13px;box-shadow:none;
}
.pl .nb-search-wrap input:focus{box-shadow:none}
.pl .nb-clear-btn{
  width:22px;height:22px;min-height:22px;padding:0;border:0;background:transparent;color:var(--muted);
}

.pl .nb-spectrum-bar{
  display:flex;height:8px;border-radius:999px;overflow:hidden;gap:2px;
  margin:16px 0 14px;background:color-mix(in srgb,var(--bg-deep) 60%,transparent);
}
.pl .nb-spectrum-seg{
  height:100%;min-height:8px;padding:0;border:0;border-radius:99px;opacity:.88;
  transition:opacity .2s,filter .2s;box-shadow:none;
}
.pl .nb-spectrum-seg:hover{opacity:1;filter:brightness(1.18);transform:none}
.pl .nb-spectrum-seg.dimmed{opacity:.22}

.pl .nb-category-chips{display:flex;gap:8px;flex-wrap:wrap}
.pl .nb-cat-chip{
  display:inline-flex;align-items:center;gap:7px;min-height:32px;padding:4px 12px;
  border-radius:999px;font-size:12.5px;font-weight:500;color:var(--muted);
  background:color-mix(in srgb,var(--bg-deep) 44%,transparent);border:1px solid var(--line);box-shadow:none;
}
.pl .nb-cat-chip strong{font-size:11.5px;font-variant-numeric:tabular-nums;opacity:.8}
.pl .nb-cat-chip:hover:not(:disabled){color:var(--text);background:var(--soft);transform:none}
.pl .nb-cat-chip.active{
  color:var(--text);background:color-mix(in srgb,var(--panel-elev) 90%,transparent);
  border-color:var(--accent);font-weight:650;
}
.pl .nb-cat-dot{width:8px;height:8px;border-radius:50%;flex:none}

.pl .nb-workspace-grid{
  display:grid;grid-template-columns:minmax(260px,340px) minmax(0,1fr);gap:20px;align-items:start;
}
.pl .nb-rail{
  max-height:70vh;overflow:auto;padding-right:4px;
}
.pl .nb-card-list{display:grid;gap:10px}
.pl .nb-doc-card{
  position:relative;display:flex;flex-direction:column;align-items:stretch;text-align:left;
  gap:6px;padding:14px 16px 14px 18px;border-radius:16px;
  background:var(--panel);border:1px solid var(--line);box-shadow:var(--shadow);
  color:var(--text);overflow:hidden;
}
.pl .nb-doc-card::before{
  content:'';position:absolute;left:0;top:10px;bottom:10px;width:3.5px;border-radius:0 99px 99px 0;
  background:var(--cat-color,var(--accent));opacity:.85;
}
.pl .nb-doc-card:hover:not(:disabled){
  background:var(--panel-elev);border-color:color-mix(in srgb,var(--cat-color,var(--accent)) 45%,var(--line));
  transform:translateY(-1px);
}
.pl .nb-doc-card.selected{
  background:linear-gradient(120deg,color-mix(in srgb,var(--cat-color,var(--accent)) 14%,var(--panel-solid)),var(--panel));
  border-color:color-mix(in srgb,var(--cat-color,var(--accent)) 56%,var(--line));
}
.pl .nb-doc-top{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11.5px;color:var(--muted)}
.pl .nb-doc-badge{display:inline-flex;align-items:center;gap:6px;font-weight:550}
.pl .nb-doc-badge i{width:7px;height:7px;border-radius:50%;display:inline-block}
.pl .nb-doc-title{font-size:14px;font-weight:650;line-height:1.4;overflow-wrap:anywhere}
.pl .nb-doc-excerpt{
  margin:0;font-size:12.5px;line-height:1.55;color:var(--muted);
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;
}
.pl .nb-empty-box{
  display:grid;place-items:center;gap:10px;padding:44px 16px;text-align:center;
  border-radius:18px;border:1px dashed var(--line);color:var(--muted);font-size:13px;
}

.pl .nb-stage{min-height:480px}
.pl .nb-stage-head{
  display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap;
  padding-bottom:16px;margin-bottom:18px;border-bottom:1px solid var(--line);
}
.pl .nb-stage-title-wrap h2{font-family:var(--serif);font-size:22px;margin:6px 0 4px}
.pl .nb-stage-tag{
  display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;
}
.pl .nb-stage-meta{color:var(--muted);font-size:12px}
.pl .nb-reader-body{font-size:15px;line-height:1.9;color:var(--text)}
.pl .nb-h1{font-family:var(--serif);font-size:20px;margin:20px 0 10px}
.pl .nb-h2{font-family:var(--serif);font-size:17px;margin:18px 0 8px;color:var(--accent-bright)}
.pl .nb-h3{font-size:15px;margin:14px 0 6px}
.pl .nb-para{margin:10px 0;white-space:pre-wrap;overflow-wrap:anywhere}
.pl .nb-list{margin:10px 0;padding-left:22px;display:grid;gap:6px}
.pl .nb-quote{
  margin:14px 0;padding:10px 16px;border-radius:0 12px 12px 0;
  border-left:3px solid var(--accent);
  background:color-mix(in srgb,var(--accent) 8%,transparent);
  color:var(--muted);
}
.pl .nb-quote p{margin:4px 0}
.pl .nb-hr{border:0;height:1px;background:var(--line);margin:18px 0}
.pl .nb-inline-code{
  font:13px var(--mono);padding:1px 6px;border-radius:6px;
  background:color-mix(in srgb,var(--bg-deep) 80%,transparent);border:1px solid var(--line);
}
.pl .nb-markdown-input{font:14px/1.75 var(--mono);min-height:360px}

.pl .nb-showcase-head{display:flex;align-items:center;gap:12px;margin-bottom:18px;color:var(--accent)}
.pl .nb-showcase-head h3{margin:0;font-size:16px;color:var(--text)}
.pl .nb-showcase-head p{margin:2px 0 0;font-size:13px}
.pl .nb-mosaic{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.pl .nb-tile{
  position:relative;display:flex;flex-direction:column;align-items:flex-start;text-align:left;
  gap:8px;padding:18px 20px;border-radius:18px;overflow:hidden;
  background:color-mix(in srgb,var(--bg-deep) 48%,transparent);
  border:1px solid var(--line);color:var(--text);box-shadow:none;
}
.pl .nb-tile.wide{grid-column:span 2}
.pl .nb-tile-glow{
  position:absolute;inset:-40% -20% auto auto;width:160px;height:160px;border-radius:50%;
  background:radial-gradient(circle,color-mix(in srgb,var(--cat-color,var(--accent)) 22%,transparent),transparent 70%);
  pointer-events:none;
}
.pl .nb-tile:hover:not(:disabled){
  border-color:color-mix(in srgb,var(--cat-color,var(--accent)) 52%,var(--line));
  background:color-mix(in srgb,var(--cat-color,var(--accent)) 8%,var(--panel-solid));
  transform:translateY(-2px);
}
.pl .nb-tile-top{
  width:100%;display:flex;align-items:center;gap:8px;font-size:11.5px;color:var(--muted);
}
.pl .nb-tile-top time{margin-left:auto}
.pl .nb-tile-icon{display:grid;place-items:center}
.pl .nb-tile-cat{font-weight:600}
.pl .nb-tile strong{font-family:var(--serif);font-size:16px;font-weight:650;line-height:1.4}
.pl .nb-tile p{
  margin:0;font-size:13px;line-height:1.65;color:var(--muted);
  display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;
}

/* ========== DETECTED DEVICES IN SETTINGS ========== */
.pl .detected-devices{display:grid;gap:10px;margin:10px 0 16px}
.pl .detected-device-card{
  width:100%;justify-content:flex-start;text-align:left;gap:12px;padding:12px 16px;
  border-radius:14px;background:color-mix(in srgb,var(--bg-deep) 48%,transparent);
  border:1px solid var(--line);color:var(--text);box-shadow:none;
}
.pl .detected-device-card.active{
  border-color:var(--accent);background:color-mix(in srgb,var(--accent) 10%,transparent);
}
.pl .detected-device-card strong{display:block;font-size:14px}
.pl .device-pick-tag{
  margin-left:auto;font-size:11.5px;font-weight:600;padding:2px 10px;border-radius:999px;
  background:var(--soft);color:var(--accent);
}

/* ========== COMMAND PALETTE MODAL (Ctrl+K) ========== */
.pl .cmd-backdrop{
  position:fixed;inset:0;z-index:100;display:grid;place-items:start center;padding-top:11vh;
  background:rgba(4,8,16,.62);backdrop-filter:blur(8px);
}
.pl .cmd-modal{
  width:min(580px,92vw);border-radius:20px;overflow:hidden;
  background:var(--panel-solid);border:1px solid var(--line-bright);
  box-shadow:0 28px 80px rgba(0,0,0,.6);
}
.pl .cmd-search{
  display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:1px solid var(--line);
}
.pl .cmd-search input{border:0;background:transparent;padding:4px;min-height:32px;box-shadow:none}
.pl .cmd-search input:focus{box-shadow:none}
.pl .cmd-close{min-height:30px;width:30px;padding:0;border:0;background:transparent}
.pl .cmd-list{max-height:56vh;overflow:auto;padding:8px;display:grid;gap:3px}
.pl .cmd-item{
  width:100%;justify-content:flex-start;gap:12px;padding:9px 12px;border:0;background:transparent;
  border-radius:11px;text-align:left;min-height:38px;box-shadow:none;
}
.pl .cmd-item:hover{background:var(--soft);transform:none}
.pl .cmd-group{
  font-size:11px;font-weight:650;padding:2px 8px;border-radius:6px;min-width:44px;text-align:center;
  background:var(--soft);color:var(--accent);
}
.pl .close-backdrop{place-items:center;padding-top:0}
.pl .close-modal{
  width:min(440px,92vw);border-radius:20px;padding:22px;display:grid;gap:16px;
  background:var(--panel-solid);border:1px solid var(--line-bright);
  box-shadow:0 28px 80px rgba(0,0,0,.62);
}
.pl .close-modal-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.pl .close-modal-head h3{margin:0;font-size:17px;font-weight:650;color:var(--text)}
.pl .close-modal-head p{margin:6px 0 0;font-size:13px;line-height:1.5;color:var(--muted)}
.pl .close-choice-grid{display:grid;gap:10px}
.pl .close-choice{
  width:100%;display:grid;gap:4px;text-align:left;justify-items:start;padding:13px 15px;
  border-radius:14px;border:1px solid var(--line);background:var(--soft);box-shadow:none;
}
.pl .close-choice strong{font-size:14px;font-weight:650;color:var(--text)}
.pl .close-choice span{font-size:12.5px;color:var(--muted);font-weight:400;line-height:1.4}
.pl .close-choice:hover{border-color:var(--accent);background:var(--panel);transform:none}
.pl .close-choice.danger:hover{border-color:var(--danger);background:rgba(244,63,94,.12)}
.pl .close-choice.danger:hover strong{color:var(--danger)}
.pl .close-modal-foot{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding-top:4px;border-top:1px solid var(--line);
}
.pl .close-remember{
  display:inline-flex;align-items:center;gap:8px;font-size:13px;color:var(--muted);
  cursor:pointer;user-select:none;
}
.pl .close-remember input{width:15px;height:15px;min-height:15px;margin:0;accent-color:var(--accent)}
.pl .confirm-message{color:var(--text)!important;font-size:14px!important;line-height:1.65!important;white-space:pre-wrap}
.pl .confirm-modal-actions{display:flex;justify-content:flex-end;gap:10px;padding-top:6px;border-top:1px solid var(--line)}

/* ========== COMPANION STUDIO / RHYTHM / POSTCARD / TELEMETRY ========== */
.pl .studio-stack{display:flex;flex-direction:column;gap:18px}
.pl .studio-duo-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px;margin-top:18px}
.pl .studio-card{background:var(--panel);border:1px solid var(--line);border-radius:20px;padding:20px;box-shadow:var(--shadow);backdrop-filter:blur(16px)}
.pl .studio-vibe{margin:6px 0 14px;color:var(--text);font-size:14px;line-height:1.65}
.pl .studio-pill{display:inline-flex;align-items:center;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:600;background:var(--soft);color:var(--accent);border:1px solid color-mix(in srgb,var(--accent) 30%,transparent)}
.pl .studio-pill.warn{background:color-mix(in srgb,var(--warn) 16%,transparent);color:var(--warn);border-color:color-mix(in srgb,var(--warn) 36%,transparent)}
.pl .studio-pill.harvested{background:color-mix(in srgb,var(--ok) 16%,transparent);color:var(--ok);border-color:color-mix(in srgb,var(--ok) 36%,transparent)}
.pl .studio-pill.dormant{background:color-mix(in srgb,var(--muted) 16%,transparent);color:var(--muted);border-color:var(--line)}
.pl .studio-chip{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:12px;background:var(--panel-elev);border:1px solid var(--line);color:var(--text)}
.pl .studio-notice{margin:8px 0;font-size:13px;color:var(--accent)}
.pl .rhythm-meters{display:flex;flex-direction:column;gap:10px;margin:10px 0 12px}
.pl .rhythm-meter{display:grid;grid-template-columns:52px minmax(0,1fr) 34px;align-items:center;gap:10px;font-size:13px}
.pl .meter-track{height:8px;border-radius:999px;background:color-mix(in srgb,var(--line) 70%,transparent);overflow:hidden}
.pl .meter-fill{height:100%;border-radius:999px;transition:width .4s ease}
.pl .fresh-apps-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:8px}
.pl .notebox-form{display:flex;flex-direction:column;gap:10px;margin-bottom:12px}
.pl .notebox-kinds{display:flex;flex-wrap:wrap;gap:6px}
.pl .notebox-input-row{display:flex;gap:8px}
.pl .notebox-input-row input{flex:1;min-width:0}
.pl .notebox-list{display:flex;flex-direction:column;gap:10px;max-height:260px;overflow:auto}
.pl .notebox-item{padding:10px 12px;border-radius:12px;background:var(--panel-elev);border:1px solid var(--line)}
.pl .notebox-item-head{display:flex;align-items:center;gap:8px;font-size:12px;margin-bottom:6px}
.pl .notebox-item-head .journal-del-btn{margin-left:auto}
.pl .notebox-content{margin:0;font-size:14px}
.pl .notebox-reply{display:flex;align-items:flex-start;gap:6px;margin-top:8px;padding:8px 10px;border-radius:10px;background:var(--soft);color:var(--accent-bright);font-size:13px}
.pl .composition-wrap,.pl .tl-day-composition{margin:10px 0 14px}
.pl .composition-bar{display:flex;height:10px;border-radius:999px;overflow:hidden;gap:2px;background:var(--panel-elev)}
.pl .composition-seg{height:100%;border-radius:999px;transition:width .35s ease}
.pl .composition-legend{display:flex;flex-wrap:wrap;gap:10px;margin-top:8px;font-size:12px;color:var(--muted)}
.pl .legend-item{display:inline-flex;align-items:center;gap:5px}
.pl .legend-item i{width:8px;height:8px;border-radius:50%;display:inline-block}
.pl .postcard-stats,.pl .telemetry-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(145px,1fr));gap:10px;margin:12px 0}
.pl .stat-box,.pl .telemetry-box{padding:12px;border-radius:14px;background:var(--panel-elev);border:1px solid var(--line);display:flex;flex-direction:column;gap:4px}
.pl .stat-box small,.pl .telemetry-box small{color:var(--muted);font-size:12px}
.pl .stat-box strong,.pl .telemetry-box strong{font-size:18px;font-family:var(--mono);color:var(--text)}
.pl .telemetry-box span{font-size:12px}
.pl .postcard-highlights{display:flex;flex-direction:column;gap:8px;margin-top:10px}
.pl .highlight-chip{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 12px;border-radius:12px;background:var(--panel-elev);border:1px solid var(--line);font-size:13px}
.pl .highlight-chip time{font-family:var(--mono);font-size:12px;color:var(--muted)}
.pl .seed-form{display:flex;flex-direction:column;gap:8px;margin-bottom:12px}
.pl .seed-list,.pl .scrapbook-list{display:flex;flex-direction:column;gap:10px;max-height:360px;overflow:auto}
.pl .seed-item,.pl .scrap-item{padding:12px;border-radius:14px;background:var(--panel-elev);border:1px solid var(--line)}
.pl .seed-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px}
.pl .seed-angles{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.pl .seed-harvest{display:flex;align-items:center;gap:6px;margin:8px 0 0;color:var(--ok);font-size:13px}
.pl .scrap-quote{margin:6px 0;padding:6px 10px;border-left:3px solid var(--accent);background:var(--soft);border-radius:0 8px 8px 0;font-style:italic;font-size:13px}
.pl .scrap-meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:8px}
.pl .scrap-meta .journal-del-btn{margin-left:auto}
.pl .surprise-list{margin-top:14px;display:flex;flex-direction:column;gap:8px}
.pl .surprise-list h4{margin:0 0 4px;display:flex;align-items:center;gap:6px;font-size:13px;color:var(--warn)}
.pl .surprise-item{display:flex;align-items:flex-start;gap:10px;padding:10px 12px;border-radius:12px;background:var(--panel-elev);border:1px solid var(--line);font-size:13px}
.pl .tl-view-toggle{margin-left:auto}
.pl .tl-ep-toggle{font-size:12px;padding:2px 6px}
.pl .tl-ep-children{margin-top:10px;padding-top:10px;border-top:1px dashed var(--line);display:flex;flex-direction:column;gap:8px}
.pl .tl-ep-child{display:grid;grid-template-columns:46px minmax(0,1fr);gap:8px;font-size:13px}
.pl .tl-ep-child time{font-family:var(--mono);font-size:12px;color:var(--muted)}
.pl .tl-ep-child p{margin:2px 0 0;color:var(--muted)}
.pl .copresence-bar{display:flex;flex-wrap:wrap;align-items:center;gap:12px;margin-bottom:10px}
.pl .inline-check{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--muted);cursor:pointer;user-select:none}
.pl .inline-check input{width:15px;height:15px;min-height:15px;margin:0;accent-color:var(--accent)}
.pl .active-pill{border-color:var(--accent)!important;color:var(--accent)!important;background:var(--soft)!important}
.pl .desktop-chat-stream{display:flex;flex-direction:column;gap:8px;max-height:240px;overflow:auto;margin:10px 0 12px;padding-right:4px}
.pl .dchat-bubble{padding:9px 12px;border-radius:14px;background:var(--panel-elev);border:1px solid var(--line);font-size:13px}
.pl .dchat-bubble.role-companion{background:var(--soft);border-color:color-mix(in srgb,var(--accent) 28%,transparent)}
.pl .dchat-meta{display:flex;justify-content:space-between;gap:8px;font-size:11px;color:var(--muted);margin-bottom:4px}
.pl .dchat-bubble p{margin:0;line-height:1.55}
.pl .proactive-share-strip{display:flex;flex-direction:column;gap:8px;margin:8px 0}
.pl .proactive-share-card{display:flex;align-items:flex-start;gap:10px;padding:9px 10px;border-radius:14px;background:var(--panel-elev);border:1px solid var(--line);font-size:13px}
.pl .proactive-share-card.unread{border-color:color-mix(in srgb,var(--accent) 42%,transparent);background:var(--soft)}
.pl .proactive-share-card.active{border-color:var(--accent)}
.pl .proactive-share-thumb{width:64px;height:84px;object-fit:cover;border-radius:10px;border:1px solid var(--line);flex-shrink:0;background:var(--panel)}
.pl .proactive-share-body{flex:1;min-width:0}
.pl .proactive-share-body p{margin:2px 0 6px;line-height:1.45}
.pl .proactive-share-actions{display:flex;gap:6px;flex-wrap:wrap}
.pl .reply-share-banner{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:6px;font-size:12px}
.pl .voice-phase-pill{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;background:var(--soft);border:1px solid color-mix(in srgb,var(--accent) 36%,transparent);color:var(--accent);font-weight:500}
.pl .reply-share-tag{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;background:var(--panel-elev);border:1px solid var(--line);color:var(--muted)}
.pl .icon-close-mini{border:0;background:transparent;color:inherit;padding:0 2px;cursor:pointer;display:inline-flex;align-items:center}
.pl .colisten-strip{display:flex;align-items:center;gap:8px;padding:7px 11px;margin:0 0 8px;border-radius:12px;background:var(--soft);border:1px solid color-mix(in srgb,var(--accent) 32%,transparent);font-size:12px;color:var(--accent)}
.pl .visual-memory-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}
.pl .visual-memory-card{border-radius:14px;overflow:hidden;background:var(--panel-elev);border:1px solid var(--line);display:flex;flex-direction:column}
.pl .visual-memory-img{width:100%;height:150px;object-fit:cover;display:block;background:var(--panel)}
.pl .visual-memory-body{padding:10px 12px;display:flex;flex-direction:column;gap:4px;font-size:13px}
.pl .visual-memory-body p{margin:0;line-height:1.45}
.pl .feed-form{display:flex;flex-direction:column;gap:8px;margin-bottom:12px}
.pl .feed-inputs{display:grid;grid-template-columns:1fr 1.2fr auto;gap:8px}
.pl .core-blocks-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.pl .core-block-card{padding:12px;border-radius:14px;background:var(--panel-elev);border:1px solid var(--line);display:flex;flex-direction:column;gap:8px}
.pl .core-block-card textarea{width:100%;resize:vertical;font-size:13px}
.pl .core-block-foot{display:flex;align-items:center;justify-content:space-between;font-size:12px}
.pl .fact-form{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.pl .fact-form input[type=text]{flex:1;min-width:140px}

/* ========== RESPONSIVE ========== */
@media(max-width:1120px){
  .pl{grid-template-columns:218px minmax(0,1fr)}
  .pl .topbar{padding:12px 20px}
  .pl .page-content{padding:18px 20px 36px}
  .pl .dashboard-grid,.pl .nb-workspace-grid,.pl .studio-duo-grid,.pl .core-blocks-grid{grid-template-columns:1fr}
  .pl .feed-inputs{grid-template-columns:1fr}
  .pl .nb-rail{max-height:360px}
  .pl .settings-layout{grid-template-columns:1fr}
  .pl .setnav{position:static;flex-direction:row;flex-wrap:wrap}
  .pl .setnav-item{width:auto}
.pl .subscription-grid,.pl .telemetry-trio{grid-template-columns:1fr}
.pl .usage-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media(max-width:760px){
  .pl{display:block;height:auto;min-height:100dvh;overflow:auto}
  .pl .sidebar{border-right:0;border-bottom:1px solid var(--line);padding:14px}
  .pl .main-nav{flex-direction:row;flex-wrap:wrap;gap:6px;margin:10px 0 0}
  .pl .main-nav button{width:auto}
  .pl .nav-label,.pl .nav-divider,.pl .sidebar-footer{display:none}
  .pl .companion-card{grid-template-columns:1fr;padding:22px}
  .pl .companion-orbit{display:none}
  .pl .grid,.pl .nb-mosaic{grid-template-columns:1fr}
  .pl .nb-tile.wide{grid-column:span 1}
}
@media(prefers-reduced-motion:reduce){
  .pl *,.pl *::after,.pl *::before{animation:none!important;transition:none!important}
}
`;
