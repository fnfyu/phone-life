"""Offline recovery fixtures. No real settings, service toggles or input replay."""
import shlex
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from android_controller import Controller, ControllerError
from accessibility_recovery import SERVICES, canonical

SERIAL = 'ACCESSIBILITY_FIXTURE'
OTHER = 'com.example.reader/.ReaderService'


class RecoveryAdb:
    def __init__(self):
        self.services = [OTHER, *SERVICES]
        self.installed = list(SERVICES)
        self.active = '1'
        self.bound = {p: True for p in SERVICES}
        self.bridge_connected = True
        self.writes = []
        self.user = '0'
        self.fail_next_enable = False
        self.add_during_rebind = False

    def text(self, serial, args, **kwargs):
        if args == ['get-state']:
            return 'device'
        if args == ['shell', 'dumpsys', 'window', 'policy']:
            return 'showing=false'
        if args == ['shell', 'am', 'get-current-user']:
            return self.user
        if args[:4] == ['shell', 'cmd', 'package', 'query-services']:
            return '\n'.join(self.installed)
        if args[:4] == ['shell', 'dumpsys', 'activity', 'services']:
            return ('ServiceRecord{fixture}\nrequested=true received=true hasBound=true doRebind=false'
                    if self.bound.get(args[4]) else 'ServiceRecord{fixture}\nrequested=false received=false hasBound=false')
        if args[:4] == ['shell', 'settings', '--user', '0']:
            operation, key = args[4], args[6]
            if operation == 'get':
                return ':'.join(self.services) if key == 'enabled_accessibility_services' else self.active
            value = shlex.split(args[7])[0]
            if key == 'enabled_accessibility_services':
                parts = value.split(':') if value else []
                present = {canonical(p) for p in parts}
                if self.fail_next_enable and all(p in present for p in SERVICES):
                    self.fail_next_enable = False
                    return 'SecurityException: permission denied'
                old = {canonical(p) for p in self.services}
                for p in SERVICES:
                    if p not in present:
                        self.bound[p] = False
                    elif p not in old:
                        self.bound[p] = True
                if SERVICES[1] not in present:
                    self.bridge_connected = False
                elif SERVICES[1] not in old:
                    self.bridge_connected = True
                self.services = parts
                if self.add_during_rebind and not all(p in present for p in SERVICES):
                    self.services.append('com.example.newreader/.ReaderService')
                    self.add_during_rebind = False
            else:
                self.active = value
            self.writes.append((key, value))
            return ''
        raise AssertionError(args)


class AccessibilityRecoveryTests(unittest.TestCase):
    def make(self):
        adb = RecoveryAdb()
        controller = Controller(adb)
        controller._device_bridge = lambda *args: dict(status='completed', connected=adb.bridge_connected)
        return controller, adb

    def recover(self, controller, authorized=True):
        return controller.dispatch('restore-accessibility', dict(serial=SERIAL, authorized=authorized))

    def test_healthy_services_are_not_toggled(self):
        c, adb = self.make()
        result = self.recover(c)
        self.assertEqual(result['status'], 'unchanged')
        self.assertTrue(result['ready'])
        self.assertEqual(adb.writes, [])

    def test_missing_permissions_are_restored_preserving_other_services(self):
        c, adb = self.make()
        adb.services = [OTHER]
        adb.bound = {p: False for p in SERVICES}
        result = self.recover(c)
        self.assertEqual(result['status'], 'restored')
        self.assertEqual(adb.services, [OTHER, *SERVICES])
        self.assertTrue(result['ready'])

    def test_only_disconnected_authorized_service_is_rebound(self):
        c, adb = self.make()
        adb.bound[SERVICES[1]] = False
        adb.add_during_rebind = True
        c._screen_cache['old'] = dict(serial=SERIAL)
        c._screen_cache['other'] = dict(serial='OTHER_DEVICE')
        c._uia_cooldown[SERIAL] = 1000
        result = self.recover(c)
        self.assertEqual(result['restarted'], [SERVICES[1]])
        first_write = adb.writes[0][1].split(':')
        self.assertIn(OTHER, first_write)
        self.assertIn(SERVICES[0], first_write)
        self.assertNotIn(SERVICES[1], first_write)
        self.assertIn('com.example.newreader/.ReaderService', adb.services)
        self.assertNotIn('old', c._screen_cache)
        self.assertIn('other', c._screen_cache)
        self.assertNotIn(SERIAL, c._uia_cooldown)

    def test_relative_component_names_are_not_duplicated(self):
        c, adb = self.make()
        adb.services = [OTHER, 'com.mobilerun.portal/.service.MobilerunAccessibilityService',
                        'com.dsh.phonelife.voice/.PhoneLifeAccessibilityService']
        self.assertTrue(self.recover(c)['ready'])
        self.assertEqual(adb.writes, [])

    def test_existing_android_binding_with_disconnected_bridge_is_rebound(self):
        c, adb = self.make()
        adb.bridge_connected = False
        result = self.recover(c)
        self.assertEqual(result['restarted'], [SERVICES[1]])
        self.assertTrue(result['ready'])

    def test_uninstalled_services_are_never_enabled(self):
        c, adb = self.make()
        adb.installed = [SERVICES[0]]
        adb.services = [OTHER, SERVICES[0]]
        result = self.recover(c)
        self.assertEqual(result['missing'], [SERVICES[1]])
        self.assertFalse(result['ready'])
        self.assertEqual(adb.writes, [])

    def test_failed_rebind_does_not_leave_the_service_switched_off(self):
        c, adb = self.make()
        adb.bound[SERVICES[1]] = False
        adb.fail_next_enable = True
        with self.assertRaises(ControllerError):
            self.recover(c)
        self.assertIn(SERVICES[1], adb.services)

    def test_other_user_and_missing_authorization_cannot_change_settings(self):
        for other_user in (False, True):
            c, adb = self.make()
            if other_user:
                adb.user = '10'
            with self.assertRaises(ControllerError):
                self.recover(c, authorized=other_user)
            self.assertEqual(adb.writes, [])

    def test_invalid_persisted_settings_are_not_overwritten(self):
        c, adb = self.make()
        adb.services = ['invalid;settings']
        with self.assertRaises(ControllerError):
            self.recover(c)
        self.assertEqual(adb.writes, [])


if __name__ == '__main__':
    unittest.main()
