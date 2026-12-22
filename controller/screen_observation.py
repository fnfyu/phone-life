"""Bounded current-screen evidence. PNGs and device references never leave RAM here."""
from __future__ import annotations

import base64
import copy
import datetime as dt
import hashlib
import json
import re
import time
import uuid
from collections import OrderedDict

import android_controller
from android_controller import Adb, ControllerError

DEFAULTS = dict(ocrEnabled=True, visionEnabled=True, maxObservationAgeMs=15000,
                maxSkewMs=5000, groundingTimeoutMs=30000, uiautomatorTimeoutMs=5000,
                uiautomatorCooldownMs=15000)


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def semantic_ui(nodes):
    """UI identity without per-capture authority tokens or acquisition metadata."""
    fields = {'id', 'parentId', 'package', 'className', 'resourceId', 'text', 'description',
              'bounds', 'windowId', 'visible', 'enabled', 'focused', 'focusable', 'selected',
              'checked', 'clickable', 'editable', 'password', 'scrollable', 'actions',
              'imeFocusKey', 'imeActivity', 'imeInputType', 'imeOptions', 'imeEditorRole'}
    return [{key: value for key, value in node.items() if key in fields} for node in nodes]


def options(value):
    if value is None:
        return DEFAULTS.copy()
    if not isinstance(value, dict) or set(value) - set(DEFAULTS):
        raise ControllerError('INVALID_PARAMS', 'Invalid perception options')
    result = {**DEFAULTS, **value}
    for key in ('ocrEnabled', 'visionEnabled'):
        if type(result[key]) is not bool:
            raise ControllerError('INVALID_PARAMS', 'Perception switches must be boolean')
    for key in set(DEFAULTS) - {'ocrEnabled', 'visionEnabled'}:
        if type(result[key]) is not int or not 0 < result[key] <= 120000:
            raise ControllerError('INVALID_PARAMS', 'Perception timeouts must be bounded positive milliseconds')
    return result


def rect(value, width=None, height=None):
    if not isinstance(value, list) or len(value) != 4 or any(type(v) is not int for v in value):
        return False
    l, t, r, b = value
    return 0 <= l < r <= (width or 100000) and 0 <= t < b <= (height or 100000)


def _ime_focused_over_expected_app(native, package):
    active_id = native.get('activeWindowId')
    windows = native.get('windows')
    if not isinstance(active_id, int) or active_id < 0 or not isinstance(windows, list):
        return False
    active_is_ime = any(
        isinstance(w, dict)
        and w.get('windowId') == active_id
        and w.get('type') == 2
        and w.get('package') == native.get('foregroundPackage')
        for w in windows
    )
    app_present = any(
        isinstance(w, dict)
        and w.get('type') == 1
        and w.get('package') == package
        for w in windows
    )
    return active_is_ime and app_present


def _system_overlay_focused_over_expected_app(native, package):
    active_id = native.get('activeWindowId')
    windows = native.get('windows')
    overlay_pkg = native.get('foregroundPackage')
    if (not isinstance(active_id, int) or active_id < 0 or not isinstance(windows, list)
            or not isinstance(overlay_pkg, str) or not overlay_pkg or overlay_pkg == package):
        return False
    # Android AccessibilityWindowInfo: TYPE_SYSTEM=3 (e.g. APPLICATION_OVERLAY dialogs),
    # TYPE_ACCESSIBILITY_OVERLAY=4. TYPE_APPLICATION=1 belongs to real app switches.
    active_is_overlay = any(
        isinstance(w, dict)
        and w.get('windowId') == active_id
        and w.get('type') in {3, 4}
        and w.get('active') is not False
        and w.get('package') == overlay_pkg
        for w in windows
    )
    if not active_is_overlay:
        return False
    # Some OEMs omit the occluded TYPE_APPLICATION window from getWindows(); if any
    # application window is listed, require the expected package to still be present.
    app_windows = [
        w for w in windows
        if isinstance(w, dict) and w.get('type') == 1 and w.get('package')
    ]
    return not app_windows or any(w.get('package') == package for w in app_windows)


def native_nodes(native, observation_id, package, allow_password=False):
    raw = native.get('nodes')
    if not allow_password and isinstance(raw, list) and any(isinstance(n, dict) and n.get('password') is True for n in raw):
        return [{'password': True}]
    if native.get('uiProtocolVersion') != 1 or native.get('status') not in {'completed', 'ok'}:
        return None
    if not isinstance(raw, list) or len(raw) > 600:
        raise ControllerError('INVALID_UI', 'Invalid bounded native tree')
    if any(not isinstance(n, dict) or type(n.get('password')) is not bool for n in raw):
        raise ControllerError('PASSWORD_STATE_UNKNOWN', 'Native password state is unknown')
    if native.get('observationId') != observation_id:
        raise ControllerError('SCREEN_CHANGED', 'Native snapshot is not bound to the current observation/app')
    if (not raw and native.get('treeStatus') == 'unavailable' and native.get('complete') is False and (
            (native.get('foregroundPackage') == '' and native.get('activeWindowId') == -1) or
            _ime_focused_over_expected_app(native, package) or
            _system_overlay_focused_over_expected_app(native, package))):
        return None
    if native.get('foregroundPackage') != package:
        raise ControllerError('SCREEN_CHANGED', 'Native snapshot is not bound to the current observation/app')
    if not raw:
        return None
    if any(type(native.get(k)) is not int for k in ('width', 'height', 'rotation', 'displayId', 'generation', 'eventSequence')) or native['rotation'] not in range(4):
        raise ControllerError('INVALID_UI', 'Invalid native display/session metadata')
    if not 0 < native['width'] <= 16384 or not 0 < native['height'] <= 16384:
        raise ControllerError('INVALID_UI', 'Invalid native display extent')
    for key in ('snapshotId', 'serviceSessionId', 'windowFingerprint'):
        if not isinstance(native.get(key), str) or not 0 < len(native[key]) <= 256:
            raise ControllerError('INVALID_UI', 'Invalid native snapshot identity')
    result, refs = [], set()
    for node in raw:
        ref = node.get('nodeRef')
        if not isinstance(ref, str) or not 0 < len(ref) <= 256 or ref in refs or not rect(node.get('bounds'), native['width'], native['height']):
            raise ControllerError('INVALID_UI', 'Invalid native node identity/geometry')
        refs.add(ref)
        if any(type(node.get(k)) is not bool for k in ('visible', 'enabled', 'clickable', 'editable', 'focused')):
            raise ControllerError('INVALID_UI', 'Invalid native node state')
        if type(node.get('windowId')) is not int or node.get('parentRef') is not None and not isinstance(node['parentRef'], str):
            raise ControllerError('INVALID_UI', 'Invalid native node window/parent')
        if any(k in node and type(node[k]) is not bool for k in ('focusable', 'scrollable', 'selected', 'checked')):
            raise ControllerError('INVALID_UI', 'Invalid native node state')
        if 'actions' in node and (not isinstance(node['actions'], list) or len(node['actions']) > 64 or any(type(a) is not int for a in node['actions'])):
            raise ControllerError('INVALID_UI', 'Invalid native node actions')
        if node.get('package') != package:
            raise ControllerError('SCREEN_CHANGED', 'Native tree belongs to a different package')
        if any(not isinstance(node.get(k, ''), str) or len(node.get(k, '')) > 4096 for k in ('text', 'description', 'resourceId', 'className')):
            raise ControllerError('INVALID_UI', 'Invalid native node fields')
        item = {k: node.get(k, '') for k in ('text', 'description', 'resourceId', 'className', 'package')}
        item.update({k: node[k] for k in ('bounds', 'visible', 'enabled', 'clickable', 'editable', 'password', 'focused')})
        item.update(id=f'ui-{len(result)}', nodeRef=ref, windowId=str(node['windowId']))
        for k in ('focusable', 'scrollable', 'selected', 'checked', 'actions'):
            if k in node:
                item[k] = node[k]
        item['_parentRef'] = node.get('parentRef')
        result.append(item)
    by_ref = {n['nodeRef']: n['id'] for n in result}
    for node in result:
        parent = node.pop('_parentRef')
        if parent in by_ref:
            node['parentId'] = by_ref[parent]
    return result


def system_protection(controller, serial, *, details=False, windows_out=None):
    """Bounded system metadata; unknown is not evidence that secure is absent."""
    raw = controller.adb.text(serial, ['shell', 'dumpsys', 'window', 'windows'], timeout=2)
    if len(raw.encode()) > 512 * 1024:
        return (False, False, '') if details else (False, False)
    # Named flags and Android LayoutParams.FLAG_SECURE (0x2000).
    flags = re.findall(r'\b(?:fl|flags)=\s*((?:0x)?[0-9a-fA-F]+)\b', raw)
    named_flags = re.findall(r'(?m)^[ \t]+(?:fl|flags)=([A-Z][A-Z0-9_]*(?:[ \t]+[A-Z][A-Z0-9_]*)*)[ \t]*\r?$', raw)
    secure = bool(re.search(r'\b(?:FLAG_SECURE|SECURE)\b', raw) or any(int(v, 16) & 0x2000 for v in flags))
    known = secure or bool((flags or named_flags) and re.search(r'Window\s*#?\d*\s*Window\{', raw))
    focus = set(re.findall(r'\bmCurrentFocus=Window\{([^\s}]+)', raw))
    # Some Android builds omit focus from "window windows" and report it per display.
    if details and not focus:
        displays = controller.adb.text(serial, ['shell', 'dumpsys', 'window', 'displays'], timeout=2)
        if len(displays.encode()) > 512 * 1024:
            return False, False, ''
        for block in re.split(r'(?m)(?=^[ \t]*Display: mDisplayId=)', displays):
            if re.match(r'[ \t]*Display: mDisplayId=0\b', block):
                focus.update(re.findall(r'\bmCurrentFocus=Window\{([^\s}]+)', block))
    # Hidden window tokens and dump indices change during UIAutomator reads.
    # Compare visible window identity, relative stacking, geometry and flags instead.
    windows, material = [], []
    for block in re.split(r'(?=Window\s+#\d+\s+Window\{)', raw):
        identity = re.search(r'Window\s+#(\d+)\s+Window\{([^\s}]+)\s+u\d+\s+([^\s}/]+)[^}]*\}', block)
        if not identity or re.search(r'(?:mHasSurface|isOnScreen)=false', block):
            continue
        frame = re.search(r'(?:mFrame|frame)=\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]', block)
        bounds = list(map(int, frame.groups())) if frame else None
        kind = re.search(r'\b(?:type|ty)=([A-Za-z0-9_]+)', block)
        window_type = kind[1] if kind else 'unknown'
        owner = re.search(r'\bpackage=([A-Za-z][\w.]*)\b', block)
        focused = len(focus) == 1 and identity[2] in focus
        numeric = [int(v, 16) for v in re.findall(r'\b(?:fl|flags)=\s*((?:0x)?[0-9a-fA-F]+)\b', block)]
        # Only non-focusable, non-touchable toasts are passive; other overlays remain evidence.
        passive = (any(v & 0x18 == 0x18 for v in numeric) or
                   re.search(r'\bNOT_FOCUSABLE\b', block) and re.search(r'\bNOT_TOUCHABLE\b', block))
        if window_type in {'TOAST', '2005'} and not focused and passive:
            continue
        window = dict(id=identity[2], package=owner[1] if owner else identity[3], type=window_type,
                      layer=-len(windows), bounds=bounds, active=focused, focused=focused, rootStatus='unknown')
        windows.append(window)
        material.append(dict(window, attrs=re.findall(r'mAttrs=[^\r\n]+|\b(?:fl|flags)=[^\r\n]+', block)))
    fingerprint = digest(dict(windows=material, focus=sorted(focus), secure=secure)) if known else ''
    if windows_out is not None:
        windows_out.extend(windows)
    return (secure, known, fingerprint) if details else (secure, known)


def acquire_uia(controller, serial, config, diagnostics):
    started, captured = time.monotonic(), now()
    if time.monotonic() < controller._uia_cooldown.get(serial, 0):
        diagnostics.append(dict(source='uiautomator', status='cooldown', code='UIA_COOLDOWN', elapsedMs=0))
        return [], captured
    temporary = f'/data/local/tmp/android-controller-{uuid.uuid4().hex}.xml'
    failed = False
    try:
        report = controller.adb.run(serial, ['shell', 'uiautomator', 'dump', temporary],
                                    timeout=config['uiautomatorTimeoutMs'] / 1000, check=False, report=True)
        if report['returncode'] or report['stderrClass'] != 'none' or b'ERROR:' in report['stdout']:
            code = 'UIA_NULL_ROOT' if report['stderrClass'] == 'null-root' or b'null root node' in report['stdout'].lower() else 'UIA_DUMP_FAILED'
            failed = True
            diagnostics.append(dict(source='uiautomator', status='unavailable', code=code, elapsedMs=round((time.monotonic()-started)*1000, 3)))
            return [], captured
        exists = controller.adb.run(serial, ['shell', 'test', '-f', temporary], timeout=1, check=False, report=True)
        if exists['returncode']:
            failed = True
            diagnostics.append(dict(source='uiautomator', status='unavailable', code='UIA_XML_MISSING', elapsedMs=round((time.monotonic()-started)*1000, 3)))
            return [], captured
        xml = controller.adb.text(serial, ['shell', 'cat', temporary], timeout=2)
        try:
            nodes = android_controller.parse_ui(xml)
            diagnostics.append(dict(source='uiautomator', status='ok', elapsedMs=round((time.monotonic()-started)*1000, 3)))
            return nodes, captured
        except ControllerError as error:
            if error.code != 'UI_EVIDENCE_UNAVAILABLE':
                raise
            failed = True
            diagnostics.append(dict(source='uiautomator', status='empty', code='UIA_EMPTY', elapsedMs=round((time.monotonic()-started)*1000, 3)))
            return [], captured
    except ControllerError as error:
        if error.code not in {'ADB_FAILED', 'ADB_TIMEOUT'}:
            raise
        failed = True
        diagnostics.append(dict(source='uiautomator', status='unavailable', code=error.code, elapsedMs=round((time.monotonic()-started)*1000, 3)))
        return [], captured
    finally:
        if failed:
            controller._uia_cooldown[serial] = time.monotonic() + config['uiautomatorCooldownMs']/1000
        try:
            controller.adb.run(serial, ['shell', 'rm', '-f', temporary], timeout=2)
        except ControllerError:
            raise ControllerError('UI_CLEANUP_FAILED', 'Failed to remove temporary UI dump; observation discarded') from None


def capture_png(controller, serial, observation_id, display_id, diagnostics, secure_known, *, post_action=False, baseline_visual_sha=None):
    """Capture through OS-controlled channels; never switch after a secure refusal."""
    started = time.monotonic()
    controller._capture_metadata = None
    # Only production Adb instances own a persistent child; injected adapters stay deterministic.
    if isinstance(controller.adb, Adb) and controller.adb.runner is android_controller.subprocess.run:
        previous = controller._last_capture_request
        controller._last_capture_request = started
        stream = controller._frame_stream
        if stream and (stream.serial != serial or stream.stopped):
            stream.close()
            controller._frame_stream = stream = None
        not_before = getattr(controller, '_frame_not_before', started)
        # Prefer Route A hardware H.264 stream (zero MediaProjection prompt, adaptive idle fps).
        if stream is None and started >= getattr(controller, '_hw_stream_retry_after', 0) and (0 < started - previous < 60 or post_action):
            try:
                from screen_timeline import HardwareScreenTimeline
                hw = HardwareScreenTimeline(controller.adb.path, serial, idle_timeout=45.0)
                if post_action:
                    png, stamp, captured = hw.wait_for_change_or_stable(
                        not_before,
                        baseline_sha=baseline_visual_sha,
                        max_wait=0.9,
                        stable_ms=220,
                        strict_not_before=True,
                    )
                else:
                    png, stamp, captured = hw.get(not_before, timeout=3.0)
                controller._frame_stream = hw
                controller._capture_metadata = {'monotonic': stamp, 'capturedAt': captured}
                diagnostics.append(dict(source='adb-hw-stream', status='ok', elapsedMs=round((time.monotonic()-started)*1000, 3)))
                return png, 'adb-hw-stream'
            except Exception as error:
                try:
                    hw.close()
                except Exception:
                    pass
                controller._hw_stream_retry_after = time.monotonic() + 120.0
                diagnostics.append(dict(source='adb-hw-stream', status='unavailable', code=type(error).__name__, elapsedMs=round((time.monotonic()-started)*1000, 3)))
        if stream is not None:
            source_tag = getattr(stream, 'source_name', 'adb-stream')
            try:
                if post_action and hasattr(stream, 'wait_for_change_or_stable'):
                    kwargs = {'baseline_sha': baseline_visual_sha, 'max_wait': 0.9, 'stable_ms': 220}
                    if source_tag == 'adb-hw-stream':
                        kwargs['strict_not_before'] = True
                    png, stamp, captured = stream.wait_for_change_or_stable(not_before, **kwargs)
                else:
                    png, stamp, captured = stream.get(not_before)
                controller._capture_metadata = {'monotonic': stamp, 'capturedAt': captured}
                diagnostics.append(dict(source=source_tag, status='ok', elapsedMs=round((time.monotonic()-started)*1000, 3)))
                return png, source_tag
            except (OSError, ValueError, TimeoutError) as error:
                if source_tag == 'adb-hw-stream' and 'POST_ACTION_STALE' in str(error):
                    # Static screen post-action: keep hardware stream alive and fall through to fresh screencap.
                    diagnostics.append(dict(source=source_tag, status='stale-fallback', code=type(error).__name__, elapsedMs=round((time.monotonic()-started)*1000, 3)))
                else:
                    stream.close()
                    controller._frame_stream = None
                    if source_tag == 'adb-hw-stream':
                        controller._hw_stream_retry_after = time.monotonic() + 60.0
                    else:
                        controller._stream_retry_after = time.monotonic() + 30.0
                    diagnostics.append(dict(source=source_tag, status='unavailable', code=type(error).__name__, elapsedMs=round((time.monotonic()-started)*1000, 3)))
        elif started >= controller._stream_retry_after and (0 < started - previous < 60 or post_action):
            try:
                from frame_stream import FrameStream
                controller._frame_stream = stream = FrameStream(controller.adb.path, serial, idle_timeout=45.0)
                if post_action:
                    png, stamp, captured = stream.wait_for_change_or_stable(
                        not_before,
                        baseline_sha=baseline_visual_sha,
                        max_wait=0.9,
                        stable_ms=220,
                    )
                else:
                    png, stamp, captured = stream.get(not_before)
                controller._capture_metadata = {'monotonic': stamp, 'capturedAt': captured}
                diagnostics.append(dict(source='adb-stream', status='ok', elapsedMs=round((time.monotonic()-started)*1000, 3)))
                return png, 'adb-stream'
            except (OSError, ValueError, TimeoutError) as error:
                if stream:
                    stream.close()
                controller._frame_stream = None
                controller._stream_retry_after = time.monotonic() + 30.0
                diagnostics.append(dict(source='adb-stream', status='unavailable', code=type(error).__name__, elapsedMs=round((time.monotonic()-started)*1000, 3)))
    try:
        report = controller.adb.run(serial, ['exec-out', 'screencap', '-p'], timeout=5, check=False, report=True)
        if report['stderrClass'] == 'secure-window':
            raise ControllerError('SCREEN_PROTECTED', 'System refused protected screen capture')
        png = report['stdout']
        if report['returncode'] == 0 and png.startswith(b'\x89PNG\r\n\x1a\n') and len(png) <= 24*1024*1024:
            return png, 'adb-screencap'
        diagnostics.append(dict(source='adb-screencap', status='unavailable', code='SCREENSHOT_FAILED', elapsedMs=round((time.monotonic()-started)*1000, 3)))
    except ControllerError as error:
        if error.code not in {'ADB_FAILED', 'ADB_TIMEOUT'}:
            raise
        diagnostics.append(dict(source='adb-screencap', status='unavailable', code=error.code, elapsedMs=round((time.monotonic()-started)*1000, 3)))
    # Unknown secure metadata is not consent to try a different capture channel.
    if not secure_known:
        return None, 'adb-screencap'
    native = controller._device_bridge(serial, 'ui_screenshot', {'observationId': observation_id, 'displayId': display_id}, 6)
    if native.get('secureWindow') is True or native.get('status') == 'secure-window':
        raise ControllerError('SCREEN_PROTECTED', 'System refused protected screen capture')
    if native.get('status') != 'completed':
        diagnostics.append(dict(source='accessibility-screenshot', status='unavailable', code='NATIVE_SCREENSHOT_UNAVAILABLE', elapsedMs=round((time.monotonic()-started)*1000, 3)))
        return None, 'accessibility'
    if (native.get('observationId') != observation_id or native.get('displayId') != display_id or
            not isinstance(native.get('captureId'), str) or not 0 < len(native['captureId']) <= 256 or
            type(native.get('bytes')) is not int or not 0 < native['bytes'] <= 8*1024*1024):
        raise ControllerError('SCREENSHOT_FAILED', 'Invalid native capture identity or size')
    chunk_size = native.get('maxChunkBytes')
    if type(chunk_size) is not int or not 1 <= chunk_size <= 128*1024:
        raise ControllerError('SCREENSHOT_FAILED', 'Invalid native capture chunk limit')
    capture_id, total, data = native['captureId'], native['bytes'], bytearray()
    deadline = time.monotonic() + 8
    while len(data) < total:
        count = min(chunk_size, total-len(data))
        chunk = controller._device_bridge(serial, 'ui_screenshot_read', {'captureId': capture_id, 'offset': len(data), 'count': count}, Adb._remaining(deadline, 2))
        if (chunk.get('status') != 'completed' or chunk.get('captureId') != capture_id or chunk.get('offset') != len(data) or
                chunk.get('bytes') != total or chunk.get('nextOffset') != len(data)+count or chunk.get('eof') is not (len(data)+count == total)):
            raise ControllerError('SCREENSHOT_FAILED', 'Invalid native capture chunk')
        try:
            decoded = base64.b64decode(chunk.get('base64', ''), validate=True)
        except (ValueError, TypeError):
            raise ControllerError('SCREENSHOT_FAILED', 'Invalid native capture encoding') from None
        if len(decoded) != count:
            raise ControllerError('SCREENSHOT_FAILED', 'Incomplete native capture chunk')
        data.extend(decoded)
    from text_targets import png_size, InspectError
    try:
        if png_size(data) != (native.get('width'), native.get('height')):
            raise ControllerError('SCREENSHOT_FAILED', 'Native capture dimensions do not match pixels')
    except InspectError:
        raise ControllerError('SCREENSHOT_FAILED', 'Native capture is not PNG') from None
    return bytes(data), 'accessibility'


def _downscale_png_if_large(png: bytes, max_width: int = 540) -> bytes:
    """Downscale high-DPI phone screenshots (e.g. 1080x2400 -> 540x1200) for faster transfer and vision inference."""
    from text_targets import png_size, InspectError
    try:
        pw, ph = png_size(png)
    except InspectError:
        return png
    if pw <= max_width:
        return png
    try:
        import io
        from PIL import Image
        with Image.open(io.BytesIO(png)) as img:
            new_h = max(1, round(ph * max_width / pw))
            resized = img.resize((max_width, new_h), Image.Resampling.BILINEAR)
            out = io.BytesIO()
            resized.save(out, format='PNG', compress_level=1)
            return out.getvalue()
    except Exception:
        return png


def observe(controller, serial, include_screenshot=False, additional=None, allowed_sensitive=None, *, perception=None, free_roam=False, data_consent=None, post_action=False, baseline_visual_sha=None):
    config = options(perception)
    if type(free_roam) is not bool or data_consent is not None and type(data_consent) is not bool:
        raise ControllerError('INVALID_PARAMS', 'freeRoam and dataConsent must be boolean')
    started, observation_started = time.perf_counter(), now()
    observation_id = 'obs-' + uuid.uuid4().hex
    production_adb = isinstance(controller.adb, Adb) and controller.adb.runner is android_controller.subprocess.run
    permitted = controller.sensitive | (additional or set()) if free_roam else allowed_sensitive
    if production_adb:
        from concurrent.futures import ThreadPoolExecutor

        with ThreadPoolExecutor(max_workers=3) as pool:
            f_ensure = pool.submit(controller.ensure, serial)
            f_unlock = pool.submit(controller.require_unlocked, serial)
            f_fg = pool.submit(controller.foreground, serial)
            try:
                f_ensure.result()
                f_unlock.result()
                initial = f_fg.result()
            except ControllerError as err:
                if err.code in {'LOCKED_SCREEN', 'LOCK_STATE_UNKNOWN', 'SENSITIVE_SCREEN', 'DEVICE_NOT_CONNECTED'}:
                    controller.stop_frames()
                raise
        if initial in (controller.sensitive | (additional or set())) - (permitted or set()):
            controller.stop_frames()
            raise ControllerError('SENSITIVE_SCREEN', 'Observation denied for sensitive foreground package')
    else:
        controller.ensure(serial)
        try:
            initial = controller._allowed_foreground(serial, additional, permitted)
        except ControllerError as err:
            if err.code in {'LOCKED_SCREEN', 'LOCK_STATE_UNKNOWN', 'SENSITIVE_SCREEN'}:
                controller.stop_frames()
            raise
    initial_activity = getattr(controller, '_foreground_activity', {}).get(serial, '')

    def activity_changed():
        return getattr(controller, '_foreground_activity', {}).get(serial, '') != initial_activity

    def foreground_changed():
        return controller._allowed_foreground(serial, additional, permitted) != initial or activity_changed()

    diagnostics = []
    system_windows = []
    ui_started, ui_captured = time.monotonic(), now()
    ui_total_started = time.perf_counter()
    native, ui, source = {}, None, 'none'
    native_started = time.monotonic()
    if production_adb:
        from concurrent.futures import ThreadPoolExecutor

        def _fetch_protection():
            try:
                return system_protection(controller, serial, details=True, windows_out=system_windows)
            except ControllerError as error:
                if error.code not in {'ADB_FAILED', 'ADB_TIMEOUT'}:
                    raise
                return False, False, ''

        with ThreadPoolExecutor(max_workers=1) as pool:
            prot_future = pool.submit(_fetch_protection)
            try:
                native = controller._device_bridge(serial, 'ui_snapshot', {'observationId': observation_id, 'expectedPackage': initial, 'maxNodes': 600}, 2)
                ui = native_nodes(native, observation_id, initial, allow_password=free_roam)
                if ui is not None:
                    source = 'accessibility' if all(k in native for k in ('width', 'height', 'rotation', 'displayId', 'windowFingerprint')) else 'none'
            except ControllerError as error:
                if error.code not in {'PHONE_BRIDGE_UNAVAILABLE', 'PHONE_BRIDGE_UPDATE_REQUIRED', 'PHONE_BRIDGE_RESULT_UNAVAILABLE', 'ADB_FAILED', 'ADB_TIMEOUT'}:
                    raise
                diagnostics.append(dict(source='accessibility', status='unavailable', code=error.code, elapsedMs=round((time.monotonic()-native_started)*1000, 3)))
            secure, secure_known, system_fingerprint = prot_future.result()
    else:
        try:
            secure, secure_known, system_fingerprint = system_protection(controller, serial, details=True, windows_out=system_windows)
        except ControllerError as error:
            if error.code not in {'ADB_FAILED', 'ADB_TIMEOUT'}:
                raise
            secure, secure_known, system_fingerprint = False, False, ''
        try:
            native = controller._device_bridge(serial, 'ui_snapshot', {'observationId': observation_id, 'expectedPackage': initial, 'maxNodes': 600}, 2)
            ui = native_nodes(native, observation_id, initial, allow_password=free_roam)
            if ui is not None:
                source = 'accessibility' if all(k in native for k in ('width', 'height', 'rotation', 'displayId', 'windowFingerprint')) else 'none'
        except ControllerError as error:
            if error.code not in {'PHONE_BRIDGE_UNAVAILABLE', 'PHONE_BRIDGE_UPDATE_REQUIRED', 'PHONE_BRIDGE_RESULT_UNAVAILABLE', 'ADB_FAILED', 'ADB_TIMEOUT'}:
                raise
            diagnostics.append(dict(source='accessibility', status='unavailable', code=error.code, elapsedMs=round((time.monotonic()-native_started)*1000, 3)))
    diagnostics.insert(0, dict(source='system-window', status='protected' if secure else 'ok' if secure_known else 'unknown', elapsedMs=0))
    if not any(d['source'] == 'accessibility' for d in diagnostics):
        diagnostics.append(dict(source='accessibility', status='ok' if ui else native.get('status', 'unavailable'), elapsedMs=round((time.monotonic()-native_started)*1000, 3)))
    overlay_package = (
        native.get('foregroundPackage')
        if ui is None and _system_overlay_focused_over_expected_app(native, initial)
        else None
    )
    if overlay_package and not free_roam and overlay_package in (controller.sensitive | (additional or set())) - (permitted or set()):
        controller.stop_frames()
        raise ControllerError('SENSITIVE_SCREEN', 'Observation denied for sensitive overlay package')
    secure = secure or native.get('secureWindow') is True
    if secure:
        controller.stop_frames()
    portal_raw, portal_latency = '', 0
    if ui is None and not secure:
        portal_started = time.monotonic()
        try:
            portal_raw = controller.adb.text(serial, ['shell', 'content', 'query', '--uri', 'content://com.mobilerun.portal/state_full?filter=false'], timeout=2)
        except ControllerError as error:
            if error.code not in {'ADB_FAILED', 'ADB_TIMEOUT'}:
                raise
        portal_latency = (time.monotonic()-portal_started)*1000
        ui = android_controller.parse_portal_full(portal_raw, initial, allow_password=free_roam)
        if ui is None and overlay_package:
            ui = android_controller.parse_portal_full(portal_raw, overlay_package, allow_password=free_roam)
        source = 'portal' if ui is not None else 'none'
        diagnostics.append(dict(source='portal', status='ok' if ui else 'unavailable', elapsedMs=round(portal_latency, 3)))
    if ui is None and not secure:
        if not free_roam and foreground_changed():
            raise ControllerError('SCREEN_CHANGED', 'Foreground changed before fresh UI fallback')
        ui_started = time.monotonic()
        ui, ui_captured = acquire_uia(controller, serial, config, diagnostics)
        source = 'uiautomator' if ui else 'none'
        expected_packages = {initial, overlay_package} if overlay_package else {initial}
        if not free_roam and ui and not any(n['password'] for n in ui) and not any(n.get('package') in expected_packages for n in ui):
            raise ControllerError('SCREEN_CHANGED', 'Fresh UI lacks current package evidence')
    ui = ui or []
    sensitive = secure or (not free_roam and any(n['password'] for n in ui))
    if sensitive:
        controller.stop_frames()
    password = 'positive' if any(n['password'] for n in ui) else 'negative' if ui else 'unknown'
    if source == 'accessibility' and password != 'positive' and (native.get('complete') is not True or native.get('truncated') is True or native.get('passwordEvidence') == 'unknown'):
        password = 'unknown'
    for node in ui:
        node['source'] = source
    # Existing custom-drawn chat composer support remains a strictly current IME hint.
    legacy_source = 'portal-full' if source == 'portal' else source
    if not sensitive and initial in {'com.tencent.mm', 'com.tencent.mobileqq'} and not any(n['editable'] for n in ui):
        try:
            from ime_focus import PORTAL_IMES, OWN_IMES, ime_focus_node
            selected = controller.adb.text(serial, ['shell', 'settings', 'get', 'secure', 'default_input_method'], timeout=2).strip()
            if selected in PORTAL_IMES | OWN_IMES:
                activity = controller.adb.text(serial, ['shell', 'dumpsys', 'activity', 'activities'], timeout=2)
                ime_dump = controller.adb.text(serial, ['shell', 'dumpsys', 'input_method'], timeout=3)
                focused = ime_focus_node(ime_dump, activity, selected, initial, len(ui))
                if focused:
                    ui.append(focused)
                    legacy_source += '+ime-focus'
        except ControllerError as error:
            if error.code not in {'ADB_FAILED', 'ADB_TIMEOUT'}:
                raise
    ui_latency = (time.monotonic()-ui_started)*1000
    ui_total_ms = (time.perf_counter()-ui_total_started)*1000
    if not free_roam and foreground_changed():
        raise ControllerError('SCREEN_CHANGED', 'Foreground changed during observation')
    png, captured, capture_ms, image_started = None, ui_captured, 0, time.monotonic()
    image_source = 'adb-screencap'
    if include_screenshot and not sensitive and data_consent is not False and (free_roam or password == 'negative' or secure_known):
        captured = now()
        capture_started = time.perf_counter()
        try:
            controller._frame_not_before = ui_started
            try:
                png, image_source = capture_png(controller, serial, observation_id, native.get('displayId', 0), diagnostics, secure_known, post_action=post_action, baseline_visual_sha=baseline_visual_sha)
            finally:
                del controller._frame_not_before
            metadata = getattr(controller, '_capture_metadata', None)
            if metadata:
                captured, image_started = metadata['capturedAt'], metadata['monotonic']
        except ControllerError as error:
            if error.code not in {'PHONE_BRIDGE_UNAVAILABLE', 'PHONE_BRIDGE_UPDATE_REQUIRED', 'PHONE_BRIDGE_RESULT_UNAVAILABLE', 'ADB_FAILED', 'ADB_TIMEOUT'}:
                raise
            diagnostics.append(dict(source='screenshot', status='unavailable', code=error.code, elapsedMs=round((time.monotonic()-image_started)*1000, 3)))
        capture_ms = (time.perf_counter()-capture_started)*1000
        # The final foreground/unlock check below covers both capture and metadata.
        if free_roam:
            after_secure, after_known = system_protection(controller, serial, details=False)
            after_fingerprint = ''
        else:
            after_secure, after_known, after_fingerprint = system_protection(controller, serial, details=True)
        if after_secure:
            controller.stop_frames()
            raise ControllerError('SCREEN_PROTECTED', 'Window became protected during capture; image discarded')
        if not free_roam and system_fingerprint and (not after_known or after_fingerprint != system_fingerprint):
            raise ControllerError('SCREEN_CHANGED', 'Window changed during capture; image discarded')
    elif include_screenshot:
        diagnostics.append(dict(source='screenshot', status='protected' if sensitive else 'unavailable', code='PROTECTED' if sensitive else 'DATA_CONSENT_REQUIRED' if data_consent is False else 'SECURITY_UNKNOWN', elapsedMs=0))
    # Slow battery/package metadata is deliberately after screenshot acquisition.
    metadata_started = time.perf_counter()
    if source == 'accessibility':
        battery_cache = getattr(controller, '_battery_cache', None)
        if battery_cache is None:
            battery_cache = {}
            controller._battery_cache = battery_cache
        cached_bat = battery_cache.get(serial)
        now_mono = time.monotonic()
        if production_adb and cached_bat and now_mono - cached_bat[0] < 30.0:
            bat_level, bat_temp = cached_bat[1], cached_bat[2]
        else:
            battery = controller.adb.text(serial, ['shell', 'dumpsys', 'battery'])
            level = re.search(r'^\s*level:\s*(\d+)', battery, re.M)
            temperature = re.search(r'^\s*temperature:\s*(-?\d+)', battery, re.M)
            bat_level = int(level.group(1)) if level else None
            bat_temp = int(temperature.group(1))/10 if temperature else None
            if production_adb:
                battery_cache[serial] = (now_mono, bat_level, bat_temp)
        state = dict(serial=serial, connected=True, package=initial,
                     battery=bat_level,
                     temperature=bat_temp,
                     width=native['width'], height=native['height'], rotation=native['rotation']*90,
                     gestureControl=dict(installed=True, enabled=True))
    else:
        state = controller.status(serial)
    metadata_ms = (time.perf_counter()-metadata_started)*1000
    if not free_roam and (state['package'] != initial or activity_changed() or foreground_changed()):
        raise ControllerError('SCREEN_CHANGED', 'Foreground changed during metadata')
    if free_roam and state.get('package'):
        initial = state['package']
    state['ui'] = [] if sensitive else ui
    if sensitive:
        state['sensitive'] = True
    stable_ui = semantic_ui(state['ui'])
    state['fingerprint'] = state['uiFingerprint'] = digest({'package': initial, 'sensitive': True} if sensitive else {'package': initial, 'ui': stable_ui})
    encoding_ms = 0
    if png is not None:
        encoding_started = time.perf_counter()
        if production_adb:
            png = _downscale_png_if_large(png, 540)
        state['screenshot'] = base64.b64encode(png).decode('ascii')
        state['visualFingerprint'] = hashlib.sha256(png).hexdigest()
        encoding_ms = (time.perf_counter()-encoding_started)*1000
    state.update(observedAt=captured, capturedAt=captured, uiCapturedAt=ui_captured,
                 observationStartedAt=observation_started, uiSource=legacy_source, captureLatencyMs=round(capture_ms, 3),
                 uiCaptureLatencyMs=round(ui_latency, 3), portalQueryLatencyMs=round(portal_latency, 3),
                 portalQueryBytes=len(portal_raw.encode()), uiScreenshotSkewMs=round(abs(image_started-ui_started)*1000, 3),
                 observationElapsedMs=round((time.perf_counter()-started)*1000, 3))
    width, height = state.get('width'), state.get('height')
    rotation = state.get('rotation')
    windows, window_id = [], 'unknown'
    if source == 'accessibility':
        width, height, rotation = native['width'], native['height'], native['rotation']*90
        window_id = str(native.get('activeWindowId', 'unknown'))
        for w in native.get('windows', []):
            bounds = w.get('bounds') if isinstance(w, dict) else None
            if (not isinstance(bounds, list) or len(bounds) != 4 or any(type(v) is not int or abs(v) > 100000 for v in bounds)
                    or bounds[2] <= bounds[0] or bounds[3] <= bounds[1] or type(w.get('layer')) is not int):
                raise ControllerError('INVALID_UI', 'Invalid native window metadata')
            # OEM floating windows can extend off-screen; retain their visible occlusion.
            clipped = [max(0, bounds[0]), max(0, bounds[1]), min(width, bounds[2]), min(height, bounds[3])]
            if not rect(clipped, width, height):
                continue
            windows.append(dict(id=str(w['windowId']), package=w.get('package') or '', type=str(w.get('type', 'unknown')), layer=w['layer'],
                                bounds=clipped, active=w.get('active') is True, focused=w.get('focused') is True,
                                displayId=native['displayId'], rootStatus=w.get('rootStatus', 'unknown')))
    else:
        if system_windows and all(rect(w['bounds'], width, height) for w in system_windows):
            windows = system_windows
            app_window = next((w for w in windows if w['package'] == initial and w['active']), None)
            if not app_window and overlay_package:
                app_window = next((w for w in windows if w['package'] == overlay_package and w['active']), None)
            if app_window:
                window_id = app_window['id']
        diagnostics.append(dict(source='geometry', status='unknown', code='INSETS_FOCUS_UNKNOWN' if windows else 'WINDOWS_INSETS_UNKNOWN', elapsedMs=0))
    state.update(width=width, height=height, rotation=rotation)
    geometry = dict(width=width, height=height, rotation=rotation, displayId=native.get('displayId', 0) if source == 'accessibility' else 0,
                    insets=dict(left=0, top=0, right=0, bottom=0, known=False), safeBounds=[0, 0, width, height])
    # Native input-method windows are metadata, never action targets.
    keyboard = next((w['bounds'] for w in windows if w['type'] in {'2', 'input-method', 'TYPE_INPUT_METHOD'}), None)
    if keyboard:
        geometry['keyboardBounds'] = keyboard
    tree_status = 'unavailable' if source == 'none' else 'truncated' if native.get('truncated') and source == 'accessibility' else 'root-only' if len(ui) == 1 and not ui[0].get('clickable') and not ui[0].get('text') else 'complete'
    structure = digest(stable_ui)
    fingerprint = native['windowFingerprint'] if source == 'accessibility' else digest(dict(package=initial, rotation=rotation, windows=windows, system=system_fingerprint))
    expires = min(dt.datetime.fromisoformat(ui_captured), dt.datetime.fromisoformat(captured)) + dt.timedelta(milliseconds=config['maxObservationAgeMs'])
    screen = dict(protocolVersion=1, observationId=observation_id, windowId=window_id, windowFingerprint=fingerprint,
                  structureFingerprint=structure, activity=initial_activity, geometry=geometry, windows=windows,
                  tree=dict(source=source, status=tree_status, capturedAt=ui_captured, elapsedMs=round(ui_latency, 3), passwordEvidence=password),
                  protection=dict(secureWindow=secure, secureEvidence='system' if secure_known else 'unknown', passwordEvidence=password),
                  diagnostics=diagnostics, expiresAt=expires.isoformat(), current=True)
    if source == 'accessibility':
        screen['tree'].update({k: native[k] for k in ('snapshotId', 'serviceSessionId', 'generation', 'capturedElapsedMs') if k in native})
    if png is not None:
        from text_targets import png_size, InspectError
        try:
            pw, ph = png_size(png)
        except InspectError:
            pw, ph = 0, 0
        if 0 < pw <= 16384 and 0 < ph <= 16384 and pw*ph <= 32*1024*1024:
            screen['image'] = dict(id='img-'+uuid.uuid4().hex, observationId=observation_id, capturedAt=captured, source=image_source,
                                   width=pw, height=ph, sha256=state['visualFingerprint'], phoneActionable=True,
                                   transform=dict(crop=[0, 0, width, height], rotation=0, scaleX=width/pw, scaleY=height/ph))
        else:
            diagnostics.append(dict(source='screenshot', status='unavailable', code='INVALID_IMAGE_GEOMETRY', elapsedMs=0))
    state['screen'] = screen
    elapsed_ms = (time.perf_counter()-started)*1000
    state['observationElapsedMs'] = round(elapsed_ms, 3)
    # ADB exposes one blocking capture/transfer operation; do not invent a split.
    state['timing'] = dict(uiMs=round(ui_total_ms, 3), captureAndTransferMs=round(capture_ms, 3),
                           imageEncodingMs=round(encoding_ms, 3),
                           guardAndMetadataMs=round(max(0, elapsed_ms-ui_total_ms-capture_ms-encoding_ms), 3),
                           metadataMs=round(metadata_ms, 3),
                           totalMs=round(elapsed_ms, 3), imageBytes=len(png) if png is not None else 0)
    active_stream = getattr(controller, '_frame_stream', None)
    if active_stream and not active_stream.stopped and not sensitive:
        state['timing']['timeline'] = active_stream.stats()
    # Copies prevent caller mutation from turning a returned snapshot into authority.
    cached = copy.deepcopy(dict(serial=serial, state=state, native=native if source == 'accessibility' else {}, config=config,
                                allowed=permitted, additional=additional, png=png, created=time.monotonic(), imageStarted=image_started,
                                uiStarted=ui_started, evidenceStarted=min(ui_started, image_started), systemFingerprint=system_fingerprint, cancelled=False, freeRoam=free_roam))
    cached['state'].pop('screenshot', None)
    for old_id, old in list(controller._screen_cache.items()):
        old_screen = old['state']['screen']
        if old['serial'] == serial and (old_screen['windowFingerprint'] != fingerprint or old_screen['geometry'] != geometry or
                                       old.get('native', {}).get('eventSequence') != cached['native'].get('eventSequence') or
                                       old_screen['structureFingerprint'] != structure):
            controller._screen_cache.pop(old_id)
    controller._screen_cache[observation_id] = cached
    while len(controller._screen_cache) > 3:
        controller._screen_cache.popitem(last=False)
    return state


def ocr_paths():
    import os
    from pathlib import Path
    return (os.environ.get('PHONE_LIFE_TESSERACT', r'C:\Program Files\Tesseract-OCR\tesseract.exe'),
            os.environ.get('PHONE_LIFE_TESSDATA', str(Path(__file__).resolve().parent / 'tessdata-best')))


def perception_status(controller, serial):
    from text_targets import dependency_status
    controller.ensure(serial)
    started = time.monotonic()
    try:
        bridge = controller._device_bridge(serial, 'ui_capabilities', {}, 3)
    except ControllerError as error:
        bridge = dict(status='unavailable', reason=error.code)
    ready = dependency_status(*ocr_paths())
    try:
        from PIL import Image
        pillow = bool(Image)
    except ImportError:
        pillow = False
    return dict(serial=serial, uiProtocolVersion=1, accessibility=bridge,
                ocr={k: ready[k] for k in ('engine', 'ready', 'languages', 'reason')},
                imageComparison=dict(engine='Pillow', ready=pillow), elapsedMs=round((time.monotonic()-started)*1000, 3))


def screen_ocr(controller, serial, params):
    from text_targets import text_targets, InspectError
    started = time.monotonic()
    result = dict(observationId=params.get('observationId', ''), screenshotId=params.get('screenshotId', ''),
                  capturedAt=now(), elapsedMs=0, engine='tesseract-chi_sim+eng', status='unavailable', textTargets=[])
    try:
        entry = cached_observation(controller, serial, params.get('observationId'), params.get('screenshotId'))
        screen = entry['state']['screen']
        result['capturedAt'] = screen.get('image', {}).get('capturedAt', result['capturedAt'])
        if not entry['config']['ocrEnabled'] or not entry['png'] or screen['protection']['secureWindow'] or (not entry.get('freeRoam') and screen['protection']['passwordEvidence'] == 'positive'):
            result['reason'] = 'OCR_DISABLED_OR_PROTECTED'
            return result
        if not isinstance(params.get('screenshotId'), str) or not params['screenshotId']:
            raise ControllerError('INVALID_PARAMS', 'screenshotId is required')
        # OCR describes these immutable pixels; it does not validate the live phone.
        geometry = screen['geometry']
        if params.get('region') is not None and not rect(params['region'], geometry['width'], geometry['height']):
            raise ControllerError('INVALID_PARAMS', 'Invalid OCR region')
        output = text_targets(entry['png'], geometry['width'], geometry['height'], *ocr_paths(),
                              timeout=entry['config']['groundingTimeoutMs']/1000,
                              region=params.get('region'), transform=screen['image']['transform'])
        result.update(status='ok', textTargets=output['textTargets'])
        if params.get('region') is not None:
            result['region'] = params['region']
    except InspectError as error:
        result.update(status='unavailable' if error.code == 'OCR_UNAVAILABLE' else 'failed', reason=error.code)
    except ControllerError as error:
        if error.code == 'INVALID_PARAMS':
            raise
        result.update(status='stale' if error.code in {'SCREEN_STALE', 'SCREEN_CHANGED'} else 'failed', reason=error.code)
    finally:
        result['elapsedMs'] = round((time.monotonic()-started)*1000, 3)
    return result


def cached_observation(controller, serial, observation_id, screenshot_id=None):
    if not isinstance(observation_id, str) or not 0 < len(observation_id) <= 256:
        raise ControllerError('INVALID_PARAMS', 'Invalid observationId')
    entry = controller._screen_cache.get(observation_id)
    if entry is None or entry['serial'] != serial:
        raise ControllerError('SCREEN_STALE', 'Observation is not cached for this device')
    screen = entry['state']['screen']
    if time.monotonic() - entry['evidenceStarted'] > entry['config']['maxObservationAgeMs']/1000:
        controller._screen_cache.pop(observation_id, None)
        raise ControllerError('SCREEN_STALE', 'Observation expired; acquire a new observation')
    if screenshot_id is not None and (not isinstance(screenshot_id, str) or screen.get('image', {}).get('id') != screenshot_id):
        raise ControllerError('SCREEN_STALE', 'Screenshot does not belong to this observation')
    return entry
