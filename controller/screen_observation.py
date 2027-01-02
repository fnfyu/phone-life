"""Bounded current-screen evidence. PNGs and device references never leave RAM here."""
from __future__ import annotations

import base64
import copy
import datetime as dt
import hashlib
import json
import re
import threading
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


def _cached_battery(controller, serial, production_adb):
    now_mono = time.monotonic()
    battery_cache = getattr(controller, '_battery_cache', None)
    if battery_cache is None:
        battery_cache = {}
        controller._battery_cache = battery_cache
    cached_bat = battery_cache.get(serial)
    if production_adb and cached_bat and now_mono - cached_bat[0] < 60.0:
        return cached_bat[1], cached_bat[2]
    battery = controller.adb.text(serial, ['shell', 'dumpsys', 'battery'])
    level = re.search(r'^\s*level:\s*(\d+)', battery, re.M)
    temperature = re.search(r'^\s*temperature:\s*(-?\d+)', battery, re.M)
    bat_level = int(level.group(1)) if level else None
    bat_temp = int(temperature.group(1)) / 10 if temperature else None
    if production_adb:
        battery_cache[serial] = (now_mono, bat_level, bat_temp)
    return bat_level, bat_temp


def _cached_display_geometry(controller, serial, disp_raw):
    """Return (width, height, rotation_deg) using cached natural wm size + fresh display rotation."""
    now_mono = time.monotonic()
    geom_cache = getattr(controller, '_geom_cache', None)
    if geom_cache is None:
        geom_cache = {}
        controller._geom_cache = geom_cache
    cached_wh = geom_cache.get(serial)
    if cached_wh and now_mono - cached_wh[0] < 120.0:
        base_w, base_h = cached_wh[1], cached_wh[2]
    else:
        wm_raw = controller.adb.text(serial, ['shell', 'wm', 'size'], timeout=2.0)
        sizes = re.findall(r'(\d+)x(\d+)', wm_raw)
        if not sizes:
            return None
        base_w, base_h = int(sizes[-1][0]), int(sizes[-1][1])
        geom_cache[serial] = (now_mono, base_w, base_h)
    rot_m = re.search(r'(?:mCurrentRotation|SurfaceOrientation|curRotation)\s*=\s*(?:ROTATION_)?(\d+)', disp_raw or '')
    rot_val = int(rot_m.group(1)) if rot_m else 0
    rotation_deg = rot_val if rot_val in (0, 90, 180, 270) else (rot_val % 4) * 90
    if rotation_deg in (90, 270):
        return base_h, base_w, rotation_deg
    return base_w, base_h, rotation_deg


def _parse_system_protection(raw, displays_raw=None, *, details=False, windows_out=None):
    if len(raw.encode()) > 512 * 1024:
        return (False, False, '') if details else (False, False)
    # Named flags and Android LayoutParams.FLAG_SECURE (0x2000).
    flags = re.findall(r'\b(?:fl|flags)=\s*((?:0x)?[0-9a-fA-F]+)\b', raw)
    named_flags = re.findall(r'(?m)^[ \t]+(?:fl|flags)=([A-Z][A-Z0-9_]*(?:[ \t]+[A-Z][A-Z0-9_]*)*)[ \t]*\r?$', raw)
    secure = bool(re.search(r'\b(?:FLAG_SECURE|SECURE)\b', raw) or any(int(v, 16) & 0x2000 for v in flags))
    known = secure or bool((flags or named_flags) and re.search(r'Window\s*#?\d*\s*Window\{', raw))
    focus = set(re.findall(r'\bmCurrentFocus=Window\{([^\s}]+)', raw))
    if details and not focus and displays_raw is not None:
        if len(displays_raw.encode()) > 512 * 1024:
            return False, False, ''
        for block in re.split(r'(?m)(?=^[ \t]*Display: mDisplayId=)', displays_raw):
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


def system_protection(controller, serial, *, details=False, windows_out=None):
    """Bounded system metadata; unknown is not evidence that secure is absent."""
    raw = controller.adb.text(serial, ['shell', 'dumpsys', 'window', 'windows'], timeout=2)
    displays = None
    if details and not re.search(r'\bmCurrentFocus=Window\{[^\s}]+', raw):
        displays = controller.adb.text(serial, ['shell', 'dumpsys', 'window', 'displays'], timeout=2)
    return _parse_system_protection(raw, displays, details=details, windows_out=windows_out)


_VPN_IFACE_RE = re.compile(r'(?m)^\s*(?:tun|tap|wg|ppp)\d+:')
_VPN_APP_PKG_RE = re.compile(
    r'clash|v2ray|shadowsocks|vpn|nekobox|singbox|wireguard|surfboard|kitsunebi|sagernet|flclash',
    re.I,
)
_ASYNC_META_LOCK = threading.Lock()


def _parse_vpn_active(net_dev_raw):
    return bool(_VPN_IFACE_RE.search(net_dev_raw or ''))


def _schedule_vpn_refresh(controller, serial, package):
    with _ASYNC_META_LOCK:
        inflight = getattr(controller, '_vpn_inflight', None)
        if inflight is None:
            inflight = set()
            controller._vpn_inflight = inflight
        if serial in inflight:
            return
        inflight.add(serial)

    def _run():
        try:
            raw = controller.adb.text(serial, ['shell', 'cat', '/proc/net/dev'], timeout=1.5)
            val = _parse_vpn_active(raw)
            cache = getattr(controller, '_vpn_cache', None)
            if cache is None:
                cache = {}
                controller._vpn_cache = cache
            cache[serial] = (time.monotonic(), package, val)
        except Exception:
            pass
        finally:
            with _ASYNC_META_LOCK:
                inflight.discard(serial)

    threading.Thread(target=_run, name=f'vpn-refresh-{serial}', daemon=True).start()


def _cached_vpn_active(controller, serial, package, production_adb, *, non_blocking=False):
    if not production_adb:
        return None
    cache = getattr(controller, '_vpn_cache', None)
    if cache is None:
        cache = {}
        controller._vpn_cache = cache
    now_mono = time.monotonic()
    cached = cache.get(serial)
    if non_blocking:
        if cached is not None:
            age = now_mono - cached[0]
            left_vpn_app = cached[1] != package and bool(_VPN_APP_PKG_RE.search(cached[1] or ''))
            if age >= 30.0 or left_vpn_app:
                _schedule_vpn_refresh(controller, serial, package)
            return cached[2]
        _schedule_vpn_refresh(controller, serial, package)
        return None
    if cached and cached[1] == package and now_mono - cached[0] < 10.0:
        return cached[2]
    try:
        raw = controller.adb.text(serial, ['shell', 'cat', '/proc/net/dev'], timeout=1.5)
        val = _parse_vpn_active(raw)
        cache[serial] = (now_mono, package, val)
        return val
    except Exception:
        return None


def _schedule_device_senses_refresh(controller, serial):
    with _ASYNC_META_LOCK:
        inflight = getattr(controller, '_senses_inflight', None)
        if inflight is None:
            inflight = set()
            controller._senses_inflight = inflight
        if serial in inflight:
            return
        inflight.add(serial)

    def _run():
        try:
            now_mono = time.monotonic()
            raw_senses = controller._device_bridge(serial, 'device_senses', {}, 1.5)
            if isinstance(raw_senses, dict) and raw_senses.get('status') == 'completed':
                active_media_pkgs = []
                if raw_senses.get('musicActive') is True:
                    ms_cache = getattr(controller, '_media_session_cache', None)
                    if ms_cache is None:
                        ms_cache = {}
                        controller._media_session_cache = ms_cache
                    cached_ms = ms_cache.get(serial)
                    if cached_ms and now_mono - cached_ms[0] < 30.0:
                        active_media_pkgs = cached_ms[1]
                    else:
                        try:
                            ms_out = controller.adb.text(serial, ['shell', 'dumpsys', 'media_session'], timeout=2.0)
                            cur_pkg = None
                            for line in ms_out.splitlines():
                                m_pkg = re.search(r'package=([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)', line)
                                if m_pkg:
                                    cur_pkg = m_pkg.group(1)
                                if cur_pkg and ('state=3' in line or 'PLAYING' in line) and 'PlaybackState' in line:
                                    if cur_pkg not in active_media_pkgs:
                                        active_media_pkgs.append(cur_pkg)
                        except Exception:
                            pass
                        ms_cache[serial] = (now_mono, active_media_pkgs[:4])
                device_senses = dict(
                    mediaVolume=raw_senses.get('mediaVolume'),
                    mediaMaxVolume=raw_senses.get('mediaMaxVolume'),
                    mediaMuted=raw_senses.get('mediaMuted'),
                    musicActive=raw_senses.get('musicActive'),
                    audioOutput=raw_senses.get('audioOutput'),
                    orientation=raw_senses.get('orientation'),
                    rotation=raw_senses.get('rotation'),
                    charging=raw_senses.get('charging'),
                    plugType=raw_senses.get('plugType'),
                    activeMediaPackages=active_media_pkgs[:4],
                    battery=raw_senses.get('battery'),
                    temperature=raw_senses.get('temperature'),
                )
                senses_cache = getattr(controller, '_senses_cache', None)
                if senses_cache is None:
                    senses_cache = {}
                    controller._senses_cache = senses_cache
                senses_cache[serial] = (time.monotonic(), device_senses)
                if device_senses.get('battery') is not None:
                    battery_cache = getattr(controller, '_battery_cache', None)
                    if battery_cache is None:
                        battery_cache = {}
                        controller._battery_cache = battery_cache
                    battery_cache[serial] = (
                        time.monotonic(),
                        device_senses.get('battery'),
                        device_senses.get('temperature'),
                    )
        except Exception:
            pass
        finally:
            with _ASYNC_META_LOCK:
                inflight.discard(serial)

    threading.Thread(target=_run, name=f'senses-refresh-{serial}', daemon=True).start()


_BATCH_MARKERS = ('__PL_POLICY__', '__PL_ACT__', '__PL_WIN__', '__PL_DISP__')


def _batch_device_state(controller, serial):
    """Collect unlock state, foreground activity, and window protection in one adb shell roundtrip."""
    script = (
        'printf "__PL_POLICY__\\n"; dumpsys window policy | grep -E "showing|mIsShowing|isStatusBarKeyguard" || true; '
        'printf "\\n__PL_ACT__\\n"; dumpsys activity activities | grep -E "mResumedActivity|topResumedActivity|ResumedActivity" || true; '
        'printf "\\n__PL_WIN__\\n"; dumpsys window windows; '
        'printf "\\n__PL_DISP__\\n"; dumpsys window displays | grep -E "Display: mDisplayId=|mCurrentFocus|mCurrentRotation|SurfaceOrientation|curRotation" || true'
    )
    raw = controller.adb.text(serial, ['shell', script], timeout=3)
    parts = {}
    for idx, marker in enumerate(_BATCH_MARKERS):
        start = raw.find(marker)
        if start < 0:
            raise ControllerError('ADB_FAILED', 'Incomplete batched device state')
        body_start = start + len(marker)
        end = raw.find(_BATCH_MARKERS[idx + 1], body_start) if idx + 1 < len(_BATCH_MARKERS) else len(raw)
        parts[marker] = raw[body_start:end]
    policy = parts['__PL_POLICY__']
    states = re.findall(r'(?:\bshowing|\bmIsShowing|\bisStatusBarKeyguard)\s*=\s*([^\s,}]+)', policy)
    if 'true' in states:
        raise ControllerError('LOCKED_SCREEN', 'Device is locked; unlock physically before observation or execution')
    if not states or any(state != 'false' for state in states):
        raise ControllerError('LOCK_STATE_UNKNOWN', 'Cannot positively verify unlocked state; observation and execution denied')
    act_raw = parts['__PL_ACT__']
    match = re.search(r'(?:mResumedActivity|topResumedActivity|ResumedActivity)[^\n]*?\s([A-Za-z][A-Za-z0-9_.]*)/([A-Za-z0-9_.$]+)', act_raw)
    if not match:
        controller._foreground_activity.pop(serial, None)
        raise ControllerError('FOREGROUND_UNKNOWN', 'Cannot reliably determine foreground package; observation denied')
    pkg = match.group(1)
    controller._foreground_activity[serial] = pkg + '/' + match.group(2)
    return pkg, parts['__PL_WIN__'], parts['__PL_DISP__']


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
        if stream is None and started >= getattr(controller, '_hw_stream_retry_after', 0) and (0 < started - previous < 300 or post_action):
            try:
                from screen_timeline import HardwareScreenTimeline
                hw = HardwareScreenTimeline(controller.adb.path, serial, idle_timeout=120.0)
                if post_action:
                    png, stamp, captured = hw.wait_for_change_or_stable(
                        not_before,
                        baseline_sha=baseline_visual_sha,
                        max_wait=0.65,
                        stable_ms=150,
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
                    kwargs = {'baseline_sha': baseline_visual_sha, 'max_wait': 0.65, 'stable_ms': 150}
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
        elif started >= controller._stream_retry_after and (0 < started - previous < 300 or post_action):
            try:
                from frame_stream import FrameStream
                controller._frame_stream = stream = FrameStream(controller.adb.path, serial, idle_timeout=120.0)
                if post_action:
                    png, stamp, captured = stream.wait_for_change_or_stable(
                        not_before,
                        baseline_sha=baseline_visual_sha,
                        max_wait=0.65,
                        stable_ms=150,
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


def _downscale_png_if_large(png: bytes, max_width: int = 540, *, as_jpeg: bool = False) -> bytes:
    """Downscale high-DPI phone screenshots (e.g. 1080x2400 -> 540x1200) and optionally encode JPEG for fast vision transfer."""
    from text_targets import png_size, InspectError
    try:
        pw, ph = png_size(png)
    except InspectError:
        return png
    if pw <= max_width and (not as_jpeg or len(png) <= 90_000):
        return png
    try:
        import io
        from PIL import Image
        with Image.open(io.BytesIO(png)) as img:
            work = img
            if pw > max_width:
                new_h = max(1, round(ph * max_width / pw))
                work = img.resize((max_width, new_h), Image.Resampling.BILINEAR)
            out = io.BytesIO()
            if as_jpeg:
                work.convert('RGB').save(out, format='JPEG', quality=82, optimize=True)
                jpeg_bytes = out.getvalue()
                return jpeg_bytes if len(jpeg_bytes) < len(png) else png
            else:
                work.save(out, format='PNG', compress_level=1)
                return out.getvalue()
    except Exception:
        return png


_TRANSIENT_CREDENTIAL_RE = re.compile(
    r'验证码|校验码|动态码|授权码|认证码|口令|密码|令牌|密钥|凭据|verification|one.?time|password|passcode|otp|credential|secret|api.?key|access.?key|security.?code',
    re.I,
)
_TRANSIENT_TOKEN_RE = re.compile(r'(?i)(?:bearer\s+\S+|[A-Za-z0-9_+/=-]{32,})')
_VALID_TRANSIENT_KINDS = {'toast', 'announcement', 'window-toast', 'flash-banner', 'notification'}


def _clean_transient_text(raw) -> str:
    if not isinstance(raw, str):
        return ''
    text = re.sub(r'[\x00-\x1f\x7f\s]+', ' ', raw).strip()
    if len(text) < 2 or _TRANSIENT_CREDENTIAL_RE.search(text):
        return ''
    return _TRANSIENT_TOKEN_RE.sub('[redacted]', text)[:160]


def _extract_native_transient_notices(native, *, sensitive: bool, free_roam: bool, blocked_packages: set[str]) -> list[dict]:
    if sensitive or not isinstance(native, dict):
        return []
    raw_list = native.get('transientNotices')
    if not isinstance(raw_list, list):
        return []
    out: list[dict] = []
    seen: set[tuple[str, str]] = set()
    for item in raw_list[-10:]:
        if not isinstance(item, dict):
            continue
        pkg = str(item.get('package') or '').strip()
        if not pkg or pkg == 'com.dsh.phonelife.voice':
            continue
        if not free_roam and pkg in blocked_packages:
            continue
        text = _clean_transient_text(item.get('text'))
        if not text:
            continue
        kind = str(item.get('kind') or 'toast')
        if kind not in _VALID_TRANSIENT_KINDS:
            kind = 'toast'
        age_ms = item.get('ageMs')
        if isinstance(age_ms, (int, float)) and not isinstance(age_ms, bool) and age_ms > 30000:
            continue
        dedup = (pkg, text.lower())
        if dedup in seen:
            continue
        seen.add(dedup)
        entry = {
            'at': str(item.get('at') or now()),
            'package': pkg,
            'kind': kind,
            'text': text,
            'source': 'accessibility',
        }
        if isinstance(age_ms, (int, float)) and not isinstance(age_ms, bool) and age_ms >= 0:
            entry['ageMs'] = int(round(age_ms))
        out.append(entry)
    return out[-8:]


def _band_diff_ratio(img_a, img_b, box: tuple[int, int, int, int], threshold: int = 24) -> float:
    from PIL import ImageChops
    diff = ImageChops.difference(img_a.crop(box), img_b.crop(box))
    hist = diff.histogram()
    total = max(1, (box[2] - box[0]) * (box[3] - box[1]))
    changed = sum(hist[threshold:])
    return changed / total


def _scan_timeline_flash_notices(
    active_stream,
    *,
    flash_scan_since_ms: float | None,
    width: int,
    height: int,
    package: str,
    ui_nodes: list[dict],
    existing_notices: list[dict],
    config: dict,
) -> list[dict]:
    """Detect a transient top/bottom banner that appeared in mid-action timeline frames and vanished by post-observe."""
    if (
        not active_stream
        or getattr(active_stream, 'stopped', True)
        or flash_scan_since_ms is None
        or not config.get('ocrEnabled')
        or width <= 0
        or height <= 0
        or not hasattr(active_stream, 'slice')
        or not hasattr(active_stream, 'wall_to_mono')
    ):
        return []
    # Skip OCR fallback if Accessibility already captured a fresh transient notice for this package after dispatch.
    for n in existing_notices:
        if n.get('package') == package and n.get('source') == 'accessibility':
            try:
                ts_ms = dt.datetime.fromisoformat(str(n.get('at', '')).replace('Z', '+00:00')).timestamp() * 1000.0
                if ts_ms >= flash_scan_since_ms - 1000.0:
                    return []
            except Exception:
                pass
    try:
        since_mono = active_stream.wall_to_mono(flash_scan_since_ms / 1000.0)
        frames = active_stream.slice(since_mono, max_frames=10)
    except Exception:
        return []
    if len(frames) < 2:
        return []
    try:
        import io
        from PIL import Image
        with Image.open(io.BytesIO(frames[-1][0])) as final_raw:
            final_g = final_raw.convert('L').resize((128, 128), Image.Resampling.BILINEAR)
        top_box = (0, 8, 128, 32)
        mid_box = (0, 36, 128, 84)
        bot_box = (0, 88, 128, 122)
        best = None  # (score, png, iso, band)
        # Prefer strictly intermediate frames when 3+ frames exist so pre-tap frames are not confused with post-tap flashes.
        candidates = (frames[1:-1] if len(frames) >= 3 else frames[:-1])[-6:]
        for png_bytes, _mono, iso, _sha in reversed(candidates):
            try:
                with Image.open(io.BytesIO(png_bytes)) as cand_raw:
                    cand_g = cand_raw.convert('L').resize((128, 128), Image.Resampling.BILINEAR)
            except Exception:
                continue
            body_ratio = _band_diff_ratio(cand_g, final_g, mid_box)
            if body_ratio >= 0.18:
                continue
            top_ratio = _band_diff_ratio(cand_g, final_g, top_box)
            bot_ratio = _band_diff_ratio(cand_g, final_g, bot_box)
            for band, ratio in (('bottom', bot_ratio), ('top', top_ratio)):
                if ratio >= 0.035 and ratio >= max(0.035, body_ratio * 1.6):
                    score = ratio - body_ratio * 0.5
                    if best is None or score > best[0]:
                        best = (score, png_bytes, iso, band)
        if best is None:
            return []
        _, flash_png, flash_iso, band = best
        region = (
            [0, max(0, int(height * 0.06)), width, min(height, int(height * 0.26))]
            if band == 'top'
            else [0, max(0, int(height * 0.68)), width, min(height, int(height * 0.96))]
        )
        from text_targets import text_targets
        ocr_out = text_targets(
            flash_png,
            width,
            height,
            *ocr_paths(),
            timeout=min(3.0, float(config.get('groundingTimeoutMs', 5000)) / 1000.0),
            region=region,
        )
        visible_lower = {
            re.sub(r'\s+', '', str(n.get('text') or n.get('description') or '')).lower()
            for n in ui_nodes
            if n.get('visible') is not False and not n.get('password')
        }
        visible_lower.discard('')
        flashed_lines: list[str] = []
        seen_lines: set[str] = set()
        for t in ocr_out.get('textTargets', []):
            if float(t.get('confidence', 0)) < 65.0:
                continue
            cleaned = _clean_transient_text(t.get('text'))
            if not cleaned or re.fullmatch(r'[\d:./%\-\s]+', cleaned):
                continue
            compact = re.sub(r'\s+', '', cleaned).lower()
            if len(compact) < 2 or compact in seen_lines:
                continue
            if any(compact == v or (len(compact) >= 3 and compact in v) for v in visible_lower):
                continue
            seen_lines.add(compact)
            flashed_lines.append(cleaned)
        if not flashed_lines:
            return []
        joined = ' · '.join(flashed_lines)[:140]
        return [{
            'at': str(flash_iso or now()),
            'package': package,
            'kind': 'flash-banner',
            'text': joined,
            'source': 'timeline-flash-ocr',
        }]
    except Exception:
        return []


def observe(controller, serial, include_screenshot=False, additional=None, allowed_sensitive=None, *, perception=None, free_roam=False, data_consent=None, post_action=False, baseline_visual_sha=None, flash_scan_since_ms=None):
    config = options(perception)
    if type(free_roam) is not bool or data_consent is not None and type(data_consent) is not bool:
        raise ControllerError('INVALID_PARAMS', 'freeRoam and dataConsent must be boolean')
    started, observation_started = time.perf_counter(), now()
    observation_id = 'obs-' + uuid.uuid4().hex
    production_adb = isinstance(controller.adb, Adb) and controller.adb.runner is android_controller.subprocess.run
    permitted = controller.sensitive | (additional or set()) if free_roam else allowed_sensitive
    batched_win_raw = None
    batched_disp_raw = None
    prefetched_native = None
    prefetched_native_err = None
    prefetched_native_elapsed = 0.0
    if production_adb:
        from concurrent.futures import ThreadPoolExecutor

        hint_act = getattr(controller, '_foreground_activity', {}).get(serial, '')
        hint_pkg = hint_act.split('/', 1)[0] if '/' in hint_act else ''

        def _fetch_batched():
            return _batch_device_state(controller, serial)

        def _fetch_ui_prefetch():
            t0 = time.monotonic()
            try:
                res = controller._device_bridge(
                    serial,
                    'ui_snapshot',
                    {'observationId': observation_id, 'expectedPackage': hint_pkg, 'maxNodes': 600},
                    2,
                )
                return res, None, time.monotonic() - t0
            except ControllerError as err:
                return None, err, time.monotonic() - t0

        try:
            if hint_pkg:
                with ThreadPoolExecutor(max_workers=2) as pool:
                    fut_batch = pool.submit(_fetch_batched)
                    fut_ui = pool.submit(_fetch_ui_prefetch)
                    initial, batched_win_raw, batched_disp_raw = fut_batch.result()
                    prefetched_native, prefetched_native_err, prefetched_native_elapsed = fut_ui.result()
            else:
                initial, batched_win_raw, batched_disp_raw = _fetch_batched()
        except ControllerError as err:
            if err.code in {'LOCKED_SCREEN', 'LOCK_STATE_UNKNOWN', 'SENSITIVE_SCREEN', 'DEVICE_NOT_CONNECTED'}:
                controller.stop_frames()
                raise
            controller.ensure(serial)
            initial = controller._allowed_foreground(serial, additional, permitted)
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
    if production_adb and batched_win_raw is not None:
        secure, secure_known, system_fingerprint = _parse_system_protection(
            batched_win_raw, batched_disp_raw, details=True, windows_out=system_windows
        )
        try:
            if (
                prefetched_native is not None
                and prefetched_native_err is None
                and (not prefetched_native.get('package') or prefetched_native.get('package') == initial)
            ):
                native = prefetched_native
            else:
                native = controller._device_bridge(
                    serial,
                    'ui_snapshot',
                    {'observationId': observation_id, 'expectedPackage': initial, 'maxNodes': 600},
                    2,
                )
            ui = native_nodes(native, observation_id, initial, allow_password=free_roam)
            if ui is not None:
                source = 'accessibility' if all(k in native for k in ('width', 'height', 'rotation', 'displayId', 'windowFingerprint')) else 'none'
        except ControllerError as error:
            if error.code not in {'PHONE_BRIDGE_UNAVAILABLE', 'PHONE_BRIDGE_UPDATE_REQUIRED', 'PHONE_BRIDGE_RESULT_UNAVAILABLE', 'ADB_FAILED', 'ADB_TIMEOUT'}:
                raise
            diagnostics.append(dict(source='accessibility', status='unavailable', code=error.code, elapsedMs=round((time.monotonic()-native_started)*1000, 3)))
    elif production_adb:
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
        # When freeRoam reads from the live, non-secure hardware timeline right after batched
        # system_protection already succeeded, skip the redundant second dumpsys window windows.
        active_hw_stream = getattr(controller, '_frame_stream', None)
        hw_stream_alive = (
            active_hw_stream is not None
            and not getattr(active_hw_stream, 'stopped', False)
            and getattr(active_hw_stream, 'latest', None) is not None
        )
        if (
            free_roam
            and image_source == 'adb-hw-stream'
            and capture_ms < 1200.0
            and secure_known
            and not secure
            and hw_stream_alive
        ):
            after_secure, after_known, after_fingerprint = False, True, system_fingerprint
        elif free_roam:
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
    device_senses = None
    if source == 'accessibility':
        senses_cache = getattr(controller, '_senses_cache', None)
        if senses_cache is None:
            senses_cache = {}
            controller._senses_cache = senses_cache
        now_mono = time.monotonic()
        cached_senses = senses_cache.get(serial)
        if production_adb:
            if cached_senses is not None:
                device_senses = cached_senses[1]
                if now_mono - cached_senses[0] >= 45.0:
                    _schedule_device_senses_refresh(controller, serial)
            else:
                _schedule_device_senses_refresh(controller, serial)
        if device_senses and device_senses.get('battery') is not None:
            bat_level = device_senses.get('battery')
            bat_temp = device_senses.get('temperature')
        else:
            bat_level, bat_temp = _cached_battery(controller, serial, production_adb)
        state = dict(serial=serial, connected=True, package=initial,
                     battery=bat_level,
                     temperature=bat_temp,
                     width=native['width'], height=native['height'], rotation=native['rotation']*90,
                     gestureControl=dict(installed=True, enabled=True))
        if device_senses:
            state['deviceSenses'] = {k: v for k, v in device_senses.items() if k not in {'battery', 'temperature'} and v is not None}
    elif production_adb and batched_disp_raw is not None:
        # Avoid falling back to controller.status(serial)'s 6 serial ADB calls on portal/uia frames.
        geom = _cached_display_geometry(controller, serial, batched_disp_raw)
        if geom is not None:
            bat_level, bat_temp = _cached_battery(controller, serial, production_adb)
            state = dict(serial=serial, connected=True, package=initial,
                         battery=bat_level, temperature=bat_temp,
                         width=geom[0], height=geom[1], rotation=geom[2])
        else:
            state = controller.status(serial)
    else:
        state = controller.status(serial)
    vpn_active = _cached_vpn_active(
        controller, serial, state.get('package') or initial, production_adb, non_blocking=True
    )
    if vpn_active is not None:
        state['deviceSenses'] = {**(state.get('deviceSenses') or {}), 'vpnActive': vpn_active}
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
    full_png = png
    wire_image_dims = None
    if png is not None:
        encoding_started = time.perf_counter()
        if production_adb:
            wire_png = _downscale_png_if_large(png, 540, as_jpeg=bool(free_roam))
            if free_roam and wire_png[:2] == b'\xff\xd8':
                from text_targets import png_size, InspectError
                try:
                    fw, fh = png_size(full_png)
                    wire_image_dims = (min(fw, 540), max(1, round(fh * min(fw, 540) / fw))) if fw > 540 else (fw, fh)
                except InspectError:
                    wire_image_dims = None
            png = wire_png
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
        if wire_image_dims is not None:
            pw, ph = wire_image_dims
        else:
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
    blocked_notice_pkgs = (controller.sensitive | (additional or set())) - (permitted or set())
    transient_notices = _extract_native_transient_notices(
        native,
        sensitive=bool(sensitive),
        free_roam=bool(free_roam),
        blocked_packages=blocked_notice_pkgs,
    )
    if post_action and flash_scan_since_ms is not None and not sensitive and not secure:
        flash_notices = _scan_timeline_flash_notices(
            active_stream,
            flash_scan_since_ms=flash_scan_since_ms,
            width=int(width or 0),
            height=int(height or 0),
            package=initial,
            ui_nodes=ui,
            existing_notices=transient_notices,
            config=config,
        )
        if flash_notices:
            seen_pairs = {(n['package'], n['text'].lower()) for n in transient_notices}
            for fn in flash_notices:
                if (fn['package'], fn['text'].lower()) not in seen_pairs:
                    transient_notices.append(fn)
    if transient_notices:
        state['transientNotices'] = transient_notices[-8:]
    # Copies prevent caller mutation from turning a returned snapshot into authority.
    cached = copy.deepcopy(dict(serial=serial, state=state, native=native if source == 'accessibility' else {}, config=config,
                                allowed=permitted, additional=additional, png=png, fullPng=full_png, created=time.monotonic(), imageStarted=image_started,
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
        raw_image = entry.get('fullPng') or entry.get('png')
        if not entry['config']['ocrEnabled'] or not raw_image or screen['protection']['secureWindow'] or (not entry.get('freeRoam') and screen['protection']['passwordEvidence'] == 'positive'):
            result['reason'] = 'OCR_DISABLED_OR_PROTECTED'
            return result
        if not isinstance(params.get('screenshotId'), str) or not params['screenshotId']:
            raise ControllerError('INVALID_PARAMS', 'screenshotId is required')
        if not raw_image.startswith(b"\x89PNG\r\n\x1a\n"):
            try:
                import io
                from PIL import Image
                with Image.open(io.BytesIO(raw_image)) as img:
                    buf = io.BytesIO()
                    img.convert('RGB').save(buf, format='PNG', compress_level=1)
                    raw_image = buf.getvalue()
            except Exception:
                pass
        # OCR describes these immutable pixels; it does not validate the live phone.
        geometry = screen['geometry']
        if params.get('region') is not None and not rect(params['region'], geometry['width'], geometry['height']):
            raise ControllerError('INVALID_PARAMS', 'Invalid OCR region')
        output = text_targets(raw_image, geometry['width'], geometry['height'], *ocr_paths(),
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


def cached_observation(controller, serial, observation_id, screenshot_id=None, max_age_s=None):
    if not isinstance(observation_id, str) or not 0 < len(observation_id) <= 256:
        raise ControllerError('INVALID_PARAMS', 'Invalid observationId')
    entry = controller._screen_cache.get(observation_id)
    if entry is None or entry['serial'] != serial:
        raise ControllerError('SCREEN_STALE', 'Observation is not cached for this device')
    screen = entry['state']['screen']
    limit_s = float(max_age_s) if max_age_s is not None else entry['config']['maxObservationAgeMs']/1000
    if time.monotonic() - entry['evidenceStarted'] > limit_s:
        controller._screen_cache.pop(observation_id, None)
        raise ControllerError('SCREEN_STALE', 'Observation expired; acquire a new observation')
    if screenshot_id is not None and (not isinstance(screenshot_id, str) or screen.get('image', {}).get('id') != screenshot_id):
        raise ControllerError('SCREEN_STALE', 'Screenshot does not belong to this observation')
    return entry


def crop_region(controller, serial, params):
    import io
    from PIL import Image
    # Read-only crop of the exact screenshot already presented to the model; allow up to 5 min
    # so slow thinking turns never fail zoom_region with SCREEN_STALE.
    entry = cached_observation(controller, serial, params.get('observationId'), params.get('screenshotId'), max_age_s=300.0)
    raw_png = entry.get('fullPng') or entry.get('png')
    if not raw_png:
        raise ControllerError('SCREEN_STALE', 'Observation has no screenshot pixels')
    screen = entry['state']['screen']
    if screen['protection']['secureWindow'] or (not entry.get('freeRoam') and screen['protection']['passwordEvidence'] == 'positive'):
        raise ControllerError('SCREEN_PROTECTED', 'Protected screen cannot be cropped')
    region = params.get('region')
    with Image.open(io.BytesIO(raw_png)) as img:
        orig_w, orig_h = img.size
        if region == 'auto' or region is None:
            # Prefer dense text / chat image / content band from UI nodes, else middle reading zone.
            ui_nodes = entry['state'].get('ui') or []
            dev_w = max(1, screen['geometry']['width'])
            dev_h = max(1, screen['geometry']['height'])
            best_box = None
            best_score = -1.0
            for n in ui_nodes:
                b = n.get('bounds')
                if not isinstance(b, list) or len(b) != 4:
                    continue
                bw, bh = b[2] - b[0], b[3] - b[1]
                if bw < dev_w * 0.12 or bh < dev_h * 0.06 or (bw > dev_w * 0.96 and bh > dev_h * 0.85):
                    continue
                cls = str(n.get('className') or '')
                txt = str(n.get('text') or n.get('description') or '')
                is_img = 'ImageView' in cls or 'Photo' in cls or 'Sticker' in cls or 'Image' in str(n.get('resourceId') or '')
                score = (len(txt) * 1.5) + (180.0 if is_img and bw >= dev_w * 0.18 and bh >= dev_h * 0.08 else 0.0)
                if score > best_score:
                    best_score = score
                    best_box = [b[0] / dev_w, b[1] / dev_h, b[2] / dev_w, b[3] / dev_h]
            if best_box is not None and best_score >= 30:
                pad = 0.05
                nx1 = max(0.0, best_box[0] - pad)
                ny1 = max(0.0, best_box[1] - pad)
                nx2 = min(1.0, best_box[2] + pad)
                ny2 = min(1.0, best_box[3] + pad)
            else:
                nx1, ny1, nx2, ny2 = 0.05, 0.18, 0.95, 0.78
        else:
            if not isinstance(region, list) or len(region) != 4 or any(not isinstance(v, (int, float)) or isinstance(v, bool) for v in region):
                raise ControllerError('INVALID_PARAMS', 'region must be "auto" or [x1,y1,x2,y2] in 0..1000')
            nx1, ny1, nx2, ny2 = [max(0.0, min(1000.0, float(v))) / 1000.0 for v in region]
            if nx2 <= nx1 + 0.02 or ny2 <= ny1 + 0.02:
                raise ControllerError('INVALID_PARAMS', 'region must have positive width and height')
        x1 = max(0, min(orig_w - 1, int(round(nx1 * orig_w))))
        y1 = max(0, min(orig_h - 1, int(round(ny1 * orig_h))))
        x2 = max(x1 + 16, min(orig_w, int(round(nx2 * orig_w))))
        y2 = max(y1 + 16, min(orig_h, int(round(ny2 * orig_h))))
        cropped = img.crop((x1, y1, x2, y2)).convert('RGB')
        if cropped.width > 960:
            ratio = 960.0 / cropped.width
            cropped = cropped.resize((960, max(1, int(round(cropped.height * ratio)))), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        cropped.save(buf, format='PNG', compress_level=1)
        crop_w, crop_h = cropped.size
        cropped.close()
    return dict(
        png=base64.b64encode(buf.getvalue()).decode('ascii'),
        cropPx=[x1, y1, x2, y2],
        cropNormalized=[round(x1 * 1000 / orig_w), round(y1 * 1000 / orig_h), round(x2 * 1000 / orig_w), round(y2 * 1000 / orig_h)],
        originalSize=[orig_w, orig_h],
        cropSize=[crop_w, crop_h],
        observationId=screen['observationId'],
        package=entry['state'].get('package', ''),
    )
