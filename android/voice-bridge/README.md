# Phone Life Voice, Screen, Gesture & Hearing Bridge (`android/voice-bridge`)

Android sidecar APK (`com.dsh.phonelife.voice`, current version **`0.9.0`**, `versionCode 9`, `protocolVersion 1`, `uiProtocolVersion 1`) providing:

- Bounded offline Mandarin speech recognition (bundled Vosk `vosk-model-small-cn-0.22`) and offline system TTS / WAV export.
- Accessibility-based UI window/node snapshot, verified `ACTION_CLICK`, backup screenshot capture (API 30+), continuous single-finger gestures, pinch-zoom, drag-slider, and controlled `ACTION_SET_TEXT` fallback.
- Local abstract Unix-socket JSONL transport (`UiLocalSocketServer`) with real-time `ui-change` / `screen-off` push events.
- Hardware H.264 screen streaming daemon (`ScreenStreamDaemon`) invoked via `app_process` (`PLVS` binary frames, `secure=false` preserving `FLAG_SECURE`).
- Optional `PhoneLifeInputMethodService` for verified `InputConnection` text entry.
- Scoped notification listener (`PhoneLifeNotificationService`) with configurable package allowlist.
- Leased internal playback audio capture (`PlaybackCaptureService` + `ContinuousHearingSession`) and staged audio playback (`BridgeAudioPlayer`).
- Installed app label lookup (`AppCatalog`) and isolated diagnostic test screen (`UiDiagnosticActivity`).

## Project & owner setup

- **Build config**: `com.dsh.phonelife.voice`, AGP `8.13.2` / Gradle `8.13`, `compileSdk 36`, `minSdk 26`, `targetSdk 34`, `versionCode 9`, `versionName '0.9.0'`.
- **Build command**: run `scripts/build-voice-bridge.ps1` (uses workspace `.toolchain` SDK 36 / Gradle 8.13 + JDK 17+) to produce `assets/phone-life-voice-bridge.apk`. Editing Java/XML source never updates an already-installed APK until rebuilt and explicitly installed on the phone.
- **Vosk asset**: bundles `vosk-model-small-cn-0.22.zip` (~42 MB, Apache-2.0; see `NOTICE-vosk.md`), unpacked into app-private storage and loaded on demand only when on-device offline ASR is used. Idle models are automatically unloaded (`OfflineMandarinAsr` / `PlaybackCaptureService.onTrimMemory`) to conserve device RAM. No network permission is declared.
- **Accessibility service**: manually enable **Phone Life Gestures and Focused Input** (`PhoneLifeAccessibilityService`) in Android Accessibility settings. The service configuration (`res/xml/gesture_accessibility_service.xml`) explicitly declares:
  - `android:canRetrieveWindowContent="true"`
  - `android:canTakeScreenshot="true"`
  - `android:accessibilityFlags="flagReportViewIds|flagRetrieveInteractiveWindows"`
  - `android:accessibilityEventTypes` also includes `typeNotificationStateChanged|typeAnnouncement` so `UiAccessibility` can attach bounded `transientNotices` (toast/announcement, max 10 items, 30s TTL, 3s dedup, credential/token regex redaction) to snapshots.
  - `UiBridge` / `UiAccessibility` return bounded current-app window metadata and up to 600 nodes (256 KB cap) via `UiLocalSocketServer` / ContentProvider for screen observation, and `ui_screenshot` / `ui_screenshot_read` return current PNG captures on API 30+. Password node text is stripped and `FLAG_SECURE` failures are never bypassed.
- **Optional IME**: `PhoneLifeInputMethodService` is manifest-registered but never enabled or selected automatically. When selected by the owner, `ime_probe` / `ime_compose` provide bounded `phone-life-input-connection` proofs for non-password editors without recording keys or sending messages.

## Provider & local socket protocol

All calls enter through `content://com.dsh.phonelife.voice.gesture` (gated by manifest `INJECT_EVENTS` and `Binder.getCallingUid() == Process.SHELL_UID`) using URL-safe Base64 JSON arguments and `result_b64` JSON replies. For high-frequency UI operations, the controller first calls `ui_socket_info` to obtain a random abstract Unix socket name and 256-bit token, then sends the 6 `ui_*` commands over `UiLocalSocketServer` via `adb forward` (falling back to the ContentProvider on error).

### 1. Gesture, speech, input & device state

- `dispatch`: continuous single-finger gesture `{points:[{x,y},...], duration}` via `AccessibilityService.dispatchGesture`.
- `speak`: offline TTS `{text}` (<=4000 UTF-16 code units; waits for `UtteranceProgressListener.onDone`, 120s timeout; host caller should allow >=180s).
- `listen`: one-shot foreground Vosk Mandarin ASR `{duration: 1000..20000}` (host caller should allow >=110s for cold model load).
- `set_text`: Accessibility `ACTION_SET_TEXT` `{text, package, resourceId, bounds}` after re-verifying focus, non-password state, package, resourceId, and bounds.
- `keyguard_state`: read-only `KeyguardManager` / `PowerManager` evidence `{status, ownerUser, deviceSecure, keyguardSecure, keyguardLocked, interactive}`.
- `ime_probe` / `ime_compose`: bounded `PhoneLifeInputMethodService` proofs.
- `send_visible`: internal accessibility helper on `GestureContentProvider`.

### 2. Unified screen perception & actions (`UiBridge`, `uiProtocolVersion = 1`)

- `ui_capabilities`: installed package version/SDK, actual Accessibility enabled/connected flags, and capability flags.
- `ui_snapshot`: current foreground app node tree (<=600 nodes, opaque `nodeRef`/`parentRef`, stripped password text), window occlusion metadata, and bounded `transientNotices` (toast/announcement events with TTL, dedup, and credential/token redaction).
- `ui_click`: single verified `ACTION_CLICK` on a short-lived `nodeRef` with session/generation/window/geometry/occlusion checks and request-ID deduplication.
- `ui_cancel`: cancels a queued `ui_click` before main-thread execution; records tombstone if cancellation precedes submission.
- `ui_screenshot` / `ui_screenshot_read`: API 30+ Accessibility screenshot capture and bounded chunked read.
- `ui_socket_info`: returns abstract Unix socket endpoint and 256-bit session token for `UiLocalSocketServer`.
- `device_senses`: read-only media volume, audio output device, battery, temperature, and screen orientation.
- `ui_pinch`: two-finger pinch/zoom gesture.
- `ui_drag`: press-and-drag / slider gesture.
- `ui_multi_gesture`: concurrent 1–5 finger custom multi-touch paths with independent start offsets and durations.
- `ui_global_action`: `AccessibilityService.performGlobalAction` for notifications, quick settings, dismiss notifications, split screen, system screenshot, lock screen, and power dialog.
- `ui_clipboard_set` / `ui_clipboard_get`: system clipboard write and bounded read.

### 3. Notifications, playback capture, continuous hearing, audio playback & apps (`BridgeCommands`, `protocolVersion = 1`)

- `bridge_status`: protocol version, notification gate/access/stream counters, capture/projection/pause/`RECORD_AUDIO`/`POST_NOTIFICATIONS` state, `audioPlayback` state, and TTS bounds.
- `bridge_config`: persists local `notificationsEnabled` gate (default `false`) and optional `notificationsPackages` (`NotificationSourcePolicy`: up to 64 package names or `"all"`, default `["com.tencent.mobileqq", "com.tencent.mm"]`). Disabling clears queued notification text while preserving `streamId`/`seq`.
- `bridge_notifications`: cursor-based read (`after`, `limit: 1..100`) over the 256-entry SQLite notification journal (redacted titles/texts, no `PendingIntent`/`RemoteInput`).
- `capture_audio` / `capture_control`: one-shot 1–20s internal playback audio capture via owner-approved `MediaProjection` (`AudioPlaybackCaptureConfiguration`, 16 kHz mono PCM16LE fed to Vosk, `microphoneUsed:false`, `rawAudioSaved:false`) plus `pause`/`resume`/`revoke` controls.
- `hearing_start` / `hearing_renew` / `hearing_poll` / `hearing_stop` (`ContinuousHearingSession`): lease-based continuous internal playback hearing; supports `hostProcessing` bounded PCM chunk streaming (`MAX_EVENTS=256`, `MAX_CHUNKS=10`, `CHUNK_BYTES=32000`, `CONTEXT_MS=120000`, `PCM_MS=10000`) to the host ASR worker.
- `tts_export` / `tts_read`: offline TTS synthesis to private WAV (`<=1000` UTF-16 chars, up to 8 files, `<=8 MiB` each) and bounded Base64 chunk reading.
- `play_audio` + ContentProvider `openFile("staged/<uuid>.(mp3|wav|m4a)")` (`BridgeAudioPlayer`): staged local audio playback over device speaker or coordinated hold-to-talk voice messaging (`dispatchHold`).
- `app_labels` (`AppCatalog`): resolves real `PackageManager.getApplicationLabel` names for up to 200 packages (declared via `<queries>` `MAIN`/`LAUNCHER` in `AndroidManifest.xml`).

### 4. Standalone daemons & diagnostic Activity

- `ScreenStreamDaemon`: invoked via `adb shell app_process` to stream hardware-encoded H.264 frames (`PLVS` framing; uses `DisplayManager.createVirtualDisplay` on API 34+ with `SurfaceControl` fallback, always `secure=false` so `FLAG_SECURE` windows remain protected).
- `UiDiagnosticActivity`: isolated native test Activity with zero persistent storage, network, ASR, or TTS side effects for reproducible screen acceptance checks (see [screen-acceptance.md](../../docs/screen-acceptance.md)).

## Verification

Java unit tests (`UiActionSessionTest`, `UiEvidenceScopeTest`) run via Gradle (`scripts/build-voice-bridge.ps1` / `uiLedgerTest`). Offline compilation and unit tests verify protocol/session/scope invariants but do not replace physical-device testing for OEM MediaProjection, Accessibility lifecycle, zero-volume playback capture, or acoustic accuracy.
