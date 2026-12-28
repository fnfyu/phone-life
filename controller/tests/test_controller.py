"""Offline subprocess fixtures only. No test invokes adb or a physical device."""
import json
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from android_controller import Adb, Controller, ControllerError, parse_ui, require_serial, response

XML = '<hierarchy><node text="secret" content-desc="hidden" password="true" class="android.widget.EditText" package="com.example.app" bounds="[1,2][30,40]" clickable="true" focused="true"/><node text="Hello" password="false" bounds="[0,0][50,50]"/></hierarchy>'
PNG = b'\x89PNG\r\n\x1a\nfixture-not-a-real-image'


class LockedScreenTests(unittest.TestCase):
    def test_locked_policy_denies_before_ui_or_screenshot(self):
        class LockedAdb:
            def text(self, serial, args):
                if args == ['get-state']:
                    return 'device'
                if args == ['shell', 'dumpsys', 'window', 'policy']:
                    return 'KeyguardServiceDelegate\n  showing=true\n  mIsShowing=true'
                raise AssertionError('No foreground, dump, or capture after locked policy')
        with self.assertRaises(ControllerError) as error:
            Controller(adb=LockedAdb()).observe('FIXTURE', True)
        self.assertEqual(error.exception.code, 'LOCKED_SCREEN')
        for action in [{'kind': 'launch', 'package': 'com.example.app'}, {'kind': 'tap', 'x': 10, 'y': 10}, {'kind': 'swipe', 'x1': 0, 'y1': 0, 'x2': 1, 'y2': 1}, {'kind': 'key', 'key': 'home'}]:
            with self.assertRaises(ControllerError) as error:
                Controller(adb=LockedAdb()).execute('FIXTURE', action)
            self.assertEqual(error.exception.code, 'LOCKED_SCREEN')


class SubprocessFixture:
    """Explicit fake for subprocess.run; records exact argv and timeout."""
    def __init__(self, password=False, sensitive=False, fail_cleanup=False, changed=False, package='com.example.app'):
        self.calls = []
        self.package = package
        self.password = password
        self.sensitive = sensitive
        self.fail_cleanup = fail_cleanup
        self.changed = changed
        self.foregrounds = 0

    def __call__(self, argv, **kwargs):
        self.calls.append((argv, kwargs))
        args = argv[3:] if '-s' in argv else argv[1:]
        out = b''
        rc = 0
        if args == ['devices', '-l']:
            out = b'List of devices attached\nFIXTURE device product:test model:Fixture\nUNAUTH unauthorized\n'
        elif args == ['get-state']:
            out = b'device\n'
        elif args == ['shell', 'dumpsys', 'window', 'policy']:
            out = b'KeyguardServiceDelegate showing=false'
        elif args == ['shell', 'dumpsys', 'activity', 'activities']:
            self.foregrounds += 1
            package = 'com.android.settings' if self.sensitive else self.package
            if self.changed and self.foregrounds >= 3:
                package = 'com.example.other'
            out = f'mResumedActivity: ActivityRecord{{123 u0 {package}/.Main t3}}'.encode()
        elif args == ['shell', 'dumpsys', 'battery']:
            out = b'  level: 74\n  temperature: 315\n'
        elif args == ['shell', 'wm', 'size']:
            out = b'Physical size: 1080x1920\n'
        elif args == ['shell', 'dumpsys', 'display']:
            out = b'mCurrentOrientation=0'
        elif args[:2] == ['shell', 'cat']:
            xml = XML.replace('package="com.example.app"', f'package="{self.package}"')
            out = xml.encode() if self.password else xml.replace('password="true"', 'password="false"').encode()
        elif args[:3] == ['shell', 'rm', '-f'] and self.fail_cleanup:
            rc = 1
        elif args == ['exec-out', 'screencap', '-p']:
            out = PNG
        elif args == ['shell', 'settings', 'get', 'secure', 'default_input_method']:
            out = b'com.example.keyboard/.IME'
        elif args == ['shell', 'pm', 'list', 'packages', '-3']:
            out = b'package:com.example.app\n'
        return subprocess.CompletedProcess(argv, rc, out, b'')


class Tests(unittest.TestCase):
    def make(self, **kwargs):
        fixture = SubprocessFixture(**kwargs)
        return Controller(Adb(path='OFFLINE_FIXTURE_ADB', runner=fixture)), fixture

    def test_devices_and_status(self):
        controller, fixture = self.make()
        self.assertEqual(controller.devices()[1]['connected'], False)
        state = controller.dispatch('status', {'serial': 'FIXTURE'})
        self.assertEqual(state['battery'], 74)
        self.assertEqual(state['temperature'], 31.5)
        self.assertEqual(state['width'], 1080)
        for argv, kwargs in fixture.calls:
            self.assertFalse(kwargs['shell'])
            self.assertGreater(kwargs['timeout'], 0)

    def test_explicit_serial_and_unknown_method(self):
        controller, fixture = self.make()
        for bad in [None, '', '-d', 'a;whoami', 'a b', True]:
            with self.assertRaises(ControllerError):
                require_serial(bad)
        result = response({'id': 'x', 'method': 'shell', 'params': {}}, lambda: controller)
        self.assertFalse(result['ok'])
        self.assertEqual(result['error']['code'], 'UNKNOWN_METHOD')
        self.assertEqual(fixture.calls, [])

    def test_observe_capture_and_cleanup(self):
        controller, fixture = self.make()
        state = controller.dispatch('observe', {'serial': 'FIXTURE', 'includeScreenshot': True})
        self.assertIn('screenshot', state)
        self.assertEqual(len(state['fingerprint']), 64)
        self.assertTrue(any(argv[3:6] == ['shell', 'rm', '-f'] for argv, _ in fixture.calls))

    def test_sensitive_no_capture(self):
        controller, fixture = self.make(sensitive=True)
        with self.assertRaises(ControllerError) as ctx:
            controller.observe('FIXTURE', True)
        self.assertEqual(ctx.exception.code, 'SENSITIVE_SCREEN')
        self.assertFalse(any('screencap' in argv or 'uiautomator' in argv for argv, _ in fixture.calls))

    def test_sensitive_alipay_exception_is_fixed_and_explicit(self):
        controller, fixture = self.make(package='com.eg.android.AlipayGphone')
        with self.assertRaises(ControllerError) as ctx:
            controller.dispatch('observe', {'serial': 'FIXTURE'})
        self.assertEqual(ctx.exception.code, 'SENSITIVE_SCREEN')
        state = controller.dispatch('observe', {'serial': 'FIXTURE', 'allowedSensitivePackages': ['com.eg.android.AlipayGphone']})
        self.assertEqual(state['package'], 'com.eg.android.AlipayGphone')
        with self.assertRaises(ControllerError) as ctx:
            controller.dispatch('observe', {'serial': 'FIXTURE', 'allowedSensitivePackages': ['com.android.settings']})
        self.assertEqual(ctx.exception.code, 'SENSITIVE_SCREEN')

    def test_dedicated_wechat_app_is_observable_for_phone_interaction(self):
        controller, fixture = self.make(package='com.tencent.mm')
        state = controller.dispatch('observe', {'serial': 'FIXTURE', 'includeScreenshot': True})
        self.assertEqual(state['package'], 'com.tencent.mm')
        self.assertFalse(state.get('sensitive', False))
        self.assertIn('screenshot', state)
        self.assertTrue(any('uiautomator' in argv for argv, _ in fixture.calls))

    def test_password_redaction_and_capture_denied(self):
        self.assertEqual(parse_ui(XML)[0]['text'], '')
        self.assertEqual(parse_ui(XML)[0]['description'], '')
        for screenshot in [False, True]:
            controller, fixture = self.make(password=True)
            state = controller.observe('FIXTURE', screenshot)
            self.assertEqual(state['ui'], [])
            self.assertTrue(state['sensitive'])
            self.assertNotIn('screenshot', state)
            self.assertFalse(any('screencap' in argv for argv, _ in fixture.calls))

    def test_changed_and_cleanup_failure(self):
        for opts, code in [({'changed': True}, 'SCREEN_CHANGED'), ({'fail_cleanup': True}, 'UI_CLEANUP_FAILED')]:
            controller, _ = self.make(**opts)
            with self.assertRaises(ControllerError) as ctx:
                controller.observe('FIXTURE', True)
            self.assertEqual(ctx.exception.code, code)

    def test_text_unicode_and_shell_characters_rejected(self):
        controller, fixture = self.make()
        for text, code in [('你好😀', 'UNICODE_UNAVAILABLE'), ('a;echo hello', 'ASCII_UNSUPPORTED'), ('a%s', 'UNICODE_UNAVAILABLE'), ('\n', 'INVALID_PARAMS')]:
            with self.assertRaises(ControllerError) as ctx:
                controller.execute('FIXTURE', {'kind': 'text', 'text': text, 'nodeId': 'ui-0'})
            self.assertEqual(ctx.exception.code, code)
        self.assertFalse(any('input' in argv for argv, _ in fixture.calls))
        controller.execute('FIXTURE', {'kind': 'text', 'text': 'Hello World:123', 'nodeId': 'ui-0'})
        self.assertEqual(fixture.calls[-1][0][-1], 'Hello%sWorld:123')

    def test_text_requires_exact_focused_editable_node(self):
        from unittest.mock import patch
        cases = [({'kind': 'text', 'text': 'hello'}, {}),
                 ({'kind': 'text', 'text': 'hello', 'nodeId': 'ui-99'}, {}),
                 ({'kind': 'text', 'text': 'hello', 'nodeId': 'ui-1'}, {}),
                 ({'kind': 'text', 'text': 'hello', 'nodeId': 'ui-0'}, {'password': True})]
        for action, opts in cases:
            controller, fixture = self.make(**opts)
            with self.assertRaises(ControllerError) as ctx:
                controller.execute('FIXTURE', action)
            self.assertEqual(ctx.exception.code, 'INPUT_NOT_FOCUSED')
            self.assertFalse(any(argv[3:5] == ['shell', 'input'] or 'tap' in argv or 'forward' in argv or ('settings' in argv and 'put' in argv) for argv, _ in fixture.calls), repr(fixture.calls))
        controller, fixture = self.make()
        real_parse = parse_ui
        def not_focused(xml):
            nodes = real_parse(xml)
            nodes[0]['focused'] = False
            return nodes
        with patch('android_controller.parse_ui', side_effect=not_focused):
            with self.assertRaises(ControllerError) as ctx:
                controller.execute('FIXTURE', {'kind': 'text', 'text': 'hello', 'nodeId': 'ui-0'})
        self.assertEqual(ctx.exception.code, 'INPUT_NOT_FOCUSED')
        self.assertFalse(any(argv[3:5] == ['shell', 'input'] or 'tap' in argv or ('settings' in argv and 'put' in argv) for argv, _ in fixture.calls))

    def test_actions_validation(self):
        controller, _ = self.make()
        for action in [{'kind': 'tap', 'x': -1, 'y': 2}, {'kind': 'launch', 'package': 'com.foo;rm'}, {'kind': 'key', 'key': 'arbitrary'}, {'kind': 'gesture', 'points': []}, {'kind': 'swipe', 'x1': True, 'y1': 0, 'x2': 1, 'y2': 1}]:
            with self.assertRaises(ControllerError):
                controller.execute('FIXTURE', action)
        for action in [{'kind': 'tap', 'x': 1, 'y': 2}, {'kind': 'launch', 'package': 'com.example.app'}, {'kind': 'key', 'key': 'back'}, {'kind': 'swipe', 'x1': 0, 'y1': 0, 'x2': 1, 'y2': 1, 'duration': 300}]:
            self.assertTrue(controller.execute('FIXTURE', action)['performed'])

    def test_timeout(self):
        def runner(argv, **kwargs):
            raise subprocess.TimeoutExpired(argv, kwargs['timeout'])
        with self.assertRaises(ControllerError) as ctx:
            Adb(path='OFFLINE_FIXTURE_ADB', runner=runner).run('FIXTURE', ['get-state'])
        self.assertEqual(ctx.exception.code, 'ADB_TIMEOUT')

    def test_portal_http_fixture_unicode_and_forward_cleanup(self):
        from unittest.mock import patch
        from io import BytesIO
        base = SubprocessFixture()
        def runner(argv, **kwargs):
            args = argv[3:]
            if args == ['shell', 'settings', 'get', 'secure', 'default_input_method']:
                base.calls.append((argv, kwargs))
                return subprocess.CompletedProcess(argv, 0, b'com.mobilerun.portal/.input.MobilerunKeyboardIME', b'')
            if args[:3] == ['shell', 'content', 'query']:
                base.calls.append((argv, kwargs))
                return subprocess.CompletedProcess(argv, 0, b'Row: 0 result={"status":"success","result":"OFFLINE_FIXTURE_TOKEN_123"}', b'')
            if args == ['forward', 'tcp:0', 'tcp:8080']:
                base.calls.append((argv, kwargs))
                return subprocess.CompletedProcess(argv, 0, b'45678', b'')
            return base(argv, **kwargs)
        class HttpFixture:
            def open(self, req, timeout):
                self.request = req
                assert req.full_url == 'http://127.0.0.1:45678/keyboard/input'
                assert timeout == 10
                assert b'base64_text=' in req.data
                return BytesIO(b'{"status":"success","result":true}')
        http = HttpFixture()
        controller = Controller(Adb(path='OFFLINE_FIXTURE_ADB', runner=runner))
        with patch('android_controller.urllib.request.build_opener', return_value=http):
            result = controller.execute('FIXTURE', {'kind': 'text', 'text': '你好😀', 'nodeId': 'ui-0'})
        self.assertEqual(result['transport'], 'portal-http-adb-forward')
        self.assertEqual(base.calls[-1][0][-3:], ['forward', '--remove', 'tcp:45678'])

    def test_dtd_rejected(self):
        with self.assertRaises(ControllerError):
            parse_ui('<!DOCTYPE hierarchy><hierarchy/>')

    def test_stdio_invalid_json_and_lazy_start(self):
        # Real Python subprocess, but invalid requests never resolve/launch adb.
        path = Path(__file__).resolve().parents[1] / 'android_controller.py'
        proc = subprocess.run([sys.executable, '-B', str(path)], input=b'not-json\n{"id":7,"method":"devices","params":[]}\n', stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=5)
        lines = [json.loads(x) for x in proc.stdout.splitlines()]
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(lines[0]['error']['code'], 'INVALID_JSON')
        self.assertFalse(lines[1]['ok'])

    def test_rich_gestures_clipboard_system_and_orientation(self):
        from unittest.mock import Mock
        adb = Mock()
        adb.run.return_value = None
        c = Controller(adb=adb)
        c.ensure = Mock()
        c.require_unlocked = Mock()

        bridge_calls = []
        def fake_bridge(serial, method, payload, timeout):
            bridge_calls.append((method, payload))
            if method == 'ui_clipboard_get':
                return {'status': 'completed', 'text': 'hello clip', 'hasClip': True}
            return {'status': 'completed'}
        c._device_bridge = fake_bridge

        # multi_gesture
        r = c.execute('DEV1', {
            'kind': 'multi_gesture',
            'strokes': [
                {'points': [{'x': 100, 'y': 200}, {'x': 300, 'y': 200}], 'startMs': 0, 'duration': 400},
                {'points': [{'x': 800, 'y': 900}], 'startMs': 100, 'duration': 150},
            ],
        })
        self.assertEqual(r['strokeCount'], 2)
        self.assertEqual(bridge_calls[-1][0], 'ui_multi_gesture')

        # two_finger_swipe generates 2 parallel strokes
        r = c.execute('DEV1', {'kind': 'two_finger_swipe', 'x1': 500, 'y1': 1200, 'x2': 500, 'y2': 600, 'spread': 200, 'duration': 350})
        self.assertTrue(r['performed'])
        self.assertEqual(bridge_calls[-1][0], 'ui_multi_gesture')
        self.assertEqual(len(bridge_calls[-1][1]['strokes']), 2)

        # rotate_gesture generates 2 arc strokes
        r = c.execute('DEV1', {'kind': 'rotate_gesture', 'x': 540, 'y': 1200, 'angle': 90, 'radius': 200, 'duration': 450})
        self.assertEqual(r['angle'], 90.0)
        self.assertEqual(bridge_calls[-1][0], 'ui_multi_gesture')
        self.assertEqual(len(bridge_calls[-1][1]['strokes'][0]['points']), 9)

        # clipboard set & get
        r = c.execute('DEV1', {'kind': 'clipboard_set', 'text': '你好世界'})
        self.assertEqual(r['transport'], 'android-clipboard')
        r = c.execute('DEV1', {'kind': 'clipboard_get'})
        self.assertEqual(r['text'], 'hello clip')
        self.assertEqual(r['trust'], 'untrusted-clipboard')

        # system_action via accessibility + app_switch via adb
        r = c.execute('DEV1', {'kind': 'system_action', 'name': 'split_screen'})
        self.assertEqual(r['transport'], 'android-accessibility-global')
        r = c.execute('DEV1', {'kind': 'system_action', 'name': 'app_switch'})
        self.assertEqual(r['transport'], 'adb')

        # system_action statusbar fallback when bridge unsupported
        c._device_bridge = lambda s, m, p, t: {'status': 'unsupported'}
        r = c.execute('DEV1', {'kind': 'system_action', 'name': 'notifications'})
        self.assertEqual(r['transport'], 'adb-statusbar')

        # multi_tap, fling, edge_swipe, text_select, set_orientation
        self.assertEqual(c.execute('DEV1', {'kind': 'multi_tap', 'x': 100, 'y': 200, 'count': 4, 'intervalMs': 80})['count'], 4)
        self.assertTrue(c.execute('DEV1', {'kind': 'fling', 'x1': 500, 'y1': 1600, 'x2': 500, 'y2': 400, 'duration': 70})['performed'])
        self.assertTrue(c.execute('DEV1', {'kind': 'edge_swipe', 'x1': 2, 'y1': 1000, 'x2': 400, 'y2': 1000, 'duration': 250})['performed'])
        self.assertTrue(c.execute('DEV1', {'kind': 'text_select', 'op': 'paste'})['performed'])
        self.assertTrue(c.execute('DEV1', {'kind': 'set_orientation', 'orientation': 'landscape'})['performed'])
        self.assertTrue(c.execute('DEV1', {'kind': 'set_orientation', 'orientation': 'auto'})['performed'])

    def test_close_app_and_launch_close_previous(self):
        controller, fixture = self.make()
        res = controller.execute('FIXTURE', {'kind': 'close_app', 'package': 'com.example.video'})
        self.assertEqual(res['performed'], True)
        self.assertEqual(res['kind'], 'close_app')
        self.assertEqual(res['package'], 'com.example.video')
        self.assertTrue(
            any(argv[-4:] == ['shell', 'am', 'force-stop', 'com.example.video'] for argv, _ in fixture.calls)
        )

        for forbidden in [
            'com.mobilerun.portal',
            'com.dsh.phonelife.voice',
            'com.android.systemui',
            'com.bbk.launcher2',
        ]:
            with self.assertRaises(ControllerError) as ctx:
                controller.execute('FIXTURE', {'kind': 'close_app', 'package': forbidden})
            self.assertEqual(ctx.exception.code, 'FORBIDDEN_PACKAGE')

        fixture.calls.clear()
        launched = controller.execute(
            'FIXTURE',
            {'kind': 'launch', 'package': 'com.example.next', 'closePackage': 'com.example.prev'},
        )
        self.assertEqual(launched['performed'], True)
        self.assertEqual(launched['package'], 'com.example.next')
        self.assertEqual(launched['closedPackage'], 'com.example.prev')
        adb_cmds = [argv[3:] if '-s' in argv else argv[1:] for argv, _ in fixture.calls]
        stop_idx = next(i for i, a in enumerate(adb_cmds) if a == ['shell', 'am', 'force-stop', 'com.example.prev'])
        launch_idx = next(
            i
            for i, a in enumerate(adb_cmds)
            if a == ['shell', 'monkey', '-p', 'com.example.next', '-c', 'android.intent.category.LAUNCHER', '1']
        )
        self.assertLess(stop_idx, launch_idx)


if __name__ == '__main__':
    unittest.main()
