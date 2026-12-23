"""Public dispatch seam tests for semantic composing. No adb, phone, HTTP, Gradle or filesystem content."""
import copy
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from android_controller import Controller,ControllerError
PKG='com.tencent.mm';SERIAL='SEMANTIC_FIXTURE';TEXT='你好，测试'
IME='com.mobilerun.portal/.input.MobilerunKeyboardIME'
DUMP='''Current IME:
  mCurMethodId=com.mobilerun.portal/.input.MobilerunKeyboardIME
  mShowRequested=true mInputShown=true
  mServedView=com.tencent.mm.ui.widget.MMEditText{a1234567 VFED..CL.}
  mInputStarted=true mInputViewStarted=true
  mInputEditorInfo:
    inputType=0x24001 imeOptions=0x4 privateImeOptions=null
    hintText=发送消息 label=null
    packageName=com.tencent.mm fieldId=0x7f1 fieldName=null
    extras=null
'''
def node(id='ui-0',**extra):
    n=dict(id=id,text='',description='',resourceId=PKG+':id/editor',className='com.tencent.mm.ui.widget.MMEditText',package=PKG,bounds=[80,1800,900,1950],clickable=True,editable=True,focused=True,password=False);n.update(extra);return n
def frame(ui=None,**extra):
    f=dict(serial=SERIAL,package=PKG,connected=True,width=1080,height=2400,observedAt='2026-10-16T10:00:00Z',fingerprint='first',uiSource='fixture',ui=ui if ui is not None else [node()]);f.update(extra);return f
class Fixture(Controller):
    def __init__(self):
        super().__init__(adb=Mock());self.current=frame();self.ime_dump=DUMP;self.activity=PKG+'/.ui.chatting.ChattingUI';self.ime=IME;self.after=None
        self.ensure=Mock();self.require_unlocked=Mock();self.observe=Mock(side_effect=lambda *a,**kw:copy.deepcopy(self.current));self.execute=Mock(return_value=dict(performed=True,acknowledged=True,verified=False));self._portal_input=Mock(side_effect=self.input)
        self.adb.text.side_effect=self.metadata
    def metadata(self,serial,args,**kwargs):
        if args==['shell','settings','get','secure','default_input_method']:return self.ime
        if args==['shell','dumpsys','input_method']:return self.ime_dump
        if args==['shell','dumpsys','activity','activities']:return 'mResumedActivity: ActivityRecord{aa u0 '+self.activity+' t2}'
        raise AssertionError('unexpected metadata request')
    def input(self,serial,text):
        if self.after is not None:self.current=copy.deepcopy(self.after)
        else:self.current['ui'][0]['text']=text;self.current['fingerprint']='after-input'
        return True
class SemanticInputTests(unittest.TestCase):
    def call(self,c,method='semantic-input',**params):return c.dispatch(method,dict(serial=SERIAL,**params))
    def test_focused_normal_editor_input_ack_and_real_text_readback(self):
        c=Fixture();r=self.call(c,text=TEXT,nodeId='ui-0',expectedPackage=PKG,expectedFingerprint='first')
        self.assertEqual(r['status'],'text-visible');self.assertTrue(r['execution']['inputAcknowledged']);self.assertTrue(r['execution']['verified']);c._portal_input.assert_called_once_with(SERIAL,TEXT);c.execute.assert_not_called()
    def test_switch_only_canvas_with_no_active_ime_returns_needs_visual_proof(self):
        c=Fixture();c.current=frame([node(editable=False,focused=False,clickable=False,className='android.widget.FrameLayout'),node('ui-1',text='Switch',editable=False,focused=False,resourceId='ime:switch',className='android.widget.Button')]);c.ime_dump=DUMP.replace('mInputStarted=true','mInputStarted=false')
        r=self.call(c,text=TEXT)
        self.assertEqual(r['status'],'needs-visual-proof');self.assertEqual(r['execution']['phase'],'not-dispatched');c.execute.assert_not_called();c._portal_input.assert_not_called()
    def test_own_selected_ime_focus_is_positive_but_synthetic_text_is_not_empty_draft_proof(self):
        c=Fixture();c.ime='com.dsh.phonelife.voice/.PhoneLifeInputMethodService';c.ime_dump=DUMP.replace(IME,c.ime)
        c.current=frame([node(editable=False,focused=False,clickable=False,className='android.widget.FrameLayout')])
        r=self.call(c,text=TEXT)
        self.assertEqual(r['status'],'ime-probe-unavailable');self.assertFalse(r['execution']['textAttempted']);c._portal_input.assert_not_called();c.execute.assert_not_called()
    def test_canvas_active_ime_allows_exactly_one_owner_relaxed_append_without_fake_verification(self):
        c=Fixture();c.current=frame([node(editable=False,focused=False,clickable=False,className='android.widget.FrameLayout')])
        r=self.call(c,text=TEXT)
        self.assertEqual(r['status'],'input-acknowledged');self.assertTrue(r['execution']['textAttempted']);self.assertTrue(r['execution']['inputAcknowledged']);self.assertFalse(r['execution']['verified']);self.assertEqual(r['execution']['phase'],'command-acknowledged');self.assertTrue(r['requiresVisualVerification']);self.assertFalse(r['automaticRetryAllowed']);c.execute.assert_not_called();c._portal_input.assert_called_once_with(SERIAL,TEXT)
    def test_explicit_visual_focus_is_tapped_once_then_current_ime_is_verified(self):
        c=Fixture();c.current=frame([node(editable=False,focused=False,clickable=False)]);c.ime_dump=DUMP.replace('mInputStarted=true','mInputStarted=false')
        def tap(*args,**kwargs):c.current=frame(fingerprint='changed-by-own-focus');c.ime_dump=DUMP;return dict(performed=True,acknowledged=True)
        c.execute.side_effect=tap
        r=self.call(c,text=TEXT,focus=dict(x=200,y=1830),expectedPackage=PKG,expectedFingerprint='first')
        self.assertTrue(r['execution']['inputAcknowledged']);self.assertEqual(c.execute.call_count,1);self.assertEqual(c.execute.call_args.args[1],dict(kind='tap',x=200,y=1830));c._portal_input.assert_called_once()
    def test_one_focus_tap_that_does_not_create_editor_never_inputs_or_repeats(self):
        c=Fixture();c.current=frame([node(editable=False,focused=False,clickable=False)]);c.ime_dump=DUMP.replace('mInputStarted=true','mInputStarted=false')
        r=self.call(c,text=TEXT,focus=dict(x=200,y=1830),expectedPackage=PKG)
        self.assertFalse(r['execution']['inputAcknowledged']);self.assertEqual(c.execute.call_count,1);c._portal_input.assert_not_called()
    def test_mismatched_expectation_refuses_before_focus_or_text(self):
        for params in (dict(expectedPackage='com.tencent.mobileqq'),dict(expectedFingerprint='stale')):
            c=Fixture();r=self.call(c,text=TEXT,**params)
            self.assertEqual(r['execution']['phase'],'not-dispatched');c.execute.assert_not_called();c._portal_input.assert_not_called()
    def test_password_numeric_private_activity_or_sensitive_ui_never_dispatch(self):
        for kind in ('password','numeric','activity','ui'):
            c=Fixture()
            if kind=='password':c.ime_dump=DUMP.replace('inputType=0x24001','inputType=0x81')
            if kind=='numeric':c.ime_dump=DUMP.replace('inputType=0x24001','inputType=0x2')
            if kind=='activity':c.activity=PKG+'/.plugin.wallet.PayUI'
            if kind=='ui':c.current['ui'][0]['password']=True
            r=self.call(c,text=TEXT,nodeId='ui-0');self.assertFalse(r['execution']['inputAcknowledged']);c.execute.assert_not_called();c._portal_input.assert_not_called()
    def test_ambiguous_multiple_editors_do_not_guess(self):
        c=Fixture();c.current=frame([node(focused=False),node('ui-1',focused=False,bounds=[10,100,400,200])])
        r=self.call(c,text=TEXT);self.assertEqual(r['status'],'ambiguous-target');c.execute.assert_not_called();c._portal_input.assert_not_called()
    def test_post_read_failure_preserves_input_ack_and_never_replays(self):
        c=Fixture();c.observe.side_effect=[frame(),frame(),ControllerError('ADB_TIMEOUT','fixture')]
        r=self.call(c,text=TEXT,nodeId='ui-0')
        self.assertTrue(r['execution']['inputAcknowledged']);self.assertFalse(r['execution']['postObservationAvailable']);self.assertEqual(r['execution']['phase'],'outcome-unverified');c._portal_input.assert_called_once()
    def test_uncertain_http_input_is_not_reported_not_dispatched(self):
        c=Fixture();c._portal_input.side_effect=ControllerError('PORTAL_INPUT_UNCERTAIN','fixture')
        r=self.call(c,text=TEXT,nodeId='ui-0');self.assertEqual(r['execution']['phase'],'outcome-unverified');self.assertFalse(r['execution']['verified']);c._portal_input.assert_called_once();c.execute.assert_not_called()
    def test_editor_changing_during_ime_proof_never_receives_text(self):
        c=Fixture();metadata=c.adb.text.side_effect
        def changed(serial,args,**kwargs):
            result=metadata(serial,args,**kwargs)
            if args==['shell','dumpsys','input_method']:
                c.current['ui'][0]['resourceId']=PKG+':id/other-editor';c.current['fingerprint']='other-editor'
            return result
        c.adb.text.side_effect=changed
        r=self.call(c,text=TEXT,nodeId='ui-0')
        self.assertEqual(r['status'],'pre-dispatch-context-changed');self.assertEqual(r['execution']['phase'],'not-dispatched');self.assertFalse(r['execution']['textAttempted']);c._portal_input.assert_not_called();c.execute.assert_not_called()
    def test_focus_target_changing_during_ime_proof_is_not_tapped(self):
        c=Fixture();c.current['ui'][0]['focused']=False;metadata=c.adb.text.side_effect
        def changed(serial,args,**kwargs):
            result=metadata(serial,args,**kwargs)
            if args==['shell','dumpsys','input_method']:
                c.current['ui'][0]['bounds']=[100,200,500,400];c.current['fingerprint']='other-layout'
            return result
        c.adb.text.side_effect=changed
        r=self.call(c,text=TEXT,nodeId='ui-0')
        self.assertEqual(r['status'],'pre-dispatch-context-changed');self.assertEqual(r['execution']['phase'],'not-dispatched');self.assertFalse(r['execution']['focusAttempted']);c.execute.assert_not_called();c._portal_input.assert_not_called()
    def test_already_present_draft_is_not_inserted_twice(self):
        c=Fixture();c.current['ui'][0]['text']=TEXT
        r=self.call(c,text=TEXT,nodeId='ui-0');self.assertEqual(r['status'],'already-present');self.assertEqual(r['source'],'phone-life-visible-editor');self.assertTrue(r['execution']['verified']);c._portal_input.assert_not_called()
    def test_focus_ack_without_editor_keeps_action_uncertain_not_unexecuted(self):
        c=Fixture();c.current=frame([node(editable=False,focused=False,clickable=False)]);c.ime_dump=DUMP.replace('mInputStarted=true','mInputStarted=false')
        r=self.call(c,text=TEXT,focus=dict(x=100,y=1800))
        self.assertEqual(r['execution']['phase'],'outcome-unverified');self.assertTrue(r['execution']['focusAttempted']);self.assertFalse(r['execution']['inputAcknowledged']);c._portal_input.assert_not_called()
    def test_private_current_activity_is_refused_before_reading_editor_ui(self):
        c=Fixture();c.activity=PKG+'/.plugin.account.LoginUI'
        r=self.call(c,text=TEXT,focus=dict(x=100,y=1800))
        c.observe.assert_not_called();c.execute.assert_not_called();c._portal_input.assert_not_called();self.assertNotIn('observation',r)
    def test_portal_pre_send_error_does_not_claim_text_was_dispatched(self):
        c=Fixture();c._portal_input.side_effect=ControllerError('PORTAL_AUTH_UNAVAILABLE','fixture')
        r=self.call(c,text=TEXT,nodeId='ui-0')
        self.assertEqual(r['execution']['phase'],'not-dispatched');self.assertFalse(r['execution']['inputAcknowledged']);c._portal_input.assert_called_once()
    def test_failing_focus_ack_never_continues_to_text(self):
        c=Fixture();c.current=frame([node(editable=False,focused=False,clickable=False)]);c.execute.return_value=dict(acknowledged=False)
        r=self.call(c,text=TEXT,focus=dict(x=100,y=1800))
        self.assertEqual(r['execution']['phase'],'outcome-unverified');c._portal_input.assert_not_called();self.assertEqual(c.execute.call_count,1)
    def test_launcher_hintless_plain_focus_gets_one_append_and_honest_unverified_readback(self):
        c=Fixture();c.activity=PKG+'/.ui.LauncherUI';c.ime_dump=DUMP.replace('imeOptions=0x4','imeOptions=0x44000006').replace('hintText=发送消息','hintText=null');c.current=frame([node(editable=False,focused=False,clickable=False)])
        r=self.call(c,text=TEXT)
        self.assertEqual(r['status'],'input-acknowledged');self.assertTrue(r['execution']['textAttempted']);self.assertFalse(r['execution']['verified']);self.assertFalse(r['automaticRetryAllowed']);c.execute.assert_not_called();c._portal_input.assert_called_once()
    def test_no_default_send_or_enter_and_invalid_params_are_rejected(self):
        for params in (dict(text=''),dict(text='a\nb'),dict(text=TEXT,focus=dict(x=True,y=20)),dict(text=TEXT,nodeId='ui-0',focus=dict(x=1,y=1))):
            c=Fixture()
            with self.assertRaises(ControllerError) as e:self.call(c,**params)
            self.assertEqual(e.exception.code,'INVALID_PARAMS');c.execute.assert_not_called();c._portal_input.assert_not_called()
class SemanticSendTests(unittest.TestCase):
    call=SemanticInputTests.call
    def ready(self):
        c=Fixture();c.current=frame([node(text=TEXT),node('ui-1',text='发送',resourceId=PKG+':id/send',editable=False,focused=False,bounds=[910,1800,1060,1950]),node('ui-2',text='alice',resourceId=PKG+':id/title',editable=False,focused=False,bounds=[200,100,800,200])]);return c
    def test_send_requires_explicit_nonempty_intended_conversation_before_dispatch(self):
        for title in (None, '', '   '):
            c=self.ready();params=dict(expectedPackage=PKG,expectedText=TEXT)
            if title is not None:params['expectedConversationTitle']=title
            with self.subTest(title=title):
                with self.assertRaises(ControllerError) as error:self.call(c,'semantic-send',**params)
                self.assertEqual(error.exception.code,'INVALID_PARAMS');c.observe.assert_not_called();c.execute.assert_not_called();c._portal_input.assert_not_called()
    def test_canvas_send_does_not_guess_button_or_claim_delivery(self):
        c=Fixture();c.current=frame([node(editable=False,focused=False,clickable=False)])
        r=self.call(c,'semantic-send',expectedPackage=PKG,expectedText=TEXT,expectedConversationTitle='alice')
        self.assertEqual(r['status'],'needs-visual-proof');c.execute.assert_not_called()
    def test_same_app_conversation_switch_during_ime_proof_never_sends(self):
        c=self.ready();metadata=c.adb.text.side_effect
        def changed(serial,args,**kwargs):
            result=metadata(serial,args,**kwargs)
            if args==['shell','dumpsys','input_method']:
                c.current['ui'][2]['text']='other-recipient';c.current['fingerprint']='other-chat'
            return result
        c.adb.text.side_effect=changed
        r=self.call(c,'semantic-send',expectedPackage=PKG,expectedText=TEXT,expectedConversationTitle='alice')
        self.assertEqual(r['status'],'pre-dispatch-context-changed');self.assertEqual(r['execution']['phase'],'not-dispatched');self.assertFalse(r['execution']['sendAcknowledged']);c.execute.assert_not_called();c._portal_input.assert_not_called()
    def test_send_requires_matching_draft_and_title_before_one_tap(self):
        for wrong in ('title','draft'):
            c=self.ready()
            if wrong=='draft':c.current['ui'][0]['text']='other'
            r=self.call(c,'semantic-send',expectedPackage=PKG,expectedText=TEXT,expectedConversationTitle='other' if wrong=='title' else 'alice')
            self.assertFalse(r['execution'].get('sendAcknowledged',False));c.execute.assert_not_called()
    def test_send_ack_with_post_read_failure_stays_unverified_no_retry(self):
        c=self.ready();before=copy.deepcopy(c.current);c.observe.side_effect=[before,copy.deepcopy(before),ControllerError('ADB_TIMEOUT','fixture')]
        r=self.call(c,'semantic-send',expectedPackage=PKG,expectedText=TEXT,expectedConversationTitle='alice')
        self.assertEqual(c.execute.call_count,1);self.assertTrue(r['execution']['sendAcknowledged']);self.assertFalse(r['execution']['verified']);self.assertFalse(r.get('deliveryVerified',False))
    def test_send_uncertain_dispatch_never_retries_or_claims_not_executed(self):
        c=self.ready();c.execute.side_effect=ControllerError('ADB_TIMEOUT','fixture')
        r=self.call(c,'semantic-send',expectedPackage=PKG,expectedText=TEXT,expectedConversationTitle='alice')
        self.assertEqual(r['execution']['phase'],'outcome-unverified');self.assertFalse(r['execution']['sendAcknowledged']);self.assertFalse(r['deliveryVerified']);self.assertEqual(c.execute.call_count,1)
    def test_switch_or_search_button_cannot_be_used_as_send(self):
        for label in ('Switch','搜索'):
            c=self.ready();c.current['ui'][1]['text']=label
            r=self.call(c,'semantic-send',expectedPackage=PKG,expectedText=TEXT,expectedConversationTitle='alice')
            self.assertEqual(r['status'],'needs-visual-proof');c.execute.assert_not_called()
    def test_visible_new_outgoing_bubble_and_cleared_composer_not_network_delivery(self):
        c=self.ready()
        def sent(*a,**kw):c.current['ui'][0]['text']='';c.current['ui'].append(node('ui-3',text=TEXT,editable=False,focused=False,clickable=False,bounds=[600,1500,1000,1700]));return dict(performed=True,acknowledged=True)
        c.execute.side_effect=sent
        r=self.call(c,'semantic-send',expectedPackage=PKG,expectedText=TEXT,expectedConversationTitle='alice')
        self.assertTrue(r['execution']['verified']);self.assertFalse(r['deliveryVerified']);self.assertEqual(c.execute.call_count,1)
    def test_long_right_aligned_outgoing_bubble_crossing_center_is_verified_while_left_and_centered_are_rejected(self):
        long_text='这是一条比较长会横跨屏幕中线的回复消息内容'
        c=self.ready();c.current['ui'][0]['text']=long_text
        def sent_long(*a,**kw):c.current['ui'][0]['text']='';c.current['ui'].append(node('ui-3',text=long_text,editable=False,focused=False,clickable=False,bounds=[240,1400,940,1650]));return dict(performed=True,acknowledged=True)
        c.execute.side_effect=sent_long
        r=self.call(c,'semantic-send',expectedPackage=PKG,expectedText=long_text,expectedConversationTitle='alice')
        self.assertTrue(r['execution']['verified'])
        # Left-aligned incoming bubble with identical text must not verify as outgoing.
        c2=self.ready();c2.current['ui'][0]['text']=long_text
        def sent_left(*a,**kw):c2.current['ui'][0]['text']='';c2.current['ui'].append(node('ui-3',text=long_text,editable=False,focused=False,clickable=False,bounds=[140,1400,840,1650]));return dict(performed=True,acknowledged=True)
        c2.execute.side_effect=sent_left
        r2=self.call(c2,'semantic-send',expectedPackage=PKG,expectedText=long_text,expectedConversationTitle='alice')
        self.assertFalse(r2['execution']['verified'])
        # Centered text must not verify as outgoing.
        c3=self.ready();c3.current['ui'][0]['text']=long_text
        def sent_center(*a,**kw):c3.current['ui'][0]['text']='';c3.current['ui'].append(node('ui-3',text=long_text,editable=False,focused=False,clickable=False,bounds=[300,1400,780,1650]));return dict(performed=True,acknowledged=True)
        c3.execute.side_effect=sent_center
        r3=self.call(c3,'semantic-send',expectedPackage=PKG,expectedText=long_text,expectedConversationTitle='alice')
        self.assertFalse(r3['execution']['verified'])

    def test_free_roam_portal_rejected_falls_back_to_accessibility_set_text_but_uncertain_never_does(self):
        c=Fixture()
        c.current=frame([node('ui-19',text='',editable=True,focused=False)])
        c._portal_input.side_effect=ControllerError('PORTAL_INPUT_FAILED','Portal rejected input')
        def acc_input(serial, text, target):
            c.current=frame([node('ui-19',text=text,editable=True,focused=True)])
            return True
        c._accessibility_input=unittest.mock.MagicMock(side_effect=acc_input)
        r=self.call(c,'semantic-input',text='故乡的原风景',nodeId='ui-19',freeRoam=True)
        self.assertEqual(r['status'],'text-visible')
        self.assertTrue(r['execution']['inputAcknowledged'])
        self.assertEqual(r['execution']['inputTransport'],'android-accessibility-set-text')
        c._accessibility_input.assert_called_once()

        c2=Fixture()
        c2._portal_input.side_effect=ControllerError('PORTAL_INPUT_UNCERTAIN','timeout')
        c2._accessibility_input=unittest.mock.MagicMock(return_value=True)
        r2=self.call(c2,'semantic-input',text='故乡的原风景',nodeId='ui-0',freeRoam=True)
        self.assertEqual(r2['status'],'input-outcome-unverified')
        c2._accessibility_input.assert_not_called()
if __name__=='__main__':unittest.main()
