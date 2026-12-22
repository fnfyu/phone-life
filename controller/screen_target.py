"""One target, one command attempt. Cached source evidence is never caller authority."""
from __future__ import annotations

import copy
import datetime as dt
import io
import math
import re
import time

from android_controller import ControllerError
from screen_observation import cached_observation, capture_png, digest, native_nodes, rect, system_protection

SOURCES = {'accessibility', 'portal', 'uiautomator', 'ocr', 'vision'}


def identifier(value):
    return isinstance(value, str) and bool(re.fullmatch(r'[A-Za-z0-9_.:-]{1,256}', value))


def edge_system_window(window, width, height):
    """Match only bounded non-focus TYPE_SYSTEM edge strips; never dialogs/IME."""
    b = window['bounds']
    if str(window.get('type')) != '3' or window.get('active') or window.get('focused') or not rect(b, width, height):
        return False
    return ((b[0] == 0 or b[2] == width) and b[2]-b[0] <= max(16, width//10) or
            (b[1] == 0 or b[3] == height) and b[3]-b[1] <= max(16, height//10))


def outcome(request_id, dispatched=False, acknowledged=False, reason=None, transport=None):
    value = dict(status='ACKNOWLEDGED_OUTCOME_UNKNOWN' if acknowledged else 'NOT_DISPATCHED' if dispatched is False else 'DISPATCH_OUTCOME_UNKNOWN',
                 dispatched=dispatched, acknowledged=acknowledged, verified=False, deliveryVerified=False, requestId=request_id)
    if reason:
        value['diagnostics'] = [reason]
    if transport:
        value['transport'] = transport
    return value


def fail(code):
    error = ControllerError(code, 'Target preparation rejected; no command dispatched')
    error.dispatched = False
    raise error


def node_role(node):
    name = node.get('className', '').lower()
    return ('textbox' if node.get('editable') else 'checkbox' if 'checkbox' in name else
            'switch' if 'switch' in name else 'button' if 'button' in name else
            'image' if 'image' in name else 'button' if node.get('clickable') else 'text')


def node_proof(state, screen, candidate, intent):
    nodes = [n for n in state['ui'] if (candidate.get('nodeId') is None or n.get('id') == candidate['nodeId']) and
             (candidate.get('nodeRef') is None or n.get('nodeRef') == candidate['nodeRef'])]
    if len(nodes) != 1:
        fail('NODE_NOT_CACHED')
    node = nodes[0]
    active_window = next((w for w in screen.get('windows', []) if w.get('id') == screen.get('windowId')), None)
    expected_package = active_window['package'] if active_window and active_window.get('package') else state['package']
    if (node.get('bounds') != candidate['boundsPx'] or node.get('password') is not False or
            any(node.get(k, True) is not True for k in ('visible', 'enabled', 'clickable')) or
            node.get('windowId', screen['windowId']) != screen['windowId'] or node.get('package') != expected_package):
        fail('NODE_CHANGED')
    actual_source = screen['tree']['source']
    if actual_source not in candidate['sources'] or any(s in {'accessibility', 'portal', 'uiautomator'} and s != actual_source for s in candidate['sources']):
        fail('NODE_SOURCE_CHANGED')
    if candidate['role'] != node_role(node):
        fail('NODE_LABELS_CHANGED')
    if intent.get('role') and intent['role'].lower() not in {node_role(node), node.get('className', '').lower(), 'listitem'}:
        fail('NODE_LABELS_CHANGED')
    # The text anchor may be the same node or a bounded, real descendant of the
    # actionable ancestor. Caller-provided labels must not hide the real button.
    for original in state['ui']:
        if original.get('bounds') != candidate['anchorBoundsPx'] or original.get('package') != expected_package or original.get('password') is not False:
            continue
        if original.get('windowId', screen['windowId']) != screen['windowId'] or any(original.get(k, True) is not True for k in ('visible', 'enabled')):
            continue
        current = original
        for _ in range(5):
            if current['id'] == node['id']:
                labels = [original.get('text'), original.get('description'), node.get('text'), node.get('description'), node.get('resourceId')]
                if candidate['labels'] == [s for s in labels if s] and candidate.get('description') == (original.get('text') or original.get('description') or intent['description']):
                    return node
                break
            if current.get('clickable'):
                break
            parent = next((n for n in state['ui'] if n['id'] == current.get('parentId')), None)
            if (parent is None or parent.get('package') != expected_package or parent.get('windowId', screen['windowId']) != screen['windowId'] or
                    parent.get('password') is not False or any(parent.get(k, True) is not True for k in ('visible', 'enabled'))):
                break
            bounds = parent.get('bounds')
            anchor = original['bounds']
            if not rect(bounds, screen['geometry']['width'], screen['geometry']['height']) or (bounds[2]-bounds[0])*(bounds[3]-bounds[1]) > max((anchor[2]-anchor[0])*(anchor[3]-anchor[1])*12, screen['geometry']['width']*screen['geometry']['height']*.2):
                break
            current = parent
    fail('NODE_LABELS_CHANGED')


def validate_resolution(controller, serial, target):
    if not isinstance(target, dict) or target.get('status') != 'resolved':
        fail('TARGET_NOT_RESOLVED')
    if not identifier(target.get('id')) or not isinstance(target.get('intent'), dict) or not isinstance(target['intent'].get('description'), str) or not target['intent']['description'].strip():
        fail('INVALID_TARGET')
    intent = target['intent']
    if set(intent) - {'description', 'text', 'role', 'resourceId', 'context', 'within', 'package', 'expected'}:
        fail('INVALID_TARGET_INTENT')
    if any(k in intent and (not isinstance(intent[k], str) or not intent[k].strip() or len(intent[k]) > 400) for k in ('text', 'role', 'resourceId', 'context', 'package')):
        fail('INVALID_TARGET_INTENT')
    if len(intent['description']) > 400:
        fail('INVALID_TARGET_INTENT')
    if target.get('deviceId') != serial:
        fail('DEVICE_IDENTITY_CHANGED')
    entry = cached_observation(controller, serial, target.get('observationId'), target.get('screenshotId'))
    screen, state = entry['state']['screen'], entry['state']
    if screen['protection']['secureWindow'] or screen['protection']['passwordEvidence'] == 'positive':
        fail('SCREEN_PROTECTED')
    if target.get('appId') != state['package'] or target.get('windowId') != screen['windowId'] or target.get('windowFingerprint') != screen['windowFingerprint']:
        fail('SCREEN_CHANGED')
    # Caller expiry may narrow but never extend the cached source TTL.
    try:
        expiry = dt.datetime.fromisoformat(target['expiresAt'].replace('Z', '+00:00'))
        if expiry.tzinfo is None or expiry <= dt.datetime.now(dt.timezone.utc):
            fail('SCREEN_STALE')
    except (KeyError, ValueError, TypeError, AttributeError):
        fail('INVALID_TARGET')
    candidates, candidate = target.get('candidates'), target.get('candidate')
    if not isinstance(candidate, dict) or not isinstance(candidates, list) or len(candidates) != 1 or candidates[0] != candidate:
        fail('TARGET_AMBIGUOUS')
    geometry = screen['geometry']
    width, height = geometry['width'], geometry['height']
    if type(width) is not int or type(height) is not int or geometry['rotation'] not in (0, 90, 180, 270):
        fail('GEOMETRY_UNKNOWN')
    if not identifier(candidate.get('id')) or not rect(candidate.get('boundsPx'), width, height) or not rect(candidate.get('anchorBoundsPx'), width, height):
        fail('INVALID_TARGET_BOUNDS')
    box, anchor, point = candidate['boundsPx'], candidate['anchorBoundsPx'], candidate.get('pointPx')
    if min(box[2]-box[0], box[3]-box[1]) < 8:
        fail('TARGET_TOO_SMALL')
    if not isinstance(point, dict) or any(type(point.get(k)) not in (int, float) or not math.isfinite(point[k]) for k in ('x', 'y')):
        fail('INVALID_TARGET_POINT')
    if not (box[0] <= point['x'] < box[2] and box[1] <= point['y'] < box[3]):
        fail('INVALID_TARGET_POINT')
    if not (box[0] <= anchor[0] < anchor[2] <= box[2] and box[1] <= anchor[1] < anchor[3] <= box[3]):
        fail('INVALID_TARGET_ANCHOR')
    if candidate.get('windowId') != screen['windowId'] or any(candidate.get(k) is not True for k in ('visible', 'enabled', 'clickable')):
        fail('TARGET_UNAVAILABLE')
    if not isinstance(candidate.get('sources'), list) or not candidate['sources'] or any(not isinstance(s, str) or s not in SOURCES for s in candidate['sources']):
        fail('INVALID_TARGET_SOURCE')
    if not isinstance(candidate.get('role'), str) or not isinstance(candidate.get('labels'), list) or len(candidate['labels']) > 100 or any(not isinstance(v, str) or len(v) > 4096 for v in candidate['labels']):
        fail('INVALID_TARGET_LABELS')
    if intent.get('package', state['package']) != state['package']:
        fail('DEVICE_IDENTITY_CHANGED')
    if 'within' in intent:
        region = intent['within']
        if not rect(region, width, height) or not (region[0] <= point['x'] < region[2] and region[1] <= point['y'] < region[3]):
            fail('INVALID_TARGET_BOUNDS')
    safe = geometry['safeBounds']
    if geometry['insets']['known'] and not (safe[0] <= point['x'] < safe[2] and safe[1] <= point['y'] < safe[3]):
        fail('TARGET_OUTSIDE_SAFE_AREA')
    node = None
    if candidate.get('nodeId') is not None or candidate.get('nodeRef') is not None:
        node = node_proof(state, screen, candidate, intent)
    elif any(s in {'accessibility', 'portal', 'uiautomator'} for s in candidate['sources']):
        fail('NODE_NOT_CACHED')
    # Known higher-layer windows/IME can never be treated as part of the app target.
    active = next((w for w in screen['windows'] if w['id'] == screen['windowId']), None)
    if screen['windows'] and active is None:
        fail('TARGET_OUTSIDE_ACTIVE_WINDOW')
    if active and not (active['bounds'][0] <= point['x'] < active['bounds'][2] and active['bounds'][1] <= point['y'] < active['bounds'][3]):
        fail('TARGET_OUTSIDE_ACTIVE_WINDOW')
    for window in screen['windows']:
        if active and window['id'] != active['id'] and window['layer'] >= active['layer']:
            w = window['bounds']
            intersects = max(box[0], w[0]) < min(box[2], w[2]) and max(box[1], w[1]) < min(box[3], w[3])
            point_covered = w[0] <= point['x'] < w[2] and w[1] <= point['y'] < w[3]
            if intersects and (not edge_system_window(window, width, height) or point_covered):
                fail('TARGET_OCCLUDED')
    keyboard = geometry.get('keyboardBounds')
    if keyboard is not None:
        if not rect(keyboard, width, height) or (max(box[0], keyboard[0]) < min(box[2], keyboard[2]) and max(box[1], keyboard[1]) < min(box[3], keyboard[3])):
            fail('TARGET_OCCLUDED')
    return entry, candidate, node


def ensure_interactive(controller, serial):
    power = controller.adb.text(serial, ['shell', 'dumpsys', 'power'], timeout=2)
    if not re.search(r'\bmWakefulness\s*=\s*Awake\b', power) or re.search(r'\bmInteractive\s*=\s*false\b', power):
        fail('SCREEN_NOT_INTERACTIVE')


def current_guard(controller, serial, entry):
    controller.ensure(serial)
    if controller._allowed_foreground(serial, entry['additional'], entry['allowed']) != entry['state']['package']:
        fail('SCREEN_CHANGED')
    secure, known, system = system_protection(controller, serial, details=True)
    if secure:
        fail('SCREEN_PROTECTED')
    if not known or (entry['systemFingerprint'] and system != entry['systemFingerprint']):
        fail('WINDOW_CHANGED')
    cached, fresh, nodes = entry['native'], {}, []
    if cached:
        fresh = controller._device_bridge(serial, 'ui_snapshot', {'observationId': entry['state']['screen']['observationId'], 'expectedPackage': entry['state']['package'], 'maxNodes': 600}, 2)
        nodes = native_nodes(fresh, entry['state']['screen']['observationId'], entry['state']['package'])
        if nodes is None or fresh.get('secureWindow') is True or any(n.get('password') for n in nodes):
            fail('SCREEN_PROTECTED_OR_UNAVAILABLE')
        for key in ('serviceSessionId', 'generation', 'eventSequence', 'windowFingerprint', 'activeWindowId', 'displayId', 'width', 'height', 'rotation'):
            if fresh.get(key) != cached.get(key):
                fail('SCREEN_STALE')
        if fresh.get('windows') != cached.get('windows'):
            fail('WINDOW_CHANGED')
        # A backend which misses an event must not bless changed node content.
        def semantic(nodes):
            return [{k: n.get(k) for k in ('id', 'parentId', 'package', 'resourceId', 'className', 'text', 'description', 'bounds', 'windowId', 'visible', 'enabled', 'clickable', 'editable', 'password', 'focused', 'selected', 'checked', 'actions')} for n in nodes]
        if semantic(nodes) != semantic([n for n in entry['state']['ui'] if n.get('nodeRef')]):
            fail('NODE_CHANGED')
    else:
        geometry = entry['state']['screen']['geometry']
        if geometry.get('displayId', 0) != 0:
            fail('GEOMETRY_UNKNOWN')
        display = controller.adb.text(serial, ['shell', 'dumpsys', 'display'], timeout=2)
        rotation = re.search(r'(?:mCurrentOrientation|mRotation)\s*=\s*([0-3])\b', display)
        size = controller.adb.text(serial, ['shell', 'wm', 'size'], timeout=2)
        sizes = re.findall(r'(?:Physical|Override) size:\s*(\d+)x(\d+)', size)
        if not rotation or not sizes:
            fail('GEOMETRY_UNKNOWN')
        width, height = map(int, sizes[-1])
        value = int(rotation.group(1))
        if value in (1, 3):
            width, height = height, width
        if (width, height, value*90) != (geometry['width'], geometry['height'], geometry['rotation']):
            fail('SCREEN_STALE')
    cached_observation(controller, serial, entry['state']['screen']['observationId'])
    return known, fresh, nodes


def local_region_matches(old_png, current_png, box, image, geometry):
    """Bounded perceptual ROI; animated content outside the target is irrelevant."""
    try:
        from PIL import Image, ImageChops, ImageStat
        with Image.open(io.BytesIO(old_png)) as before, Image.open(io.BytesIO(current_png)) as after:
            if before.size != after.size or before.size != (image['width'], image['height']) or before.width*before.height > 32*1024*1024:
                return False
            before.load()
            after.load()
            transform = image.get('transform') or {}
            if transform.get('rotation') != 0:
                return False
            crop = transform.get('crop')
            if crop is not None:
                if not rect(crop, geometry['width'], geometry['height']):
                    return False
                if not (crop[0] <= box[0] < box[2] <= crop[2] and crop[1] <= box[1] < box[3] <= crop[3]):
                    return False
                ox, oy, span_w, span_h = crop[0], crop[1], crop[2] - crop[0], crop[3] - crop[1]
            else:
                ox, oy, span_w, span_h = 0, 0, geometry['width'], geometry['height']
            sx, sy = before.width / span_w, before.height / span_h
            # Anchor plus nearby boundary; do not compare the full video/background.
            pixels = (max(0, math.floor((box[0] - ox - 4) * sx)), max(0, math.floor((box[1] - oy - 4) * sy)),
                      min(before.width, math.ceil((box[2] - ox + 4) * sx)), min(before.height, math.ceil((box[3] - oy + 4) * sy)))
            if pixels[2] <= pixels[0] or pixels[3] <= pixels[1]:
                return False
            a = before.crop(pixels).convert('RGB').resize((64, 64))
            b = after.crop(pixels).convert('RGB').resize((64, 64))
            difference = ImageChops.difference(a, b)
            mean = sum(ImageStat.Stat(difference).mean)/3
            difference_pixels = difference.load()
            changed = sum(max(difference_pixels[x, y]) > 32 for y in range(64) for x in range(64))/(64*64)
            return mean <= 8 and changed <= 0.12
    except (ImportError, OSError, ValueError, Image.DecompressionBombError if 'Image' in locals() else OSError):
        return False


def remember(controller, key, material, result):
    controller._target_requests[key] = dict(material=material, result=copy.deepcopy(result))
    # Never evict request tombstones: forgetting one could replay an unknown action.
    return result


def execute_target(controller, serial, params):
    request = params.get('requestId')
    if not identifier(request):
        fail('INVALID_REQUEST_ID')
    key, target = (serial, request), params.get('target')
    material = digest(target)
    prior = controller._target_requests.get(key)
    if prior:
        if prior['material'] not in {material, 'cancelled'}:
            return outcome(request, reason='REQUEST_ID_CONFLICT')
        return copy.deepcopy(prior['result'])
    if len(controller._target_requests) >= 4096:
        return outcome(request, reason='REQUEST_LEDGER_FULL_RESTART_AND_REOBSERVE')
    transport = None
    try:
        entry, candidate, node = validate_resolution(controller, serial, target)
        known, fresh, fresh_nodes = current_guard(controller, serial, entry)
        screen, native = entry['state']['screen'], entry['native']
        if node and node.get('nodeRef') and native and not isinstance(node.get('actions'), list):
            fail('NATIVE_AVAILABILITY_UNKNOWN')
        if node and node.get('nodeRef') and native and 16 in node['actions']:
            # A successful fresh native snapshot proves this service is connected.
            # ui_click handles a subsequent disconnect atomically; never replay it.
            if fresh:
                ensure_interactive(controller, serial)
                current_node = next((n for n in fresh_nodes if n['id'] == node['id']), None)
                if current_node is None:
                    fail('NODE_CHANGED')
                try:
                    window_id = int(current_node.get('windowId', screen['windowId']))
                except (TypeError, ValueError):
                    fail('WINDOW_CHANGED')
                remaining_ms = int(entry['config']['maxObservationAgeMs'] - (time.monotonic()-entry['evidenceStarted'])*1000)
                if remaining_ms <= 0:
                    fail('SCREEN_STALE')
                payload = dict(requestId=request, observationId=screen['observationId'], snapshotId=fresh['snapshotId'],
                               serviceSessionId=fresh['serviceSessionId'], generation=fresh['generation'], nodeRef=current_node['nodeRef'],
                               expectedPackage=entry['state']['package'], windowId=window_id,
                               displayId=fresh['displayId'], width=fresh['width'], height=fresh['height'], rotation=fresh['rotation'],
                               maxAgeMs=remaining_ms)
                if type(fresh.get('capturedElapsedMs')) is int:
                    payload['deadlineElapsedMs'] = fresh['capturedElapsedMs'] + remaining_ms
                transport = 'android-accessibility'
                remember(controller, key, material, outcome(request, None, reason='IN_FLIGHT', transport=transport))
                try:
                    result = controller._device_bridge(serial, 'ui_click', payload, min(5, remaining_ms/1000))
                except Exception as error:
                    code = error.code if isinstance(error, ControllerError) else 'BRIDGE_TRANSPORT_ERROR'
                    return remember(controller, key, material, outcome(request, None, reason=code, transport=transport))
                acknowledged = result.get('acknowledged') is True
                attempted = result.get('attempted')
                dispatched = result.get('dispatched')
                if acknowledged:
                    receipt = outcome(request, True, True, transport=transport)
                elif attempted is True or dispatched is True:
                    receipt = outcome(request, True if dispatched is True else None, reason='NATIVE_ATTEMPT_OUTCOME_UNKNOWN', transport=transport)
                elif attempted is False or dispatched is False or result.get('stage') == 'not-dispatched' or result.get('evidenceStage') == 'NOT_DISPATCHED':
                    receipt = outcome(request, False, reason='NATIVE_NOT_ATTEMPTED', transport=transport)
                else:
                    receipt = outcome(request, None, reason='NATIVE_ATTEMPT_UNKNOWN', transport=transport)
                receipt['nativeStatus'] = result.get('status')
                return remember(controller, key, material, receipt)
        # Coordinate fallback must independently establish a current image and window.
        image = screen.get('image')
        if not known or not entry['systemFingerprint'] or not image or target.get('screenshotId') != image['id'] or not entry['png'] or not any(w['id'] == screen['windowId'] and w['active'] for w in screen['windows']):
            fail('CURRENT_IMAGE_OR_WINDOW_UNAVAILABLE')
        if abs(entry['imageStarted']-entry['uiStarted'])*1000 > entry['config']['maxSkewMs'] and node:
            fail('SOURCE_SKEW')
        current_png, _ = capture_png(controller, serial, screen['observationId'], screen['geometry']['displayId'], [], known)
        if current_png is None or not local_region_matches(entry['png'], current_png, candidate['boundsPx'], image, screen['geometry']):
            fail('TARGET_REGION_CHANGED')
        # Guards after capture close foreground/IME/rotation changes during capture.
        current_guard(controller, serial, entry)
        ensure_interactive(controller, serial)
        transport = 'adb-coordinate'
        point = candidate['pointPx']
        remember(controller, key, material, outcome(request, None, reason='IN_FLIGHT', transport=transport))
        try:
            controller.adb.run(serial, ['shell', 'input', 'tap', str(int(point['x'])), str(int(point['y']))], timeout=3)
        except Exception as error:
            code = error.code if isinstance(error, ControllerError) else 'ADB_TRANSPORT_ERROR'
            return remember(controller, key, material, outcome(request, None, reason=code, transport=transport))
        return remember(controller, key, material, outcome(request, True, True, transport=transport))
    except ControllerError as error:
        return remember(controller, key, material, outcome(request, False, reason=error.code, transport=transport))


def cancel_target(controller, serial, params):
    request = params.get('requestId')
    if not identifier(request):
        fail('INVALID_REQUEST_ID')
    key = (serial, request)
    previous = controller._target_requests.get(key)
    # Cancellation is not a reversal; preserve an already attempted outcome.
    if previous and previous['result']['dispatched'] is not False:
        return {**copy.deepcopy(previous['result']), 'cancelled': False}
    if previous:
        return {**copy.deepcopy(previous['result']), 'cancelled': True}
    if len(controller._target_requests) >= 4096:
        return {**outcome(request, reason='REQUEST_LEDGER_FULL_RESTART_AND_REOBSERVE'), 'cancelled': False}
    # Even an unavailable cancellation receipt must leave a local tombstone:
    # a late queued execute with this request id must not run afterwards.
    pending = {**outcome(request, None, reason='CANCELLATION_UNCONFIRMED'), 'cancelled': False}
    remember(controller, key, 'cancelled', pending)
    try:
        controller.ensure(serial)
        native = controller._device_bridge(serial, 'ui_cancel', {'requestId': request}, 2)
        attempted = native.get('attempted')
        cancelled = (
            native.get('cancelled') is True
            and attempted is False
            and native.get('dispatched') is not True
            and native.get('acknowledged') is not True
        )
    except ControllerError as error:
        return remember(controller, key, 'cancelled', {**outcome(request, None, reason=error.code), 'cancelled': False})
    if cancelled:
        result = {**outcome(request, reason='CANCELLED'), 'cancelled': True}
        remember(controller, key, 'cancelled', result)
        return result
    return remember(controller, key, 'cancelled', {**outcome(request, native.get('dispatched') if native.get('dispatched') is True else None, reason='CANCELLATION_NOT_CONFIRMED'), 'cancelled': False})
