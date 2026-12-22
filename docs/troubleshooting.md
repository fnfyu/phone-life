# Troubleshooting — fail honestly, do not retry blind

## adb CreateProcess error2 on this Windows host

Read-only evidence: current PATH resolves a 1,009,664-byte unsigned 32-bit x86 adb under Windows System32. Download ADS says ZOL `adb1.0.32.zip`; old 2014 PE timestamp and companion DLLs/marker. ANDROID_HOME/PATH contain now-missing D:\Android SDK path. SysWOW64 lacks counterpart.

AOSP old launch_server calls GetModuleFileName then CreateProcess using same executable path; [Microsoft WOW64 redirector](https://learn.microsoft.com/en-us/windows/win32/winprog64/file-system-redirector) says 32-bit System32 accesses normally redirect to SysWOW64. This strongly supports, but **does not experimentally prove**, self-spawn redirection causing file-not-found. No repeated start-server, copying binaries into Windows, elevated repair, or global PATH edit is justified. Select official platform-tools absolute path in settings; download only with opt-in. Full scans were not exhaustive due timeout/protected WindowsApps; do not claim no adb installed anywhere. Detailed provenance and sources in [controller research](<../controller/README.md>).

[diagnose script](<../scripts/diagnose.ps1>) reports executable paths, SHA256/provenance and version commands without keys/config contents; excludes System32/SysWOW64 adb **even for version**. It never runs devices/start-server, screenshots or Portal requests. If output is shared, review file paths/source URLs for personal information.

## Port already in use / browser page not updating

The local service listens on `http://127.0.0.1:19878` by default (configurable via `--port` or `PHONE_LIFE_PORT`). If another Phone Life instance is already running with a different `--data` directory, startup refuses to attach; stop the other instance or choose another port. After modifying source code, run `pnpm build` and restart the server before refreshing the browser.

## Offline/unauthorized phone

Physical USB/cable/driver/RSA consent cannot be checked by offline tests. Owner must authorize debugging manually. Explicit device serial is required; never choose first phone opportunistically. Controller timeout/device failure means pause and inspect, not automatic actions on another device. Do not kill unrelated adb servers or revoke authorizations without consent.

## Unicode unavailable / input uncertain

ASCII fallback intentionally strict; Chinese/emoji require installed, user-selected official Portal keyboard and local HTTP8080 enabled. Controller does not install/enable/select IME, start a server or log in to cloud. ContentProvider token query output and actual HTTP schema need live validation. Check official [Local API](https://github.com/droidrun/mobilerun-portal/blob/main/docs/local-api.md); correct authority is com.mobilerun.portal (not stale droidrun package assumptions).

`PORTAL_INPUT_UNCERTAIN`: request may have reached phone but acknowledgement failed. Do not retry automatically; inspect focused field manually. Empty `content insert` output is not semantic success. Preserve previous IME and restore manually when done. Clipboard paste can leak secrets to apps; not an acceptable universal password strategy.

## Screenshot blocked / incomplete UI

Sensitive foreground package or password field fails closed; explicit activity exception does not authorize model export of secrets. Foreground unknown/race returns error. UIAutomator/accessibility tree can omit custom canvas/game/WebView/OEM nodes. Geometry from wm/display parsing is best-effort. No tree does not mean blank screen. The new `gesture` action is a single-finger continuous path, not multi-finger choreography; it requires the bundled AccessibilityService to be enabled. OEM surfaces, cutouts, custom renderers, and gestures cancelled by user touch may behave differently; callback completion does not prove the app's semantic result.

Foreground denylist is not complete protection against overlays/multiwindow/notifications. Keep primary private data off phone; do not override protections merely to make a test pass.

## Vision unknown / missing key / budget paused

Verify model connection base URL, model ID, and API key (either saved in `provider-keys.json` via Settings or provided through the configured environment variable / `.env`). Metadata can be absent/wrong; run synthetic-image probe, not private-phone screenshot. Failure/unknown is not supported. Models/prices/usage missing triggers conservative accounting/pauses; configure valid real price and budget, never report fictitious zero cost. Restart the server after environment changes.

## 微信消息与审批

审批和错误在 Phone Life 浏览器管理页查看。要让伙伴使用手机微信，请自行在专用设备登录独立账号。启用 QQ/微信普通消息后，普通文字在所有私聊/群聊不逐条询问；付款、转账、红包及金额输入仍逐次审批，密码与验证码字段不可自动填写。若微信 App 不可操作，确认 `com.tencent.mm` 未加入显式禁止/敏感应用，并检查非空应用白名单中包含它。

## Cancellation / leftover dump or forward

Parent kills controller process to cancel; abrupt kill may bypass finally and leave random /data/local/tmp UI XML or a per-operation loopback ADB forward. Do not claim guaranteed cleanup. After explicit consent, inspect and remove only the identified operation resources; do not remove all forwards/phone data. Record uncertainty before resuming and do not replay ambiguous action.

## Backup recovery

Stop Phone Life before raw file copies; pass `-AppStopped` to the offline backup script. Restore only to a NEW absolute directory; no in-place replacement of active SQLite/WAL. Back up current data before pointing `--data` / `PHONE_LIFE_HOME` to a restored directory, start paused, and verify state/config/budgets. Do not load untrusted backups or publish DB/credentials. [Backup](<../scripts/backup.ps1>) and [restore](<../scripts/restore.ps1>) require explicit confirmation and never delete original data.
