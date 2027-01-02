"""Replay Switch-only/focused QQ input without strict activity/IME proof. No device."""
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_semantic_input import Fixture, frame, node, SERIAL, TEXT, PKG, DUMP
from android_controller import ControllerError

class FreeRoamInputTests(unittest.TestCase):
    def call(self, c, **params):
        return c.dispatch('semantic-input', dict({'serial':SERIAL, 'text':TEXT, 'freeRoam':True}, **params))

    def test_old_package_and_fingerprint_do_not_gate_free_input(self):
        c=Fixture();c._portal_input=Mock(return_value=True)
        r=self.call(c,expectedPackage='old.app',expectedFingerprint='old')
        c._portal_input.assert_called_once_with(SERIAL,TEXT);self.assertTrue(r['execution']['inputAcknowledged'])

    def test_switch_only_screen_uses_visual_judgment_without_focus_proof(self):
        c=Fixture(); c.current=frame([node(editable=False,focused=False,text='Switch')])
        c.ime_dump=DUMP.replace('mInputStarted=true','mInputStarted=false')
        c._portal_input=Mock(return_value=True)
        with patch('semantic_input._proof', side_effect=AssertionError('no OS focus gate')):
            r=self.call(c,expectedPackage=PKG)
        c._portal_input.assert_called_once_with(SERIAL,TEXT); c.execute.assert_not_called()
        self.assertTrue(r['execution']['inputAcknowledged']); self.assertFalse(r['execution']['verified'])
        self.assertTrue(r['requiresVisualVerification']); self.assertIn('Switch',r['keyboardHint'])

    def test_existing_or_unfocused_editor_does_not_block_free_input(self):
        for editor in [node(text='旧名字'), node(focused=False), node(password=True)]:
            c=Fixture();c.current=frame([editor]);c._portal_input=Mock(return_value=True)
            r=self.call(c,nodeId='ui-0',expectedFingerprint='old')
            c._portal_input.assert_called_once();self.assertTrue(r['execution']['inputAcknowledged'])

    def test_explicit_focus_is_one_tap_before_one_input(self):
        c=Fixture();c._portal_input=Mock(return_value=True);c.status=Mock(return_value=dict(width=1080,height=2400))
        r=self.call(c,focus=dict(x=200,y=1830))
        self.assertEqual(c.execute.call_args.args[1],dict(kind='tap',x=200,y=1830))
        c.execute.assert_called_once();c._portal_input.assert_called_once();self.assertTrue(r['execution']['inputAcknowledged'])

    def test_current_focused_node_is_not_tapped_again(self):
        c=Fixture();c._portal_input=Mock(return_value=True)
        self.call(c,nodeId='ui-0');c.execute.assert_not_called();c._portal_input.assert_called_once()

    def test_unknown_chat_activity_is_not_a_policy_gate_in_free_mode(self):
        c=Fixture();c.activity=PKG+'/.NewEditorActivity';c._portal_input=Mock(return_value=True)
        self.assertTrue(self.call(c)['execution']['inputAcknowledged'])

    def test_lost_input_ack_is_not_retried_or_reported_unattempted(self):
        c=Fixture();c._portal_input=Mock(side_effect=ControllerError('PORTAL_INPUT_UNCERTAIN','fixture'))
        r=self.call(c);c._portal_input.assert_called_once()
        self.assertTrue(r['execution']['textAttempted']);self.assertEqual(r['execution']['phase'],'outcome-unverified')
        self.assertFalse(r['execution']['inputAcknowledged'])

    def test_non_boolean_cannot_enable_free_input(self):
        c=Fixture()
        with self.assertRaises(ControllerError):self.call(c,freeRoam='true')

    def test_normal_mode_switch_still_uses_original_proof_path(self):
        c=Fixture();c.current=frame([node(editable=False,focused=False,text='Switch')]);c.ime_dump=DUMP.replace('mInputStarted=true','mInputStarted=false')
        r=c.dispatch('semantic-input',dict(serial=SERIAL,text=TEXT,freeRoam=False))
        self.assertEqual(r['status'],'needs-visual-proof');c._portal_input.assert_not_called()

    def test_portal_unavailable_falls_back_to_verified_set_text_on_a_real_editor(self):
        c=Fixture(); c.current=frame([node()]); c._portal_input=Mock(return_value=False)
        typed=[]
        def fake_set_text(serial,text,target):
            typed.append((text,target["id"])); c.current["ui"][0]["text"]=text; c.current["fingerprint"]="after-set-text"; return True
        c._accessibility_input=Mock(side_effect=fake_set_text)
        r=self.call(c,expectedPackage=PKG)
        c._portal_input.assert_called_once(); c._accessibility_input.assert_called_once()
        self.assertEqual(typed,[(TEXT,"ui-0")])
        self.assertTrue(r["execution"]["inputAcknowledged"]); self.assertTrue(r["execution"]["verified"])
        self.assertEqual(r["status"],"text-visible"); self.assertEqual(r["execution"]["inputTransport"],"android-accessibility-set-text")

    def test_portal_unavailable_without_a_real_editor_still_refuses_honestly(self):
        c=Fixture(); c.current=frame([node(editable=False,focused=False,text="Switch")]); c._portal_input=Mock(return_value=False)
        c._accessibility_input=Mock(return_value=True)
        r=self.call(c,expectedPackage=PKG)
        c._accessibility_input.assert_not_called()
        self.assertEqual(r["status"],"portal-ime-unavailable"); self.assertFalse(r["execution"]["textAttempted"])

    def test_free_accessibility_fallback_works_in_non_chat_apps_and_preflight_errors_return_not_dispatched(self):
        browser = 'com.android.browser'
        c = Fixture()
        c.foreground = Mock(return_value=browser)
        c.activity = browser + '/.MainActivity'
        c.current = frame([node(package=browser, resourceId='url_bar')], package=browser)
        c._portal_input = Mock(return_value=False)
        def fake_set_text(serial, text, target):
            c.current['ui'][0]['text'] = text
            c.current['fingerprint'] = 'after-browser-set-text'
            return True
        c._accessibility_input = Mock(side_effect=fake_set_text)
        r = self.call(c, expectedPackage=browser)
        self.assertEqual(r['status'], 'text-visible')
        self.assertTrue(r['execution']['inputAcknowledged'])
        self.assertTrue(r['execution']['verified'])

        c2 = Fixture()
        c2.require_unlocked.side_effect = ControllerError('LOCKED_SCREEN', 'locked')
        r2 = self.call(c2)
        self.assertEqual(r2['status'], 'input-not-dispatched')
        self.assertFalse(r2['execution']['textAttempted'])
        self.assertEqual(r2['execution']['phase'], 'not-dispatched')

    def test_normal_mode_pre_input_error_and_focus_drift_respect_invariants(self):
        c = Fixture()
        c.current = frame([node()])
        c._portal_input = Mock(side_effect=ControllerError('PORTAL_FORWARD_FAILED', 'no forward'))
        r = c.dispatch('semantic-input', dict(serial=SERIAL, text=TEXT, freeRoam=False))
        self.assertEqual(r['status'], 'input-not-dispatched')
        self.assertFalse(r['execution']['textAttempted'])

        c2 = Fixture()
        c2.current = frame([node()])
        c2._portal_input = Mock(return_value=False)
        r2 = c2.dispatch('semantic-input', dict(serial=SERIAL, text=TEXT, freeRoam=False))
        self.assertEqual(r2['status'], 'portal-ime-unavailable')
        self.assertFalse(r2['execution']['textAttempted'])

        # Explicit nodeId whose tap moves focus onto a different editor must refuse with focus-context-changed.
        c3 = Fixture()
        ed_a = node('ui-0', focused=False, resourceId='chat_box', bounds=[100, 1800, 900, 1900])
        ed_b = node('ui-1', focused=False, resourceId='search_box', bounds=[100, 200, 900, 300])
        c3.current = frame([ed_a, ed_b])
        def focus_wrong_box(serial, action):
            c3.current = frame([ed_a, {**ed_b, 'focused': True}], fingerprint='after-focus')
            return {'acknowledged': True}
        c3.execute.side_effect = focus_wrong_box
        c3._portal_input = Mock(return_value=True)
        r3 = c3.dispatch('semantic-input', dict(serial=SERIAL, text=TEXT, nodeId='ui-0', freeRoam=False))
        self.assertEqual(r3['status'], 'focus-context-changed')
        c3._portal_input.assert_not_called()

    def test_portal_rejected_without_focus_attempt_returns_focus_hint(self):
        c = Fixture()
        c.current = frame([node(editable=False, focused=False, text='Switch')])
        c._portal_input = Mock(side_effect=ControllerError('PORTAL_INPUT_FAILED', 'no input connection'))
        r = self.call(c, expectedPackage=PKG)
        self.assertEqual(r['status'], 'input-outcome-unverified')
        self.assertEqual(r['errorCode'], 'PORTAL_INPUT_FAILED')
        self.assertFalse(r['execution']['focusAttempted'])
        self.assertIn('focus', r['keyboardHint'])


if __name__=='__main__':unittest.main()
