"""Regression replay of Vivo's online '(no serial number)' USB transport.
Run: python -m unittest discover -s controller/tests -p test_transport_recovery.py -v
No physical device or ADB server changes.
"""
import subprocess
import shlex
import sys
import unittest
from unittest.mock import patch
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from android_controller import Adb, Controller, ControllerError

SERIAL = 'TRANSPORT_FIXTURE'


class UsbFixture:
    def __init__(self):
        self.calls = []
        self.anonymous = False
        self.identities = {'6': SERIAL}
        self.offline = False
        self.fail_action = False
        self.swap_before_action = False
        self.effect_count = 0

    def __call__(self, argv, **kwargs):
        selector = argv[1:3] if argv[1:2] in (['-s'], ['-t']) else []
        args = argv[3:] if selector else argv[1:]
        if self.swap_before_action and ('input' in args or any('\nexec input ' in arg for arg in args)):
            self.identities['6'] = 'SOME_OTHER_PHONE'
        if args[:3] == ['exec-out', 'sh', '-c']:
            assert len(args) == 4 and args[3].startswith('if [ "$(getprop ro.serialno)"'), 'exec-out must pass the script without an extra shell-quote layer'
            args = ['shell', args[3]]
        if len(args) == 2 and args[0] == 'shell' and args[1].startswith('if [ "$(getprop ro.serialno)"'):
            if self.identities.get(selector[1]) != SERIAL:
                self.calls.append([*selector, *args])
                return subprocess.CompletedProcess(argv, 97, b'', b'')
            self.assert_guard(args[1])
            args = ['shell', *shlex.split(args[1].split('\nexec ', 1)[1])]
        self.calls.append([*selector, *args])
        rc, out = 0, b''
        if args == ['devices', '-l']:
            rows = [] if self.offline else [
                f'(no serial number) device product:PD1986 model:V1986A transport_id:{tid}'
                for tid in self.identities]
            out = ('List of devices attached\n' + '\n'.join(rows) + '\n').encode()
        elif self.offline or (selector[:1] == ['-s'] and self.anonymous):
            rc = 1
        elif selector[:1] == ['-t'] and selector[1] not in self.identities:
            rc = 1
        elif args == ['get-state']:
            out = b'device\n'
        elif args[:2] == ['shell', 'getprop']:
            out = (self.identities.get(selector[1], '') + '\n').encode()
        elif args == ['shell', 'input', 'keyevent', '3']:
            self.effect_count += 1
            self.anonymous = True  # USB identity disappears after a successful action.
            rc = 1 if self.fail_action else 0
        return subprocess.CompletedProcess(argv, rc, out, b'device not found' if rc else b'')

    def assert_guard(self, script):
        assert '$(getprop ro.boot.serialno)' in script
        assert f'!= {shlex.quote(SERIAL)} ]' in script
        assert 'exit 97' in script


class TransportRecoveryTests(unittest.TestCase):
    def make(self):
        fixture = UsbFixture()
        return Controller(Adb('FIXTURE_ADB', runner=fixture)), fixture

    def test_action_then_serial_loss_next_preflight_recovers_same_phone(self):
        c, f = self.make()
        c.ensure(SERIAL)
        c.adb.run(SERIAL, ['shell', 'input', 'keyevent', '3'])
        c.ensure(SERIAL)
        c.adb.text(SERIAL, ['shell', 'dumpsys', 'battery'])
        self.assertIn(['-t', '6', 'shell', 'dumpsys', 'battery'], f.calls)
        self.assertEqual(sum(call[-4:] == ['shell', 'input', 'keyevent', '3'] for call in f.calls), 1)
        self.assertIn(['-t', '6', 'shell', 'getprop', 'ro.serialno'], f.calls)
        self.assertIn(['-t', '6', 'shell', 'getprop', 'ro.boot.serialno'], f.calls)

    def test_different_phone_is_never_selected(self):
        c, f = self.make()
        f.anonymous = True
        f.identities = {'6': 'SOME_OTHER_PHONE'}
        with self.assertRaises(ControllerError):
            c.ensure(SERIAL)
        self.assertFalse(any('input' in call for call in f.calls))

    def test_ambiguous_identity_is_rejected(self):
        c, f = self.make()
        f.anonymous = True
        f.identities = {'6': SERIAL, '9': SERIAL}
        with self.assertRaises(ControllerError):
            c.ensure(SERIAL)

    def test_reused_transport_is_checked_before_action(self):
        c, f = self.make()
        f.anonymous = True
        c.ensure(SERIAL)
        f.identities['6'] = 'SOME_OTHER_PHONE'
        with self.assertRaises(ControllerError):
            c.adb.run(SERIAL, ['shell', 'input', 'keyevent', '3'])
        self.assertFalse(any('input' in call for call in f.calls))

    def test_failed_action_is_never_replayed(self):
        c, f = self.make()
        f.fail_action = True
        with self.assertRaises(ControllerError):
            c.adb.run(SERIAL, ['shell', 'input', 'keyevent', '3'])
        c.ensure(SERIAL)
        self.assertEqual(sum('input' in call for call in f.calls), 1)

    def test_physical_disconnect_stays_disconnected(self):
        c, f = self.make()
        f.offline = True
        with self.assertRaises(ControllerError):
            c.ensure(SERIAL)
        self.assertFalse(any('input' in call for call in f.calls))

    def test_replug_prefers_original_serial_again(self):
        c, f = self.make()
        f.anonymous = True
        c.ensure(SERIAL)
        f.anonymous = False
        c.ensure(SERIAL)
        c.adb.text(SERIAL, ['shell', 'dumpsys', 'battery'])
        self.assertEqual(f.calls[-1], ['-s', SERIAL, 'shell', 'dumpsys', 'battery'])

    def test_conflicting_boot_identity_is_rejected(self):
        f = UsbFixture()
        f.anonymous = True
        def runner(argv, **kwargs):
            result = f(argv, **kwargs)
            if argv[-1] == 'ro.boot.serialno':
                result.stdout = b'DIFFERENT_PHONE\n'
            return result
        c = Controller(Adb('FIXTURE_ADB', runner=runner))
        with self.assertRaises(ControllerError):
            c.ensure(SERIAL)

    def test_failed_recovered_action_is_not_replayed(self):
        c, f = self.make()
        f.anonymous = True
        c.ensure(SERIAL)
        f.fail_action = True
        with self.assertRaises(ControllerError):
            c.adb.run(SERIAL, ['shell', 'input', 'keyevent', '3'])
        c.ensure(SERIAL)
        self.assertEqual(sum('input' in call for call in f.calls), 1)

    def test_transport_reassigned_between_probe_and_action_is_guarded_in_session(self):
        c, f = self.make()
        f.anonymous = True
        c.ensure(SERIAL)
        f.swap_before_action = True
        with self.assertRaises(ControllerError):
            c.adb.run(SERIAL, ['shell', 'input', 'keyevent', '3'])
        self.assertEqual(f.effect_count, 0)

    def test_exec_out_guard_keeps_raw_script_argument(self):
        c, f = self.make()
        f.anonymous = True
        c.ensure(SERIAL)
        c.adb.run(SERIAL, ['exec-out', 'echo', 'probe'])
        self.assertIn(['-t', '6', 'shell', 'echo', 'probe'], f.calls)

    def test_unpinnable_forward_is_refused_on_anonymous_transport(self):
        c, f = self.make()
        f.anonymous = True
        c.ensure(SERIAL)
        with self.assertRaises(ControllerError):
            c.adb.run(SERIAL, ['forward', 'tcp:0', 'tcp:8080'])
        self.assertFalse(any('forward' in call for call in f.calls))

    def test_probe_time_counts_against_action_deadline(self):
        f = UsbFixture()
        f.anonymous = True
        clock = [0.0]
        def runner(argv, **kwargs):
            result = f(argv, **kwargs)
            if argv[-1] in ('ro.serialno', 'ro.boot.serialno'):
                clock[0] += 0.06
            return result
        adb = Adb('FIXTURE_ADB', runner=runner)
        with patch('android_controller.time.monotonic', side_effect=lambda: clock[0]):
            adb.run(SERIAL, ['get-state'])
            with self.assertRaises(ControllerError):
                adb.run(SERIAL, ['shell', 'input', 'keyevent', '3'], timeout=0.1)
        self.assertFalse(any('input' in call for call in f.calls))

    def test_recovery_probe_timeout_cannot_dispatch_action(self):
        f = UsbFixture()
        f.anonymous = True
        def runner(argv, **kwargs):
            if argv[-1] == 'ro.boot.serialno':
                raise subprocess.TimeoutExpired(argv, kwargs['timeout'])
            return f(argv, **kwargs)
        adb = Adb('FIXTURE_ADB', runner=runner)
        with self.assertRaises(ControllerError):
            adb.run(SERIAL, ['get-state'])
        self.assertFalse(any('input' in call for call in f.calls))

    def test_normal_serial_does_not_probe_other_devices(self):
        c, f = self.make()
        c.ensure(SERIAL)
        self.assertEqual(f.calls, [['-s', SERIAL, 'get-state']])


if __name__ == '__main__':
    unittest.main()
