"""Offline observation freshness/security fixtures. Never invokes a phone or stores UI/PNG files."""
import datetime as dt
import hashlib
import json
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from android_controller import Adb, Controller, ControllerError

SERIAL = 'FRESHNESS_FIXTURE'
PACKAGE = 'com.example.player'
PNG = b'\x89PNG\r\n\x1a\nsynthetic-fixture-a'
XML = '<hierarchy><node text="fixture" content-desc="" password="false" class="android.widget.TextView" package="com.example.player" bounds="[0,0][100,100]" clickable="false" focused="false"/></hierarchy>'
QUERY = ['shell', 'content', 'query', '--uri', 'content://com.mobilerun.portal/state_full?filter=false']


def node(**extra):
    value = dict(resourceId='title', className='android.widget.TextView', packageName=PACKAGE,
                 text='fixture', contentDescription='', boundsInScreen=dict(left=0, top=0, right=100, bottom=100),
                 isClickable=False, isEditable=False, isPassword=False, isFocused=False, children=[])
    value.update(extra)
    return value


def portal(nodes=None, package=PACKAGE):
    state = {'a11y_tree': nodes if nodes is not None else [node()], 'phone_state': {'packageName': package}, 'device_context': {}}
    return ('Row: 0 result=' + json.dumps({'status': 'success', 'result': json.dumps(state)}) + '\n').encode()


class FreshFixture:
    def __init__(self):
        self.calls = []
        self.clock = 0.0
        self.portal_raw = portal()
        self.png = PNG
        self.xml = XML
        self.foregrounds = 0
        self.changed_on_foreground = None
        self.fail_cleanup = False
        self.locked = False

    def __call__(self, argv, **kwargs):
        args = argv[3:] if argv[1:2] == ['-s'] else argv[1:]
        self.calls.append((args, self.clock, kwargs['timeout']))
        self.clock += 0.01
        out, rc = b'', 0
        if args == ['get-state']:
            out = b'device\n'
        elif args == ['shell', 'dumpsys', 'window', 'policy']:
            out = b'showing=true' if self.locked else b'showing=false'
        elif args == ['shell', 'dumpsys', 'activity', 'activities']:
            self.foregrounds += 1
            package = 'com.example.other' if self.changed_on_foreground and self.foregrounds >= self.changed_on_foreground else PACKAGE
            out = f'mResumedActivity: ActivityRecord{{123 u0 {package}/.Main t1}}'.encode()
        elif args == QUERY:
            self.clock += 0.15
            out = self.portal_raw
        elif args[:3] == ['shell', 'uiautomator', 'dump']:
            self.clock += 2.5
        elif args[:2] == ['shell', 'cat']:
            out = self.xml.encode()
        elif args[:3] == ['shell', 'rm', '-f'] and self.fail_cleanup:
            rc = 1
        elif args == ['exec-out', 'screencap', '-p']:
            self.clock += 0.2
            out = self.png
        elif args == ['shell', 'dumpsys', 'battery']:
            self.clock += 0.6
            out = b'level: 70\ntemperature: 310'
        elif args == ['shell', 'wm', 'size']:
            out = b'Physical size: 1080x1920'
        elif args == ['shell', 'dumpsys', 'display']:
            out = b'mCurrentOrientation=0'
        return subprocess.CompletedProcess(argv, rc, out, b'')


class ObservationFreshnessTests(unittest.TestCase):
    def test_portal_without_foreground_metadata_is_discarded_after_password_checks(self):
        for password in (False, True, None):
            with self.subTest(password=password):
                c, f = self.make()
                item = node(packageName='com.android.systemui', text='UNBOUND_PORTAL_TEXT')
                if password is None:
                    item.pop('isPassword')
                else:
                    item['isPassword'] = password
                state = {'a11y_tree': [item], 'phone_state': {'activityName': 'example.Activity'}}
                f.portal_raw = ('Row: 0 result='+json.dumps({'status':'success','result':state})).encode()
                if password is None:
                    with self.assertRaises(ControllerError) as error:
                        self.observe(c, f)
                    self.assertEqual(error.exception.code, 'PASSWORD_STATE_UNKNOWN')
                else:
                    result = self.observe(c, f)
                    if password:
                        self.assertTrue(result['sensitive'])
                        self.assertNotIn('screenshot', result)
                    else:
                        self.assertEqual(result['uiSource'], 'uiautomator')
                        self.assertNotIn('UNBOUND_PORTAL_TEXT', json.dumps(result))
                        self.assertTrue(any(n['package']==PACKAGE for n in result['ui']))

    def make(self):
        f = FreshFixture()
        return Controller(Adb('OFFLINE_FIXTURE_ADB', runner=f)), f

    def observe(self, c, f, image=True):
        with patch('android_controller.time.monotonic', side_effect=lambda: f.clock), patch('screen_observation.time.perf_counter', side_effect=lambda: f.clock):
            return c.observe(SERIAL, image)

    def test_portal_full_preferred_and_snapshot_is_taken_before_slow_status_metadata(self):
        c, f = self.make()
        result = self.observe(c, f)
        commands = [args for args, _, _ in f.calls]
        capture = commands.index(['exec-out', 'screencap', '-p'])
        battery = commands.index(['shell', 'dumpsys', 'battery'])
        self.assertLess(capture, battery, 'Metadata must not delay feedback screenshot')
        self.assertIn(QUERY, commands)
        self.assertFalse(any('uiautomator' in args for args in commands))
        self.assertEqual(result['uiSource'], 'portal-full')
        self.assertLess(result['captureLatencyMs'], 300)
        self.assertLess(next(start for args, start, _ in f.calls if args == ['exec-out', 'screencap', '-p']), 0.5)

    def test_inverted_nonsecret_portal_geometry_uses_fresh_xml_not_cached_coordinates(self):
        c, f = self.make()
        f.portal_raw = portal([node(boundsInScreen=dict(left=0,top=100,right=50,bottom=10))])
        result = self.observe(c, f)
        self.assertEqual(result['uiSource'], 'uiautomator')
        self.assertTrue(any('uiautomator' in args for args, _, _ in f.calls))

    def test_android_framework_resolver_is_a_real_foreground_package(self):
        from android_controller import parse_portal_full
        result = parse_portal_full(portal([node(packageName='android')], package='android').decode(), 'android')
        self.assertEqual(result[0]['package'], 'android')

    def test_real_full_state_can_be_an_object_not_a_serialized_string(self):
        c, f = self.make()
        envelope = json.loads(f.portal_raw.decode().split('result=', 1)[1])
        envelope['result'] = json.loads(envelope['result'])
        envelope['result']['a11y_tree'] = envelope['result']['a11y_tree'][0]  # real full-state root is a node object
        f.portal_raw = ('Row: 0 result=' + json.dumps(envelope) + '\r\n').encode()
        result = self.observe(c, f)
        self.assertEqual(result['uiSource'], 'portal-full')
        self.assertFalse(any('uiautomator' in args for args, _, _ in f.calls))

    def test_fresh_phone_state_with_stale_launcher_tree_falls_back_before_png(self):
        c, f = self.make()
        envelope = json.loads(portal([node(packageName='com.bbk.launcher2', text='old-launcher-edit')]).decode().split('result=', 1)[1])
        envelope['result'] = json.loads(envelope['result'])
        envelope['result']['a11y_tree'] = envelope['result']['a11y_tree'][0]  # real nested full-state root
        f.portal_raw = ('Row: 0 result=' + json.dumps(envelope)).encode()
        result = self.observe(c, f)
        self.assertEqual(result['uiSource'], 'uiautomator', 'fresh phone_state must not bless a stale tree')
        self.assertTrue(any(n['package'] == PACKAGE for n in result['ui']))
        self.assertFalse(any(n['text'] == 'old-launcher-edit' for n in result['ui']))
        commands = [args for args, _, _ in f.calls]
        dumps = [i for i, args in enumerate(commands) if args[:3] == ['shell', 'uiautomator', 'dump']]
        self.assertEqual(len(dumps), 1)
        self.assertLess(dumps[0], commands.index(['exec-out', 'screencap', '-p']))

    def test_stale_portal_and_wrong_package_xml_never_form_new_app_screenshot(self):
        c, f = self.make()
        f.portal_raw = portal([node(packageName='com.bbk.launcher2')])
        f.xml = XML.replace(PACKAGE, 'com.bbk.launcher2')
        with self.assertRaises(ControllerError) as error: self.observe(c, f)
        self.assertEqual(error.exception.code, 'SCREEN_CHANGED')
        self.assertFalse(any('screencap' in args for args, _, _ in f.calls))
        self.assertTrue(any(args[:3] == ['shell', 'rm', '-f'] for args, _, _ in f.calls))

    def test_unavailable_portal_xml_still_requires_expected_app_package(self):
        for other in ('com.bbk.launcher2', 'com.android.inputmethod.latin', ''):
            c, f = self.make(); f.portal_raw = b''; f.xml = XML.replace(PACKAGE, other)
            with self.assertRaises(ControllerError) as error: self.observe(c, f)
            self.assertEqual(error.exception.code, 'SCREEN_CHANGED')
            self.assertFalse(any('screencap' in args for args, _, _ in f.calls))

    def test_stale_tree_password_and_unknown_evidence_keep_priority_over_package_fallback(self):
        c, f = self.make()
        broken = node(packageName='com.bbk.launcher2'); broken.pop('isPassword')
        f.portal_raw = portal([broken, node(packageName='com.bbk.launcher2', isPassword=True)])
        result = self.observe(c, f)
        self.assertTrue(result['sensitive'])
        self.assertFalse(any('uiautomator' in args or 'screencap' in args for args, _, _ in f.calls))
        c, f = self.make(); f.portal_raw = portal([broken])
        with self.assertRaises(ControllerError) as error: self.observe(c, f)
        self.assertEqual(error.exception.code, 'PASSWORD_STATE_UNKNOWN')
        self.assertFalse(any('uiautomator' in args or 'screencap' in args for args, _, _ in f.calls))

    def test_systemui_root_with_expected_app_and_keyboard_children_remains_valid(self):
        c, f = self.make()
        f.portal_raw = portal([node(packageName='com.android.systemui', children=[node(isEditable=True, isFocused=True), node(packageName='com.android.inputmethod.latin')])])
        result = self.observe(c, f, False)
        self.assertEqual(result['uiSource'], 'portal-full')
        self.assertTrue(any(n['package'] == PACKAGE and n['editable'] and n['focused'] for n in result['ui']))
        self.assertNotIn('screenshot', result)
        self.assertFalse(any('uiautomator' in args for args, _, _ in f.calls))

    def test_ui_only_stale_tree_uses_fresh_xml_and_preserves_focused_composer(self):
        c, f = self.make(); f.portal_raw = portal([node(packageName='com.bbk.launcher2')])
        f.xml = XML.replace('clickable="false"', 'editable="true"').replace('focused="false"', 'focused="true"')
        result = self.observe(c, f, False)
        self.assertEqual(result['uiSource'], 'uiautomator')
        self.assertTrue(result['ui'][0]['editable']); self.assertTrue(result['ui'][0]['focused'])
        self.assertNotIn('screenshot', result)

    def test_xml_password_evidence_has_priority_over_expected_package_validation(self):
        c, f = self.make(); f.portal_raw = b''
        f.xml = XML.replace(PACKAGE, 'com.bbk.launcher2').replace('password="false"', 'password="true"')
        self.assertTrue(self.observe(c, f)['sensitive'])
        self.assertFalse(any('screencap' in args for args, _, _ in f.calls))
        c, f = self.make(); f.portal_raw = b''
        f.xml = XML.replace(PACKAGE, 'com.bbk.launcher2').replace(' password="false"', '')
        with self.assertRaises(ControllerError) as error: self.observe(c, f)
        self.assertEqual(error.exception.code, 'PASSWORD_STATE_UNKNOWN')
        self.assertFalse(any('screencap' in args for args, _, _ in f.calls))

    def test_same_ui_with_changed_pixels_keeps_approval_identity_but_changes_visual_hash(self):
        c, f = self.make()
        first = self.observe(c, f)
        f.png = PNG + b'frame-b'
        second = self.observe(c, f)
        self.assertEqual(first['fingerprint'], second['fingerprint'])
        self.assertEqual(first['uiFingerprint'], first['fingerprint'])
        self.assertNotEqual(first['visualFingerprint'], second['visualFingerprint'])
        self.assertEqual(first['visualFingerprint'], hashlib.sha256(PNG).hexdigest())
        self.assertNotIn('screenshot', self.observe(c, f, False))

    def test_timing_fields_describe_capture_not_final_metadata_completion(self):
        c, f = self.make()
        result = self.observe(c, f)
        self.assertEqual(result['observedAt'], result['capturedAt'])
        self.assertGreater(result['observationElapsedMs'], result['captureLatencyMs'] + 500)
        timing = result['timing']
        self.assertEqual(timing['imageBytes'], len(PNG))
        self.assertEqual(timing['captureAndTransferMs'], result['captureLatencyMs'])
        self.assertEqual(timing['totalMs'], result['observationElapsedMs'])
        self.assertAlmostEqual(timing['totalMs'], sum(timing[k] for k in ('uiMs', 'captureAndTransferMs', 'imageEncodingMs', 'guardAndMetadataMs')), places=2)
        for field in ('capturedAt', 'uiCapturedAt', 'observationStartedAt'):
            self.assertIsNotNone(dt.datetime.fromisoformat(result[field]))

    def test_tree_only_observation_has_no_image_acquisition_or_encoding(self):
        c, f = self.make()
        result = self.observe(c, f, False)
        self.assertEqual(result['timing']['imageBytes'], 0)
        self.assertEqual(result['timing']['captureAndTransferMs'], 0)
        self.assertEqual(result['timing']['imageEncodingMs'], 0)
        self.assertFalse(any('screencap' in args for args, _, _ in f.calls))

    def test_portal_password_anywhere_blocks_png_without_xml_fallback(self):
        c, f = self.make()
        f.portal_raw = portal([node(children=[node(isPassword=True, text='not-exported')])])
        result = self.observe(c, f)
        self.assertTrue(result['sensitive'])
        self.assertEqual(result['ui'], [])
        self.assertNotIn('screenshot', result)
        self.assertFalse(any('uiautomator' in args or 'screencap' in args for args, _, _ in f.calls))

    def test_positive_password_is_not_lost_when_other_node_is_malformed(self):
        c, f = self.make()
        broken = node(); broken.pop('isPassword')
        f.portal_raw = portal([broken, node(isPassword=True)])
        result = self.observe(c, f)
        self.assertTrue(result['sensitive'])
        self.assertFalse(any('screencap' in args for args, _, _ in f.calls))

    def test_missing_or_nonboolean_password_flags_fail_safely_before_image(self):
        for bad in ('missing', 'false', None, 0):
            c, f = self.make()
            value = node()
            if bad == 'missing': value.pop('isPassword')
            else: value['isPassword'] = bad
            f.portal_raw = portal([value])
            with self.assertRaises(ControllerError):
                self.observe(c, f)
            self.assertFalse(any('screencap' in args for args, _, _ in f.calls))

    def test_stable_adb_with_stale_portal_phone_state_uses_fresh_xml_not_old_tree(self):
        c, f = self.make(); f.portal_raw = portal([node(text='stale-portal-tree')], package='com.example.other')
        result = self.observe(c, f)
        self.assertEqual(result['uiSource'], 'uiautomator')
        self.assertEqual(result['ui'][0]['text'], 'fixture')
        self.assertNotIn('stale-portal-tree', json.dumps(result))
        commands = [args for args, _, _ in f.calls]
        self.assertEqual(sum(args[:3] == ['shell', 'uiautomator', 'dump'] for args in commands), 1)
        self.assertLess(next(i for i, args in enumerate(commands) if args[:3] == ['shell', 'uiautomator', 'dump']), commands.index(['exec-out', 'screencap', '-p']))
        self.assertIn('screenshot', result)

    def test_stale_portal_phone_state_never_masks_real_adb_foreground_change(self):
        c, f = self.make(); f.portal_raw = portal(package='com.example.other'); f.changed_on_foreground = 2
        with self.assertRaises(ControllerError) as error: self.observe(c, f)
        self.assertEqual(error.exception.code, 'SCREEN_CHANGED')
        self.assertGreaterEqual(f.foregrounds, 2, 'ADB must independently recheck before fallback')
        self.assertFalse(any('uiautomator' in args or 'screencap' in args for args, _, _ in f.calls))

    def test_stale_portal_phone_state_with_wrong_xml_package_refuses_png(self):
        c, f = self.make(); f.portal_raw = portal(package='com.example.other')
        f.xml = XML.replace(PACKAGE, 'com.bbk.launcher2')
        with self.assertRaises(ControllerError) as error: self.observe(c, f)
        self.assertEqual(error.exception.code, 'SCREEN_CHANGED')
        self.assertTrue(any('uiautomator' in args for args, _, _ in f.calls))
        self.assertFalse(any('screencap' in args for args, _, _ in f.calls))

    def test_stale_portal_phone_state_does_not_discard_known_password_for_fallback(self):
        for phone in ('com.example.other', None):
            c, f = self.make(); broken = node(); broken.pop('isPassword')
            f.portal_raw = portal([broken, node(isPassword=True)], package=phone)
            result = self.observe(c, f)
            self.assertTrue(result['sensitive']); self.assertEqual(result['ui'], [])
            self.assertFalse(any('uiautomator' in args or 'screencap' in args for args, _, _ in f.calls))

    def test_stale_portal_phone_state_unknown_password_denies_before_fallback(self):
        for phone in ('com.example.other', None):
            c, f = self.make(); broken = node(); broken.pop('isPassword')
            f.portal_raw = portal([broken], package=phone)
            with self.assertRaises(ControllerError) as error: self.observe(c, f)
            self.assertEqual(error.exception.code, 'PASSWORD_STATE_UNKNOWN')
            self.assertFalse(any('uiautomator' in args or 'screencap' in args for args, _, _ in f.calls))

    def test_stale_portal_phone_state_fresh_xml_password_still_blocks_png(self):
        c, f = self.make(); f.portal_raw = portal(package='com.example.other')
        f.xml = XML.replace('password="false"', 'password="true"')
        result = self.observe(c, f)
        self.assertTrue(result['sensitive']); self.assertEqual(result['uiSource'], 'uiautomator')
        self.assertFalse(any('screencap' in args for args, _, _ in f.calls))

    def test_unavailable_or_bad_envelope_uses_fresh_legacy_dump_and_metadata_after_png(self):
        for raw in (b'', b'No result found.\n', b'Row: 0 result={"status":"error","result":"not-enabled"}\n', b'Row: 0 result={bad-json}\n'):
            c, f = self.make(); f.portal_raw = raw
            result = self.observe(c, f)
            commands = [args for args, _, _ in f.calls]
            self.assertEqual(result['uiSource'], 'uiautomator')
            self.assertTrue(any('uiautomator' in args for args in commands))
            self.assertLess(commands.index(['exec-out', 'screencap', '-p']), commands.index(['shell', 'dumpsys', 'battery']))
            self.assertEqual(result['ui'][0]['text'], 'fixture')

    def test_empty_full_tree_requires_fresh_xml_password_evidence(self):
        c, f = self.make(); f.portal_raw = portal([])
        result = self.observe(c, f)
        self.assertEqual(result['uiSource'], 'uiautomator')
        self.assertTrue(any('uiautomator' in args for args, _, _ in f.calls))
        c, f = self.make(); f.portal_raw = portal([]); f.xml = XML.replace('password="false"', 'password="true"')
        self.assertTrue(self.observe(c, f)['sensitive'])
        self.assertFalse(any('screencap' in args for args, _, _ in f.calls))
        c, f = self.make(); f.portal_raw = portal([]); f.xml = '<hierarchy/>'
        unavailable = self.observe(c, f)
        self.assertEqual(unavailable['screen']['tree']['passwordEvidence'], 'unknown')
        self.assertEqual(unavailable['screen']['tree']['status'], 'unavailable')
        self.assertNotIn('screenshot', unavailable)
        self.assertFalse(any('screencap' in args for args, _, _ in f.calls))

    def test_legacy_password_still_blocks_capture(self):
        c, f = self.make(); f.portal_raw = b''; f.xml = XML.replace('password="false"', 'password="true"')
        result = self.observe(c, f)
        self.assertTrue(result['sensitive']); self.assertNotIn('screenshot', result)

    def test_depth_and_node_budgets_fail_without_image(self):
        c, f = self.make()
        root = node(); current = root
        for _ in range(70):
            child = node(); current['children'] = [child]; current = child
        f.portal_raw = portal([root])
        with self.assertRaises(ControllerError): self.observe(c, f)
        self.assertFalse(any('screencap' in args for args, _, _ in f.calls))

    def test_foreground_switch_around_capture_discards_image(self):
        c, f = self.make(); f.changed_on_foreground = 4
        with self.assertRaises(ControllerError) as error:
            self.observe(c, f)
        self.assertEqual(error.exception.code, 'SCREEN_CHANGED')

    def test_legacy_cleanup_failure_remains_explicit(self):
        c, f = self.make(); f.portal_raw = b''; f.fail_cleanup = True
        with self.assertRaises(ControllerError) as error: self.observe(c, f)
        self.assertEqual(error.exception.code, 'UI_CLEANUP_FAILED')
        self.assertFalse(any('screencap' in args for args, _, _ in f.calls))

    def test_full_schema_maps_nested_nodes_and_nullable_text_without_filtered_tree(self):
        c, f = self.make()
        f.portal_raw = portal([node(text=None, resourceId=None, children=[node(text='child', isEditable=True, isFocused=True)])])
        result = self.observe(c, f)
        self.assertEqual([entry['id'] for entry in result['ui']], ['ui-0', 'ui-1'])
        self.assertEqual(result['ui'][0]['text'], '')
        self.assertTrue(result['ui'][1]['editable']); self.assertTrue(result['ui'][1]['focused'])
        self.assertEqual(result['portalQueryBytes'], len(f.portal_raw))
        self.assertLessEqual(next(timeout for args, _, timeout in f.calls if args == QUERY), 2.001)

    def test_portal_node_and_serialized_byte_budgets_deny_before_image(self):
        for raw in (portal([node()] * 10001), b'x' * (8 * 1024 * 1024 + 1)):
            c, f = self.make(); f.portal_raw = raw
            with self.assertRaises(ControllerError): self.observe(c, f)
            self.assertFalse(any('screencap' in args for args, _, _ in f.calls))

    def test_legacy_unknown_password_and_unpositioned_password_deny_png(self):
        c, f = self.make(); f.portal_raw = b''; f.xml = XML.replace(' password="false"', '')
        with self.assertRaises(ControllerError): self.observe(c, f)
        self.assertFalse(any('screencap' in args for args, _, _ in f.calls))
        c, f = self.make(); f.portal_raw = b''
        f.xml = '<hierarchy><node password="true" text="not-exported"/></hierarchy>'
        self.assertTrue(self.observe(c, f)['sensitive'])
        self.assertFalse(any('screencap' in args for args, _, _ in f.calls))

    def test_portal_read_timeout_falls_back_to_fresh_xml_not_cached_ui(self):
        c, f = self.make()
        real_runner = c.adb.runner
        def timeout(argv, **kwargs):
            if argv[3:] == QUERY:
                raise subprocess.TimeoutExpired(argv, kwargs['timeout'])
            return real_runner(argv, **kwargs)
        c.adb.runner = timeout
        result = self.observe(c, f)
        self.assertEqual(result['uiSource'], 'uiautomator')
        self.assertIn('screenshot', result)

    def test_duplicate_security_json_keys_are_rejected(self):
        c, f = self.make()
        state = '{"a11y_tree":[],"a11y_tree":[],"phone_state":{"packageName":"com.example.player"}}'
        f.portal_raw = ('Row: 0 result=' + json.dumps({'status': 'success', 'result': state})).encode()
        with self.assertRaises(ControllerError): self.observe(c, f)
        self.assertFalse(any('screencap' in args for args, _, _ in f.calls))

    def test_passive_clipped_labels_do_not_force_missing_uiautomator_xml(self):
        c, f = self.make()
        f.portal_raw = portal([node(children=[
            node(text='offscreen fixture label', boundsInScreen=dict(left=187, top=2257, right=251, bottom=2252)),
            node(text='visible fixture button', isClickable=True),
        ])])
        original = c.adb.runner
        def missing_dump(argv, **kwargs):
            args = argv[3:]
            if args[:2] == ['shell', 'cat']:
                return subprocess.CompletedProcess(argv, 1, b'', b'cat: fixture.xml: No such file or directory')
            return original(argv, **kwargs)
        c.adb.runner = missing_dump
        result = self.observe(c, f)
        self.assertEqual(result['uiSource'], 'portal-full')
        self.assertFalse(any('uiautomator' in args for args, _, _ in f.calls))
        self.assertNotIn('offscreen fixture label', [n['text'] for n in result['ui']])
        self.assertIn('visible fixture button', [n['text'] for n in result['ui']])
        self.assertIn('screenshot', result)

    def test_inverted_interactive_node_still_requires_fresh_xml(self):
        for flags in ({'isClickable': True}, {'isEditable': True}, {'isFocused': True}):
            with self.subTest(flags=flags):
                c, f = self.make()
                f.portal_raw = portal([node(children=[node(boundsInScreen=dict(left=187, top=2257, right=251, bottom=2252), **flags)])])
                self.assertEqual(self.observe(c, f)['uiSource'], 'uiautomator')

    def test_clipped_label_does_not_hide_other_malformed_flags_or_passwords(self):
        clipped = node(boundsInScreen=dict(left=187, top=2257, right=251, bottom=2252))
        c, f = self.make(); f.portal_raw = portal([clipped, node(isClickable='unknown')])
        with self.assertRaises(ControllerError) as error: self.observe(c, f)
        self.assertEqual(error.exception.code, 'PORTAL_INVALID_STATE')
        self.assertFalse(any('screencap' in args for args, _, _ in f.calls))
        c, f = self.make(); f.portal_raw = portal([clipped, node(isPassword=True)])
        self.assertTrue(self.observe(c, f)['sensitive'])
        self.assertFalse(any('screencap' in args for args, _, _ in f.calls))

    def test_locked_screen_never_queries_portal(self):
        c, f = self.make(); f.locked = True
        with self.assertRaises(ControllerError): self.observe(c, f)
        self.assertFalse(any(args == QUERY for args, _, _ in f.calls))

    def test_xml_known_password_wins_over_an_earlier_unknown_flag(self):
        c, f = self.make()
        f.portal_raw = b''
        f.xml = '<hierarchy><node text="PRIVATE_SECRET"/><node password="true" text="PRIVATE_SECRET"/></hierarchy>'
        result = self.observe(c, f)
        self.assertTrue(result['sensitive'])
        self.assertEqual(result['screen']['tree']['passwordEvidence'], 'positive')
        self.assertNotIn('PRIVATE_SECRET', json.dumps(result))
        self.assertFalse(any('screencap' in args for args, _, _ in f.calls))


if __name__ == '__main__':
    unittest.main()
