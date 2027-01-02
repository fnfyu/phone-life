"""Explicit-action Android bridge. JSON-line stdio only; no server or auto setup."""
from __future__ import annotations

import base64
import datetime as dt
import hashlib
import json
import math
import os
import re
import shlex
import shutil
import subprocess
import sys
import time
import uuid
import urllib.error
import urllib.parse
import urllib.request
from controller_contracts import ControllerError, PACKAGE, SERIAL, require_serial, integer, package_name
from ui_hierarchy import parse_ui, parse_portal_full
from pathlib import Path
from typing import Any

MAX_LINE = 1024 * 1024
# Default deny observations of credential/payment surfaces. Customize explicitly.
DEFAULT_SENSITIVE = {"com.android.settings", "com.android.systemui", "com.google.android.apps.authenticator2", "com.azure.authenticator", "com.eg.android.AlipayGphone"}
VOICE_BRIDGE_PACKAGE = "com.dsh.phonelife.voice"
VOICE_BRIDGE_APK_ENV = "PHONE_LIFE_VOICE_APK"
GESTURE_PROVIDER_URI = "content://com.dsh.phonelife.voice.gesture"
GESTURE_SERVICE = "com.dsh.phonelife.voice.PhoneLifeAccessibilityService"
FORBIDDEN_FORCE_STOP_PACKAGES = {
    "com.android.systemui",
    "android",
    VOICE_BRIDGE_PACKAGE,
    "com.mobilerun.portal",
}


def _is_forbidden_force_stop(package: str) -> bool:
    if not package or package in FORBIDDEN_FORCE_STOP_PACKAGES:
        return True
    lower = package.lower()
    return "launcher" in lower or "home" in lower


def resolve_adb() -> str:
    """Never start an unverified System32 binary. Explicit env takes priority."""
    explicit = os.environ.get("ANDROID_CONTROLLER_ADB")
    if explicit:
        candidate = Path(explicit)
        if not candidate.is_absolute() or not candidate.is_file():
            raise ControllerError("ADB_NOT_FOUND", "ANDROID_CONTROLLER_ADB must be an existing absolute file path")
        return str(candidate)
    candidates = []
    for key in ("ANDROID_SDK_ROOT", "ANDROID_HOME"):
        if os.environ.get(key):
            candidates.append(Path(os.environ[key]) / "platform-tools" / ("adb.exe" if os.name == "nt" else "adb"))
    found = shutil.which("adb")
    if found:
        candidates.append(Path(found))
    for candidate in candidates:
        normalized = str(candidate).replace("\\", "/").lower()
        if "/windows/system32/" in normalized or "/windows/syswow64/" in normalized:
            continue
        if candidate.is_file():
            return str(candidate.resolve())
    raise ControllerError("ADB_NOT_FOUND", "No approved adb found; set ANDROID_CONTROLLER_ADB to official platform-tools adb. Legacy Windows system adb is excluded.")


class Adb:
    def __init__(self, path: str | None = None, runner=None, timeout: float = 12):
        self.path = path or resolve_adb()
        self.runner = runner or subprocess.run
        self.timeout = timeout
        self._transports: dict[str, str] = {}
        self.command_timings = None

    def _invoke(self, selector: list[str], args: list[str], *, timeout: float | None = None, check: bool = True, report: bool = False) -> bytes:
        started = time.perf_counter()
        try:
            return self._invoke_command(selector, args, timeout=timeout, check=check, report=report)
        finally:
            if self.command_timings is not None:
                operation = ' '.join(args[:4]) if args[:2] == ['shell', 'dumpsys'] else ' '.join(args[:3])
                if args[:3] == ['shell', 'content', 'call'] and '--method' in args:
                    operation = 'bridge.' + args[args.index('--method')+1]
                self.command_timings.append(dict(operation=operation, elapsedMs=round((time.perf_counter()-started)*1000, 3)))

    def _invoke_command(self, selector: list[str], args: list[str], *, timeout: float | None = None, check: bool = True, report: bool = False) -> bytes:
        argv = [self.path, *selector, *args]
        try:
            proc = self.runner(argv, shell=False, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout or self.timeout)
        except subprocess.TimeoutExpired:
            raise ControllerError("ADB_TIMEOUT", "ADB operation timed out") from None
        except OSError:
            raise ControllerError("ADB_START_FAILED", "Could not launch configured adb") from None
        if check and proc.returncode:
            # Do not echo command arguments or arbitrary device data (may contain secrets).
            raise ControllerError("ADB_FAILED", f"ADB exited with status {proc.returncode}")
        if report:
            # Fixed classes only: device stderr may contain private UI content.
            stderr = proc.stderr or b""
            category = ("null-root" if b"null root node" in stderr.lower() else
                        "secure-window" if re.search(rb'flag_secure|secure[ -]window', stderr, re.I) else
                        "error" if stderr.strip() else "none")
            return {"stdout": proc.stdout, "returncode": proc.returncode, "stderrClass": category}
        return proc.stdout

    @staticmethod
    def _remaining(deadline: float, cap: float | None = None) -> float:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise ControllerError("ADB_TIMEOUT", "ADB operation deadline expired before dispatch; no retry performed")
        return min(remaining, cap) if cap is not None else remaining

    def uses_recovered_transport(self, serial: str) -> bool:
        return serial in self._transports

    def _matches_identity(self, transport: str, serial: str, deadline: float) -> bool:
        # Shell properties are an identity guard for an already authorized USB
        # device, not authentication against a malicious/spoofed Android device.
        try:
            return all(self._invoke(["-t", transport], ["shell", "getprop", prop], timeout=self._remaining(deadline, 2)).decode("utf-8", errors="replace").strip() == serial
                       for prop in ("ro.serialno", "ro.boot.serialno"))
        except ControllerError:
            return False

    def _recover_transport(self, serial: str, deadline: float) -> str:
        raw = self._invoke([], ["devices", "-l"], timeout=self._remaining(deadline, 3)).decode("utf-8", errors="replace")
        # Only recover the exact captured failure, never select an arbitrary
        # connected device, unauthorized device, or a differently named serial.
        candidates = []
        for line in raw.splitlines():
            match = re.fullmatch(r"\s*\(no serial number\)\s+device\s+(.+?)\s*", line)
            if match:
                tid = re.search(r"(?:^|\s)transport_id:([1-9][0-9]*)(?:\s|$)", match.group(1))
                if tid and tid.group(1) not in candidates:
                    candidates.append(tid.group(1))
        if len(candidates) > 4:
            raise ControllerError("DEVICE_IDENTITY_AMBIGUOUS", "Too many anonymous USB transports; select the bound phone physically")
        matches = [tid for tid in candidates if self._matches_identity(tid, serial, deadline)]
        if len(matches) != 1:
            code = "DEVICE_IDENTITY_AMBIGUOUS" if matches else "DEVICE_NOT_CONNECTED"
            raise ControllerError(code, "No unique authorized USB transport matches both identity properties of the bound phone")
        self._transports[serial] = matches[0]
        return matches[0]

    def run(self, serial: str | None, args: list[str], *, timeout: float | None = None, check: bool = True, report: bool = False) -> bytes:
        if serial is None:
            return self._invoke([], args, timeout=timeout, check=check, report=report)
        serial = require_serial(serial)
        deadline = time.monotonic() + (timeout if timeout is not None else self.timeout)
        if args == ["get-state"]:
            # Only this read-only preflight may try a second addressing mode.
            # Each new preflight prefers the original serial after USB replug.
            self._transports.pop(serial, None)
            try:
                state = self._invoke(["-s", serial], args, timeout=self._remaining(deadline), check=True)
                if state.strip() == b"device":
                    return state
            except ControllerError as error:
                if error.code not in {"ADB_FAILED", "ADB_TIMEOUT"}:
                    raise
            tid = self._recover_transport(serial, deadline)
            return self._invoke(["-t", tid], args, timeout=self._remaining(deadline), check=check)
        tid = self._transports.get(serial)
        if tid and not self._matches_identity(tid, serial, deadline):
            self._transports.pop(serial, None)
            raise ControllerError("DEVICE_IDENTITY_CHANGED", "USB transport identity changed; action not dispatched; observe again before continuing")
        try:
            if tid:
                # Pin identity check and command to ONE remote shell connection.
                # A server restart can reuse transport IDs between adb clients.
                quoted_serial = shlex.quote(serial)
                guard = (f'if [ "$(getprop ro.serialno)" != {quoted_serial} ] || '
                         f'[ "$(getprop ro.boot.serialno)" != {quoted_serial} ]; then exit 97; fi\nexec ')
                if args[:1] == ["shell"]:
                    args = ["shell", guard + " ".join(args[1:])]
                elif args[:1] == ["exec-out"]:
                    command = "sh -c " + shlex.quote(args[3]) if len(args) == 4 and args[1:3] == ["sh", "-c"] else " ".join(args[1:])
                    args = ["exec-out", "sh", "-c", guard + command]
                else:
                    # install/forward cannot carry a same-session identity guard.
                    raise ControllerError("DEVICE_RECOVERY_UNSUPPORTED", "This operation requires the phone's normal USB serial; reconnect the cable; no command dispatched")
            return self._invoke(["-t", tid] if tid else ["-s", serial], args, timeout=self._remaining(deadline), check=check, report=report)
        except ControllerError:
            # An action can have succeeded before the error. Never replay it,
            # including after reconnect; the caller must re-observe next cycle.
            self._transports.pop(serial, None)
            raise

    def text(self, serial: str | None, args: list[str], **kwargs) -> str:
        return self.run(serial, args, **kwargs).decode("utf-8", errors="replace")


class Controller:
    def __init__(self, adb: Adb | None = None, sensitive_packages: set[str] | None = None):
        self.adb = adb or Adb()
        self.sensitive = DEFAULT_SENSITIVE | (sensitive_packages or set())
        from collections import OrderedDict
        self._screen_cache = OrderedDict()
        self._uia_cooldown = {}
        self._target_requests = OrderedDict()
        self._foreground_activity = {}
        self._frame_stream = None
        self._last_capture_request = 0
        self._stream_retry_after = 0
        self._hw_stream_retry_after = 0
        self._ui_sockets = {}
        self._ui_socket_retry_after = {}
        self._ui_events = {}
        import atexit
        atexit.register(self._cleanup_channels)

    def _cleanup_channels(self):
        self.stop_frames()
        self.stop_ui_sockets()

    def stop_ui_sockets(self, serial: str | None = None):
        keys = [serial] if serial is not None else list(self._ui_sockets.keys())
        for key in keys:
            client = self._ui_sockets.pop(key, None)
            if client:
                try:
                    client.close()
                except Exception:
                    pass

    def _handle_ui_socket_event(self, serial: str, evt: dict):
        self._ui_events[serial] = evt
        event_kind = evt.get("event")
        if event_kind == "screen-off":
            self.stop_frames()
            return
        if event_kind == "ui-change":
            pkg = evt.get("package") or ""
            if pkg and pkg in self.sensitive:
                self.stop_frames()

    def _get_ui_socket(self, serial: str):
        # Only use persistent forwarded sockets against real production adb; test fixtures stay deterministic.
        if not (isinstance(self.adb, Adb) and self.adb.runner is subprocess.run):
            return None
        existing = self._ui_sockets.get(serial)
        if existing and existing.alive:
            return existing
        if existing:
            self.stop_ui_sockets(serial)
        now = time.monotonic()
        if now < self._ui_socket_retry_after.get(serial, 0):
            return None
        try:
            info = self._device_bridge_content_call(serial, "ui_socket_info", {}, 2.5)
            socket_name = info.get("socketName")
            token = info.get("token")
            if info.get("status") != "completed" or not isinstance(socket_name, str) or not isinstance(token, str):
                self._ui_socket_retry_after[serial] = now + 120.0
                return None
            from ui_socket import UiSocketClient
            client = UiSocketClient(
                self.adb,
                serial,
                socket_name,
                token,
                on_event=lambda evt: self._handle_ui_socket_event(serial, evt),
            )
            self._ui_sockets[serial] = client
            return client
        except Exception:
            self._ui_socket_retry_after[serial] = now + 30.0
            return None

    def stop_frames(self):
        if self._frame_stream:
            self._frame_stream.close()
            self._frame_stream = None
        self._last_capture_request = 0

    def devices(self) -> list[dict]:
        raw = self.adb.text(None, ["devices", "-l"])
        result = []
        for line in raw.splitlines():
            if not line.strip() or line.startswith("List of devices") or line.startswith("*"):
                continue
            parts = line.split()
            if len(parts) >= 2 and SERIAL.fullmatch(parts[0]):
                extra = dict(piece.split(":", 1) for piece in parts[2:] if ":" in piece)
                result.append({"serial": parts[0], "state": parts[1], "connected": parts[1] == "device", "model": extra.get("model", ""), "product": extra.get("product", "")})
        return result

    def ensure(self, serial: str):
        if self.adb.text(serial, ["get-state"]).strip() != "device":
            raise ControllerError("DEVICE_NOT_CONNECTED", "Requested device is not online/authorized")

    def foreground(self, serial: str) -> str:
        raw = self.adb.text(serial, ["shell", "dumpsys", "activity", "activities"])
        match = re.search(r"(?:mResumedActivity|topResumedActivity|ResumedActivity)[^\n]*?\s([A-Za-z][A-Za-z0-9_.]*)/([A-Za-z0-9_.$]+)", raw)
        if not match:
            self._foreground_activity.pop(serial, None)
            raise ControllerError("FOREGROUND_UNKNOWN", "Cannot reliably determine foreground package; observation denied")
        self._foreground_activity[serial] = match.group(1) + '/' + match.group(2)
        return match.group(1)

    def _allowed_foreground(self, serial: str, additional: set[str] | None = None, allowed_sensitive: set[str] | None = None) -> str:
        self.require_unlocked(serial)
        current = self.foreground(serial)
        if current in (self.sensitive | (additional or set())) - (allowed_sensitive or set()):
            raise ControllerError("SENSITIVE_SCREEN", "Observation denied for sensitive foreground package")
        return current

    def require_unlocked(self, serial: str):
        policy = self.adb.text(serial, ["shell", "dumpsys", "window", "policy"])
        states = re.findall(r"(?:\bshowing|\bmIsShowing|\bisStatusBarKeyguard)\s*=\s*([^\s,}]+)", policy)
        if "true" in states:
            raise ControllerError("LOCKED_SCREEN", "Device is locked; unlock physically before observation or execution")
        if not states or any(state != "false" for state in states):
            raise ControllerError("LOCK_STATE_UNKNOWN", "Cannot positively verify unlocked state; observation and execution denied")

    def _keyguard_state(self, serial: str, deadline: float) -> dict:
        # isDeviceSecure is scoped to the provider's user. Only the owner user
        # may be foreground, on both sides of an explicitly owner-scoped query.
        def require_owner():
            if self.adb.text(serial, ["shell", "am", "get-current-user"], timeout=Adb._remaining(deadline, 3)).strip() != "0":
                raise ControllerError("OWNER_NOT_FOREGROUND", "Safe preparation requires the owner user in the foreground")

        require_owner()
        raw = self.adb.text(serial, ["shell", "content", "call", "--user", "0", "--uri", GESTURE_PROVIDER_URI, "--method", "keyguard_state"], timeout=Adb._remaining(deadline, 4))
        require_owner()
        match = re.fullmatch(r"\s*(?:Result:\s*)?Bundle\[\{result_b64=([A-Za-z0-9_=-]+)\}\]\s*", raw)
        if not match:
            raise ControllerError("KEYGUARD_STATE_UNAVAILABLE", "Positive keyguard evidence requires the updated phone bridge")
        try:
            state = json.loads(base64.b64decode(match.group(1), altchars=b"-_", validate=True).decode("utf-8"))
        except (ValueError, UnicodeError):
            raise ControllerError("KEYGUARD_STATE_UNAVAILABLE", "Invalid keyguard evidence") from None
        if (not isinstance(state, dict) or state.get("status") != "completed"
                or state.get("ownerUser") is not True
                or any(type(state.get(key)) is not bool for key in ("deviceSecure", "keyguardSecure", "keyguardLocked", "interactive"))):
            raise ControllerError("KEYGUARD_STATE_UNAVAILABLE", "Incomplete keyguard evidence")
        return state

    def prepare_device(self, serial: str, allow_insecure_unlock: bool) -> dict:
        """Wake only; optionally dismiss an affirmatively credential-free lock.

        No action is replayed after uncertain ADB completion. The regular
        observe/execute lock checks remain independent of this preparation.
        """
        serial = require_serial(serial)
        if type(allow_insecure_unlock) is not bool:
            raise ControllerError("INVALID_PARAMS", "allowInsecureUnlock must be boolean")
        woke = dismissed = False
        deadline = time.monotonic() + 20

        def outcome(ready: bool, reason: str) -> dict:
            return {"ready": ready, "woke": woke, "dismissed": dismissed, "reason": reason}

        def poll(predicate):
            for attempt in range(3):
                if attempt:
                    time.sleep(0.2)
                state = self._keyguard_state(serial, deadline)
                if predicate(state):
                    return state
            return state

        try:
            # get-state retains the 0.2.2 identity-guarded -t fallback while
            # sharing preparation's total deadline (including all read probes).
            if self.adb.text(serial, ["get-state"], timeout=Adb._remaining(deadline, 5)).strip() != "device":
                raise ControllerError("DEVICE_NOT_CONNECTED", "Requested device is not online/authorized")
            state = self._keyguard_state(serial, deadline)
            if not state["interactive"]:
                self.adb.run(serial, ["shell", "input", "keyevent", "KEYCODE_WAKEUP"], timeout=Adb._remaining(deadline, 4))
                state = poll(lambda value: value["interactive"])
                woke = state["interactive"]
                if not woke:
                    return outcome(False, "wake_not_confirmed")
            if not state["keyguardLocked"]:
                return outcome(True, "ready")
            if not allow_insecure_unlock:
                return outcome(False, "insecure_unlock_not_allowed")
            if state["deviceSecure"] or state["keyguardSecure"]:
                return outcome(False, "secure_keyguard")
            # Re-read immediately before the ONE fixed dismissal command. A
            # policy dump, absent field, or user consent is NOT insecure evidence.
            state = self._keyguard_state(serial, deadline)
            if not state["interactive"]:
                return outcome(False, "wake_not_confirmed")
            if not state["keyguardLocked"]:
                return outcome(True, "ready")
            if state["deviceSecure"] or state["keyguardSecure"]:
                return outcome(False, "secure_keyguard")
            # Pin the owner-foreground check to the dismissal's shell session,
            # just as Adb.run pins recovered transports to device identity.
            owner_guard = 'if [ "$(am get-current-user)" != 0 ]; then exit 96; fi\nexec wm dismiss-keyguard'
            response = self.adb.text(serial, ["shell", "sh", "-c", shlex.quote(owner_guard)], timeout=Adb._remaining(deadline, 4))
            if re.search(r"(?:error|exception|denied|failed)", response, re.I):
                return outcome(False, "dismiss_not_confirmed")
            state = poll(lambda value: not value["keyguardLocked"])
            dismissed = not state["keyguardLocked"]
            if not dismissed:
                return outcome(False, "dismiss_not_confirmed")
            return outcome(state["interactive"], "ready" if state["interactive"] else "wake_not_confirmed")
        except ControllerError as error:
            return outcome(False, error.code.lower())

    def status(self, serial: str) -> dict:
        self.ensure(serial)
        # Foreground is checked before any potential UI/screenshot capture.
        current = self.foreground(serial)
        battery = self.adb.text(serial, ["shell", "dumpsys", "battery"])
        level = re.search(r"^\s*level:\s*(\d+)", battery, re.M)
        temperature = re.search(r"^\s*temperature:\s*(-?\d+)", battery, re.M)
        size = self.adb.text(serial, ["shell", "wm", "size"])
        sizes = re.findall(r"(?:Physical|Override) size:\s*(\d+)x(\d+)", size)
        width, height = (map(int, sizes[-1]) if sizes else (None, None))
        # wm size is natural-orientation geometry. Rotation may swap dimensions.
        display = self.adb.text(serial, ["shell", "dumpsys", "display"])
        rotation = re.search(r"(?:mCurrentOrientation|mRotation)\s*=\s*(\d+)", display)
        if rotation and int(rotation.group(1)) in (1, 3) and width and height:
            width, height = height, width
        bridge_path = self.adb.text(serial, ["shell", "pm", "path", VOICE_BRIDGE_PACKAGE])
        enabled_services = self.adb.text(serial, ["shell", "settings", "get", "secure", "enabled_accessibility_services"])
        service_enabled = any(
            component.strip().lower().startswith(VOICE_BRIDGE_PACKAGE.lower() + "/")
            and GESTURE_SERVICE.lower().split(".")[-1] in component.strip().lower()
            for component in enabled_services.split(":")
        )
        gesture_control = {
            "installed": any(line.startswith("package:") for line in bridge_path.splitlines()),
            "enabled": service_enabled,
        }
        return {"serial": serial, "connected": True, "package": current, "battery": int(level.group(1)) if level else None, "temperature": int(temperature.group(1)) / 10 if temperature else None, "width": width, "height": height, "rotation": int(rotation.group(1))*90 if rotation and int(rotation.group(1)) in range(4) else None, "gestureControl": gesture_control}

    def apps(self, serial: str) -> list[dict]:
        self.ensure(serial)
        raw = self.adb.text(serial, ["shell", "pm", "list", "packages", "-3"])
        packages = [line[8:] for line in raw.splitlines() if line.startswith("package:") and PACKAGE.fullmatch(line[8:])]
        items = []
        for start in range(0, len(packages), 200):
            batch = packages[start:start+200]
            result = self._device_bridge(serial, 'app_labels', {'packages': batch}, 8)
            rows = result.get('items')
            if result.get('status') != 'completed' or not isinstance(rows, list) or len(rows) != len(batch):
                raise ControllerError('PHONE_BRIDGE_UPDATE_REQUIRED', 'Phone bridge application labels unavailable; update the installed bridge')
            for name, row in zip(batch, rows):
                if not isinstance(row, dict) or row.get('package') != name or not isinstance(row.get('label'), str) or not 0 < len(row['label']) <= 512 or row.get('labelStatus') not in {'available', 'unavailable'}:
                    raise ControllerError('INVALID_APP_CATALOG', 'Invalid application label metadata')
                items.append(row)
        return items

    def install_phone_bridge(self, serial: str) -> dict:
        self.ensure(serial)
        raw_path = os.environ.get(VOICE_BRIDGE_APK_ENV, "")
        apk = Path(raw_path)
        if not raw_path or not apk.is_absolute() or not apk.is_file():
            raise ControllerError("PHONE_BRIDGE_APK_NOT_FOUND", "The bundled Phone Life phone bridge APK is unavailable")
        self.adb.run(serial, ["install", "-r", str(apk.resolve())], timeout=120)
        self.ensure(serial)
        installed = self.adb.text(serial, ["shell", "pm", "path", VOICE_BRIDGE_PACKAGE])
        if not any(line.startswith("package:") for line in installed.splitlines()):
            raise ControllerError("PHONE_BRIDGE_INSTALL_FAILED", "ADB completed but the bundled phone bridge package was not found")
        return {"package": VOICE_BRIDGE_PACKAGE, "installed": True}

    def install_voice_bridge(self, serial: str) -> dict:
        return self.install_phone_bridge(serial)

    def observe(self, serial: str, include_screenshot: bool = False, additional: set[str] | None = None, allowed_sensitive: set[str] | None = None, *, perception=None, free_roam=False, data_consent=None, post_action=False, baseline_visual_sha=None, flash_scan_since_ms=None) -> dict:
        from screen_observation import observe
        return observe(self, serial, include_screenshot, additional, allowed_sensitive,
                       perception=perception, free_roam=free_roam, data_consent=data_consent,
                       post_action=post_action, baseline_visual_sha=baseline_visual_sha,
                       flash_scan_since_ms=flash_scan_since_ms)

    def _portal_input(self, serial: str, text: str, *, clear: bool = False) -> bool:
        # Anonymous transport recovery cannot safely pin an HTTP forward to the
        # checked device. Choose the existing guarded Accessibility path BEFORE
        # sending any text or reading a Portal token (not a retry/fallback after input).
        if isinstance(self.adb, Adb) and self.adb.uses_recovered_transport(serial):
            return False
        # Do not install, enable, or switch the input method automatically.
        ime = self.adb.text(serial, ["shell", "settings", "get", "secure", "default_input_method"]).strip()
        if ime not in {"com.mobilerun.portal/.input.MobilerunKeyboardIME", "com.mobilerun.portal/com.mobilerun.portal.input.MobilerunKeyboardIME"}:
            return False
        encoded = base64.b64encode(text.encode("utf-8")).decode("ascii")
        # Android content insert does not reliably print a semantic result. Use
        # the documented authenticated HTTP endpoint through a serial-scoped ADB
        # forward, rather than falsely treating an empty CLI exit as success.
        raw = self.adb.text(serial, ["shell", "content", "query", "--uri", "content://com.mobilerun.portal/auth_token"])
        match = re.search(r'"result"\s*:\s*"([A-Za-z0-9_.-]{16,512})"', raw)
        if not match:
            raise ControllerError("PORTAL_AUTH_UNAVAILABLE", "Portal token response could not be parsed; no action attempted")
        port_raw = self.adb.text(serial, ["forward", "tcp:0", "tcp:8080"]).strip()
        if not port_raw.isdigit() or not 1 <= int(port_raw) <= 65535:
            raise ControllerError("PORTAL_FORWARD_FAILED", "ADB did not allocate a valid loopback forward")
        try:
            body = urllib.parse.urlencode({"base64_text": encoded, "clear": "true" if clear else "false"}).encode("ascii")
            req = urllib.request.Request(f"http://127.0.0.1:{port_raw}/keyboard/input", data=body,
                headers={"Authorization": "Bearer " + match.group(1), "Content-Type": "application/x-www-form-urlencoded"}, method="POST")
            # Disable ambient proxy settings and redirects: token stays on loopback.
            class NoRedirect(urllib.request.HTTPRedirectHandler):
                def redirect_request(self, req, fp, code, msg, headers, newurl):
                    return None
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
            try:
                with opener.open(req, timeout=10) as reply:
                    payload = reply.read(65537)
                if len(payload) > 65536:
                    raise ValueError("oversized response")
                result = json.loads(payload)
            except (OSError, ValueError, urllib.error.URLError):
                raise ControllerError("PORTAL_INPUT_UNCERTAIN", "Portal HTTP acknowledgement unavailable; action may have occurred, do not automatically retry") from None
            if not isinstance(result, dict) or result.get("status") != "success":
                raise ControllerError("PORTAL_INPUT_FAILED", "Portal rejected input; no fallback or retry performed")
        finally:
            try:
                self.adb.run(serial, ["forward", "--remove", f"tcp:{port_raw}"], timeout=5)
            except ControllerError:
                raise ControllerError("PORTAL_CLEANUP_FAILED", "Could not remove the specific Portal forward; action may have occurred") from None
        return True

    _UI_SOCKET_METHODS = frozenset({
        "ui_capabilities", "ui_snapshot", "ui_click", "ui_cancel", "ui_screenshot", "ui_screenshot_read",
    })

    def _device_bridge(self, serial: str, method: str, payload: dict, timeout: float) -> dict:
        if method in self._UI_SOCKET_METHODS:
            client = self._get_ui_socket(serial)
            if client is not None:
                try:
                    result = client.call(method, payload, timeout=timeout)
                    if isinstance(result, dict) and isinstance(result.get("status"), str):
                        return result
                except Exception:
                    self.stop_ui_sockets(serial)
                    self._ui_socket_retry_after[serial] = time.monotonic() + 15.0
        return self._device_bridge_content_call(serial, method, payload, timeout)

    def _device_bridge_content_call(self, serial: str, method: str, payload: dict, timeout: float) -> dict:
        encoded = base64.urlsafe_b64encode(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).decode("ascii")
        raw = self.adb.text(serial, ["shell", "content", "call", "--uri", GESTURE_PROVIDER_URI, "--method", method, "--arg", encoded], timeout=timeout)
        match = re.search(r"result_b64=([A-Za-z0-9_=-]+)", raw)
        if not match:
            installed = self.adb.text(serial, ["shell", "pm", "path", VOICE_BRIDGE_PACKAGE])
            if not any(line.startswith("package:") for line in installed.splitlines()):
                raise ControllerError("PHONE_BRIDGE_UNAVAILABLE", "Phone bridge provider is unavailable")
            if "No content provider" in raw or "Could not find provider" in raw:
                raise ControllerError("PHONE_BRIDGE_UNAVAILABLE", "Phone bridge provider is unavailable")
            if "gesture_status=unsupported" in raw:
                raise ControllerError("PHONE_BRIDGE_UPDATE_REQUIRED", "The installed Phone Life bridge predates direct device actions; update the APK")
            raise ControllerError("PHONE_BRIDGE_RESULT_UNAVAILABLE", "Phone bridge returned no completion result; action may have occurred, do not automatically retry")
        try:
            result = json.loads(base64.urlsafe_b64decode(match.group(1)).decode("utf-8"))
        except (ValueError, UnicodeError):
            raise ControllerError("PHONE_BRIDGE_RESULT_UNAVAILABLE", "Invalid phone bridge result; do not automatically retry") from None
        if not isinstance(result, dict) or not isinstance(result.get("status"), str):
            raise ControllerError("PHONE_BRIDGE_RESULT_UNAVAILABLE", "Invalid phone bridge result; do not automatically retry")
        return result

    def bridge_rpc(self, method: str, serial: str, params: dict) -> dict:
        """Shell-only phone module. Never grants OS access, auto-clicks consent or retries capture."""
        payload, timeout = {}, 8
        native = {"bridge-status": "bridge_status", "bridge-config": "bridge_config", "bridge-notifications": "bridge_notifications",
                  "capture-audio": "capture_audio", "capture-control": "capture_control", "tts-export": "tts_export", "tts-read": "tts_read"}
        if method == "bridge-settings":
            page = params.get("page")
            if page not in {"notifications", "capture"}:
                raise ControllerError("INVALID_PARAMS", "page must be notifications or capture")
            self.ensure(serial)
            self.require_unlocked(serial)
            opened = self.adb.text(serial, ["shell", "am", "start", "-W", "-n", VOICE_BRIDGE_PACKAGE + "/.BridgeSettingsActivity", "--es", "page", page], timeout=15)
            if re.search(r"(?:^|\n)\s*(?:Error:|Error type|Exception)", opened):
                raise ControllerError("PHONE_BRIDGE_UPDATE_REQUIRED", "Updated phone settings activity is unavailable")
            return {"opened": True, "page": page, "authorizationGranted": False, "requiresHumanConsent": True}
        if method == "bridge-config":
            enabled = params.get("notificationsEnabled")
            if type(enabled) is not bool:
                raise ControllerError("INVALID_PARAMS", "notificationsEnabled must be boolean; this does not grant Android notification access")
            from bridge_protocol import notification_sources
            try:
                sources = notification_sources(params.get("notificationsPackages", ["com.tencent.mobileqq", "com.tencent.mm"]))
            except (ValueError, TypeError):
                raise ControllerError("INVALID_PARAMS", "notificationsPackages must be all or a bounded, non-sensitive package list") from None
            payload = {"notificationsEnabled": enabled, "notificationsPackages": sources}
        elif method == "bridge-notifications":
            payload = {"after": integer(params.get("after", 0), "after", 0, 9007199254740991), "limit": integer(params.get("limit", 50), "limit", 1, 100)}
        elif method == "capture-audio":
            payload = {"duration": integer(params.get("duration"), "duration", 1000, 20000)}
            if "package" in params:
                payload["package"] = package_name(params["package"])
            timeout = payload["duration"] / 1000 + 10
        elif method == "capture-control":
            action = params.get("action")
            if action not in {"pause", "resume", "revoke"}:
                raise ControllerError("INVALID_PARAMS", "capture control action must be pause, resume or revoke")
            payload = {"action": action}
        elif method == "tts-export":
            text = params.get("text")
            if not isinstance(text, str) or not text.strip() or len(text.encode("utf-16-le")) // 2 > 1000:
                raise ControllerError("INVALID_PARAMS", "tts-export text must be nonempty and at most 1000 UTF-16 code units")
            payload, timeout = {"text": text}, 128
        elif method == "tts-read":
            audio_id = params.get("audioId")
            if not isinstance(audio_id, str) or not re.fullmatch(r"[a-f0-9]{32}\.wav", audio_id):
                raise ControllerError("INVALID_PARAMS", "audioId must be a phone-generated opaque WAV id")
            payload = {"audioId": audio_id, "offset": integer(params.get("offset", 0), "offset", 0, 8 * 1024 * 1024), "count": integer(params.get("count", 32768), "count", 1, 32768)}
        elif method != "bridge-status":
            raise ControllerError("UNKNOWN_METHOD", "Unknown bridge method")
        self.ensure(serial)
        if method in {"capture-audio", "tts-export"}:
            self.require_unlocked(serial)
        if method == "capture-audio":
            foreground = self._allowed_foreground(serial)
            if "package" in payload and payload["package"] != foreground:
                raise ControllerError("SCREEN_CHANGED", "Capture package must match the foreground playback app at start")
            if foreground == VOICE_BRIDGE_PACKAGE:
                raise ControllerError("INVALID_PARAMS", "Return to the intended playback app before capture")
            payload["package"] = foreground
        result = self._device_bridge(serial, native[method], payload, timeout)
        if result["status"] == "unsupported":
            raise ControllerError("PHONE_BRIDGE_UPDATE_REQUIRED", "Installed phone bridge lacks this module; update the unified APK")
        try:
            from bridge_protocol import validate_bridge_result
            return validate_bridge_result(method, result, payload)
        except (ValueError, TypeError, KeyError):
            raise ControllerError("PHONE_BRIDGE_INVALID_RESULT", "Phone bridge returned an invalid bounded result; do not automatically retry") from None

    def _accessibility_input(self, serial: str, text: str, target: dict) -> bool:
        try:
            result = self._device_bridge(serial, "set_text", {
                "text": text, "package": target["package"], "resourceId": target["resourceId"], "bounds": target["bounds"],
            }, 8)
        except ControllerError as exc:
            if exc.code in {"PHONE_BRIDGE_UNAVAILABLE", "PHONE_BRIDGE_UPDATE_REQUIRED"}:
                return False
            raise
        status = result["status"]
        if status == "accessibility_disabled":
            return False
        if status != "completed":
            raise ControllerError("INPUT_" + status.upper(), "Focused accessibility input did not complete; no fallback or automatic retry performed")
        return True

    def execute(self, serial: str, action: Any, allowed_sensitive: set[str] | None = None) -> dict:
        if not isinstance(action, dict):
            raise ControllerError("INVALID_PARAMS", "action must be an object")
        kind = action.get("kind")
        if kind == "speak":
            text = action.get("text")
            if not isinstance(text, str) or not text.strip() or len(text.encode("utf-16-le")) // 2 > 4000:
                raise ControllerError("INVALID_PARAMS", "speak text must be nonempty and at most 4000 UTF-16 code units")
            self.ensure(serial)
            self.require_unlocked(serial)
            result = self._device_bridge(serial, "speak", {"text": text}, 128)
            if result["status"] != "completed":
                raise ControllerError("SPEAK_" + result["status"].upper(), "Offline system speech did not complete; check installed local TTS voices; do not automatically retry")
            return {"performed": True, "kind": kind, "transport": "android-offline-tts", "acknowledged": True, "completed": True, "verified": False}
        elif kind == "listen":
            duration = integer(action.get("duration"), "duration", 1000, 20000)
            self.ensure(serial)
            self.require_unlocked(serial)
            # The shell brings the visible Activity forward; provider/Activity
            # background-launch exemptions and exported command intents are unnecessary.
            started = self.adb.text(serial, ["shell", "am", "start", "-W", "--activity-single-top", "-n", VOICE_BRIDGE_PACKAGE + "/.MainActivity"], timeout=15)
            if re.search(r"(?:^|\n)\s*(?:Error:|Error type|Exception)", started):
                raise ControllerError("PHONE_BRIDGE_UNAVAILABLE", "Install the updated Phone Life bridge and grant microphone permission in its foreground UI")
            result = self._device_bridge(serial, "listen", {"duration": duration}, 100)
            if result["status"] != "completed":
                raise ControllerError("LISTEN_" + result["status"].upper(), "One-shot local recognition did not complete; check microphone permission and the bundled Vosk model status; no network transcription was attempted")
            transcript = result.get("transcript")
            if not isinstance(transcript, str) or not transcript.strip():
                raise ControllerError("LISTEN_NO_MATCH", "Recognition returned no utterance")
            return {"performed": True, "kind": kind, "transport": "android-vosk-offline-asr", "acknowledged": True, "completed": True, "transcript": transcript, "verified": False}
        elif kind == "open_url":
            url = action.get("url")
            if not isinstance(url, str) or not url or len(url) > 8192 or any(ord(c) <= 32 or ord(c) == 127 for c in url):
                raise ControllerError("INVALID_PARAMS", "url must be an http, https or market URI without whitespace/control characters, up to 8192 characters")
            try:
                parsed = urllib.parse.urlsplit(url)
                valid = parsed.scheme.lower() in {"http", "https", "market"} and bool(parsed.hostname) and not parsed.username and not parsed.password
                parsed.port  # Reject malformed ports before invoking Android.
            except ValueError:
                valid = False
            if not valid:
                raise ControllerError("INVALID_PARAMS", "Only absolute http, https and market URIs without embedded credentials are supported")
            self.ensure(serial)
            self.require_unlocked(serial)
            # adb shell joins argv. Quote the entire URI for Android's POSIX shell
            # so &, quotes, query values and fragments cannot become shell syntax.
            opened = self.adb.text(serial, ["shell", "am", "start", "-W", "-a", "android.intent.action.VIEW", "-d", shlex.quote(url)], timeout=15)
            if re.search(r"(?:^|\n)\s*(?:Error:|Error type|Exception)", opened):
                raise ControllerError("OPEN_URL_FAILED", "Android could not resolve/open this URI; install a suitable browser or market app")
            return {"performed": True, "kind": kind, "transport": "adb-activity-view", "acknowledged": True, "verified": False}
        elif kind == "launch":
            package = package_name(action.get("package"))
            close_pkg_raw = action.get("closePackage")
            close_pkg = (
                package_name(close_pkg_raw)
                if isinstance(close_pkg_raw, str) and close_pkg_raw.strip()
                else None
            )
            if close_pkg and close_pkg != package and not _is_forbidden_force_stop(close_pkg):
                try:
                    self.ensure(serial)
                    self.require_unlocked(serial)
                except ControllerError as error:
                    error.dispatched = False
                    raise
                self.adb.run(serial, ["shell", "am", "force-stop", close_pkg], timeout=8)
                time.sleep(0.2)
                self.adb.run(serial, ["shell", "monkey", "-p", package, "-c", "android.intent.category.LAUNCHER", "1"], timeout=10)
                return {
                    "performed": True,
                    "kind": kind,
                    "package": package,
                    "closedPackage": close_pkg,
                    "transport": "adb",
                    "acknowledged": True,
                    "verified": False,
                }
            args = ["shell", "monkey", "-p", package, "-c", "android.intent.category.LAUNCHER", "1"]
        elif kind == "tap":
            args = ["shell", "input", "tap", str(integer(action.get("x"), "x")), str(integer(action.get("y"), "y"))]
        elif kind == "double_tap":
            x = str(integer(action.get("x"), "x", 0, 20000))
            y = str(integer(action.get("y"), "y", 0, 20000))
            interval_ms = integer(action.get("intervalMs", 95), "intervalMs", 60, 250)
            self.ensure(serial)
            self.require_unlocked(serial)
            self.adb.run(serial, ["shell", f"input tap {x} {y}; sleep {interval_ms / 1000.0:.3f}; input tap {x} {y}"], timeout=8)
            return {"performed": True, "kind": kind, "transport": "adb", "acknowledged": True, "verified": False}
        elif kind == "hide_keyboard":
            self.ensure(serial)
            self.require_unlocked(serial)
            im_raw = self.adb.text(serial, ["shell", "dumpsys", "input_method"], timeout=3)
            shown = bool(re.search(r'\bmInputShown\s*=\s*true\b', im_raw))
            if not shown:
                return {"performed": False, "kind": kind, "keyboardWasVisible": False, "dismissed": False, "acknowledged": True, "verified": True}
            # Try ESCAPE first? On Android IMEs, BACK (4) reliably closes the soft keyboard without exiting when mInputShown=true.
            self.adb.run(serial, ["shell", "input", "keyevent", "4"], timeout=5)
            return {"performed": True, "kind": kind, "keyboardWasVisible": True, "dismissed": True, "transport": "adb", "acknowledged": True, "verified": False}
        elif kind == "relaunch":
            package = package_name(action.get("package"))
            if _is_forbidden_force_stop(package):
                raise ControllerError("FORBIDDEN_PACKAGE", "Cannot force-stop system or bridge package")
            self.ensure(serial)
            self.require_unlocked(serial)
            self.adb.run(serial, ["shell", "am", "force-stop", package], timeout=8)
            time.sleep(0.35)
            self.adb.run(serial, ["shell", "monkey", "-p", package, "-c", "android.intent.category.LAUNCHER", "1"], timeout=10)
            return {"performed": True, "kind": kind, "package": package, "transport": "adb", "acknowledged": True, "verified": False}
        elif kind == "close_app":
            package = package_name(action.get("package"))
            if _is_forbidden_force_stop(package):
                raise ControllerError("FORBIDDEN_PACKAGE", "Cannot force-stop system or bridge package")
            try:
                self.ensure(serial)
                self.require_unlocked(serial)
            except ControllerError as error:
                error.dispatched = False
                raise
            self.adb.run(serial, ["shell", "am", "force-stop", package], timeout=8)
            return {"performed": True, "kind": kind, "package": package, "transport": "adb", "acknowledged": True, "verified": False}
        elif kind == "clear_text":
            self.ensure(serial)
            self.require_unlocked(serial)
            pkg = self.foreground(serial)
            focus = action.get("focus")
            if isinstance(focus, dict) and "x" in focus and "y" in focus:
                fx = str(integer(focus.get("x"), "x", 0, 20000))
                fy = str(integer(focus.get("y"), "y", 0, 20000))
                self.adb.run(serial, ["shell", "input", "tap", fx, fy], timeout=6)
                time.sleep(0.3)
            cleared = False
            transport = "adb-keycombination"
            target_node_id = action.get("nodeId") if isinstance(action.get("nodeId"), str) else None
            try:
                current = self.observe(serial, False, allowed_sensitive={pkg})
                editors = [
                    n for n in current.get("ui", [])
                    if n.get("editable") and not n.get("password") and n.get("source") != "ime-focus" and isinstance(n.get("id"), str)
                ]
                chosen = next((n for n in editors if target_node_id and n.get("id") == target_node_id), None)
                if chosen is None:
                    focused = [n for n in editors if n.get("focused") is True]
                    if len(focused) == 1:
                        chosen = focused[0]
                    elif len(editors) == 1:
                        chosen = editors[0]
                if chosen is not None and self._accessibility_input(serial, "", chosen):
                    cleared = True
                    transport = "android-accessibility-set-text"
            except Exception:
                pass
            if not cleared:
                # Portal IME native InputConnection clear works reliably on WeChat/Flutter self-drawn editors.
                try:
                    if self._portal_input(serial, "", clear=True):
                        cleared = True
                        transport = "portal-http-clear"
                except Exception:
                    pass
            if not cleared:
                # Universal fallback: Ctrl+A (KEYCODE_CTRL_LEFT=113 + KEYCODE_A=29) followed by DEL (67).
                self.adb.run(serial, ["shell", "input keycombination 113 29; sleep 0.08; input keyevent 67"], timeout=8)
                cleared = True
            return {"performed": cleared, "kind": kind, "transport": transport, "acknowledged": True, "verified": False}
        elif kind == "long_press":
            x = str(integer(action.get("x"), "x", 0, 20000))
            y = str(integer(action.get("y"), "y", 0, 20000))
            duration = str(integer(action.get("duration"), "duration", 500, 3000))
            args = ["shell", "input", "swipe", x, y, x, y, duration]
        elif kind == "swipe":
            args = ["shell", "input", "swipe"] + [str(integer(action.get(k), k)) for k in ("x1", "y1", "x2", "y2")] + [str(integer(action.get("duration", 400), "duration", 1, 10000))]
        elif kind == "key":
            codes = {"back": "4", "home": "3", "enter": "66", "recent": "187", "volume_up": "24", "volume_down": "25", "volume_mute": "164", "backspace": "67", "forward_delete": "112", "power": "26", "dpad_up": "19", "dpad_down": "20", "dpad_left": "21", "dpad_right": "22", "dpad_center": "23", "tab": "61", "space": "62", "escape": "111", "menu": "82", "search": "84", "page_up": "92", "page_down": "93", "media_play_pause": "85", "media_stop": "86", "media_next": "87", "media_previous": "88", "camera": "27"}
            if not isinstance(action.get("key"), str) or action["key"] not in codes:
                raise ControllerError("INVALID_PARAMS", "key must be a supported fixed key name")
            args = ["shell", "input", "keyevent", codes[action["key"]]]
        elif kind == "gesture":
            raw_points = action.get("points")
            if not isinstance(raw_points, list) or not 2 <= len(raw_points) <= 12:
                raise ControllerError("INVALID_PARAMS", "gesture points must contain 2..12 coordinate pairs")
            points = []
            for point in raw_points:
                if not isinstance(point, dict):
                    raise ControllerError("INVALID_PARAMS", "gesture points must contain x/y objects")
                points.append({"x": integer(point.get("x"), "x", 0, 20000), "y": integer(point.get("y"), "y", 0, 20000)})
            duration = integer(action.get("duration"), "duration", 100, 3000)
            self.ensure(serial)
            self.require_unlocked(serial)
            payload = json.dumps({"points": points, "duration": duration}, separators=(",", ":")).encode("utf-8")
            encoded = base64.urlsafe_b64encode(payload).decode("ascii")
            response = self.adb.text(serial, ["shell", "content", "call", "--uri", GESTURE_PROVIDER_URI, "--method", "dispatch", "--arg", encoded], timeout=duration / 1000 + 8)
            match = re.search(r"gesture_status=([a-z_]+)", response)
            if not match:
                raise ControllerError("GESTURE_RESULT_UNAVAILABLE", "Phone Life gesture bridge did not return a result; do not automatically retry")
            status = match.group(1)
            if status == "accessibility_disabled":
                raise ControllerError("GESTURE_ACCESSIBILITY_DISABLED", "Install the Phone Life bridge and enable its gesture service in Android Accessibility settings")
            if status == "completed":
                return {"performed": True, "kind": kind, "transport": "android-accessibility", "acknowledged": True, "verified": False}
            raise ControllerError("GESTURE_" + status.upper(), "Android did not complete the requested continuous gesture")
        elif kind == "pinch_zoom":
            cx = integer(action.get("x"), "x", 0, 20000)
            cy = integer(action.get("y"), "y", 0, 20000)
            scale = action.get("scale")
            if isinstance(scale, bool) or not isinstance(scale, (int, float)) or not 0.25 <= float(scale) <= 4.0 or abs(float(scale) - 1.0) < 0.05:
                raise ControllerError("INVALID_PARAMS", "pinch_zoom scale must be in 0.25..4.0 and differ from 1.0")
            duration = integer(action.get("duration", 450), "duration", 100, 3000)
            if float(scale) > 1.0:
                start_span = 200
                end_span = max(240, min(900, int(round(start_span * float(scale)))))
            else:
                start_span = 680
                end_span = max(120, min(600, int(round(start_span * float(scale)))))
            self.ensure(serial)
            self.require_unlocked(serial)
            res = self._device_bridge(serial, "ui_pinch", {"cx": cx, "cy": cy, "startSpan": start_span, "endSpan": end_span, "duration": duration}, duration / 1000 + 8)
            status = str(res.get("status") or "")
            if status == "completed":
                return {"performed": True, "kind": kind, "transport": "android-accessibility", "acknowledged": True, "verified": False, "scale": float(scale)}
            if status in {"accessibility-disconnected", "accessibility_disabled"}:
                raise ControllerError("GESTURE_ACCESSIBILITY_DISABLED", "Enable the Phone Life accessibility service for pinch_zoom")
            raise ControllerError("PINCH_" + (status.upper() or "FAILED"), "Android did not complete pinch_zoom")
        elif kind == "drag_slider":
            fx = integer(action.get("fromX"), "fromX", 0, 20000)
            fy = integer(action.get("fromY"), "fromY", 0, 20000)
            tx = integer(action.get("toX"), "toX", 0, 20000)
            ty = integer(action.get("toY"), "toY", 0, 20000)
            hold_ms = integer(action.get("holdMs", 150), "holdMs", 0, 1500)
            duration = integer(action.get("duration", 500), "duration", 100, 3000)
            self.ensure(serial)
            self.require_unlocked(serial)
            res = self._device_bridge(serial, "ui_drag", {"fromX": fx, "fromY": fy, "toX": tx, "toY": ty, "holdMs": hold_ms, "duration": duration}, (hold_ms + duration) / 1000 + 8)
            status = str(res.get("status") or "")
            if status == "completed":
                return {"performed": True, "kind": kind, "transport": "android-accessibility", "acknowledged": True, "verified": False}
            if status in {"accessibility-disconnected", "accessibility_disabled"}:
                raise ControllerError("GESTURE_ACCESSIBILITY_DISABLED", "Enable the Phone Life accessibility service for drag_slider")
            raise ControllerError("DRAG_" + (status.upper() or "FAILED"), "Android did not complete drag_slider")
        elif kind == "multi_gesture":
            raw_strokes = action.get("strokes")
            if not isinstance(raw_strokes, list) or not 1 <= len(raw_strokes) <= 5:
                raise ControllerError("INVALID_PARAMS", "multi_gesture strokes must contain 1..5 finger tracks")
            strokes = []
            max_end = 0
            for raw_stroke in raw_strokes:
                if not isinstance(raw_stroke, dict):
                    raise ControllerError("INVALID_PARAMS", "each stroke must be an object")
                raw_pts = raw_stroke.get("points")
                if not isinstance(raw_pts, list) or not 1 <= len(raw_pts) <= 12:
                    raise ControllerError("INVALID_PARAMS", "each stroke points must contain 1..12 coordinate pairs")
                pts = []
                for pt in raw_pts:
                    if not isinstance(pt, dict):
                        raise ControllerError("INVALID_PARAMS", "stroke points must contain x/y objects")
                    pts.append({"x": integer(pt.get("x"), "x", 0, 20000), "y": integer(pt.get("y"), "y", 0, 20000)})
                start_ms = integer(raw_stroke.get("startMs", 0), "startMs", 0, 3000)
                duration = integer(raw_stroke.get("duration"), "duration", 50, 3000)
                if start_ms + duration > 4500:
                    raise ControllerError("INVALID_PARAMS", "stroke startMs + duration must be at most 4500ms")
                max_end = max(max_end, start_ms + duration)
                strokes.append({"points": pts, "startMs": start_ms, "duration": duration})
            self.ensure(serial)
            self.require_unlocked(serial)
            res = self._device_bridge(serial, "ui_multi_gesture", {"strokes": strokes}, max_end / 1000 + 8)
            status = str(res.get("status") or "")
            if status == "completed":
                return {"performed": True, "kind": kind, "transport": "android-accessibility", "acknowledged": True, "verified": False, "strokeCount": len(strokes)}
            if status in {"accessibility-disconnected", "accessibility_disabled"}:
                raise ControllerError("GESTURE_ACCESSIBILITY_DISABLED", "Enable the Phone Life accessibility service for multi_gesture")
            if status == "unsupported":
                raise ControllerError("PHONE_BRIDGE_UPDATE_REQUIRED", "Update the Phone Life voice bridge APK for multi_gesture")
            raise ControllerError("MULTI_GESTURE_" + (status.upper() or "FAILED"), "Android did not complete multi_gesture")
        elif kind == "two_finger_swipe":
            x1 = integer(action.get("x1"), "x1", 0, 20000)
            y1 = integer(action.get("y1"), "y1", 0, 20000)
            x2 = integer(action.get("x2"), "x2", 0, 20000)
            y2 = integer(action.get("y2"), "y2", 0, 20000)
            spread = integer(action.get("spread", 180), "spread", 40, 800)
            duration = integer(action.get("duration", 420), "duration", 100, 3000)
            dx, dy = x2 - x1, y2 - y1
            length = math.hypot(dx, dy)
            if length < 10:
                raise ControllerError("INVALID_PARAMS", "two_finger_swipe start and end must differ by at least 10px")
            nx, ny = -dy / length, dx / length
            half = spread / 2.0
            ox, oy = int(round(nx * half)), int(round(ny * half))
            clamp = lambda v: max(0, min(20000, v))
            strokes = [
                {"points": [{"x": clamp(x1 + ox), "y": clamp(y1 + oy)}, {"x": clamp(x2 + ox), "y": clamp(y2 + oy)}], "startMs": 0, "duration": duration},
                {"points": [{"x": clamp(x1 - ox), "y": clamp(y1 - oy)}, {"x": clamp(x2 - ox), "y": clamp(y2 - oy)}], "startMs": 0, "duration": duration},
            ]
            self.ensure(serial)
            self.require_unlocked(serial)
            res = self._device_bridge(serial, "ui_multi_gesture", {"strokes": strokes}, duration / 1000 + 8)
            status = str(res.get("status") or "")
            if status == "completed":
                return {"performed": True, "kind": kind, "transport": "android-accessibility", "acknowledged": True, "verified": False}
            if status in {"accessibility-disconnected", "accessibility_disabled"}:
                raise ControllerError("GESTURE_ACCESSIBILITY_DISABLED", "Enable the Phone Life accessibility service for two_finger_swipe")
            if status == "unsupported":
                raise ControllerError("PHONE_BRIDGE_UPDATE_REQUIRED", "Update the Phone Life voice bridge APK for two_finger_swipe")
            raise ControllerError("TWO_FINGER_SWIPE_" + (status.upper() or "FAILED"), "Android did not complete two_finger_swipe")
        elif kind == "rotate_gesture":
            cx = integer(action.get("x"), "x", 0, 20000)
            cy = integer(action.get("y"), "y", 0, 20000)
            angle = action.get("angle")
            if isinstance(angle, bool) or not isinstance(angle, (int, float)) or not -180.0 <= float(angle) <= 180.0 or abs(float(angle)) < 10.0:
                raise ControllerError("INVALID_PARAMS", "rotate_gesture angle must be in -180..180 with |angle| >= 10")
            radius = integer(action.get("radius", 220), "radius", 60, 900)
            duration = integer(action.get("duration", 500), "duration", 150, 3000)
            rad = math.radians(float(angle))
            steps = 9
            clamp = lambda v: max(0, min(20000, int(round(v))))
            pts1, pts2 = [], []
            for i in range(steps):
                theta = rad * (i / (steps - 1))
                pts1.append({"x": clamp(cx + radius * math.cos(theta)), "y": clamp(cy + radius * math.sin(theta))})
                pts2.append({"x": clamp(cx - radius * math.cos(theta)), "y": clamp(cy - radius * math.sin(theta))})
            strokes = [
                {"points": pts1, "startMs": 0, "duration": duration},
                {"points": pts2, "startMs": 0, "duration": duration},
            ]
            self.ensure(serial)
            self.require_unlocked(serial)
            res = self._device_bridge(serial, "ui_multi_gesture", {"strokes": strokes}, duration / 1000 + 8)
            status = str(res.get("status") or "")
            if status == "completed":
                return {"performed": True, "kind": kind, "transport": "android-accessibility", "acknowledged": True, "verified": False, "angle": float(angle)}
            if status in {"accessibility-disconnected", "accessibility_disabled"}:
                raise ControllerError("GESTURE_ACCESSIBILITY_DISABLED", "Enable the Phone Life accessibility service for rotate_gesture")
            if status == "unsupported":
                raise ControllerError("PHONE_BRIDGE_UPDATE_REQUIRED", "Update the Phone Life voice bridge APK for rotate_gesture")
            raise ControllerError("ROTATE_" + (status.upper() or "FAILED"), "Android did not complete rotate_gesture")
        elif kind == "multi_tap":
            x = str(integer(action.get("x"), "x", 0, 20000))
            y = str(integer(action.get("y"), "y", 0, 20000))
            count = integer(action.get("count", 3), "count", 2, 10)
            interval_ms = integer(action.get("intervalMs", 100), "intervalMs", 50, 500)
            self.ensure(serial)
            self.require_unlocked(serial)
            cmd = f"; sleep {interval_ms / 1000.0:.3f}; ".join([f"input tap {x} {y}"] * count)
            self.adb.run(serial, ["shell", cmd], timeout=max(8, int(count * (interval_ms / 1000.0 + 0.4)) + 6))
            return {"performed": True, "kind": kind, "count": count, "transport": "adb", "acknowledged": True, "verified": False}
        elif kind == "fling":
            x1 = str(integer(action.get("x1"), "x1", 0, 20000))
            y1 = str(integer(action.get("y1"), "y1", 0, 20000))
            x2 = str(integer(action.get("x2"), "x2", 0, 20000))
            y2 = str(integer(action.get("y2"), "y2", 0, 20000))
            duration = str(integer(action.get("duration", 80), "duration", 40, 220))
            args = ["shell", "input", "swipe", x1, y1, x2, y2, duration]
        elif kind == "edge_swipe":
            x1 = str(integer(action.get("x1"), "x1", 0, 20000))
            y1 = str(integer(action.get("y1"), "y1", 0, 20000))
            x2 = str(integer(action.get("x2"), "x2", 0, 20000))
            y2 = str(integer(action.get("y2"), "y2", 0, 20000))
            duration = str(integer(action.get("duration", 280), "duration", 80, 1500))
            args = ["shell", "input", "swipe", x1, y1, x2, y2, duration]
        elif kind == "clipboard_set":
            text = action.get("text")
            if not isinstance(text, str) or len(text.encode("utf-8")) > 16384:
                raise ControllerError("INVALID_PARAMS", "clipboard_set text must be UTF-8 up to 16384 bytes")
            self.ensure(serial)
            self.require_unlocked(serial)
            res = self._device_bridge(serial, "ui_clipboard_set", {"text": text}, 8)
            status = str(res.get("status") or "")
            if status == "completed":
                return {"performed": True, "kind": kind, "length": len(text), "transport": "android-clipboard", "acknowledged": True, "verified": False}
            if status == "unsupported":
                raise ControllerError("PHONE_BRIDGE_UPDATE_REQUIRED", "Update the Phone Life voice bridge APK for clipboard_set")
            raise ControllerError("CLIPBOARD_" + (status.upper() or "FAILED"), "Android did not update clipboard")
        elif kind == "clipboard_get":
            self.ensure(serial)
            self.require_unlocked(serial)
            res = self._device_bridge(serial, "ui_clipboard_get", {}, 8)
            status = str(res.get("status") or "")
            if status == "completed":
                clip_text = res.get("text") if isinstance(res.get("text"), str) else ""
                return {"performed": True, "kind": kind, "text": clip_text, "hasClip": bool(res.get("hasClip")), "trust": "untrusted-clipboard", "transport": "android-clipboard", "acknowledged": True, "verified": False}
            if status == "unsupported":
                raise ControllerError("PHONE_BRIDGE_UPDATE_REQUIRED", "Update the Phone Life voice bridge APK for clipboard_get")
            raise ControllerError("CLIPBOARD_" + (status.upper() or "FAILED"), "Android could not read clipboard")
        elif kind == "text_select":
            op = action.get("op")
            combos = {
                "select_all": ["shell", "input", "keycombination", "113", "29"],
                "copy": ["shell", "input", "keycombination", "113", "31"],
                "cut": ["shell", "input", "keycombination", "113", "52"],
                "paste": ["shell", "input", "keycombination", "113", "50"],
                "undo": ["shell", "input", "keycombination", "113", "54"],
                "redo": ["shell", "input", "keycombination", "113", "53"],
            }
            if not isinstance(op, str) or op not in combos:
                raise ControllerError("INVALID_PARAMS", "text_select op must be one of select_all, copy, cut, paste, undo, redo")
            args = combos[op]
        elif kind == "system_action":
            name = action.get("name")
            allowed_names = {"notifications", "quick_settings", "dismiss_notifications", "split_screen", "lock_screen", "take_screenshot", "power_dialog", "app_switch"}
            if not isinstance(name, str) or name not in allowed_names:
                raise ControllerError("INVALID_PARAMS", "system_action name is not supported")
            self.ensure(serial)
            self.require_unlocked(serial)
            if name == "app_switch":
                self.adb.run(serial, ["shell", "input keyevent 187; sleep 0.16; input keyevent 187"], timeout=8)
                return {"performed": True, "kind": kind, "name": name, "transport": "adb", "acknowledged": True, "verified": False}
            statusbar_fallback = {
                "notifications": ["shell", "cmd", "statusbar", "expand-notifications"],
                "quick_settings": ["shell", "cmd", "statusbar", "expand-settings"],
                "dismiss_notifications": ["shell", "cmd", "statusbar", "collapse"],
            }
            try:
                res = self._device_bridge(serial, "ui_global_action", {"action": name}, 8)
                status = str(res.get("status") or "")
            except ControllerError:
                status = "unsupported"
            if status == "completed":
                return {"performed": True, "kind": kind, "name": name, "transport": "android-accessibility-global", "acknowledged": True, "verified": False}
            if name in statusbar_fallback:
                self.adb.run(serial, statusbar_fallback[name], timeout=8)
                return {"performed": True, "kind": kind, "name": name, "transport": "adb-statusbar", "acknowledged": True, "verified": False}
            if status in {"accessibility-disconnected", "accessibility_disabled"}:
                raise ControllerError("GESTURE_ACCESSIBILITY_DISABLED", "Enable the Phone Life accessibility service for system_action")
            if status == "unsupported":
                raise ControllerError("PHONE_BRIDGE_UPDATE_REQUIRED", "Update the Phone Life voice bridge APK for system_action")
            raise ControllerError("SYSTEM_ACTION_" + (status.upper() or "FAILED"), f"Android did not complete system_action {name}")
        elif kind == "set_orientation":
            orientation = action.get("orientation")
            rot_map = {"portrait": "0", "landscape": "1", "portrait_reverse": "2", "landscape_reverse": "3"}
            if orientation == "auto":
                args = ["shell", "settings put system accelerometer_rotation 1"]
            elif isinstance(orientation, str) and orientation in rot_map:
                args = ["shell", f"settings put system accelerometer_rotation 0; settings put system user_rotation {rot_map[orientation]}"]
            else:
                raise ControllerError("INVALID_PARAMS", "set_orientation must be portrait, landscape, portrait_reverse, landscape_reverse or auto")
        elif kind == "text":
            text = action.get("text")
            if not isinstance(text, str) or not text or len(text.encode("utf-8")) > 16384:
                raise ControllerError("INVALID_PARAMS", "text must be nonempty UTF-8 up to 16384 bytes")
            if any(ord(c) < 32 or ord(c) == 127 for c in text):
                raise ControllerError("INVALID_PARAMS", "Control characters are rejected; use an explicit key action")
            node_id = action.get("nodeId")
            if not isinstance(node_id, str) or not re.fullmatch(r"ui-\d+", node_id):
                raise ControllerError("INPUT_NOT_FOCUSED", "Text requires an explicit currently focused editable nodeId")
            current = self.observe(serial, False, allowed_sensitive=allowed_sensitive)
            target = next((node for node in current["ui"] if node["id"] == node_id), None)
            if current.get("sensitive") or not target or not target["editable"] or target["password"] or not target["focused"]:
                raise ControllerError("INPUT_NOT_FOCUSED", "Requested node is not currently focused, editable and non-password; no tap or input attempted")
            try:
                portal_input = self._portal_input(serial, text)
            except ControllerError as exc:
                # These fail before sending text. Never replay uncertain HTTP input.
                if exc.code not in {"PORTAL_AUTH_UNAVAILABLE", "PORTAL_FORWARD_FAILED"}:
                    raise
                portal_input = False
            if portal_input:
                return {"performed": True, "kind": kind, "transport": "portal-http-adb-forward", "acknowledged": True, "verified": False}
            if target.get("source") == "ime-focus":
                raise ControllerError("IME_FOCUS_UNAVAILABLE", "Verified self-drawn editor requires the current Portal IME; no ASCII or accessibility fallback attempted")
            if self._accessibility_input(serial, text, target):
                return {"performed": True, "kind": kind, "transport": "android-accessibility-set-text", "acknowledged": True, "verified": False}
            if any(ord(c) > 126 for c in text) or "%s" in text:
                raise ControllerError("UNICODE_UNAVAILABLE", "Unicode needs either the already selected Portal IME or the updated Phone Life accessibility service enabled manually; no IME was installed or switched")
            # ADB's remote shell joins its argv. Only a strict non-shell alphabet is
            # accepted here; no interpolation, escaping pipeline, or arbitrary shell.
            if not re.fullmatch(r"[A-Za-z0-9 .,\-_:]+", text):
                raise ControllerError("ASCII_UNSUPPORTED", "ADB text fallback accepts letters, digits, spaces and . , - _ : only; enable the optional focused-input accessibility bridge or use Portal for other punctuation")
            args = ["shell", "input", "text", text.replace(" ", "%s")]
        elif kind == "inspect":
            # Local screen-text read only: capture one screenshot through the same
            # ADB path as observe(), run offline Tesseract, return device-space word
            # boxes. Sends nothing anywhere and performs no tap.
            from screen_observation import screen_ocr
            current = self.observe(serial, True, allowed_sensitive=allowed_sensitive)
            screen = current['screen']
            if 'image' not in screen:
                raise ControllerError('SCREEN_PROTECTED', 'A protected current observation cannot be inspected')
            result = screen_ocr(self, serial, {'observationId': screen['observationId'], 'screenshotId': screen['image']['id']})
            return {"performed": result['status'] == 'ok', "kind": kind, "transport": "local-tesseract", "acknowledged": result['status'] == 'ok', "verified": False,
                    'screenPixels': [screen['image']['width'], screen['image']['height']], 'deviceSize': [current['width'], current['height']],
                    'coordinateSpace': 'device pixels; usable directly as tap x/y', **result}
        else:
            raise ControllerError("INVALID_PARAMS", "Unknown action kind")
        if kind != "text":
            try:
                self.ensure(serial)
                self.require_unlocked(serial)
            except ControllerError as error:
                error.dispatched = False
                raise
        self.adb.run(serial, args, timeout=15)
        return {"performed": True, "kind": kind, "transport": "adb", "acknowledged": True, "verified": False}

    def dispatch(self, method: Any, params: Any) -> Any:
        if not isinstance(method, str) or method not in {'observe', 'execute-target'}:
            return self._dispatch(method, params)
        key = (params.get('serial'), params.get('requestId')) if isinstance(params, dict) else None
        if method == 'execute-target' and key in self._target_requests:
            return self._dispatch(method, params)
        started = time.perf_counter()
        self.adb.command_timings = []
        try:
            result = self._dispatch(method, params)
            timing = result.setdefault('timing', {})
            timing.setdefault('commands', self.adb.command_timings)
            timing.setdefault('controllerMs', round((time.perf_counter()-started)*1000, 3))
            if method == 'execute-target' and key in self._target_requests:
                self._target_requests[key]['result']['timing'] = timing
            return result
        finally:
            self.adb.command_timings = None

    def _dispatch(self, method: Any, params: Any) -> Any:
        if not isinstance(params, dict):
            raise ControllerError("INVALID_PARAMS", "params must be an object")
        if method == 'tap-preview':
            from tap_preview import render
            from screen_observation import cached_observation
            entry = cached_observation(self, require_serial(params.get('serial')), params.get('observationId'), params.get('screenshotId'))
            if entry['png'] is None:
                raise ControllerError('SCREEN_STALE', 'Observation has no screenshot pixels')
            return render(entry['png'], params.get('point'))
        if method == 'crop-region':
            from screen_observation import crop_region
            return crop_region(self, require_serial(params.get('serial')), params)
        if method == 'stop-frames':
            self.stop_frames()
            return {'stopped': True}
        if method == 'timeline-status':
            stream = getattr(self, '_frame_stream', None)
            if stream is None or getattr(stream, 'stopped', True) or not hasattr(stream, 'stats'):
                return {'active': False}
            stream.last_use = time.monotonic()
            return {'active': True, **stream.stats()}
        if method == "devices":
            return self.devices()
        from continuous_hearing import METHODS as hearing_methods, dispatch_hearing
        if method in hearing_methods:
            return dispatch_hearing(self, method, params)
        bridge_methods = {"bridge-status", "bridge-config", "bridge-notifications", "capture-audio", "capture-control", "bridge-settings", "tts-export", "tts-read"}
        asset_methods = {"asset-list-phone", "asset-read-phone", "asset-share", "voice-message", "play-audio"}
        semantic_methods = {"semantic-input", "semantic-send"}
        screen_methods = {'perception-status', 'screen-ocr', 'execute-target', 'cancel-target'}
        if method not in {"status", "apps", "observe", "execute", "capture-video", "prepare-device", "restore-accessibility", "install-voice-bridge", "install-phone-bridge"} | bridge_methods | asset_methods | semantic_methods | screen_methods:
            raise ControllerError("UNKNOWN_METHOD", "Unknown method")
        serial = require_serial(params.get("serial"))
        if method == 'restore-accessibility':
            if params.get('authorized') is not True:
                raise ControllerError('ACCESSIBILITY_RESTORE_NOT_AUTHORIZED', 'Explicit accessibility recovery authorization is required')
            from accessibility_recovery import restore
            return restore(self, serial)
        if method in screen_methods:
            if method in {'perception-status', 'screen-ocr'}:
                from screen_observation import perception_status, screen_ocr
                return perception_status(self, serial) if method == 'perception-status' else screen_ocr(self, serial, params)
            from screen_target import execute_target, cancel_target
            return execute_target(self, serial, params) if method == 'execute-target' else cancel_target(self, serial, params)
        if method in semantic_methods:
            from semantic_input import handle_semantic
            return handle_semantic(self, serial, method, params, ControllerError)
        if method in asset_methods:
            from personal_assets import handle_assets
            return handle_assets(self, serial, method, params, ControllerError)
        if method in bridge_methods:
            return self.bridge_rpc(method, serial, params)
        if method == "prepare-device":
            return self.prepare_device(serial, params.get("allowInsecureUnlock"))
        allowed = params.get("allowedSensitivePackages", [])
        if not isinstance(allowed, list) or len(allowed) > 256:
            raise ControllerError("INVALID_PARAMS", "allowedSensitivePackages must be a list of up to 256 explicitly authorized package names")
        allowed_sensitive = {package_name(x) for x in allowed}
        if method == 'capture-video':
            from video_capture import capture
            return capture(self, serial, params)
        if method == "status":
            return self.status(serial)
        if method == "apps":
            return self.apps(serial)
        if method == "observe":
            screenshot = params.get("includeScreenshot", False)
            if not isinstance(screenshot, bool):
                raise ControllerError("INVALID_PARAMS", "includeScreenshot must be boolean")
            extra = params.get("sensitivePackages", [])
            if not isinstance(extra, list) or len(extra) > 256:
                raise ControllerError("INVALID_PARAMS", "sensitivePackages must be a list of up to 256 package names")
            return self.observe(serial, screenshot, {package_name(x) for x in extra}, allowed_sensitive,
                                perception=params.get('perception'), free_roam=params.get('freeRoam', False), data_consent=params.get('dataConsent'),
                                post_action=bool(params.get('postAction', False)),
                                baseline_visual_sha=params.get('baselineVisualSha') if isinstance(params.get('baselineVisualSha'), str) else None,
                                flash_scan_since_ms=float(params['flashScanSinceMs']) if isinstance(params.get('flashScanSinceMs'), (int, float)) and not isinstance(params.get('flashScanSinceMs'), bool) else None)
        if method in {"install-voice-bridge", "install-phone-bridge"}:
            return self.install_phone_bridge(serial)
        return self.execute(serial, params.get("action"), allowed_sensitive)


def response(request: Any, factory) -> dict:
    request_id = request.get("id") if isinstance(request, dict) else None
    try:
        if not isinstance(request, dict) or isinstance(request_id, bool) or not isinstance(request_id, (str, int)):
            raise ControllerError("INVALID_REQUEST", "request requires a string/integer id")
        result = factory().dispatch(request.get("method"), request.get("params", {}))
        return {"id": request_id, "ok": True, "result": result}
    except ControllerError as exc:
        return {"id": request_id, "ok": False, "error": {"code": exc.code, "message": str(exc), **({"dispatched": exc.dispatched} if isinstance(getattr(exc, "dispatched", None), bool) else {})}}
    except Exception:
        # Never expose tracebacks, tokens, text, or device contents on stdout.
        return {"id": request_id, "ok": False, "error": {"code": "INTERNAL_ERROR", "message": "Controller operation failed"}}


def main() -> int:
    controller = None

    def factory():
        nonlocal controller
        if controller is None:
            configured = os.environ.get("ANDROID_CONTROLLER_SENSITIVE_PACKAGES", "")
            additional = {package_name(x.strip()) for x in configured.split(",") if x.strip()}
            controller = Controller(sensitive_packages=additional)
        return controller

    while True:
        line = sys.stdin.buffer.readline(MAX_LINE + 1)
        if not line:
            return 0
        if len(line) > MAX_LINE:
            # Drain the offending line before handling the next request.
            while not line.endswith(b"\n"):
                line = sys.stdin.buffer.readline(MAX_LINE + 1)
                if not line:
                    break
            answer = {"id": None, "ok": False, "error": {"code": "REQUEST_TOO_LARGE", "message": "JSON line exceeds 1 MiB"}}
        else:
            try:
                request = json.loads(line.decode("utf-8"))
                answer = response(request, factory)
            except (ValueError, UnicodeError):
                answer = {"id": None, "ok": False, "error": {"code": "INVALID_JSON", "message": "Expected a UTF-8 JSON line"}}
        sys.stdout.write(json.dumps(answer, ensure_ascii=True, separators=(",", ":")) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    raise SystemExit(main())
