"""Public controller screen fixtures; fake subprocess only, never an attached phone."""
import base64
import copy
import io
import json
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[0]))
from android_controller import Adb, Controller, GESTURE_PROVIDER_URI
try:
    from controller.tests.test_observation_freshness import FreshFixture, PACKAGE, SERIAL
    from controller.tests.test_text_targets import png_bytes
except ModuleNotFoundError:
    from test_observation_freshness import FreshFixture, PACKAGE, SERIAL
    from test_text_targets import png_bytes


class ScreenFixture(FreshFixture):
    def __init__(self):
        super().__init__()
        self.png = png_bytes(100, 200)
        self.portal_raw = b'Row: 0 result={"status":"success","result":{"a11y_tree":[]}}'
        self.native = None
        self.secure = False
        self.null_root = True
        self.rotation = 0
        self.generation = 1
        self.event = 1
        self.click_result = {'status': 'completed', 'attempted': True, 'acknowledged': True}
        self.bridge_calls = []
        self.capabilities = {'status': 'completed', 'uiProtocolVersion': 1, 'installed': True, 'enabled': True, 'connected': True,
                             'capabilities': {'retrieveWindowContent': True}, 'available': {'retrieveWindowContent': True}}
        self.snapshot_count = 0
        self.click_timeout = False
        self.screenshot_failure = None
        self.native_screenshot_status = 'completed'
        self.cancel_timeout = False
        self.awake = True
        self.activity_records = None

    def __call__(self, argv, **kwargs):
        args = argv[3:] if argv[1:2] == ['-s'] else argv[1:]
        if args[:3] == ['shell', 'content', 'call']:
            self.calls.append((args, self.clock, kwargs['timeout']))
            method = args[args.index('--method') + 1]
            payload = json.loads(base64.urlsafe_b64decode(args[args.index('--arg') + 1]))
            self.bridge_calls.append((method, payload))
            if method == 'ui_capabilities':
                result = self.capabilities
            elif method == 'ui_snapshot' and self.native:
                self.snapshot_count += 1
                result = {**copy.deepcopy(self.native), 'observationId': payload['observationId'], 'generation': self.generation, 'eventSequence': self.event, 'rotation': self.rotation}
                if self.snapshot_count > 1:
                    suffix = '-fresh-' + str(self.snapshot_count)
                    result['snapshotId'] += suffix
                    for node in result['nodes']:
                        if node.get('nodeRef'):
                            node['nodeRef'] += suffix
                        if node.get('parentRef'):
                            node['parentRef'] += suffix
            elif method == 'ui_click':
                if self.click_timeout:
                    raise subprocess.TimeoutExpired(argv, kwargs['timeout'])
                result = self.click_result
            elif method == 'ui_cancel':
                if self.cancel_timeout:
                    raise subprocess.TimeoutExpired(argv, kwargs['timeout'])
                result = {'status': 'completed', 'attempted': False, 'cancelled': True}
            elif method == 'ui_screenshot':
                result = dict(status=self.native_screenshot_status, observationId=payload['observationId'], captureId='capture-one', displayId=0,
                              width=100, height=200, bytes=len(self.png), source='accessibility', maxChunkBytes=getattr(self, 'native_chunk_bytes', 32768))
            elif method == 'ui_screenshot_read':
                start, count = payload['offset'], payload['count']
                end = min(len(self.png), start+count)
                result = dict(status='completed', captureId='capture-one', offset=start, nextOffset=end, bytes=len(self.png), eof=end == len(self.png),
                              base64=base64.b64encode(self.png[start:end]).decode())
            else:
                result = {'status': 'unavailable', 'uiProtocolVersion': 1}
            out = b'Result: Bundle[{result_b64=' + base64.urlsafe_b64encode(json.dumps(result).encode()) + b'}]'
            return subprocess.CompletedProcess(argv, 0, out, b'')
        if args == ['shell', 'pm', 'path', 'com.dsh.phonelife.voice']:
            return subprocess.CompletedProcess(argv, 0, b'package:/fixture.apk', b'')
        if args == ['shell', 'dumpsys', 'window', 'windows']:
            self.calls.append((args, self.clock, kwargs['timeout']))
            out = f'Window #0 Window{{a u0 {PACKAGE}/.Main}}:\n  mAttrs= type=BASE_APPLICATION fl={"FLAG_SECURE" if self.secure else "0x0"}\n  mFrame=[0,0][100,200]\n  mHasSurface=true\n  mCurrentFocus=Window{{a u0 {PACKAGE}/.Main}}\n'.encode()
            return subprocess.CompletedProcess(argv, 0, out, b'')
        if args[:3] == ['shell', 'uiautomator', 'dump'] and self.null_root:
            self.calls.append((args, self.clock, kwargs['timeout']))
            return subprocess.CompletedProcess(argv, 0, b'', b'ERROR: null root node returned by UiTestAutomationBridge. PRIVATE_SECRET')
        if (args[:2] == ['shell', 'cat'] or args[:3] == ['shell', 'test', '-f']) and self.null_root:
            self.calls.append((args, self.clock, kwargs['timeout']))
            return subprocess.CompletedProcess(argv, 1, b'', b'No such file or directory')
        if args == ['shell', 'dumpsys', 'activity', 'activities'] and self.activity_records is not None:
            self.calls.append((args, self.clock, kwargs['timeout']))
            self.foregrounds += 1
            out = self.activity_records[min(self.foregrounds - 1, len(self.activity_records) - 1)].encode()
            return subprocess.CompletedProcess(argv, 0, out, b'')
        if args == ['shell', 'dumpsys', 'display']:
            return subprocess.CompletedProcess(argv, 0, f'mCurrentOrientation={self.rotation}'.encode(), b'')
        if args == ['shell', 'wm', 'size']:
            return subprocess.CompletedProcess(argv, 0, b'Physical size: 100x200', b'')
        if args == ['shell', 'dumpsys', 'power']:
            return subprocess.CompletedProcess(argv, 0, b'mWakefulness=Awake\nmInteractive=true' if self.awake else b'mWakefulness=Asleep\nmInteractive=false', b'')
        if args == ['exec-out', 'screencap', '-p'] and self.screenshot_failure:
            self.calls.append((args, self.clock, kwargs['timeout']))
            return subprocess.CompletedProcess(argv, 1, b'', self.screenshot_failure)
        return super().__call__(argv, **kwargs)

    def use_native(self):
        self.native = {'status': 'completed', 'uiProtocolVersion': 1, 'snapshotId': 'snap-one', 'serviceSessionId': 'service-one',
                       'capturedAt': '2026-01-01T00:00:00Z', 'capturedElapsedMs': 1000, 'elapsedMs': 2,
                       'displayId': 0, 'width': 100, 'height': 200, 'activeWindowId': 7,
                       'foregroundPackage': PACKAGE, 'windowFingerprint': 'native-window',
                       'treeStatus': 'complete', 'complete': True, 'truncated': False,
                       'windows': [{'windowId': 7, 'type': 1, 'layer': 1, 'active': True, 'focused': True, 'bounds': [0, 0, 100, 200], 'package': PACKAGE, 'rootStatus': 'ok'}],
                       'nodes': [{'nodeRef': 'ref-one', 'parentRef': None, 'windowId': 7, 'package': PACKAGE, 'resourceId': 'send', 'className': 'android.widget.Button',
                                  'text': '发送', 'description': '', 'bounds': [10, 20, 50, 60], 'visible': True, 'enabled': True, 'clickable': True, 'editable': False, 'password': False, 'focused': False, 'focusable': True, 'scrollable': False, 'selected': False, 'actions': [16]}]}


class SplitWindowFixture(ScreenFixture):
    """Device format with symbolic flags and focus in the display dump only."""
    def __init__(self):
        super().__init__()
        self.window_flags = 'LAYOUT_IN_SCREEN LAYOUT_INSET_DECOR HARDWARE_ACCELERATED'
        self.focus_id = 'a'
        self.churn_background = False
        self.window_reads = 0
        self.toast_flags = 'NOT_FOCUSABLE NOT_TOUCHABLE KEEP_SCREEN_ON'

    def __call__(self, argv, **kwargs):
        args = argv[3:] if argv[1:2] == ['-s'] else argv[1:]
        if args == ['shell', 'dumpsys', 'window', 'windows']:
            self.calls.append((args, self.clock, kwargs['timeout']))
            self.window_reads += 1
            hidden_id = str(self.window_reads) if self.churn_background else 'hidden'
            toast = self.churn_background and self.window_reads % 2 == 0
            out = (f'Window #0 Window{{{hidden_id} u0 HiddenMenu}}:\n'
                   '  mAttrs= ty=2032\n  mFrame=[0,0][0,0]\n  mHasSurface=false\n  isOnScreen=false\n')
            if toast:
                out += ('Window #1 Window{toast u0 Toast}:\n'
                        f'  mAttrs= ty=TOAST\n    fl={self.toast_flags}\n'
                        '  mFrame=[0,0][100,20]\n  mHasSurface=true\n  isOnScreen=true\n')
            out += (f'Window #{2 if toast else 1} Window{{a u0 WeChatWindow}}:\n'
                   f'  mOwnerUid=10001 showForAllUsers=false package={PACKAGE} appop=NONE\n'
                   '  mAttrs={(0,0)(fillxfill) ty=BASE_APPLICATION\n'
                   f'    fl={self.window_flags}\n'
                   '  mFrame=[0,0][100,200]\n  mHasSurface=true\n  isOnScreen=true\n')
            return subprocess.CompletedProcess(argv, 0, out.replace('\n', '\r\n').encode(), b'')
        if args == ['shell', 'dumpsys', 'window', 'displays']:
            self.calls.append((args, self.clock, kwargs['timeout']))
            out = ('Display: mDisplayId=90000\n  mCurrentFocus=null\n'
                   f'Display: mDisplayId=0\n  mCurrentFocus=Window{{{self.focus_id} u0 WeChatWindow}}\n')
            return subprocess.CompletedProcess(argv, 0, out.replace('\n', '\r\n').encode(), b'')
        return super().__call__(argv, **kwargs)


class ScreenObservationTests(unittest.TestCase):
    def make(self):
        f = ScreenFixture()
        return Controller(Adb('OFFLINE_FIXTURE_ADB', runner=f)), f

    def test_symbolic_window_flags_and_separate_display_focus_bind_the_actual_app(self):
        f = SplitWindowFixture()
        c = Controller(Adb('OFFLINE_FIXTURE_ADB', runner=f))
        o = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        s = o['screen']
        self.assertEqual(s['protection']['secureEvidence'], 'system')
        self.assertEqual(s['windowId'], 'a')
        self.assertEqual(s['windows'][0]['package'], PACKAGE)
        self.assertTrue(s['windows'][0]['active'])
        self.assertIn('image', s)

    def test_hidden_window_recreation_and_passive_toast_do_not_invent_a_screen_change(self):
        f = SplitWindowFixture()
        f.churn_background = True
        c = Controller(Adb('OFFLINE_FIXTURE_ADB', runner=f))
        o = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        self.assertEqual(o['screen']['windowId'], 'a')
        self.assertIn('image', o['screen'])
        self.assertEqual([w['id'] for w in o['screen']['windows']], ['a'])

    def test_touchable_toast_is_still_a_real_window_change(self):
        from android_controller import ControllerError
        f = SplitWindowFixture()
        f.churn_background = True
        f.toast_flags = 'NOT_FOCUSABLE KEEP_SCREEN_ON'
        c = Controller(Adb('OFFLINE_FIXTURE_ADB', runner=f))
        with self.assertRaises(ControllerError) as error:
            c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        self.assertEqual(error.exception.code, 'SCREEN_CHANGED')

    def test_completed_native_snapshot_without_an_active_root_uses_fresh_fallback(self):
        from android_controller import ControllerError
        for package in ('', 'com.example.other'):
            with self.subTest(package=package):
                c, f = self.make()
                f.use_native()
                f.native.update(nodes=[], foregroundPackage=package, activeWindowId=-1, windows=[], complete=False, treeStatus='unavailable')
                if package:
                    with self.assertRaises(ControllerError) as error:
                        c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
                    self.assertEqual(error.exception.code, 'SCREEN_CHANGED')
                else:
                    o = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
                    self.assertEqual(o['package'], PACKAGE)
                    self.assertEqual(o['screen']['tree']['status'], 'unavailable')
                    self.assertEqual(o['screen']['protection']['passwordEvidence'], 'unknown')
                    self.assertIn('image', o['screen'])

    def test_null_root_rc_zero_keeps_current_png_without_reading_missing_xml_and_cools_down(self):
        c, f = self.make()
        result = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        self.assertIn('screenshot', result)
        self.assertEqual(result['ui'], [])
        screen = result['screen']
        self.assertEqual(screen['tree']['passwordEvidence'], 'unknown')
        self.assertEqual(screen['tree']['status'], 'unavailable')
        self.assertEqual(screen['image']['observationId'], screen['observationId'])
        self.assertTrue(any(d.get('code') == 'UIA_NULL_ROOT' for d in screen['diagnostics']))
        self.assertNotIn('PRIVATE_SECRET', json.dumps(result))
        self.assertFalse(any(args[:2] == ['shell', 'cat'] for args, _, _ in f.calls))
        self.assertLessEqual(next(timeout for args, _, timeout in f.calls if args[:3] == ['shell', 'uiautomator', 'dump']), 5)
        second = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        self.assertNotEqual(screen['image']['id'], second['screen']['image']['id'])
        self.assertEqual(sum(args[:3] == ['shell', 'uiautomator', 'dump'] for args, _, _ in f.calls), 1)

    def test_native_tree_first_normalizes_ids_rotation_and_password_dominance(self):
        c, f = self.make()
        f.use_native()
        f.rotation = 1
        result = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        self.assertEqual(result['uiSource'], 'accessibility')
        self.assertEqual(result['ui'][0]['id'], 'ui-0')
        self.assertEqual(result['ui'][0]['nodeRef'], 'ref-one')
        self.assertEqual(result['ui'][0]['windowId'], '7')
        self.assertEqual(result['screen']['geometry']['rotation'], 90)
        self.assertEqual(result['screen']['windows'][0]['id'], '7')
        self.assertFalse(result['screen']['geometry']['insets']['known'])
        self.assertFalse(any('uiautomator' in args or args[:3] == ['shell', 'content', 'query'] for args, _, _ in f.calls))
        f.native['nodes'].append({'password': True, 'text': 'PRIVATE_SECRET'})
        f.native['nodes'][0].pop('password')
        protected = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        self.assertTrue(protected['sensitive'])
        self.assertEqual(protected['ui'], [])
        self.assertNotIn('screenshot', protected)
        self.assertNotIn('PRIVATE_SECRET', json.dumps(protected))

    def test_native_ref_refresh_keeps_semantic_identity_and_previous_observation_until_ttl(self):
        c, f = self.make()
        f.use_native()
        child = copy.deepcopy(f.native['nodes'][0])
        child.update(nodeRef='ref-child', parentRef='ref-one', text='Child')
        f.native['nodes'].append(child)
        with patch('screen_observation.time.monotonic', side_effect=lambda: f.clock):
            first = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
            second = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
            self.assertEqual(first['fingerprint'], second['fingerprint'])
            self.assertEqual(first['uiFingerprint'], second['uiFingerprint'])
            self.assertEqual(first['screen']['structureFingerprint'], second['screen']['structureFingerprint'])
            self.assertNotEqual(first['screen']['observationId'], second['screen']['observationId'])
            self.assertNotEqual(first['screen']['image']['id'], second['screen']['image']['id'])
            self.assertNotEqual(first['screen']['tree']['snapshotId'], second['screen']['tree']['snapshotId'])
            self.assertNotEqual([n['nodeRef'] for n in first['ui']], [n['nodeRef'] for n in second['ui']])
            self.assertEqual(first['ui'][1]['parentId'], second['ui'][1]['parentId'])
            screen = first['screen']
            request = dict(serial=SERIAL, observationId=screen['observationId'], screenshotId=screen['image']['id'])
            with patch('text_targets.run_tesseract', return_value='level\tpage_num\n') as engine:
                self.assertEqual(c.dispatch('screen-ocr', request)['status'], 'ok')
                f.clock += 16
                self.assertEqual(c.dispatch('screen-ocr', request)['status'], 'stale')
                self.assertEqual(engine.call_count, 1)

    def test_native_content_geometry_and_window_changes_invalidate_previous_observation(self):
        for change in ('text', 'bounds', 'rotation', 'window'):
            with self.subTest(change=change):
                c, f = self.make()
                f.use_native()
                first = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
                if change == 'text':
                    f.native['nodes'][0]['text'] = 'Changed'
                elif change == 'bounds':
                    f.native['nodes'][0]['bounds'] = [11, 20, 50, 60]
                elif change == 'rotation':
                    f.rotation = 1
                else:
                    f.native['windowFingerprint'] = 'changed-window'
                    f.native['activeWindowId'] = 8
                    f.native['windows'][0]['windowId'] = 8
                    f.native['nodes'][0]['windowId'] = 8
                second = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
                if change in ('text', 'bounds'):
                    self.assertNotEqual(first['fingerprint'], second['fingerprint'])
                    self.assertNotEqual(first['screen']['structureFingerprint'], second['screen']['structureFingerprint'])
                screen = first['screen']
                with patch('text_targets.run_tesseract') as engine:
                    result = c.dispatch('screen-ocr', dict(serial=SERIAL, observationId=screen['observationId'], screenshotId=screen['image']['id']))
                    self.assertEqual(result['status'], 'stale')
                    engine.assert_not_called()

    def test_real_foreground_dumpsys_exposes_resumed_activity_without_extra_calls(self):
        for label, activity in (('mResumedActivity', '.UiDiagnosticActivity'),
                                ('topResumedActivity', PACKAGE + '.MainActivity'),
                                ('ResumedActivity', '.Main$Child')):
            with self.subTest(label=label):
                c, f = self.make()
                f.use_native()
                component = PACKAGE + '/' + activity
                f.activity_records = [f'{label}: ActivityRecord{{123 u0 {component} t1}}']
                self.assertEqual(c.foreground(SERIAL), PACKAGE)
                self.assertEqual(f.foregrounds, 1)
                result = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
                self.assertEqual(result['screen']['activity'], component)
                self.assertEqual(f.foregrounds, 4, 'native metadata shares the final capture foreground check')
        c, f = self.make()
        f.use_native()
        c.foreground = lambda serial: PACKAGE  # Legacy controller fake supplies no component metadata.
        result = c.dispatch('observe', {'serial': SERIAL})
        self.assertEqual(result['screen']['activity'], '')

    def test_same_package_activity_change_during_observation_is_rejected(self):
        from android_controller import ControllerError
        # Native observation checks foreground before the tree, before capture and after metadata.
        for change_at in (2, 3):
            with self.subTest(change_at=change_at):
                c, f = self.make()
                f.use_native()
                before = f'mResumedActivity: ActivityRecord{{123 u0 {PACKAGE}/.UiDiagnosticActivity t1}}'
                after = f'mResumedActivity: ActivityRecord{{456 u0 {PACKAGE}/.OtherActivity t1}}'
                # Any sampled activity switch must discard the observation.
                f.activity_records = [after if n == change_at else before for n in range(1, 6)]
                with self.assertRaises(ControllerError) as error:
                    c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
                self.assertEqual(error.exception.code, 'SCREEN_CHANGED')

    def test_explicit_ocr_uses_same_cached_png_and_rejects_foreign_image_ids(self):
        c, f = self.make()
        result = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        screen = result['screen']
        rows = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n5\t1\t1\t1\t1\t1\t10\t10\t20\t10\t95\t发送\n'
        with patch('text_targets.run_tesseract', return_value=rows) as engine:
            ocr = c.dispatch('screen-ocr', {'serial': SERIAL, 'observationId': screen['observationId'], 'screenshotId': screen['image']['id']})
            self.assertEqual(ocr['status'], 'ok')
            self.assertEqual(ocr['observationId'], screen['observationId'])
            self.assertEqual(ocr['screenshotId'], screen['image']['id'])
            self.assertEqual(engine.call_args.args[2], f.png)
            stale = c.dispatch('screen-ocr', {'serial': SERIAL, 'observationId': screen['observationId'], 'screenshotId': 'img-foreign'})
            self.assertEqual(stale['status'], 'stale')
            self.assertEqual(engine.call_count, 1)
        self.assertEqual(sum(args == ['exec-out', 'screencap', '-p'] for args, _, _ in f.calls), 1)

    def test_system_secure_is_protected_even_with_free_roam_authorization(self):
        c, f = self.make()
        f.secure = True
        result = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True, 'freeRoam': True, 'dataConsent': True})
        self.assertTrue(result['screen']['protection']['secureWindow'])
        self.assertEqual(result['screen']['protection']['secureEvidence'], 'system')
        self.assertNotIn('screenshot', result)
        self.assertFalse(any(args == ['exec-out', 'screencap', '-p'] for args, _, _ in f.calls))

    def test_native_screenshot_respects_advertised_larger_chunk(self):
        import random
        from PIL import Image
        c, f = self.make()
        f.native_chunk_bytes = 128*1024
        f.screenshot_failure = b'capture unavailable'
        output = io.BytesIO()
        Image.frombytes('RGB', (100, 200), random.Random(72).randbytes(60000)).save(output, format='PNG')
        f.png = output.getvalue()
        o = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        self.assertEqual(base64.b64decode(o['screenshot']), f.png)
        self.assertEqual(sum(method == 'ui_screenshot_read' for method, _ in f.bridge_calls), 1)

    def test_native_screenshot_chunks_are_bound_and_secure_refusal_never_switches_channel(self):
        import random
        from PIL import Image
        c, f = self.make()
        f.screenshot_failure = b'capture unavailable'
        pixels = random.Random(71).randbytes(100*200*3)
        output = io.BytesIO()
        Image.frombytes('RGB', (100, 200), pixels).save(output, format='PNG')
        f.png = output.getvalue()
        result = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        self.assertEqual(base64.b64decode(result['screenshot']), f.png)
        self.assertEqual(result['screen']['image']['source'], 'accessibility')
        self.assertGreater(sum(method == 'ui_screenshot_read' for method, _ in f.bridge_calls), 1)
        c, f = self.make()
        f.screenshot_failure = b'FLAG_SECURE secure window'
        from android_controller import ControllerError
        with self.assertRaises(ControllerError) as error:
            c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        self.assertEqual(error.exception.code, 'SCREEN_PROTECTED')
        self.assertFalse(any(method == 'ui_screenshot' for method, _ in f.bridge_calls))
        c, f = self.make()
        f.screenshot_failure, f.native_screenshot_status = b'capture unavailable', 'secure-window'
        with self.assertRaises(ControllerError) as error:
            c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        self.assertEqual(error.exception.code, 'SCREEN_PROTECTED')

    def test_cache_is_bounded_expired_and_process_local_and_does_not_accept_paths(self):
        c, f = self.make()
        observations = [c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True}) for _ in range(4)]
        self.assertEqual(len(c._screen_cache), 3)
        def ocr(controller, observation, **extra):
            s = observation['screen']
            return controller.dispatch('screen-ocr', dict(serial=SERIAL, observationId=s['observationId'], screenshotId=s['image']['id'], **extra))
        with patch('text_targets.run_tesseract') as engine:
            self.assertEqual(ocr(c, observations[0])['status'], 'stale')
            entry = c._screen_cache[observations[-1]['screen']['observationId']]
            entry['evidenceStarted'] -= 16
            self.assertEqual(ocr(c, observations[-1])['status'], 'stale')
            self.assertEqual(ocr(Controller(c.adb), observations[-2])['status'], 'stale')
            self.assertEqual(c.dispatch('screen-ocr', {'serial': SERIAL, 'observationId': 'C:/private.png', 'screenshotId': 'file-id', 'path': 'C:/private.png'})['status'], 'stale')
            engine.assert_not_called()

    def test_capability_status_is_actual_and_incomplete_tree_is_not_password_negative(self):
        c, f = self.make()
        f.capabilities.update(installed=False, enabled=False, connected=False, versionName='actual-old-apk')
        readiness = dict(engine='tesseract-chi_sim+eng', ready=False, languages={'chi_sim': False, 'eng': False}, reason='missing fixture')
        with patch('text_targets.dependency_status', return_value=readiness):
            status = c.dispatch('perception-status', {'serial': SERIAL})
        self.assertEqual(status['accessibility'], f.capabilities)
        self.assertFalse(status['accessibility']['installed'])
        self.assertFalse(status['ocr']['ready'])
        self.assertFalse(any(args[:2] == ['shell', 'input'] for args, _, _ in f.calls))
        f.use_native()
        f.native['complete'] = False
        f.native['truncated'] = True
        observation = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        self.assertEqual(observation['screen']['tree']['passwordEvidence'], 'unknown')
        self.assertEqual(observation['ui'][0]['source'], 'accessibility')
        self.assertEqual([observation['width'], observation['height']], [100, 200])

    def test_inspect_uses_protected_observation_and_bound_ocr_not_loose_capture(self):
        c, f = self.make()
        f.secure = True
        from android_controller import ControllerError
        with patch('text_targets.run_tesseract') as engine:
            with self.assertRaises(ControllerError) as error:
                c.dispatch('execute', {'serial': SERIAL, 'action': {'kind': 'inspect'}})
            self.assertEqual(error.exception.code, 'SCREEN_PROTECTED')
            engine.assert_not_called()
        self.assertFalse(any(args == ['exec-out', 'screencap', '-p'] for args, _, _ in f.calls))
        c, f = self.make()
        rows = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n5\t1\t1\t1\t1\t1\t10\t10\t20\t10\t95\t发送\n'
        with patch('text_targets.run_tesseract', return_value=rows):
            result = c.dispatch('execute', {'serial': SERIAL, 'action': {'kind': 'inspect'}})
        self.assertEqual(result['status'], 'ok')
        self.assertIn(result['observationId'], c._screen_cache)
        self.assertEqual(sum(args == ['exec-out', 'screencap', '-p'] for args, _, _ in f.calls), 1)

    def test_partially_offscreen_oem_window_retains_visible_occlusion(self):
        c, f = self.make()
        f.use_native()
        f.native['windows'].append(dict(windowId=99, type=3, layer=5, bounds=[80, 40, 120, 80], package='com.android.systemui', active=False, focused=False))
        o = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        overlay = next(w for w in o['screen']['windows'] if w['id'] == '99')
        self.assertEqual(overlay['bounds'], [80, 40, 100, 80])
        self.assertEqual(overlay['layer'], 5)

    def test_ocr_is_bound_supplemental_information_without_live_page_checks(self):
        c, f = self.make()
        o = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        screen = o['screen']
        def changed_page(*args, **kwargs):
            f.rotation = 1
            return 'level\tpage_num\n'
        calls_before = len(f.calls)
        with patch('text_targets.run_tesseract', side_effect=changed_page):
            result = c.dispatch('screen-ocr', dict(serial=SERIAL, observationId=screen['observationId'], screenshotId=screen['image']['id']))
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(result['capturedAt'], screen['image']['capturedAt'])
        self.assertEqual(len(f.calls), calls_before)
        c, f = self.make()
        f.use_native()
        f.native['nodes'][0]['actions'] = ['16']
        from android_controller import ControllerError
        with self.assertRaises(ControllerError) as error:
            c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        self.assertEqual(error.exception.code, 'INVALID_UI')
        self.assertFalse(any(args == ['exec-out', 'screencap', '-p'] for args, _, _ in f.calls))

    def test_invalid_png_header_cannot_become_actionable_image_evidence(self):
        c, f = self.make()
        f.png = b'\x89PNG\r\n\x1a\ninvalid-header'
        result = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        self.assertNotIn('image', result['screen'])
        self.assertTrue(any(d.get('code') == 'INVALID_IMAGE_GEOMETRY' for d in result['screen']['diagnostics']))

    def test_ime_active_window_over_expected_app_falls_back_instead_of_looping_screen_changed(self):
        from android_controller import ControllerError
        c, f = self.make()
        f.use_native()
        f.native.update(
            nodes=[],
            foregroundPackage='com.mobilerun.portal',
            activeWindowId=65,
            complete=False,
            treeStatus='unavailable',
            windows=[
                dict(windowId=65, type=2, layer=1, bounds=[0, 2224, 1080, 2408], package='com.mobilerun.portal', active=True, focused=True),
                dict(windowId=66, type=1, layer=0, bounds=[0, 0, 1080, 2408], package=PACKAGE, active=False, focused=False),
            ],
        )
        o = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        self.assertEqual(o['package'], PACKAGE)
        self.assertIn('image', o['screen'])

        # A non-IME active window of another app must still raise SCREEN_CHANGED.
        c2, f2 = self.make()
        f2.use_native()
        f2.native.update(
            nodes=[],
            foregroundPackage='com.example.other',
            activeWindowId=65,
            complete=False,
            treeStatus='unavailable',
            windows=[
                dict(windowId=65, type=1, layer=1, bounds=[0, 0, 1080, 2408], package='com.example.other', active=True, focused=True),
                dict(windowId=66, type=1, layer=0, bounds=[0, 0, 1080, 2408], package=PACKAGE, active=False, focused=False),
            ],
        )
        with self.assertRaises(ControllerError) as error:
            c2.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        self.assertEqual(error.exception.code, 'SCREEN_CHANGED')

    def test_free_roam_exposes_password_screen_ui_and_screenshot_while_normal_mode_redacts(self):
        c, f = self.make()
        f.use_native()
        f.native['nodes'][0]['password'] = True
        normal = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True, 'freeRoam': False, 'dataConsent': True})
        self.assertTrue(normal.get('sensitive'))
        self.assertEqual(normal['ui'], [])
        self.assertNotIn('screenshot', normal)
        free = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True, 'freeRoam': True, 'dataConsent': True})
        self.assertFalse(free.get('sensitive', False))
        self.assertTrue(any(n.get('password') is True for n in free['ui']))
        self.assertIn('screenshot', free)
        self.assertEqual(free['screen']['protection']['passwordEvidence'], 'positive')

    def test_system_overlay_active_over_expected_app_falls_back_via_portal_and_uia_without_screen_changed_loop(self):
        from android_controller import ControllerError
        overlay_pkg = 'com.bbk.appstore'

        class OverlayFixture(ScreenFixture):
            def __init__(self, *, use_portal=True):
                super().__init__()
                self.use_native()
                # Match real vivo OEM behavior: active TYPE_SYSTEM (3) APPLICATION_OVERLAY
                # takes focus and Accessibility getWindows() omits the occluded BASE_APPLICATION.
                self.native.update(
                    nodes=[],
                    foregroundPackage=overlay_pkg,
                    activeWindowId=355,
                    complete=False,
                    treeStatus='unavailable',
                    diagnostics=['expected-package-not-active'],
                    windows=[
                        dict(windowId=8, type=3, layer=1, bounds=[0, 190, 100, 200], package='com.vivo.upslide', active=False, focused=False),
                        dict(windowId=355, type=3, layer=0, bounds=[0, 100, 100, 190], package=overlay_pkg, active=True, focused=True),
                    ],
                )
                if use_portal:
                    portal_payload = {
                        'status': 'success',
                        'result': {
                            'phone_state': {'packageName': overlay_pkg},
                            'a11y_tree': {
                                'className': 'android.widget.Button',
                                'packageName': overlay_pkg,
                                'text': '取消',
                                'isClickable': True,
                                'isEditable': False,
                                'isPassword': False,
                                'isFocused': False,
                                'isEnabled': True,
                                'isVisibleToUser': True,
                                'boundsInScreen': {'left': 10, 'top': 140, 'right': 45, 'bottom': 180},
                                'children': [],
                            },
                        },
                    }
                    self.portal_raw = ('Row: 0 result=' + json.dumps(portal_payload, ensure_ascii=False)).encode('utf-8')
                else:
                    self.null_root = False
                    self.xml = (
                        f'<hierarchy><node package="{overlay_pkg}" class="android.widget.Button" text="取消" '
                        f'clickable="true" enabled="true" visible-to-user="true" password="false" bounds="[10,140][45,180]"/></hierarchy>'
                    )

            def __call__(self, argv, **kwargs):
                args = argv[3:] if argv[1:2] == ['-s'] else argv[1:]
                if args == ['shell', 'dumpsys', 'window', 'windows']:
                    self.calls.append((args, self.clock, kwargs['timeout']))
                    out = (
                        f'Window #0 Window{{overlay u0 Sys2038:{overlay_pkg}/.Dialog}}:\n'
                        f'  package={overlay_pkg}\n'
                        f'  mAttrs= type=APPLICATION_OVERLAY fl=0x0\n'
                        f'  mFrame=[0,100][100,190]\n'
                        f'  mHasSurface=true\n'
                        f'Window #1 Window{{base u0 {PACKAGE}/.Main}}:\n'
                        f'  package={PACKAGE}\n'
                        f'  mAttrs= type=BASE_APPLICATION fl=0x0\n'
                        f'  mFrame=[0,0][100,200]\n'
                        f'  mHasSurface=true\n'
                        f'  mCurrentFocus=Window{{overlay u0 Sys2038:{overlay_pkg}/.Dialog}}\n'
                    ).encode()
                    return subprocess.CompletedProcess(argv, 0, out, b'')
                return super().__call__(argv, **kwargs)

        # Portal fallback succeeds in normal mode, binds active overlay windowId, and exposes overlay nodes.
        fp = OverlayFixture(use_portal=True)
        cp = Controller(Adb('OFFLINE_FIXTURE_ADB', runner=fp))
        op = cp.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True, 'freeRoam': False, 'dataConsent': True})
        self.assertEqual(op['package'], PACKAGE)
        self.assertEqual(op['screen']['tree']['source'], 'portal')
        self.assertEqual(op['screen']['windowId'], 'overlay')
        self.assertIn('image', op['screen'])
        self.assertEqual([n['text'] for n in op['ui']], ['取消'])

        # UIAutomator fallback also succeeds in normal mode when Portal is unavailable.
        fu = OverlayFixture(use_portal=False)
        cu = Controller(Adb('OFFLINE_FIXTURE_ADB', runner=fu))
        ou = cu.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True, 'freeRoam': False, 'dataConsent': True})
        self.assertEqual(ou['package'], PACKAGE)
        self.assertEqual(ou['screen']['tree']['source'], 'uiautomator')
        self.assertEqual(ou['screen']['windowId'], 'overlay')
        self.assertEqual([n['text'] for n in ou['ui']], ['取消'])

        # Sensitive overlay package must still be rejected in normal mode.
        fs = OverlayFixture(use_portal=True)
        cs = Controller(Adb('OFFLINE_FIXTURE_ADB', runner=fs), sensitive_packages={overlay_pkg})
        with self.assertRaises(ControllerError) as err:
            cs.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True, 'freeRoam': False, 'dataConsent': True})
        self.assertEqual(err.exception.code, 'SENSITIVE_SCREEN')

        # If a different type=1 app window is present (foreground switched), still raise SCREEN_CHANGED.
        fr = OverlayFixture(use_portal=True)
        fr.native['windows'].append(
            dict(windowId=400, type=1, layer=-1, bounds=[0, 0, 100, 200], package='com.example.other', active=False, focused=False)
        )
        cr = Controller(Adb('OFFLINE_FIXTURE_ADB', runner=fr))
        with self.assertRaises(ControllerError) as err2:
            cr.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True, 'freeRoam': False, 'dataConsent': True})
        self.assertEqual(err2.exception.code, 'SCREEN_CHANGED')

    def test_crop_region_succeeds_after_standard_observation_ttl(self):
        fixture = ScreenFixture()
        controller = Controller(Adb('OFFLINE_FIXTURE_ADB', runner=fixture))
        obs = controller.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True, 'freeRoam': True, 'dataConsent': True})
        obs_id = obs['screen']['observationId']
        shot_id = obs['screen']['image']['id']
        # Age the cached observation past standard maxObservationAgeMs (e.g. 45s slow model turn)
        controller._screen_cache[obs_id]['evidenceStarted'] -= 45.0
        cropped = controller.dispatch(
            'crop-region',
            {'serial': SERIAL, 'observationId': obs_id, 'screenshotId': shot_id, 'region': [100, 100, 900, 900]},
        )
        self.assertEqual(cropped['observationId'], obs_id)
        self.assertTrue(len(cropped['png']) > 20)
        # Standard cached_observation (for interactive clicks/OCR) must still reject expired entry
        from android_controller import ControllerError
        from screen_observation import cached_observation
        with self.assertRaises(ControllerError) as err:
            cached_observation(controller, SERIAL, obs_id, shot_id)
        self.assertEqual(err.exception.code, 'SCREEN_STALE')

    def test_screen_ocr_uses_full_png_when_wire_image_is_jpeg_in_free_roam(self):
        from PIL import Image
        c, f = self.make()
        obs = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True, 'freeRoam': True, 'dataConsent': True})
        screen = obs['screen']
        # Simulate freeRoam production_adb downscaled JPEG wire image alongside fullPng
        jpg_buf = io.BytesIO()
        Image.new('RGB', (50, 100), (240, 240, 240)).save(jpg_buf, format='JPEG', quality=80)
        entry = c._screen_cache[screen['observationId']]
        entry['png'] = jpg_buf.getvalue()
        entry['fullPng'] = f.png
        rows = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n5\t1\t1\t1\t1\t1\t70\t40\t20\t12\t95\t发送\n'
        with patch('text_targets.run_tesseract', return_value=rows) as engine:
            ocr = c.dispatch('screen-ocr', {'serial': SERIAL, 'observationId': screen['observationId'], 'screenshotId': screen['image']['id']})
            self.assertEqual(ocr['status'], 'ok')
            self.assertEqual(len(ocr['textTargets']), 1)
            self.assertEqual(ocr['textTargets'][0]['text'], '发送')
            self.assertTrue(engine.call_args.args[2].startswith(b'\x89PNG\r\n\x1a\n'))

    def test_transient_notices_passthrough_and_timeline_flash_ocr_fallback(self):
        from PIL import Image, ImageDraw
        c, f = self.make()
        f.use_native()
        now_iso = '2026-12-31T10:15:11.000000+00:00'
        f.native['transientNotices'] = [
            {'at': now_iso, 'ageMs': 1200, 'package': PACKAGE, 'kind': 'announcement', 'text': '已发送你的回复', 'source': 'accessibility'},
            {'at': now_iso, 'ageMs': 1100, 'package': PACKAGE, 'kind': 'toast', 'text': '验证码 123456 请勿泄露', 'source': 'accessibility'},
        ]
        obs = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True, 'freeRoam': True, 'dataConsent': True})
        notices = obs.get('transientNotices') or []
        self.assertEqual(len(notices), 1)
        self.assertEqual(notices[0]['text'], '已发送你的回复')
        self.assertEqual(notices[0]['source'], 'accessibility')

        # Now test Layer 2 hardware timeline flash OCR fallback when Accessibility emits nothing
        def make_frame(with_banner: bool) -> bytes:
            img = Image.new('RGB', (100, 200), (245, 245, 245))
            if with_banner:
                draw = ImageDraw.Draw(img)
                draw.rectangle([10, 150, 90, 185], fill=(25, 25, 25))
            buf = io.BytesIO()
            img.save(buf, format='PNG')
            return buf.getvalue()

        f.native['transientNotices'] = []
        base_png = make_frame(False)
        flash_png = make_frame(True)

        class FakeTimeline:
            stopped = False
            def wall_to_mono(self, wall_s):
                return wall_s
            def slice(self, since_mono, until_mono=None, max_frames=10):
                return [
                    (base_png, since_mono + 0.05, '2026-12-31T10:15:10.050Z', 'sha0'),
                    (flash_png, since_mono + 0.45, '2026-12-31T10:15:10.450Z', 'sha1'),
                    (base_png, since_mono + 1.50, '2026-12-31T10:15:11.500Z', 'sha2'),
                ]
            def stats(self):
                return {'timelineFrames': 3, 'timelineBytes': 1000, 'changeCount': 2, 'stableMs': 500}
            def close(self):
                self.stopped = True

        c._frame_stream = FakeTimeline()
        rows = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n5\t1\t1\t1\t1\t1\t12\t10\t70\t16\t92\t已发送你的回复\n'
        with patch('text_targets.run_tesseract', return_value=rows) as engine:
            obs2 = c.dispatch('observe', {
                'serial': SERIAL,
                'includeScreenshot': True,
                'freeRoam': True,
                'dataConsent': True,
                'postAction': True,
                'flashScanSinceMs': 1798712110000.0,
            })
            self.assertEqual(engine.call_count, 1)
            notices2 = obs2.get('transientNotices') or []
            self.assertEqual(len(notices2), 1)
            self.assertEqual(notices2[0]['source'], 'timeline-flash-ocr')
            self.assertEqual(notices2[0]['kind'], 'flash-banner')
            self.assertIn('已发送你的回复', notices2[0]['text'])

        # When Accessibility already caught a fresh notice after flashScanSinceMs, OCR fallback must NOT run
        f.native['transientNotices'] = [
            {'at': '2026-12-31T10:15:11.000Z', 'ageMs': 500, 'package': PACKAGE, 'kind': 'announcement', 'text': '已发送你的回复', 'source': 'accessibility'},
        ]
        with patch('text_targets.run_tesseract', return_value=rows) as engine2:
            obs3 = c.dispatch('observe', {
                'serial': SERIAL,
                'includeScreenshot': True,
                'freeRoam': True,
                'dataConsent': True,
                'postAction': True,
                'flashScanSinceMs': 1798712110000.0,
            })
            engine2.assert_not_called()
            self.assertEqual(obs3['transientNotices'][0]['source'], 'accessibility')


if __name__ == '__main__':
    unittest.main()
