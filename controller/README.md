# Android Controller (`controller/`)

Long-running Python JSON-lines (`stdio`) controller bridging the Phone Life Node.js runtime to ADB, the bundled Android bridge (`com.dsh.phonelife.voice`, current APK `0.9.0`), local OCR/video decoding, continuous audio/ASR workers, attachment reading, and local embeddings. It runs no TCP/HTTP listener and performs no autonomous planning.

## Entry and dependencies

Start via the parent runtime or manually when device use is authorized:

```powershell
python -B controller/server.py --adb C:\approved\platform-tools\adb.exe stdio
```

- `ANDROID_CONTROLLER_ADB` can select an explicit absolute `adb` executable. Automatic resolution checks workspace/SDK paths and `PATH`, excluding Windows `System32`/`SysWOW64` `adb.exe`.
- **Dependencies**:
  - Core observation/image processing requires **Pillow** (bundled in `runtime/python` or optional venvs).
  - Continuous H.264 stream / video slice decoding uses pinned wheels in [`controller/video-requirements.txt`](video-requirements.txt) (PyAV).
  - Document/attachment deep reading uses [`controller/reading-requirements.txt`](reading-requirements.txt) (installed via `scripts/setup-reading.ps1` into `.venv-reading`).
  - Local ASR (`local_asr_worker.py`) prefers `sensevoice-small` when present locally and falls back to `faster-whisper-small` (`requirements-asr.txt` / `scripts/setup-asr.ps1`).
  - Local semantic embeddings (`memory_embeddings.py`) use `multilingual-e5-small` (`requirements-memory.txt` / `scripts/setup-memory.ps1`), defaulting to single-thread CPU FP32 eager with opt-in CUDA FP32 acceleration via `PHONE_LIFE_EMBED_CUDA=1`.
- No arbitrary app installers, automatic IME switches, root operations, or arbitrary shell RPCs are exposed. Installing APKs is restricted to the fixed bundled Phone Life bridge APK.

## Module layout

- `server.py` / `android_controller.py` / `controller_contracts.py`: stdio JSONL loop, ADB subprocess wrappers, serial/transport recovery, and RPC dispatch.
- `screen_observation.py` / `ui_hierarchy.py` / `ui_socket.py`: screen observation, `UiLocalSocketServer` abstract Unix-socket JSONL transport (with Provider fallback), Accessibility → Portal → UIAutomator priority, screenshot downscaling (540px width on production ADB, optional `freeRoam` JPEG encoding), non-blocking cached `vpnActive` detection (`deviceSenses.vpnActive`), and transient notice / mid-action flash-banner capture (`transientNotices`).
- `frame_stream.py` / `screen_timeline.py` / `video_capture.py`: hardware H.264 `ScreenStreamDaemon` (`adb-hw-stream`), persistent `screencap -p` frame stream (`adb-stream`), timeline buffering, and video frame decoding.
- `screen_target.py` / `text_targets.py` / `tap_preview.py`: verified target execution (`execute-target` / `cancel-target`), offline Tesseract OCR (`chi_sim+eng`, with high-contrast colored-pill cropping `_extract_colored_button_ocr_crop` for white text on saturated green/blue send buttons), and visual tap-preview overlay rendering.
- `ime_focus.py` / `semantic_input.py`: semantic chat compose/send, `PhoneLifeInputMethodService` / Portal IME integration, and controlled Accessibility `ACTION_SET_TEXT` fallback.
- `bridge_protocol.py` / `accessibility_recovery.py`: Android bridge ContentProvider protocol and accessibility recovery helpers.
- `continuous_hearing.py` / `local_asr_worker.py`: leased internal playback audio capture and local SenseVoice / faster-whisper ASR worker.
- `personal_assets.py` / `document_reader.py` / `memory_embeddings.py`: phone gallery/asset sharing, PDF/Office attachment reading, and local E5 embedding subprocess.

## JSONL RPC surface

Requests `{id, method, params}`; replies `{id, ok:true, result}` or `{id, ok:false, error:{code, message}}`. All methods except `devices` require an explicit `params.serial`:

- **Device & bridge setup**: `devices`, `status`, `apps`, `install-phone-bridge`, `install-voice-bridge`, `prepare-device`, `restore-accessibility`, `bridge-status`, `bridge-config`, `bridge-notifications`, `bridge-settings`.
- **Observation & screen perception**: `observe` (supports `includeScreenshot`, `sensitivePackages`, `freeRoam`, `dataConsent`, `postAction`, `baselineVisualSha`, perception options), `perception-status`, `screen-ocr`, `tap-preview`, `crop-region`, `timeline-status`, `stop-frames`, `capture-video`.
- **Action & verified execution**: `execute`, `execute-target`, `cancel-target`, `semantic-input`, `semantic-send`.
- **Audio, speech & hearing**: `capture-audio`, `capture-control`, `tts-export`, `tts-read`, `voice-message`, `play-audio`, `hearing-start`, `hearing-renew`, `hearing-poll`, `hearing-stop`.
- **Phone assets**: `asset-list-phone`, `asset-read-phone`, `asset-share`.

`execute` action kinds: `launch` (supports optional `closePackage` force-stop when switching away, protected by `_is_forbidden_force_stop`), `relaunch`, `close_app` (force-stop with system/launcher/bridge/Portal blocklist), `open_url`, `tap`, `double_tap`, `multi_tap`, `long_press`, `swipe`, `fling`, `edge_swipe`, `gesture`, `pinch_zoom`, `drag_slider`, `multi_gesture`, `two_finger_swipe`, `rotate_gesture`, `text`, `clear_text`, `text_select`, `clipboard_set`, `clipboard_get`, `hide_keyboard`, `key`, `system_action`, `set_orientation`, `speak`, `listen`, `inspect`.

Continuous gestures, node inspection/clicks, and focused Accessibility text input run through the bundled **Phone Life Gestures and Focused Input** AccessibilityService (`com.dsh.phonelife.voice`), which declares `canRetrieveWindowContent="true"`, `canTakeScreenshot="true"`, and `flagRetrieveInteractiveWindows`, gated on `INJECT_EVENTS` and `Process.SHELL_UID`.

## Observation priority & safety

- **UI tree priority**: bundled Accessibility (`ui_snapshot` via `UiLocalSocketServer` → Provider fallback) → Mobilerun Portal (`content://com.mobilerun.portal/state_full?filter=false`) → bounded UIAutomator XML dump with 15s failure cooldown.
- **Screenshot priority**: `adb-hw-stream` (`ScreenStreamDaemon`) → `adb-stream` (`FrameStream`) → `adb-screencap` → `accessibility` (`ui_screenshot`).
- **App labels**: `apps` queries `app_labels` via `AppCatalog` on the Android bridge (`PackageManager.getApplicationLabel`) and falls back to the package name with `labelStatus: 'unavailable'` when lookup fails.
- **Security boundaries**:
  - Verify online serial and foreground package before/around capture; unknown foreground fails closed.
  - Default sensitive denylist includes Settings, SystemUI, Google/Microsoft authenticators, and Alipay (extensible via request or `ANDROID_CONTROLLER_SENSITIVE_PACKAGES`). Any password node withholds UI and screenshot in standard mode.
  - `adb` invocations use `shell=False` and strict argument validation. ASCII shell text fallback allows only `[A-Za-z0-9 .,\-_:]` with spaces converted to `%s`.
  - `performed`/`acknowledged` means protocol acceptance, **never** verified semantic effect (`verified:false`). Ambiguous/timed-out non-idempotent actions are never auto-replayed.
  - Abruptly killing the controller process to cancel an in-flight call can bypass `finally` cleanup and leave a temporary `/data/local/tmp` XML file or per-operation loopback ADB forward.

## USB identity loss recovery

If bound-serial `get-state` preflight fails, the controller checks online `(no serial number)` entries from `adb devices -l` and selects a unique transport ID only when **both** `ro.serialno` and `ro.boot.serialno` equal the configured serial, re-verifying inside the same remote shell session. Install and ADB-forward operations are refused while recovered; text uses Accessibility instead of Portal HTTP until the regular serial returns.

## Nonroot Unicode strategy

Preferred input order: manually selected `PhoneLifeInputMethodService` (`ime_compose`) → already-selected Mobilerun Portal keyboard (`com.mobilerun.portal/.input.MobilerunKeyboardIME`, local HTTP 8080 via loopback ADB forward, `status:success` required) → controlled Accessibility `ACTION_SET_TEXT` fallback when Portal explicitly fails before sending (enabled in Free Roam `_compose_free` and `execute(kind="text")`; standard `_compose` does not fall back) → restricted printable-ASCII ADB fallback. `PORTAL_INPUT_UNCERTAIN` never falls back or retries.

## Tests

```powershell
pnpm test:controller
# or directly with an environment that has Pillow / PyMuPDF / PyAV:
python -B -m unittest discover -s controller/tests -v
```

Offline unit tests use mocked subprocess/HTTP fixtures and do not touch a real phone; passing unit tests does not replace real-device verification (see [docs/screen-acceptance.md](../docs/screen-acceptance.md) and [docs/screen-protocol.md](../docs/screen-protocol.md)).
