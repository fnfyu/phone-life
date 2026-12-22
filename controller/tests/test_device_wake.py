"""Offline safe-wake fixtures. Never launches ADB or accesses a phone."""
import base64
import json
import shlex
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from android_controller import Adb, Controller, ControllerError, GESTURE_PROVIDER_URI, response

SERIAL = "WAKE_FIXTURE"
WAKE = ["shell", "input", "keyevent", "KEYCODE_WAKEUP"]
DISMISS = ["shell", "wm", "dismiss-keyguard"]
QUERY = ["shell", "content", "call", "--user", "0", "--uri", GESTURE_PROVIDER_URI, "--method", "keyguard_state"]


def bundle(state):
    encoded = base64.urlsafe_b64encode(json.dumps(state).encode()).decode()
    return f"Bundle[{{result_b64={encoded}}}]\n".encode()


class WakeFixture:
    def __init__(self, **state):
        self.state = dict(status="completed", ownerUser=True, deviceSecure=False,
                          keyguardSecure=False, keyguardLocked=True, interactive=True)
        self.state.update(state)
        self.calls = []
        self.raw_calls = []
        self.query_states = []
        self.query_raw = None
        self.owner_reads = []
        self.wake_effect = self.dismiss_effect = True
        self.fail = None
        self.anonymous = False
        self.identity = SERIAL
        self.swap_on_effect = False
        self.owner_changes_at_dismiss = False
        self.effects = []

    def __call__(self, argv, **kwargs):
        assert kwargs["shell"] is False
        assert 0 < kwargs["timeout"] <= 12.001  # monotonic deadline float-rounding tolerance
        self.raw_calls.append(argv)
        selector = argv[1:3] if argv[1:2] in (["-s"], ["-t"]) else []
        args = argv[3:] if selector else argv[1:]
        guarded = len(args) == 2 and args[0] == "shell" and args[1].startswith('if [ "$(getprop ro.serialno)"')
        if guarded:
            script = args[1]
            assert '$(getprop ro.boot.serialno)' in script and "exit 97" in script
            args = ["shell", *shlex.split(script.split("\nexec ", 1)[1])]
            if self.swap_on_effect and args in (WAKE, DISMISS):
                self.identity = "DIFFERENT_PHONE"
            if self.identity != SERIAL:
                return subprocess.CompletedProcess(argv, 97, b"", b"")
        if args[:3] == ["shell", "sh", "-c"]:
            script = shlex.split(args[3])[0] if not guarded else args[3]
            assert script == 'if [ "$(am get-current-user)" != 0 ]; then exit 96; fi\nexec wm dismiss-keyguard'
            if self.owner_changes_at_dismiss:
                return subprocess.CompletedProcess(argv, 96, b"", b"")
            args = DISMISS
            if guarded and self.swap_on_effect:
                self.identity = "DIFFERENT_PHONE"
                return subprocess.CompletedProcess(argv, 97, b"", b"")
        self.calls.append((selector, args))
        out, rc = b"", 0
        if args == ["get-state"]:
            rc = int(self.anonymous and selector[0] == "-s")
            out = b"device\n" if not rc else b""
        elif args == ["devices", "-l"]:
            out = b"List of devices attached\n(no serial number) device product:fixture transport_id:6\n"
        elif args[:2] == ["shell", "getprop"]:
            out = (self.identity + "\n").encode()
        elif args == ["shell", "am", "get-current-user"]:
            out = (self.owner_reads.pop(0) if self.owner_reads else "0").encode()
        elif args == QUERY:
            out = self.query_raw if self.query_raw is not None else bundle(self.query_states.pop(0) if self.query_states else self.state)
        elif args == WAKE:
            self.effects.append(args)
            if self.wake_effect:
                self.state["interactive"] = True
        elif args == DISMISS:
            self.effects.append(args)
            if self.dismiss_effect:
                self.state["keyguardLocked"] = False
        elif args == ["shell", "dumpsys", "window", "policy"]:
            out = ("showing=" + str(self.state["keyguardLocked"]).lower()).encode()
        else:
            raise AssertionError(f"Unexpected command: {args}")
        if self.fail == args:
            raise subprocess.TimeoutExpired(argv, kwargs["timeout"])
        return subprocess.CompletedProcess(argv, rc, out, b"")


class DeviceWakeTests(unittest.TestCase):
    def setUp(self):
        sleep = patch("android_controller.time.sleep")
        sleep.start()
        self.addCleanup(sleep.stop)

    def make(self, **state):
        fixture = WakeFixture(**state)
        return Controller(Adb("OFFLINE_FIXTURE_ADB", runner=fixture)), fixture

    def prepare(self, controller, allow=True):
        result = controller.dispatch("prepare-device", {"serial": SERIAL, "allowInsecureUnlock": allow})
        self.assertEqual(set(result), {"ready", "woke", "dismissed", "reason"})
        for key in ("ready", "woke", "dismissed"):
            self.assertIs(type(result[key]), bool)
        self.assertIsInstance(result["reason"], str)
        return result

    def test_real_android_content_cli_result_prefix_is_accepted(self):
        controller, fixture = self.make(keyguardLocked=False)
        fixture.query_raw = b'Result: ' + bundle(fixture.state)
        self.assertTrue(self.prepare(controller)['ready'])
        self.assertEqual(fixture.effects, [])

    def test_already_ready_has_no_side_effects(self):
        controller, fixture = self.make(keyguardLocked=False)
        self.assertEqual(self.prepare(controller), dict(ready=True, woke=False, dismissed=False, reason="ready"))
        self.assertEqual(fixture.effects, [])

    def test_sleeping_unlocked_only_wakes(self):
        controller, fixture = self.make(keyguardLocked=False, interactive=False)
        self.assertEqual(self.prepare(controller), dict(ready=True, woke=True, dismissed=False, reason="ready"))
        self.assertEqual(fixture.effects, [WAKE])

    def test_sleeping_slide_lock_wakes_then_dismisses_once(self):
        controller, fixture = self.make(interactive=False)
        self.assertEqual(self.prepare(controller), dict(ready=True, woke=True, dismissed=True, reason="ready"))
        self.assertEqual(fixture.effects, [WAKE, DISMISS])

    def test_awake_slide_lock_does_not_toggle_power(self):
        controller, fixture = self.make()
        result = self.prepare(controller)
        self.assertTrue(result["ready"])
        self.assertFalse(result["woke"])
        self.assertTrue(result["dismissed"])
        self.assertEqual(fixture.effects, [DISMISS])

    def test_explicit_false_allows_wake_but_never_dismissal(self):
        controller, fixture = self.make(interactive=False)
        result = self.prepare(controller, False)
        self.assertEqual(result, dict(ready=False, woke=True, dismissed=False, reason="insecure_unlock_not_allowed"))
        self.assertEqual(fixture.effects, [WAKE])

    def test_any_positive_secure_check_blocks_dismissal(self):
        for secure in (dict(deviceSecure=True), dict(keyguardSecure=True), dict(deviceSecure=True, keyguardSecure=True)):
            with self.subTest(secure=secure):
                controller, fixture = self.make(**secure)
                result = self.prepare(controller)
                self.assertEqual(result["reason"], "secure_keyguard")
                self.assertFalse(result["ready"])
                self.assertEqual(fixture.effects, [])

    def test_secure_locked_device_can_only_be_woken(self):
        controller, fixture = self.make(deviceSecure=True, interactive=False)
        result = self.prepare(controller)
        self.assertFalse(result["ready"])
        self.assertTrue(result["woke"])
        self.assertEqual(fixture.effects, [WAKE])

    def test_already_unlocked_secure_device_needs_no_dismissal(self):
        controller, fixture = self.make(deviceSecure=True, keyguardSecure=True, keyguardLocked=False)
        self.assertTrue(self.prepare(controller)["ready"])
        self.assertEqual(fixture.effects, [])

    def test_secure_state_is_freshly_checked_before_dismissal(self):
        controller, fixture = self.make()
        fixture.query_states = [dict(fixture.state), dict(fixture.state, deviceSecure=True)]
        self.assertEqual(self.prepare(controller)["reason"], "secure_keyguard")
        self.assertEqual(fixture.effects, [])

    def test_natural_unlock_between_reads_is_not_claimed_as_dismissal(self):
        controller, fixture = self.make()
        fixture.query_states = [dict(fixture.state), dict(fixture.state, keyguardLocked=False)]
        result = self.prepare(controller)
        self.assertTrue(result["ready"])
        self.assertFalse(result["dismissed"])
        self.assertEqual(fixture.effects, [])

    def test_unavailable_or_malformed_provider_never_wakes_or_dismisses(self):
        for raw in (b"", b"No result found.", b"Bundle[{gesture_status=unsupported}]", b"Bundle[{result_b64=invalid}]", b"Bundle[{result_b64=e30=}]", b"Bundle[{result_b64=bnVsbA==}]"):
            with self.subTest(raw=raw):
                controller, fixture = self.make(interactive=False)
                fixture.query_raw = raw
                self.assertEqual(self.prepare(controller)["reason"], "keyguard_state_unavailable")
                self.assertEqual(fixture.effects, [])

    def test_every_evidence_field_must_be_explicit_correct_type(self):
        for field in ("ownerUser", "deviceSecure", "keyguardSecure", "keyguardLocked", "interactive"):
            for invalid in (None, 0, "false"):
                with self.subTest(field=field, invalid=invalid):
                    controller, fixture = self.make()
                    fixture.state[field] = invalid
                    self.assertFalse(self.prepare(controller)["ready"])
                    self.assertEqual(fixture.effects, [])
            controller, fixture = self.make()
            del fixture.state[field]
            self.assertFalse(self.prepare(controller)["ready"])
            self.assertEqual(fixture.effects, [])

    def test_non_owner_provider_and_unsuccessful_status_are_rejected(self):
        for changed in (dict(ownerUser=False), dict(status="unsupported"), dict(status="keyguard_unavailable")):
            controller, fixture = self.make(**changed)
            self.assertFalse(self.prepare(controller)["ready"])
            self.assertEqual(fixture.effects, [])

    def test_owner_must_be_foreground_before_and_after_query(self):
        for owners in (["10"], ["0", "10"], ["unknown"], ["0", "0", "0", "10"]):
            with self.subTest(owners=owners):
                controller, fixture = self.make()
                fixture.owner_reads = list(owners)
                self.assertEqual(self.prepare(controller)["reason"], "owner_not_foreground")
                self.assertEqual(fixture.effects, [])

    def test_owner_switch_between_probe_and_dismiss_is_guarded_in_session(self):
        for recovered in (False, True):
            controller, fixture = self.make()
            fixture.anonymous = recovered
            fixture.owner_changes_at_dismiss = True
            self.assertFalse(self.prepare(controller)["ready"])
            self.assertEqual(fixture.effects, [])

    def test_wake_ack_without_screen_on_is_not_ready_or_retried(self):
        controller, fixture = self.make(interactive=False)
        fixture.wake_effect = False
        self.assertEqual(self.prepare(controller)["reason"], "wake_not_confirmed")
        self.assertEqual(fixture.effects, [WAKE])
        self.assertEqual(sum(args == QUERY for _, args in fixture.calls), 4)

    def test_dismiss_ack_without_unlock_is_not_ready_or_retried(self):
        controller, fixture = self.make()
        fixture.dismiss_effect = False
        self.assertEqual(self.prepare(controller)["reason"], "dismiss_not_confirmed")
        self.assertEqual(fixture.effects, [DISMISS])
        self.assertEqual(sum(args == QUERY for _, args in fixture.calls), 5)

    def test_wake_timeout_does_not_replay_or_try_dismissal(self):
        controller, fixture = self.make(interactive=False)
        fixture.fail = WAKE
        result = self.prepare(controller)
        self.assertFalse(result["ready"])
        self.assertFalse(result["woke"])
        self.assertEqual(result["reason"], "adb_timeout")
        self.assertEqual(fixture.effects, [WAKE])

    def test_dismiss_timeout_does_not_replay_or_claim_success(self):
        controller, fixture = self.make()
        fixture.fail = DISMISS
        result = self.prepare(controller)
        self.assertFalse(result["ready"])
        self.assertFalse(result["dismissed"])
        self.assertEqual(fixture.effects, [DISMISS])

    def test_missing_or_nonboolean_consent_is_invalid_before_adb(self):
        controller, fixture = self.make()
        for value in (None, 0, 1, "true", [], {}):
            result = response({"id": 1, "method": "prepare-device", "params": {"serial": SERIAL, "allowInsecureUnlock": value}}, lambda: controller)
            self.assertEqual(result["error"]["code"], "INVALID_PARAMS")
        self.assertEqual(fixture.calls, [])

    def test_preparation_deadline_includes_read_only_probes(self):
        fixture = WakeFixture(interactive=False)
        clock = [0.0]

        def runner(argv, **kwargs):
            result = fixture(argv, **kwargs)
            if argv[3:] == QUERY:
                clock[0] = 20.1
            return result

        controller = Controller(Adb("OFFLINE_FIXTURE_ADB", runner=runner))
        with patch("android_controller.time.monotonic", side_effect=lambda: clock[0]):
            result = self.prepare(controller)
        self.assertFalse(result["ready"])
        self.assertEqual(result["reason"], "adb_timeout")
        self.assertEqual(fixture.effects, [])

    def test_invalid_serial_is_rejected_before_adb(self):
        controller, fixture = self.make()
        with self.assertRaises(ControllerError):
            controller.dispatch("prepare-device", {"serial": "-d", "allowInsecureUnlock": True})
        self.assertEqual(fixture.calls, [])

    def test_recovered_transport_keeps_in_session_identity_guards(self):
        controller, fixture = self.make(interactive=False)
        fixture.anonymous = True
        self.assertTrue(self.prepare(controller)["ready"])
        self.assertEqual(fixture.effects, [WAKE, DISMISS])
        for argv in fixture.raw_calls:
            if any("exec input " in arg or "exec wm dismiss-keyguard" in arg or "exec content call " in arg for arg in argv):
                self.assertEqual(argv[1:3], ["-t", "6"])
                self.assertIn('$(getprop ro.serialno)', argv[4])
                self.assertIn('$(getprop ro.boot.serialno)', argv[4])

    def test_different_recovered_phone_never_receives_any_action(self):
        controller, fixture = self.make(interactive=False)
        fixture.anonymous, fixture.identity = True, "DIFFERENT_PHONE"
        self.assertFalse(self.prepare(controller)["ready"])
        self.assertEqual(fixture.effects, [])

    def test_transport_reuse_between_identity_probe_and_wake_is_blocked(self):
        controller, fixture = self.make(interactive=False)
        fixture.anonymous = fixture.swap_on_effect = True
        self.assertFalse(self.prepare(controller)["ready"])
        self.assertEqual(fixture.effects, [])

    def test_normal_observe_execute_do_not_auto_prepare_a_locked_device(self):
        for action in (None, {"kind": "key", "key": "home"}, {"kind": "tap", "x": 1, "y": 1}):
            controller, fixture = self.make()
            with self.assertRaises(ControllerError) as error:
                if action is None:
                    controller.observe(SERIAL, True)
                else:
                    controller.execute(SERIAL, action)
            self.assertEqual(error.exception.code, "LOCKED_SCREEN")
            self.assertEqual(fixture.effects, [])
            self.assertFalse(any(args == QUERY for _, args in fixture.calls))

    def test_normal_lock_check_fails_closed_without_explicit_false(self):
        class PolicyFixture:
            def __init__(self, policy):
                self.policy = policy

            def text(self, serial, args):
                if args == ["get-state"]:
                    return "device"
                if args == ["shell", "dumpsys", "window", "policy"]:
                    return self.policy
                raise AssertionError("No observation/action after unknown lock state")

        for policy in ("", "permission denied", "showing=unknown", "showing=false\nmIsShowing=unknown"):
            for action in (None, {"kind": "key", "key": "home"}):
                controller = Controller(PolicyFixture(policy))
                with self.assertRaises(ControllerError) as error:
                    if action is None:
                        controller.observe(SERIAL, True)
                    else:
                        controller.execute(SERIAL, action)
                self.assertEqual(error.exception.code, "LOCK_STATE_UNKNOWN")
        Controller(PolicyFixture("showing=false\nmIsShowing=false")).require_unlocked(SERIAL)
        with self.assertRaises(ControllerError) as error:
            Controller(PolicyFixture("showing=false\nmIsShowing=true")).require_unlocked(SERIAL)
        self.assertEqual(error.exception.code, "LOCKED_SCREEN")

    def test_provider_probe_is_shell_guarded_owner_scoped_and_read_only(self):
        path = Path(__file__).resolve().parents[2] / "android/voice-bridge/app/src/main/java/com/dsh/phonelife/voice/GestureContentProvider.java"
        source = path.read_text(encoding="utf-8")
        self.assertLess(source.index("Binder.getCallingUid() != Process.SHELL_UID"), source.index('"keyguard_state".equals(method)'))
        body = source.split("private Bundle keyguardState()", 1)[1].split("private Bundle deviceCall", 1)[0]
        for check in ("users.isSystemUser()", "keyguard.isDeviceSecure()", "keyguard.isKeyguardSecure()", "keyguard.isKeyguardLocked()", "power.isInteractive()"):
            self.assertIn(check, body)
        for forbidden in ("requestDismissKeyguard", "disableKeyguard", "startActivity", "Settings."):
            self.assertNotIn(forbidden, body)


if __name__ == "__main__":
    unittest.main()
