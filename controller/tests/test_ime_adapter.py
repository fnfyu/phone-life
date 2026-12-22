"""Public Controller.dispatch seam over a fake subprocess/device port; no phone or network."""
import base64
import copy
import json
import subprocess
import sys
import unittest
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from android_controller import Adb, Controller
try:
    from controller.tests.test_ime_focus import ImeFixture, IME, DUMP
except ModuleNotFoundError:
    from test_ime_focus import ImeFixture, IME, DUMP

SERIAL = 'VERIFIED_IME_FIXTURE'
PACKAGE = 'com.tencent.mm'
OWN_IME = 'com.dsh.phonelife.voice/.PhoneLifeInputMethodService'
SOURCE = 'phone-life-input-connection'
TEXT = '你好，测试'


def execution(**changes):
    value = dict(phase='not-dispatched', inputAcknowledged=False, postObservationAvailable=True,
                 verified=False, focusAttempted=False, textAttempted=False)
    value.update(changes)
    return value


class NativeImeDevice(ImeFixture):
    def __init__(self):
        super().__init__()
        self.ime = OWN_IME
        self.dump = DUMP.replace(IME, OWN_IME)
        self.activity = PACKAGE + '/.ui.chatting.ChattingUI'
        self.requests = []
        self.observation_requests = []
        self.probe = dict(status='ready', source=SOURCE, package=PACKAGE,
                          snapshotId='8d306046-1a6e-4e02-94aa-649359e71bb3', sessionId='session-1',
                          draft='', complete=True, selectionStart=0, selectionEnd=0)
        self.composed = dict(status='text-visible', source=SOURCE,
                             execution=execution(phase='command-acknowledged', inputAcknowledged=True,
                                                 verified=True, textAttempted=True))
        self.on_probe = None
        self.on_compose = None

    def __call__(self, argv, **kwargs):
        args = argv[3:]
        if args[:3] == ['shell', 'pm', 'path']:
            self.calls.append(args)
            return subprocess.CompletedProcess(argv, 0, b'package:/fixture/base.apk', b'')
        if args[:3] == ['shell', 'content', 'call']:
            self.calls.append(args)
            method = args[args.index('--method') + 1]
            payload = json.loads(base64.urlsafe_b64decode(args[args.index('--arg') + 1]))
            if method == 'ui_snapshot':
                # Native UI service can be unavailable independently of the IME.
                # Exercise the real observer's current Portal-tree fallback.
                self.observation_requests.append((method, payload))
                result = dict(status='unavailable')
            elif method == 'ime_probe':
                self.requests.append((method, payload))
                if self.on_probe: self.on_probe()
                result = self.probe
            elif method == 'ime_compose':
                self.requests.append((method, payload))
                if self.on_compose: self.on_compose()
                result = self.composed
            else:
                raise AssertionError('unexpected native operation: ' + method)
            encoded = base64.urlsafe_b64encode(json.dumps(result).encode()).decode()
            return subprocess.CompletedProcess(argv, 0, ('Result: Bundle[{result_b64=' + encoded + '}]').encode(), b'')
        return super().__call__(argv, **kwargs)


class VerifiedImeAdapterTests(unittest.TestCase):
    def call(self, device, **params):
        return Controller(Adb('MOCK_ADB_ONLY', runner=device)).dispatch(
            'semantic-input', dict(serial=SERIAL, text=TEXT, expectedPackage=PACKAGE, **params))

    def assert_no_legacy_or_send(self, device):
        self.assertFalse(any('auth_token' in str(args) or 'forward' in args or
                             args[:2] == ['shell', 'input'] for args in device.calls))
        self.assertTrue(all(method in {'ime_probe', 'ime_compose'} for method, _ in device.requests))
        self.assertTrue(device.observation_requests)
        for method, payload in device.observation_requests:
            self.assertEqual(method, 'ui_snapshot')
            self.assertEqual(set(payload), {'observationId', 'expectedPackage', 'maxNodes'})
            self.assertEqual(payload['expectedPackage'], PACKAGE)
            self.assertTrue(payload['observationId'].startswith('obs-'))
            self.assertEqual(payload['maxNodes'], 600)

    def test_verified_empty_native_draft_composes_once_with_opaque_proof_and_controller_uuid(self):
        device = NativeImeDevice()
        result = self.call(device, snapshotId='model-invented', requestId='model-invented')
        self.assertEqual(result['status'], 'text-visible')
        self.assertEqual(result['source'], SOURCE)
        self.assertEqual(result['execution'], execution(phase='command-acknowledged',
                         inputAcknowledged=True, verified=True, textAttempted=True))
        self.assertEqual([method for method, _ in device.requests], ['ime_probe', 'ime_compose'])
        self.assertEqual(device.requests[0][1], {'package': PACKAGE})
        payload = device.requests[1][1]
        self.assertEqual(set(payload), {'package', 'snapshotId', 'requestId', 'text'})
        self.assertEqual((payload['package'], payload['snapshotId'], payload['text']),
                         (PACKAGE, '8d306046-1a6e-4e02-94aa-649359e71bb3', TEXT))
        self.assertEqual(uuid.UUID(payload['requestId']).version, 4)
        self.assertFalse(result['automaticRetryAllowed'])
        self.assert_no_legacy_or_send(device)

    def test_verified_nonempty_native_draft_is_already_present_or_conflict_without_write(self):
        for draft, status, verified in [(TEXT, 'already-present', True), ('别的草稿', 'draft-conflict', False),
                                         ('😀', 'draft-conflict', False)]:
            with self.subTest(status=status, draft=draft):
                device = NativeImeDevice(); device.probe.update(draft=draft, selectionStart=0,
                    selectionEnd=len(draft.encode('utf-16-le')) // 2)
                result = self.call(device)
                self.assertEqual(result['status'], status)
                self.assertEqual(result['source'], SOURCE)
                self.assertEqual(result['execution'], execution(verified=verified))
                self.assertEqual([method for method, _ in device.requests], ['ime_probe'])
                self.assertNotIn('draft', result)
                self.assertNotIn('snapshotId', result)
                self.assert_no_legacy_or_send(device)

    def test_incomplete_or_malformed_native_snapshot_never_authorizes_compose(self):
        cases = [('source', 'portal'), ('package', 'com.tencent.mobileqq'), ('complete', 1),
                 ('draft', None), ('draft', 'a' * 4097), ('draft', '\ud800'),
                 ('snapshotId', ''), ('snapshotId', 'a' * 129), ('snapshotId', 'has space'),
                 ('sessionId', None), ('sessionId', ''), ('selectionStart', True),
                 ('selectionStart', -1), ('selectionStart', 1), ('selectionEnd', 1),
                 ('selectionEnd', 0.0)]
        for key, value in cases:
            with self.subTest(key=key, value=repr(value)[:30]):
                device = NativeImeDevice(); device.probe[key] = value
                result = self.call(device)
                self.assertEqual(result['status'], 'ime-probe-unavailable')
                self.assertEqual(result['execution']['phase'], 'not-dispatched')
                self.assertFalse(result['execution']['textAttempted'])
                self.assertEqual([method for method, _ in device.requests], ['ime_probe'])
                self.assertNotIn('draft', result)
                self.assert_no_legacy_or_send(device)

    def test_unknown_compose_outcome_never_replays_or_leaks_provider_error(self):
        device = NativeImeDevice()
        def uncertain():
            raise RuntimeError('SECRET_PROVIDER_DETAIL')
        device.on_compose = uncertain
        result = self.call(device)
        self.assertEqual(result['status'], 'input-outcome-unverified')
        self.assertEqual(result['execution'], execution(phase='outcome-unverified',
                         postObservationAvailable=False, textAttempted=True))
        self.assertFalse(result['automaticRetryAllowed'])
        self.assertEqual([method for method, _ in device.requests], ['ime_probe', 'ime_compose'])
        wire = json.dumps(result)
        for secret in ('SECRET_PROVIDER_DETAIL', 'SECRET_EDITOR_BODY_NEVER_RETURN',
                       device.probe['snapshotId'], device.probe['sessionId']):
            self.assertNotIn(secret, wire)
        self.assert_no_legacy_or_send(device)

    def test_missing_os_editor_proof_or_invalid_selector_never_probes_or_composes(self):
        for params in ({}, {'nodeId': 'ui-999'}):
            with self.subTest(params=params):
                device = NativeImeDevice()
                if not params:
                    device.dump = device.dump.replace('mInputStarted=true', 'mInputStarted=false')
                result = self.call(device, **params)
                self.assertEqual(result['status'], 'not-an-editor' if params else 'needs-visual-proof')
                self.assertEqual(result['execution'], execution())
                self.assertEqual(device.requests, [])
                self.assert_no_legacy_or_send(device)


if __name__ == '__main__':
    unittest.main()
