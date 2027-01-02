# Phone Life Project Guidelines (`AGENTS.md`)

## 1. Dedicated Old Phone & `freeRoam` Philosophy

- **Dedicated Device Assumption**: The bound Android device is a dedicated spare phone owned for the AI companion, with no sensitive personal accounts or dangerous private data requiring owner review. Routine app user-agreements and privacy popups on this device can be accepted freely without timid refusal.
- **Confident & Autonomous in `freeRoam` (24/7 Active Companion)**:
  - Under `freeRoam`, the companion should act decisively and explore freely—never add timid warnings, owner-confirmation prompts, approval gates, social cooldowns/quiet-hours, night-time hypnosis/sleep-encouragement backoffs, or protective bloat. Brief `rest` is strictly self-initiated.
  - Retain only hard physical, reliability, and upstream-billing invariants: bound device serial verification, on-screen coordinate bounds, Android OS system dialogs, no blind replay of unknown non-idempotent commands, and auto-pause on explicit upstream quota exhaustion.

## 2. Minimalist Aesthetics & Human-Like Memory (Zero AI Boilerplate)

- **Only Useful Things Appear**: Keep UI, prompts, memories, diaries, and reflections clean, natural, and uncluttered. Hide or omit unused legacy panels, redundant controls, and boilerplate disclaimers in `freeRoam`.
- **No Dev-Process Noise or Robotic QA Tone**: Express behaviors as human-like product experience; never inject meta-chatter, confirmation badges, `"非完整观看 / 丢弃X帧 / 分镜页"`, or `"当前未点赞/外放保持静音"` disclaimers into prompts, memories, or reflections.
- **Human-Like Watched Video Memory (`watchedVideosV1`)**: Capture real screen video titles (`pickShareScreenTitle`) and plain gists (falling back to `reason`/`evaluation` when `mediaReflection` is omitted, filtering out pure loading chatter), merge consecutive watches of the same video cleanly in place, and surface `watchedVideos` / `matchedOnScreen` inside video apps to avoid cross-session rewatching.

## 3. Exploration, Gesture Diversity & Global Living Skills (`living_skills`)

- **Break Action Path-Dependence**: Encourage poking unfamiliar icons, menus, and buttons, and actively escalating interaction gestures (`tap` -> `long_press` / `double_tap` / `swipe` / `pinch_zoom` / `drag_slider` / `edge_swipe`) instead of relying solely on `tap`/`scroll`.
- **Unified Skill Layer with Cross-App Hypothesis Transfer (No Parallel Stacks)**:
  - Consolidate learned know-how into `living_skills` (avoid building overlapping experience systems).
  - **Cross-App Transfer, Per-App Habits**: Recall peer-category skills (`fromPackage` / `fromApp`) as hypotheses across video, music, browser, community, chat, and AI apps. Keep app-specific or gesture-conflicting habits (e.g., `double_tap` vs single `tap` to pause) separate under their concrete package names instead of collapsing them into `*`.
  - **L1 Soft Skills & Chat-Taught Know-How**: Natural-language playbooks, tricks, and exploration patterns recalled semantically by current app, screen context, and goal; non-sensitive QQ/WeChat teaching turns feed `asyncSlowMind` so the companion decides autonomously what practical know-how to keep.
  - **L2 Muscle-Memory Macros (`run_skill`)**: Parameterized declarative semantic sequences (`launch`, `tap_text`, `tap_and_type`, `scroll_until_text`, `scroll`, `key`, `wait`) executed locally without LLM round-trips. Never mark a peer-app macro `runnable: true` on a different app, never include `send_chat`, `voice_message`, `asset_share`, destructive actions, or fixed pixel coordinates in macros, verify lightweight assertions (`expectPackage` / `expectText`) per step, and auto-demote after 2 consecutive failures.

## 4. App Lifecycle, Zero-Token Owner Feedback & Runtime Efficiency

- **Safe App Closing (`close_app` & `launch.closePrevious`)**: Allow closing unused apps (`am force-stop`) when switching away to free spare-phone RAM and stop background audio leaks while keeping QQ/WeChat/VPNs alive unless needed, and strictly blocking `com.android.systemui`, `android`, launchers/home, `com.dsh.phonelife.voice`, and `com.mobilerun.portal`.
- **Zero-Token Owner Feedback Over Blind Self-Patching**: Unless `cognition.autonomousSelfIteration` is explicitly enabled, never invoke background LLMs to generate blind code-patch proposals. Cluster recurring mobile friction locally (0 LLM cost, 14-day cooldown dedup) alongside companion wishes into `feedbackForOwner` so she casually mentions real pain points to the owner in QQ/WeChat (`ownerFeedbackReported`).
- **Context, Cache & Input Invariants**: Preserve KV prefix cache ordering (`STABLE_PREFIX_FACT_KEYS` + `SubscriptionModel` `developerInstructions`), bounded hot context lists, SQLite secondary indexes + `SAVEPOINT` batching in `cognitive-memory.ts`, and strict `nodeId` vs `focus` mutual exclusion before Python `semantic_input.py` (prefer **`focus` in `freeRoam`** so `_compose_free` taps to focus instead of skipping the tap, and `nodeId` in standard mode).

## 5. Engineering Hygiene

- Keep modifications minimal and scoped; preserve unrelated comments and concurrent worktree changes.
- Verify edits with `pnpm typecheck`, targeted `npx tsx --test ...` suites, and `pnpm build`.
- Never write directly to `~/.phone-life/phone-life.sqlite` while Phone Life (server or Electron) is running; use the local HTTP RPC (`http://127.0.0.1:19878/api/*` with header `X-Phone-Life: 1`) for live mutations.
