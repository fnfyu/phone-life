"""Free send public dispatch seam. Fake controller only, never a phone."""
import sys, unittest
from pathlib import Path
from unittest.mock import Mock, patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]));sys.path.insert(0,str(Path(__file__).resolve().parent))
from test_semantic_input import Fixture,frame,node,SERIAL,TEXT,PKG
from android_controller import Controller,ControllerError,response

def ready():
    c=Fixture();c.status=Mock(return_value=dict(width=1080,height=2400));c.current=frame([node(editable=False,focused=False)])
    return c
class FreeRoamSendTests(unittest.TestCase):
    def call(self,c,**params):
        return c.dispatch('semantic-send',dict({'serial':SERIAL,'expectedPackage':PKG,'expectedText':TEXT,'freeRoam':True},**params))
    def test_empty_title_canvas_and_missing_draft_proof_do_not_block_explicit_visual_tap(self):
        c=ready()
        with patch('semantic_input._proof',side_effect=AssertionError('no IME proof gate')):
            r=self.call(c,expectedConversationTitle='',focus=dict(x=980,y=2200))
        self.assertEqual(c.execute.call_args.args[1],dict(kind='tap',x=980,y=2200));c.execute.assert_called_once();c._portal_input.assert_not_called()
        self.assertTrue(r['execution']['sendAcknowledged']);self.assertTrue(r['execution']['sendAttempted']);self.assertFalse(r['execution']['verified']);self.assertFalse(r['deliveryVerified'])
    def test_missing_title_and_new_activity_do_not_need_registry_or_ime_proof(self):
        c=ready();c.activity=PKG+'/.NewChatActivity'
        r=self.call(c,focus=dict(x=980,y=2200));self.assertTrue(r['execution']['sendAcknowledged']);c.execute.assert_called_once()
    def test_explicit_node_maps_to_current_bounds_without_title_or_draft_checks(self):
        c=ready();c.current=frame([node('ui-8',text='发送',editable=False,focused=False,bounds=[900,2100,1000,2200])]);r=self.call(c,nodeId='ui-8')
        self.assertEqual(c.execute.call_args.args[1],dict(kind='tap',x=950,y=2150));self.assertTrue(r['execution']['sendAcknowledged'])
    def test_legacy_no_target_uses_single_real_send_label_not_ime_or_draft(self):
        c=ready();c.current=frame([node('ui-8',text='发送',editable=False,focused=False,bounds=[900,2100,1000,2200])]);r=self.call(c)
        self.assertTrue(r['execution']['sendAcknowledged']);c.execute.assert_called_once()
    def test_unlocatable_or_ambiguous_button_is_not_a_title_error_or_a_guessed_tap(self):
        for ui in ([],[node('ui-1',text='发送',editable=False),node('ui-2',text='发送',editable=False)]):
            c=ready();c.current=frame(ui);r=self.call(c)
            self.assertEqual(r['status'],'needs-send-target');self.assertFalse(r['execution']['sendAttempted']);self.assertEqual(r['execution']['phase'],'not-dispatched');c.execute.assert_not_called()
    def test_timeout_after_dispatch_is_unknown_and_never_retried(self):
        c=ready();c.execute.side_effect=ControllerError('ADB_TIMEOUT','fixture');r=self.call(c,focus=dict(x=980,y=2200))
        c.execute.assert_called_once();self.assertTrue(r['execution']['sendAttempted']);self.assertFalse(r['execution']['sendAcknowledged']);self.assertEqual(r['execution']['phase'],'outcome-unverified')
    def test_readback_failure_does_not_erase_acknowledged_tap(self):
        c=ready();c.observe.side_effect=ControllerError('ADB_TIMEOUT','readback');r=self.call(c,focus=dict(x=980,y=2200))
        self.assertTrue(r['execution']['sendAcknowledged']);self.assertFalse(r['execution']['postObservationAvailable']);self.assertFalse(r['deliveryVerified']);c.execute.assert_called_once()
    def test_invalid_physical_coordinates_never_dispatch(self):
        c=ready();r=self.call(c,focus=dict(x=2000,y=2200));self.assertEqual(r['status'],'send-target-outside-screen');self.assertFalse(r['execution']['sendAttempted']);c.execute.assert_not_called()
    def test_actual_metadata_failure_before_tap_is_known_not_dispatched(self):
        c=ready();c.status.side_effect=ControllerError('ADB_TIMEOUT','before tap');r=self.call(c,focus=dict(x=980,y=2200))
        self.assertFalse(r['execution']['sendAttempted']);self.assertEqual(r['execution']['phase'],'not-dispatched');c.execute.assert_not_called()
    def test_other_chat_app_and_multiline_or_absent_expected_text_are_allowed_in_free_mode(self):
        for text in (None, '第一行\n第二行'):
            c=ready();c.activity='com.example.chat/.Main';r=self.call(c,expectedPackage='com.example.chat',expectedText=text,focus=dict(x=980,y=2200))
            self.assertTrue(r['execution']['sendAcknowledged']);c.execute.assert_called_once();c._portal_input.assert_not_called()
    def test_app_change_does_not_gate_the_free_mode_selected_point(self):
        c=ready();c.status.return_value=dict(width=1080,height=2400,package='other.app');r=self.call(c,expectedPackage='old.app',focus=dict(x=980,y=2200))
        self.assertTrue(r['execution']['sendAttempted']);self.assertTrue(r['execution']['sendAcknowledged']);c.execute.assert_called_once()
    def test_real_execute_preflight_failure_is_not_a_tap_attempt(self):
        for code in ('DEVICE_IDENTITY_AMBIGUOUS','LOCK_STATE_UNKNOWN','ADB_TIMEOUT'):
            c=ready();c.execute=lambda serial,action:Controller.execute(c,serial,action)
            if code=='LOCK_STATE_UNKNOWN':c.require_unlocked.side_effect=[None,ControllerError(code,'preflight')]
            else:c.ensure.side_effect=[None,ControllerError(code,'preflight')]
            r=self.call(c,focus=dict(x=980,y=2200))
            self.assertFalse(r['execution']['sendAttempted'],code);self.assertEqual(r['execution']['phase'],'not-dispatched');c.adb.run.assert_not_called()
    def test_sensitive_app_node_uses_trusted_free_observation_scope(self):
        c=ready();pkg='com.eg.android.AlipayGphone';c.foreground=Mock(return_value=pkg)
        def observe(serial,screenshot,**kwargs):
            c._allowed_foreground(serial,allowed_sensitive=kwargs.get('allowed_sensitive'))
            return frame([node('ui-8',package=pkg,text='发送',editable=False,focused=False,bounds=[900,2100,1000,2200])],package=pkg)
        c.observe.side_effect=observe;r=self.call(c,expectedPackage=pkg,nodeId='ui-8')
        self.assertTrue(r['execution']['sendAcknowledged']);c.execute.assert_called_once()
    def test_pure_serial_validation_response_is_known_not_dispatched(self):
        c=ready();r=response(dict(id=1,method='semantic-send',params=dict(serial='',freeRoam=True)),lambda:c)
        self.assertFalse(r['ok']);self.assertEqual(r['error']['code'],'INVALID_SERIAL');self.assertIs(r['error']['dispatched'],False);c.ensure.assert_not_called();c.execute.assert_not_called()
    def test_normal_mode_still_requires_title_before_device_io(self):
        c=ready()
        with self.assertRaises(ControllerError) as e:self.call(c,freeRoam=False,expectedConversationTitle='')
        self.assertEqual(e.exception.code,'INVALID_PARAMS');c.execute.assert_not_called();c.observe.assert_not_called()
    def test_keyboard_raised_send_button_above_midscreen_is_located(self):
        c=ready();c.current=frame([node('ui-8',text='发送',editable=False,focused=False,bounds=[900,920,1040,1010])])
        r=self.call(c)
        self.assertTrue(r['execution']['sendAcknowledged'])
        self.assertEqual(c.execute.call_args.args[1],dict(kind='tap',x=970,y=965))
if __name__=='__main__':unittest.main()
