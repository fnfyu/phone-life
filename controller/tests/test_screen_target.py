"""Target executor contract through Controller.dispatch, with fake bridge/runner only."""
import copy
import io
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[0]))
from android_controller import Controller, Adb, response
try:
    from controller.tests.test_screen_observation import ScreenFixture, SplitWindowFixture, SERIAL, PACKAGE
except ModuleNotFoundError:
    from test_screen_observation import ScreenFixture, SplitWindowFixture, SERIAL, PACKAGE


def resolution(observation, *, node=True):
    screen = observation['screen']
    candidate = dict(id='candidate-1', description='发送', boundsPx=[10, 20, 50, 60], anchorBoundsPx=[10, 20, 50, 60],
                     pointPx=dict(x=30, y=40), windowId=screen['windowId'], role='button', labels=['发送', '发送', 'send'] if node else ['发送'],
                     sources=['accessibility'] if node else ['vision'], confidenceInfo=[], visible=True, enabled=True, clickable=True, diagnostics=[])
    if node:
        candidate.update(nodeId='ui-0', nodeRef='ref-one')
    return dict(id='target-one', status='resolved', observationId=screen['observationId'], deviceId=SERIAL, appId=PACKAGE,
                windowId=screen['windowId'], windowFingerprint=screen['windowFingerprint'], screenshotId=screen['image']['id'],
                description='发送', intent=dict(description='发送'), candidate=candidate, candidates=[copy.deepcopy(candidate)],
                diagnostics=[], resolvedAt=observation['observedAt'], expiresAt=screen['expiresAt'], elapsedMs=1)


class TargetTests(unittest.TestCase):
    def test_split_window_metadata_allows_one_proven_click_and_still_rejects_changed_focus_or_secure(self):
        for change in ('none', 'focus', 'secure'):
            with self.subTest(change=change):
                f = SplitWindowFixture()
                c = Controller(Adb('OFFLINE_FIXTURE_ADB', runner=f))
                o = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
                target = resolution(o, node=False)
                if change == 'focus':
                    f.focus_id = 'other'
                elif change == 'secure':
                    f.window_flags += ' SECURE'
                result = self.execute(c, target)
                self.assertEqual(result['status'], 'ACKNOWLEDGED_OUTCOME_UNKNOWN' if change == 'none' else 'NOT_DISPATCHED')
                taps = [args for args, _, _ in f.calls if args[:3] == ['shell', 'input', 'tap']]
                self.assertEqual(len(taps), int(change == 'none'))
                self.assertEqual(self.execute(c, target), result)
                self.assertEqual(len([args for args, _, _ in f.calls if args[:3] == ['shell', 'input', 'tap']]), len(taps))

    def make(self, native=True):
        fixture = ScreenFixture()
        if native:
            fixture.use_native()
        controller = Controller(Adb('OFFLINE_FIXTURE_ADB', runner=fixture))
        observation = controller.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        return controller, fixture, observation

    def execute(self, controller, target, request='request-one'):
        return controller.dispatch('execute-target', {'serial': SERIAL, 'requestId': request, 'target': target})

    def test_native_click_is_one_attempt_and_duplicate_request_does_not_repeat(self):
        c, f, o = self.make()
        target = resolution(o)
        result = self.execute(c, target)
        self.assertEqual(result['status'], 'ACKNOWLEDGED_OUTCOME_UNKNOWN')
        self.assertTrue(result['dispatched'])
        self.assertFalse(result['verified'])
        self.assertFalse(result['deliveryVerified'])
        self.assertEqual(self.execute(c, target), result)
        clicks = [payload for method, payload in f.bridge_calls if method == 'ui_click']
        self.assertEqual(len(clicks), 1)
        self.assertEqual(clicks[0]['nodeRef'], 'ref-one-fresh-2')
        self.assertEqual(clicks[0]['snapshotId'], 'snap-one-fresh-2')
        self.assertEqual(clicks[0]['observationId'], target['observationId'])
        self.assertFalse(any(args[:3] == ['shell', 'input', 'tap'] for args, _, _ in f.calls))

    def assert_no_action(self, fixture):
        self.assertFalse(any(method == 'ui_click' for method, _ in fixture.bridge_calls))
        self.assertFalse(any(args[:3] == ['shell', 'input', 'tap'] for args, _, _ in fixture.calls))

    def test_oem_edge_windows_only_block_actual_target_hit_point(self):
        for bounds, allowed in [([0, 0, 15, 200], True), ([20, 30, 40, 50], False)]:
            with self.subTest(bounds=bounds):
                f = ScreenFixture(); f.use_native()
                f.native['windows'].append(dict(windowId=8, type=3, layer=2, bounds=bounds,
                                               package='system.gestures', active=False, focused=False, rootStatus='available'))
                c = Controller(Adb('OFFLINE_FIXTURE_ADB', runner=f))
                o = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
                result = self.execute(c, resolution(o))
                if allowed:
                    self.assertEqual(result['status'], 'ACKNOWLEDGED_OUTCOME_UNKNOWN')
                    self.assertEqual(sum(method == 'ui_click' for method, _ in f.bridge_calls), 1)
                else:
                    self.assertEqual(result['status'], 'NOT_DISPATCHED')
                    self.assert_no_action(f)

    def test_native_false_missing_receipt_and_timeout_never_fall_back_or_replay(self):
        cases = [({'status': 'action-false', 'attempted': True, 'dispatched': None}, False, None),
                 ({'status': 'unsupported'}, False, None),
                 ({'status': 'not-started', 'attempted': False, 'dispatched': False}, False, False),
                 ({'status': 'not-started', 'dispatched': False}, False, False),
                 ({'status': 'error', 'attempted': True, 'dispatched': False}, False, None),
                 ({'status': 'completed'}, True, None)]
        for receipt, timeout, dispatched in cases:
            with self.subTest(receipt=receipt, timeout=timeout):
                c, f, o = self.make()
                f.click_result, f.click_timeout = receipt, timeout
                target = resolution(o)
                result = self.execute(c, target)
                self.assertIs(result['dispatched'], dispatched)
                self.assertEqual(result['status'], 'NOT_DISPATCHED' if dispatched is False else 'DISPATCH_OUTCOME_UNKNOWN')
                self.assertFalse(result['verified'])
                self.assertEqual(self.execute(c, target), result)
                self.assertEqual(sum(method == 'ui_click' for method, _ in f.bridge_calls), 1)
                self.assertFalse(any(args[:3] == ['shell', 'input', 'tap'] for args, _, _ in f.calls))

    def test_cached_proof_equality_role_labels_ref_bounds_and_plain_intent_are_enforced(self):
        mutations = [lambda t: t.update(status='ambiguous'),
                     lambda t: t.update(deviceId='OTHER'),
                     lambda t: t.update(windowFingerprint='other'),
                     lambda t: t.update(windowId='8'),
                     lambda t: t.update(screenshotId='foreign-image'),
                     lambda t: t['intent'].update(freeRoam=True),
                     lambda t: t['candidate'].update(nodeRef='invented-ref'),
                     lambda t: t['candidate'].update(role='text'),
                     lambda t: t['candidate'].update(labels=['safe ordinary button']),
                     lambda t: t['candidate'].update(description='safe ordinary button'),
                     lambda t: t['candidate'].update(boundsPx=[10, 20, 51, 60]),
                     lambda t: t['candidate'].update(anchorBoundsPx=[11, 20, 50, 60]),
                     lambda t: t['candidate'].update(pointPx={'x': float('nan'), 'y': 40}),
                     lambda t: t['candidate'].update(pointPx={'x': 50, 'y': 40}),
                     lambda t: t['candidate'].update(sources=['portal'])]
        for mutate in mutations:
            with self.subTest(mutate=mutate):
                c, f, o = self.make()
                target = resolution(o)
                mutate(target)
                target['candidates'] = [copy.deepcopy(target['candidate'])]
                result = self.execute(c, target)
                self.assertEqual(result['status'], 'NOT_DISPATCHED')
                self.assert_no_action(f)
        c, f, o = self.make()
        target = resolution(o)
        target['candidates'][0]['labels'] = ['different candidate']
        self.assertEqual(self.execute(c, target)['diagnostics'], ['TARGET_AMBIGUOUS'])
        self.assert_no_action(f)

    def test_current_node_window_geometry_generation_password_and_lock_changes_stop_before_dispatch(self):
        mutations = [lambda f: f.native['nodes'][0].update(text='删除'),
                     lambda f: f.native['nodes'][0].update(password=True),
                     lambda f: setattr(f, 'generation', 2),
                     lambda f: setattr(f, 'event', 2),
                     lambda f: setattr(f, 'rotation', 1),
                     lambda f: setattr(f, 'locked', True),
                     lambda f: setattr(f, 'secure', True),
                     lambda f: setattr(f, 'changed_on_foreground', f.foregrounds+1),
                     lambda f: f.native.update(activeWindowId=8)]
        for mutate in mutations:
            with self.subTest(mutate=mutate):
                c, f, o = self.make()
                mutate(f)
                self.assertEqual(self.execute(c, resolution(o))['status'], 'NOT_DISPATCHED')
                self.assert_no_action(f)

    def test_known_overlay_or_keyboard_blocks_the_entire_candidate_region(self):
        for kind in (2, 3):
            with self.subTest(kind=kind):
                f = ScreenFixture()
                f.use_native()
                f.native['windows'].append(dict(windowId=8, type=kind, layer=2, active=False, focused=False, bounds=[45, 30, 80, 100], package='com.example.overlay'))
                c = Controller(Adb('OFFLINE_FIXTURE_ADB', runner=f))
                o = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
                self.assertEqual(self.execute(c, resolution(o))['diagnostics'], ['TARGET_OCCLUDED'])
                self.assert_no_action(f)

    def test_visual_roi_accepts_animation_elsewhere_but_rejects_target_change(self):
        from PIL import Image
        for changed_target in (False, True):
            with self.subTest(changed_target=changed_target):
                c, f, o = self.make(native=False)
                target = resolution(o, node=False)
                image = Image.new('RGB', (100, 200))
                image.paste('white', (10, 20, 50, 60) if changed_target else (70, 100, 100, 200))
                output = io.BytesIO()
                image.save(output, format='PNG')
                f.png = output.getvalue()
                self.assertNotEqual(f.png, c._screen_cache[target['observationId']]['png'])
                result = self.execute(c, target)
                self.assertEqual(result['status'], 'NOT_DISPATCHED' if changed_target else 'ACKNOWLEDGED_OUTCOME_UNKNOWN')
                self.assertFalse(result['verified'])
                taps = [args for args, _, _ in f.calls if args[:3] == ['shell', 'input', 'tap']]
                self.assertEqual(taps, [] if changed_target else [['shell', 'input', 'tap', '30', '40']])
                self.assertFalse(any(method == 'ui_click' for method, _ in f.bridge_calls))

    def test_fresh_native_snapshot_avoids_capability_probe_and_click_disconnect_never_replays(self):
        c, f, o = self.make()
        f.capabilities = {}
        f.click_result = dict(status='accessibility-disconnected', attempted=False, dispatched=False)
        result = self.execute(c, resolution(o))
        self.assertEqual(result['status'], 'NOT_DISPATCHED')
        self.assertEqual(sum(method == 'ui_click' for method, _ in f.bridge_calls), 1)
        self.assertFalse(any(method == 'ui_capabilities' for method, _ in f.bridge_calls))
        self.assertFalse(any(args[:3] == ['shell', 'input', 'tap'] for args, _, _ in f.calls))
        self.assertEqual(self.execute(c, resolution(o)), result)

    def test_current_clickable_ancestor_uses_real_anchor_and_fresh_parent_ref(self):
        f = ScreenFixture()
        f.use_native()
        child = copy.deepcopy(f.native['nodes'][0])
        child.update(nodeRef='ref-child', parentRef='ref-one', clickable=False, actions=[])
        f.native['nodes'][0].update(text='', bounds=[10, 20, 60, 70])
        f.native['nodes'].append(child)
        c = Controller(Adb('OFFLINE_FIXTURE_ADB', runner=f))
        o = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        target = resolution(o)
        target['candidate'].update(boundsPx=[10, 20, 60, 70], labels=['发送', 'send'])
        target['candidates'] = [copy.deepcopy(target['candidate'])]
        self.assertEqual(self.execute(c, target)['status'], 'ACKNOWLEDGED_OUTCOME_UNKNOWN')
        click = next(payload for method, payload in f.bridge_calls if method == 'ui_click')
        self.assertEqual(click['nodeRef'], 'ref-one-fresh-2')

    def test_expired_restart_and_mutating_returned_nodes_cannot_forge_cache_authority(self):
        c, f, o = self.make()
        target = resolution(o)
        o['ui'][0]['text'] = 'caller mutation'
        self.assertEqual(self.execute(c, target)['status'], 'ACKNOWLEDGED_OUTCOME_UNKNOWN')
        restarted = Controller(c.adb)
        self.assertEqual(self.execute(restarted, target, 'after-restart')['diagnostics'], ['SCREEN_STALE'])
        c, f, o = self.make()
        target = resolution(o)
        c._screen_cache[target['observationId']]['evidenceStarted'] -= 16
        self.assertEqual(self.execute(c, target)['diagnostics'], ['SCREEN_STALE'])
        self.assert_no_action(f)

    def test_cancel_tombstone_receipt_is_fixed_jsonl_and_never_claims_to_reverse_an_attempt(self):
        c, f, o = self.make()
        params = dict(serial=SERIAL, requestId='cancel-before')
        answer = response(dict(id=4, method='cancel-target', params=params), lambda: c)
        self.assertTrue(answer['ok'])
        self.assertTrue(answer['result']['cancelled'])
        self.assertEqual(self.execute(c, resolution(o), 'cancel-before')['status'], 'NOT_DISPATCHED')
        self.assert_no_action(f)
        result = self.execute(c, resolution(o), 'attempted')
        cancellation = c.dispatch('cancel-target', dict(serial=SERIAL, requestId='attempted'))
        self.assertFalse(cancellation['cancelled'])
        self.assertEqual(cancellation['status'], result['status'])
        f.cancel_timeout = True
        unknown = c.dispatch('cancel-target', dict(serial=SERIAL, requestId='cancel-timeout'))
        self.assertIsNone(unknown['dispatched'])
        self.assertEqual(self.execute(c, resolution(o), 'cancel-timeout'), unknown)
        conflicting = resolution(o)
        conflicting['description'] = 'different material'
        self.assertEqual(self.execute(c, conflicting, 'attempted')['diagnostics'], ['REQUEST_ID_CONFLICT'])
        self.assertEqual(sum(method == 'ui_click' for method, _ in f.bridge_calls), 1)

    def test_absent_actions_are_unknown_but_explicit_empty_actions_allow_one_coordinate(self):
        for actions in (None, []):
            with self.subTest(actions=actions):
                f = ScreenFixture()
                f.use_native()
                if actions is None:
                    f.native['nodes'][0].pop('actions')
                else:
                    f.native['nodes'][0]['actions'] = actions
                c = Controller(Adb('OFFLINE_FIXTURE_ADB', runner=f))
                o = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
                result = self.execute(c, resolution(o))
                self.assertEqual(result['status'], 'NOT_DISPATCHED' if actions is None else 'ACKNOWLEDGED_OUTCOME_UNKNOWN')
                self.assertFalse(any(method == 'ui_click' for method, _ in f.bridge_calls))
                self.assertEqual(sum(args[:3] == ['shell', 'input', 'tap'] for args, _, _ in f.calls), int(actions == []))

    def test_checked_state_is_preserved_and_changed_checked_state_invalidates_target(self):
        f = ScreenFixture()
        f.use_native()
        f.native['nodes'][0]['checked'] = True
        c = Controller(Adb('OFFLINE_FIXTURE_ADB', runner=f))
        o = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        self.assertTrue(o['ui'][0]['checked'])
        f.native['nodes'][0]['checked'] = False
        self.assertEqual(self.execute(c, resolution(o))['diagnostics'], ['NODE_CHANGED'])
        self.assert_no_action(f)

    def test_fixed_stdio_jsonl_routes_execute_duplicates_and_cancellation_without_hardware(self):
        from android_controller import main
        from types import SimpleNamespace
        c, f, o = self.make()
        request = dict(id=1, method='execute-target', params=dict(serial=SERIAL, requestId='jsonl-once', target=resolution(o)))
        cancel = dict(id=2, method='cancel-target', params=dict(serial=SERIAL, requestId='jsonl-once'))
        data = '\n'.join(json.dumps(r) for r in (request, request, cancel)) + '\n'
        output = io.StringIO()
        with patch('android_controller.Controller', return_value=c), patch('android_controller.sys.stdin', SimpleNamespace(buffer=io.BytesIO(data.encode()))), patch('android_controller.sys.stdout', output):
            self.assertEqual(main(), 0)
        answers = [json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual(len(answers), 3)
        self.assertTrue(all(a['ok'] for a in answers))
        self.assertEqual(answers[0], answers[1])
        self.assertFalse(answers[2]['result']['cancelled'])
        self.assertFalse(answers[0]['result']['verified'])
        self.assertEqual(sum(method == 'ui_click' for method, _ in f.bridge_calls), 1)

    def test_screen_off_cannot_dispatch_an_otherwise_identical_visual_region(self):
        c, f, o = self.make(native=False)
        f.awake = False
        result = self.execute(c, resolution(o, node=False))
        self.assertEqual(result['diagnostics'], ['SCREEN_NOT_INTERACTIVE'])
        self.assert_no_action(f)

    def test_native_click_refuses_screen_off_missing_active_window_null_actions_and_non_controller_bridge_error(self):
        c, f, o = self.make(native=True)
        f.awake = False
        res = self.execute(c, resolution(o), 'native-screen-off')
        self.assertEqual(res['diagnostics'], ['SCREEN_NOT_INTERACTIVE'])
        self.assert_no_action(f)

        c, f, o = self.make(native=True)
        obs_id = o['screen']['observationId']
        c._screen_cache[obs_id]['state']['screen']['windows'] = [
            dict(id='999', type=3, layer=5, bounds=[0, 0, 100, 200], active=False, focused=False, package='com.overlay')
        ]
        res = self.execute(c, resolution(o), 'missing-active-window')
        self.assertEqual(res['diagnostics'], ['TARGET_OUTSIDE_ACTIVE_WINDOW'])
        self.assert_no_action(f)

        c, f, o = self.make(native=True)
        obs_id = o['screen']['observationId']
        c._screen_cache[obs_id]['state']['ui'][0]['actions'] = None
        with patch('screen_target.current_guard', return_value=(True, {}, [])):
            res = self.execute(c, resolution(o), 'null-actions')
        self.assertEqual(res['diagnostics'], ['NATIVE_AVAILABILITY_UNKNOWN'])
        self.assert_no_action(f)

        c, f, o = self.make(native=True)
        orig_bridge = c._device_bridge
        def flaky_bridge(serial, method, payload, timeout=2):
            if method == 'ui_click':
                raise OSError('socket reset mid-click')
            return orig_bridge(serial, method, payload, timeout)
        c._device_bridge = flaky_bridge
        res = self.execute(c, resolution(o), 'os-error-click')
        self.assertEqual(res['status'], 'DISPATCH_OUTCOME_UNKNOWN')
        self.assertIsNone(res['dispatched'])
        self.assertEqual(res['diagnostics'], ['BRIDGE_TRANSPORT_ERROR'])

    def test_local_region_matches_respects_non_zero_crop_and_cancel_rejects_contradictory_dispatched_receipt(self):
        from PIL import Image
        from screen_target import local_region_matches
        img_a = Image.new('RGB', (50, 100), 'black')
        img_b = Image.new('RGB', (50, 100), 'black')
        # Crop covers device [50, 100, 100, 200]. Target box [60, 120, 90, 160] maps to cropped [10, 20, 40, 60].
        img_b.paste('white', (10, 20, 40, 60))
        buf_a, buf_b = io.BytesIO(), io.BytesIO()
        img_a.save(buf_a, format='PNG')
        img_b.save(buf_b, format='PNG')
        image_meta = {'width': 50, 'height': 100, 'transform': {'rotation': 0, 'crop': [50, 100, 100, 200]}}
        geometry = {'width': 100, 'height': 200}
        self.assertFalse(local_region_matches(buf_a.getvalue(), buf_b.getvalue(), [60, 120, 90, 160], image_meta, geometry))
        # Box outside crop must fail closed.
        self.assertFalse(local_region_matches(buf_a.getvalue(), buf_a.getvalue(), [10, 20, 40, 60], image_meta, geometry))

        c, f, o = self.make(native=True)
        orig_bridge = c._device_bridge
        def contradictory_cancel(serial, method, payload, timeout=2):
            if method == 'ui_cancel':
                return {'cancelled': True, 'attempted': False, 'dispatched': True}
            return orig_bridge(serial, method, payload, timeout)
        c._device_bridge = contradictory_cancel
        cancel_res = c.dispatch('cancel-target', dict(serial=SERIAL, requestId='contradictory-cancel'))
        self.assertFalse(cancel_res['cancelled'])
        self.assertTrue(cancel_res['dispatched'])

    def test_active_system_overlay_button_resolves_and_executes_with_node_proof(self):
        import subprocess
        overlay_pkg = 'com.bbk.appstore'

        class OverlayTargetFixture(ScreenFixture):
            def __init__(self):
                super().__init__()
                self.use_native()
                self.native.update(
                    nodes=[],
                    foregroundPackage=overlay_pkg,
                    activeWindowId=355,
                    complete=False,
                    treeStatus='unavailable',
                    windows=[dict(windowId=355, type=3, layer=0, bounds=[0, 100, 100, 190], package=overlay_pkg, active=True, focused=True)],
                )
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

        f = OverlayTargetFixture()
        c = Controller(Adb('OFFLINE_FIXTURE_ADB', runner=f))
        o = c.dispatch('observe', {'serial': SERIAL, 'includeScreenshot': True})
        screen = o['screen']
        candidate = dict(
            id='cand-cancel', description='取消', boundsPx=[10, 140, 45, 180], anchorBoundsPx=[10, 140, 45, 180],
            pointPx=dict(x=27, y=160), windowId=screen['windowId'], role='button', labels=['取消', '取消'],
            sources=['portal'], confidenceInfo=[], visible=True, enabled=True, clickable=True, diagnostics=[], nodeId='ui-0',
        )
        target = dict(
            id='target-overlay', status='resolved', observationId=screen['observationId'], deviceId=SERIAL, appId=PACKAGE,
            windowId=screen['windowId'], windowFingerprint=screen['windowFingerprint'], screenshotId=screen['image']['id'],
            description='点取消', intent=dict(description='点取消', text='取消', role='button'),
            candidate=candidate, candidates=[copy.deepcopy(candidate)], diagnostics=[],
            resolvedAt=o['observedAt'], expiresAt=screen['expiresAt'], elapsedMs=1,
        )
        res = self.execute(c, target, request='overlay-tap-1')
        self.assertEqual(res['status'], 'ACKNOWLEDGED_OUTCOME_UNKNOWN')
        self.assertTrue(res['dispatched'])
        taps = [args for args, _, _ in f.calls if args[:3] == ['shell', 'input', 'tap']]
        self.assertEqual(taps, [['shell', 'input', 'tap', '27', '160']])


if __name__ == '__main__':
    unittest.main()
