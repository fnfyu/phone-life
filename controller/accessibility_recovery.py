"""Restore only the two owner-authorized accessibility services; never replay input."""
import re
import shlex
import time

from android_controller import Adb, ControllerError

SERVICES = (
    'com.mobilerun.portal/com.mobilerun.portal.service.MobilerunAccessibilityService',
    'com.dsh.phonelife.voice/com.dsh.phonelife.voice.PhoneLifeAccessibilityService',
)
COMPONENT = re.compile(r'[A-Za-z][\w.]*/\.?[A-Za-z][\w.$]*')


def canonical(component):
    package, name = component.split('/', 1)
    return package + '/' + (package + name if name.startswith('.') else name)


def restore(controller, serial):
    controller.ensure(serial)
    controller.require_unlocked(serial)
    deadline = time.monotonic() + 10

    def command(args):
        return controller.adb.text(serial, ['shell', *args], timeout=Adb._remaining(deadline, 2)).strip()

    if command(['am', 'get-current-user']) != '0':
        raise ControllerError('OWNER_NOT_FOREGROUND', 'Accessibility recovery requires the device owner user')

    def enabled():
        value = command(['settings', '--user', '0', 'get', 'secure', 'enabled_accessibility_services'])
        if value in {'', 'null'}:
            return []
        parts = value.split(':')
        if len(value) > 32768 or len(parts) > 256 or any(not COMPONENT.fullmatch(p) for p in parts):
            raise ControllerError('ACCESSIBILITY_STATE_UNKNOWN', 'Invalid enabled accessibility service list; no settings overwritten')
        return parts

    def put(key, value):
        response = command(['settings', '--user', '0', 'put', 'secure', key, shlex.quote(value)])
        if re.search(r'exception|permission denied|error:', response, re.I):
            raise ControllerError('ACCESSIBILITY_RESTORE_DENIED', 'Android refused accessibility settings recovery')

    def connected(component):
        report = command(['dumpsys', 'activity', 'services', component])
        if re.search(r'\breceived=true\s+hasBound=true\b', report):
            if component == SERVICES[1]:
                native = controller._device_bridge(serial, 'ui_capabilities', {}, Adb._remaining(deadline, 2))
                return native['connected'] if native.get('status') == 'completed' and type(native.get('connected')) is bool else None
            return True
        if 'hasBound=false' in report or 'ServiceRecord{' not in report and 'ACTIVITY MANAGER SERVICES' in report:
            return False
        return None

    def merge(parts, targets):
        existing = {canonical(p) for p in parts}
        return parts + [p for p in targets if p not in existing]

    discovered = command(['cmd', 'package', 'query-services', '--brief', '--components',
                          '--user', '0', '-a', 'android.accessibilityservice.AccessibilityService'])
    installed = {canonical(line.strip()) for line in discovered.splitlines() if COMPONENT.fullmatch(line.strip())}
    targets = [p for p in SERVICES if p in installed]
    missing = [p for p in SERVICES if p not in installed]
    if not targets:
        return dict(status='unavailable', ready=False, changed=False, missing=missing, services=[])

    original = enabled()
    active = command(['settings', '--user', '0', 'get', 'secure', 'accessibility_enabled']) == '1'
    identities = {canonical(p) for p in original}
    states = {p: connected(p) for p in targets}
    restarting = {p for p in targets if active and p in identities and states[p] is False}
    changed = not active or bool(restarting) or any(p not in identities for p in targets)
    if changed:
        if restarting:
            current = enabled()
            put('enabled_accessibility_services', ':'.join(p for p in current if canonical(p) not in restarting))
        restored = False
        try:
            put('enabled_accessibility_services', ':'.join(merge(enabled(), targets)))
            restored = True
            put('accessibility_enabled', '1')
        finally:
            # A failed rebind must not leave a service deliberately switched off.
            if restarting and not restored:
                put('enabled_accessibility_services', ':'.join(merge(enabled(), targets)))
        for observation_id, entry in list(controller._screen_cache.items()):
            if entry['serial'] == serial:
                controller._screen_cache.pop(observation_id)
        controller._uia_cooldown.pop(serial, None)
        for attempt in range(5):
            states = {p: connected(p) for p in targets}
            if all(states[p] is True for p in targets) or attempt == 4:
                break
            time.sleep(0.2)

    current = {canonical(p) for p in enabled()}
    global_enabled = command(['settings', '--user', '0', 'get', 'secure', 'accessibility_enabled']) == '1'
    services = [dict(component=p, enabled=global_enabled and p in current, connected=states[p]) for p in targets]
    ready = not missing and all(s['enabled'] and s['connected'] is True for s in services)
    return dict(status=('restored' if changed else 'unchanged') if ready else 'unavailable',
                ready=ready, changed=changed, missing=missing, services=services, restarted=sorted(restarting))
