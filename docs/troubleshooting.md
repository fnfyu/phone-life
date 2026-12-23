# Troubleshooting — fail honestly, do not retry blind

## adb CreateProcess error 2 on Windows (legacy System32 adb)

If a Windows machine has an old third-party 32-bit `adb.exe` under `C:\Windows\System32` without a matching binary in `SysWOW64` (for example, an old `adb 1.0.32` drop while `ANDROID_HOME` points to a removed SDK path), AOSP's old `launch_server` (`GetModuleFileName` → `CreateProcess`) can hit the [Microsoft WOW64 file system redirector](https://learn.microsoft.com/en-us/windows/win32/winprog64/file-system-redirector) and fail with `CreateProcess error 2`.

Do not repeatedly run `start-server`, copy binaries into Windows system folders, or blindly edit global `PATH`. Select an official `platform-tools\adb.exe` absolute path in **Settings → Device Connection → Tool paths (ADB / Python)** (or use the workspace `tools\google-platform-tools\platform-tools\adb.exe`).

[scripts/diagnose.ps1](<../scripts/diagnose.ps1>) reports candidate executable paths, SHA-256/Zone.Identifier provenance, and version output without printing keys or config contents; it excludes `System32`/`SysWOW64` `adb` **even for version checks**, and never runs `devices`, `start-server`, screenshots, or Portal requests. Review file paths/URLs for personal info before sharing its output.

## Port already in use / desktop window or browser page not updating

The local service listens on `http://127.0.0.1:19878` by default (configurable via `--port` or `PHONE_LIFE_PORT`).

- In a source checkout with Electron installed, `pnpm start` / `start.cmd` launches the **Electron desktop app** by default (closing the window can hide to the system tray instead of exiting); use `pnpm start:web` or `scripts/start.ps1 -Web` for browser-only mode.
- To stop both the desktop app and any standalone CLI server cleanly, run `stop.cmd` or `pnpm stop` (or `node lib/cli.js --stop --port <port> --data <dir>`).
- If another Phone Life instance is already running against a different `--data` directory, startup refuses to attach; stop the other instance or choose another port.
- After modifying source code, run `pnpm build` and restart Phone Life before refreshing.

## Offline / unauthorized phone

Physical USB cable/driver/RSA authorization cannot be checked by offline tests. The owner must authorize USB debugging manually. An explicit device serial is required; the controller never picks the first online phone opportunistically. Controller timeouts or device disconnects pause and report rather than acting on another device. Do not kill unrelated `adb` servers or revoke authorizations without consent.

## Unicode unavailable / input uncertain

ASCII fallback is intentionally strict; Chinese/emoji input uses the manually selected `PhoneLifeInputMethodService` (`ime_compose`) or official Mobilerun Portal keyboard (`com.mobilerun.portal`, local HTTP 8080). The controller does not auto-install/enable/select an IME, start Portal's server, or log in to any cloud. Check official [Local API](https://github.com/droidrun/mobilerun-portal/blob/main/docs/local-api.md); the correct authority is `com.mobilerun.portal`.

- `PORTAL_INPUT_UNCERTAIN`: the request may already have reached the phone before acknowledgement failed. Never auto-retry or fall back to another transport; inspect the focused field manually.
- In **Free Roam** (`freeRoam`) or direct `execute(kind="text")`, if Portal explicitly fails *before* sending text (`False` / `PORTAL_INPUT_FAILED`), the controller may fall back once to Accessibility `ACTION_SET_TEXT` on an eligible non-password editable node. Standard mode `_compose` returns `portal-ime-unavailable` without falling back. Custom canvas editors (QQ/WeChat) without editable nodes still require an active IME.
- Clipboard paste can leak secrets to apps and is not used as a password strategy.

## Screenshot blocked / incomplete UI

Sensitive foreground packages or password fields fail closed; explicit activity exceptions do not authorize exporting secrets to models. Unknown/racing foreground returns an error. Accessibility/UIAutomator trees can omit custom canvas/game/WebView/OEM nodes; no tree does not mean a blank screen. `gesture` executes a single-finger continuous path (with separate `pinch_zoom` and `drag_slider` support) through the bundled **Phone Life Gestures and Focused Input** AccessibilityService. Callback completion does not prove semantic app success.

Foreground denylists are not complete protection against overlays, multi-window, or notifications. Keep primary private data off the companion phone.

## Vision unknown / missing key / budget or quota paused

Check model settings under **Settings → Model & Quota**:

- Custom Chat Completions keys and cloud character-voice keys are stored in `<data>/provider-keys.json`; **API Subscription** keys are stored separately in `<data>/api-subscription-key.json`. Both are local plaintext files never sent back to the browser.
- `.env` is loaded from the **current working directory** at CLI startup (`start.cmd` / `scripts/launch.mjs` / Electron set CWD to the repo root; running `node <path>/lib/cli.js` from another directory reads that directory's `.env`). Restart after changing environment variables.
- Model image capability metadata can be absent or wrong; run the synthetic-image probe rather than a private screenshot.
- When an upstream provider (Antigravity / Codex / API) reports quota exhaustion (`QUOTA_EXCEEDED`), autonomous activity pauses immediately and does not retry automatically. Note that enabling `freeRoam` bypasses the local daily request/token/cost cap check, while upstream `QUOTA_EXCEEDED` still pauses execution.

## 微信消息与审批

审批与错误可在 Phone Life 管理界面（桌面端或浏览器）查看。要让伙伴使用手机微信，请自行在专用设备登录独立账号。启用 QQ/微信普通消息后，普通文字在私聊/群聊不逐条询问；普通模式下付款、转账、红包及金额输入仍逐次审批，密码与验证码字段不可自动填写（开启 `freeRoam` 自由生活模式后应用层策略门禁全部放开，仅保留系统级密码/指纹/安装确认弹窗）。若普通模式下微信 App 不可操作，确认 `com.tencent.mm` 未加入禁止/敏感应用列表，且非空应用白名单中包含它。

## Cancellation / leftover dump or forward

Cancelling an in-flight controller call terminates the Python process; abrupt termination may bypass `finally` and leave a temporary `/data/local/tmp` UI XML file or a per-operation loopback ADB forward. Do not assume guaranteed cleanup. After explicit consent, inspect and remove only the identified operation resources; record uncertainty before resuming and never replay ambiguous non-idempotent actions.

## Backup & recovery

Stop Phone Life before raw file copies (`stop.cmd` or `pnpm stop`).

- **Offline backup** ([scripts/backup.ps1](<../scripts/backup.ps1>)) requires **both** `-AppStopped` and `-ConfirmBackup`, plus an absolute `-Destination` path.
- **Offline restore** ([scripts/restore.ps1](<../scripts/restore.ps1>)) requires **both** `-AppStopped` and `-ConfirmRestore`, plus absolute `-Backup` and **new** `-Destination` paths (no in-place overwrite of active SQLite/WAL).

Back up current data before pointing `--data` / `PHONE_LIFE_HOME` to a restored directory, start paused, and verify state, config, and budgets. Do not load untrusted backups or publish databases or key files (`provider-keys.json`, `api-subscription-key.json`).
