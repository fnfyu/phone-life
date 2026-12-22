# Android controller — offline implementation and primary-source evidence

## Scope and entry

Long-running Python JSON-line stdio, no TCP/HTTP listener and no autonomous planning. Image processing uses the bundled Pillow; continuous H264 decoding uses the pinned binary wheel in `controller/video-requirements.txt`, installed in the private bundled Python. Parent serializes requests and cancels by terminating the process. Start when the user explicitly authorizes device use:

```powershell
python -B controller/server.py --adb C:\approved\platform-tools\adb.exe stdio
```

The command above is documentation only: **no adb or phone command was run during implementation**. `ANDROID_CONTROLLER_ADB` can select an existing absolute executable. Automatic resolution uses SDK paths and PATH but excludes Windows System32/SysWOW64 adb. Explicit override is caller trust, not a provenance guarantee. There are no package dependencies, arbitrary app installers, automatic IME switches, root operations, or arbitrary shell RPCs. A separate explicit method can install only the fixed bundled Phone Life APK.

Requests `{id,method,params}`; replies `{id,ok:true,result}` or `{id,ok:false,error:{code,message}}`. Methods: `devices`, `status`, `apps`, `observe`, `execute`, `install-phone-bridge` (fixed bundled APK only). All except `devices` require `params.serial`. `observe` supports `includeScreenshot:boolean` and additive `sensitivePackages:string[]`. `execute` accepts launch/package, tap/x/y, swipe/x1/y1/x2/y2/duration, gesture/points/duration, text/text, long_press, and fixed key actions. A gesture is a single continuous Android `AccessibilityService.dispatchGesture` path through the bundled APK; the owner must enable **Phone Life Gesture Bridge** once in Android Accessibility settings. The service cannot retrieve window content. The controller sends a Base64 JSON command using `content call`; Android gates the provider with `INJECT_EVENTS`, then the provider also checks `Process.SHELL_UID`. See Android's [dispatchGesture API](https://developer.android.com/reference/android/accessibilityservice/AccessibilityService) and [service setup](https://developer.android.com/guide/topics/ui/accessibility/service); AOSP shell declares `INJECT_EVENTS` in its [manifest](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/packages/Shell/AndroidManifest.xml).

Offline tests:

```powershell
python -B -m unittest discover -s controller/tests -v
```

Tests use clearly named subprocess fixtures, never adb; Portal HTTP uses a patched local response fixture, not a phone. A real Python-only stdio subprocess test never resolves adb for malformed input. Test success is not device end-to-end verification.

## USB identity loss recovery (0.2.2)

If the bound serial's read-only `get-state` preflight fails, the controller checks only online `(no serial number)` entries from `adb devices -l`. It selects a unique transport ID only when **both** `ro.serialno` and `ro.boot.serialno` equal the configured serial. It rechecks these properties before each transport-addressed command and again within the **same remote shell session** as the command, returns to serial addressing after replug, and rejects missing/conflicting/ambiguous identities. Probes share the original monotonic command deadline rather than extending it. Operations that cannot carry the in-session guard (install/ADB forward) are refused until the normal serial returns; text uses the existing Accessibility path instead of Portal HTTP while recovered. This guards accidental device substitution, not malicious Android property spoofing.

No global ADB restart, USB reset, permission change, arbitrary device fallback, or action replay is performed. Failed actions remain uncertain: the next runtime cycle observes the current screen before a new decision. Physical USB disconnection still needs cable/device attention. The underlying OEM/USB reason for losing its advertised serial is not established.

Targeted regression (captured USB-list shape, subprocess fixtures):

```powershell
python -m unittest discover -s controller/tests -p test_transport_recovery.py -v
```

## Timed observation (0.3.1)

Prefer read-only `content://com.mobilerun.portal/state_full?filter=false` from an already installed Portal; do not enable services, request tokens or create forwards. Accept both object/string envelopes and root node/list representations after identical password/foreground validation. Filtered tree APIs cannot establish password safety.2s timeout or absent/unsupported/empty state falls back to fresh XML; known password or ambiguous password flags never authorize a PNG. Empty/missing-password XML also fails closed.

Capture the image before slow status metadata. `fingerprint` / `uiFingerprint` identifies controls, while `visualFingerprint` hashes raw PNG. Acquisition-start times, source, UI/image skew and whole operation latency are returned. Static controls do not prove playback failure, nor do changed pixels prove successful playback. See `docs/changes/phone-life/observation-freshness.md` for the measured limits.

## Observation and safety

- Verify online serial, determine foreground **before** UI extraction/screenshot; unknown foreground fails closed. Recheck foreground around UI/screenshot and discard data if it changes.
- Default sensitive package denylist includes Settings, SystemUI, Google/Microsoft authenticators, and Alipay. WeChat is intentionally observable as a phone app for a user-provided dedicated account; money actions remain approval-gated in the parent policy. Extend via request or comma-separated `ANDROID_CONTROLLER_SENSITIVE_PACKAGES`. This is not an exhaustive banking/password-manager registry. User-owned dedicated test phone/profile strongly recommended.
- Any password node causes the complete UI to be withheld (`ui=[]`, `sensitive=true`) and no screenshot is captured. Text input requires the exact current editable, non-password, focused node; otherwise it fails without automatic focus changes. UI semantics and denial lists cannot guarantee all secrets are detected; screenshots can include overlays/multiwindow/notifications not represented in foreground. Foreground checks are not atomic and do not prevent races. Parent must not request captures in private/sensitive contexts.
- Random `/data/local/tmp/android-controller-UUID.xml`, deleted in finally; cleanup failure is explicitly reported and data discarded. Killing parent/child mid-command can bypass cleanup; timeouts/abrupt cancellation can leave dump/ADB forward. Parent must record this residual risk, not claim guaranteed cleanup.
- Every adb subprocess uses `shell=False`, bounded timeout, fixed command vocabulary and strict value validation. Remote `adb shell` itself joins arguments: ASCII text fallback therefore only permits `[A-Za-z0-9 .,\-_:]`, converts spaces to `%s`, rejects literal `%s` and all shell metacharacters. UTF-8 is never passed raw into shell.
- No token/text/traceback logging; HTTP Portal requests are loopback through a serial-specific allocated ADB forward, ambient proxies disabled, redirects disabled, token not placed in URL. Removes only its own forward, not all forwards.
- `performed/acknowledged` means command/protocol acceptance, **not verified visible effect** (`verified:false`). Never automatically retry ambiguous text/gesture/payment actions.
- `apps` lists third-party package names, using package as fallback label. Does not falsely claim launcher names. `width/height` use wm-size plus best-effort display rotation; OEM/rotation parsing requires real-device validation. UI IDs are observation-local. Fingerprint hashes package+redacted tree, not device hardware identity. Battery is percent; temperature is °C, nullable when unavailable.
- `launch` uses an explicit one-event launcher monkey command; upstream uiautomator2 documents monkey launch can change rotation lock. This side effect remains a known limitation; no automatic restoration is attempted.

## Nonroot Unicode strategy

Primary preferred transport: already-installed Mobilerun Portal, already-selected `com.mobilerun.portal/.input.MobilerunKeyboardIME`, already-enabled authenticated local HTTP server on device default 8080. The controller does **not** establish these permissions/configuration itself. It reads local token through authorized ADB ContentProvider, creates loopback ADB forward and POSTs form fields `base64_text=Base64(UTF-8)` and `clear=false` to `/keyboard/input`. Requires a semantic `status:success` JSON acknowledgement. HTTP timeout returns uncertainty without fallback/retry (input may have happened). We intentionally did not infer success from `adb shell content insert` exit 0, because Android insert CLI may not print the provider's result.

Fallback: safe printable-ASCII subset only. Chinese, emoji, other Unicode fail explicitly with `UNICODE_UNAVAILABLE`, not transliteration or clipboard tricks. Even Portal Unicode depends on focused editor accepting IME commits; custom-rendered input, secure keyboard, apps refusing external input, OEM permission restrictions remain unverified. Control characters rejected; Enter is a separate key action. No arbitrary paste of credentials.

Alternatives (not installed): uiautomator2 (`send_keys` clipboard first, may install helper IME on fallback), ADBKeyBoard custom IME with UTF-8 Base64 broadcasts, scrcpy clipboard or UHID+native IME for interactive desktop use. Those side effects/security requirements must be authorized before reuse. Plain scrcpy SDK keyboard/ADB key events are not a general Unicode transport.

## Local Windows findings (read-only, 2026-10-09 session)

- PATH resolves `C:\Windows\System32\adb.exe`, 1,009,664 bytes, unsigned, SHA256 `AD5D27384D1B5BCEB6342BB3204FEE977217422BCAFD252AB18F763A3DE43931`. PE Machine `0x14C` = 32-bit x86; PE link timestamp 2014-10-16 20:35:04 UTC. Filesystem modified 2014-11-07; created 2025-07-13 together with AdbWinApi.dll, AdbWinUsbApi.dll and empty adb1.0.32.txt. Exact executable version was not executed/verified by this subagent.
- NTFS Zone.Identifier is direct provenance evidence: `ReferrerUrl=https://xiazai.zol.com.cn/detail/45/445733.shtml`, `HostUrl=https://down10.zol.com.cn/gongju/adb1.0.32.zip`, ZoneId=3. This is a third-party ZOL download, not official Google distribution. ADS metadata is evidence, not cryptographic authenticity.
- `ANDROID_HOME=D:\Android\cmdlinetools`; PATH has its platform-tools/cmdline-tools entries, but `D:\Android` no longer exists: stale SDK setup.
- No other adb found under common local program/user directories during the initial environment check. Entire C-user scan timed out; C-Program-Files scan hit protected WindowsApps access errors. Therefore **not an exhaustive claim that no platform-tools exists anywhere**.
- SysWOW64 has neither adb.exe nor companion DLLs. Old AOSP launch_server uses GetModuleFileName then CreateProcess(program_path, "adb fork-server server"); Microsoft says 32-bit System32 file accesses usually redirect to SysWOW64. Combined with user-reported CreateProcess error2, this strongly supports a **WOW64 self-spawn wrong-path hypothesis**. No daemon launch, ProcMon trace, binary disassembly matching or relocation test was performed, so root cause remains unconfirmed. Do not repeat blind start-server attempts, copy files into Windows, modify PATH, install SDK/drivers, or terminate others' adb server without authorization.

## Verified primary sources

1. Mobilerun official site links to the droidrun GitHub organization/repo, not a guessed mobilerun-ai organization: https://mobilerun.ai/ ; https://github.com/droidrun/mobilerun .
2. Official Android driver supports ADB-only/Portal, Unicode only through Portal, printable-ASCII/control/%s limits, modes auto/required/disabled: https://docs.mobilerun.ai/framework/sdk/adb-tools.md .
3. Official device setup documents Android API26+, HTTP8080 via ADB forward, `content://com.mobilerun.portal/`, bearer token retrieval, special grants, `auto_setup=True` side effects and keeping Cloud Connection off locally: https://docs.mobilerun.ai/framework/guides/device-setup.md .
4. Official Portal local interface contract: https://raw.githubusercontent.com/droidrun/mobilerun-portal/main/docs/local-api.md . HTTP8080 and WS8081, Bearer except GET/ping, keyboard/input Base64+clear, state/UI/clipboard/screenshot distinctions, file support Android11+, no ContentProvider direct screenshot/install, no documented continuous multi-point gesture. POST examples use application/x-www-form-urlencoded.
5. Portal README/transport matrix: https://raw.githubusercontent.com/droidrun/droidrun-portal/main/README.md (old URL currently returns renamed Mobilerun content); canonical https://github.com/droidrun/mobilerun-portal .
6. Official personal-phone Cloud guide warns state/actions/events/screen data go to configured server; subscription/cloud account needed only for cloud route, dedicated phone/profile recommended; reset can factory-reset handset: https://docs.mobilerun.ai/guides/connect-android.md . Local Portal does not require cloud connection.
7. uiautomator2 maintainers: https://raw.githubusercontent.com/openatx/uiautomator2/master/README.md . Nonroot UiAutomator device jar+Python HTTP; Android4.4+, Python3.8+; explicit serial, element selectors/tree; send_keys clipboard/auxiliary IME behavior.
8. ADBKeyBoard maintainers: https://raw.githubusercontent.com/senzhk/ADBKeyBoard/master/README.md . IME must be installed/enabled/selected; Base64 broadcast supports Unicode and avoids shell UTF-8 shortcomings; previous IME should be restored. This implementation does not use unauthenticated generic broadcasts.
9. scrcpy official keyboard docs: https://raw.githubusercontent.com/Genymobile/scrcpy/master/doc/keyboard.md . SDK ASCII-limited; UHID supports characters and IME after physical keyboard layout config, Windows works; AOA Windows mirroring conflict can require OTG.
10. scrcpy control/security docs: https://raw.githubusercontent.com/Genymobile/scrcpy/master/doc/control.md . Clipboard paste supports richer text but sensitive clipboard leakage warning; `--no-control`, `--no-clipboard-autosync`; key-event injection can break non-ASCII.
11. AOSP old adb spawn code with identical CreateProcess failure format: https://raw.githubusercontent.com/aosp-mirror/platform_system_core/android-5.0.0_r1/adb/adb.c ; https://android.googlesource.com/platform/system/core/+/android-5.0.0_r1/adb/adb.c . This does not prove third-party binary equals that source.
12. Microsoft filesystem redirector: https://learn.microsoft.com/en-us/windows/win32/winprog64/file-system-redirector .
13. Google official platform-tools origin/release page: https://developer.android.com/tools/releases/platform-tools . No archive downloaded.

## Unverified / intentionally unavailable

No phone connection, USB authorization, installed Portal/IME/server version, OEM permissions, actual HTTP token/output schema, battery/display parser compatibility, Unicode end-to-end effect, snapshot privacy guarantees, cloud account/API execution, the AccessibilityService provider permission handshake, continuous-gesture behavior on the target OEM, or working modern adb installation has been validated. GitHub API tree request was rate-limited (403), one guessed provider Kotlin path returned404; neither is evidence that Portal lacks those implementations. Current `main` docs are unpinned and may change; pin/version-audit before deployment. Permission to write controller source did not authorize installation or real device use.
