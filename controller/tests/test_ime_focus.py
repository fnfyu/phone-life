"""QQ/WeChat self-drawn editor supplement. Entirely fake subprocess output; no device I/O."""
import json
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import Mock
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from android_controller import Adb, Controller, ControllerError

PKG='com.tencent.mm'
IME='com.mobilerun.portal/.input.MobilerunKeyboardIME'
ACTIVITY='com.tencent.mm/.ui.mvvm.MvvmContactListUI'
ROOT=dict(resourceId='',className='android.widget.FrameLayout',packageName=PKG,text='',contentDescription='',boundsInScreen=dict(left=0,top=0,right=1080,bottom=2400),isPassword=False,isEditable=False,isFocused=False,isClickable=False,children=[])
DUMP='''Input method state:
  mCurMethodId=com.mobilerun.portal/.input.MobilerunKeyboardIME
  mShowRequested=true mShowExplicitlyRequested=false mInputShown=true
  mServedView=com.tencent.mm.ui.widget.MMEditText{abcd1234 VFED..CL. 0,0-400,60 #7f1234}
  mInputStarted=true mInputViewStarted=true
  mStartInputHistory:
    StartInput #1 inputType=0x0 packageName=com.other.old
    StartInput #2 inputType=0x0 packageName=com.tencent.mm
  mInputEditorInfo:
    inputType=0x1 imeOptions=0x10000000 privateImeOptions=null
    actionLabel=null actionId=0
    initialSelStart=0 initialSelEnd=0 initialCapsMode=0x0
    hintText=搜索 label=null
    packageName=com.tencent.mm fieldId=0x7f1234 fieldName=null
    extras=null
    surroundingText=SECRET_EDITOR_BODY_NEVER_RETURN
'''

class ImeFixture:
    def __init__(self):
        self.dump=DUMP;self.ime=IME;self.activity=ACTIVITY;self.root=dict(ROOT);self.calls=[];self.fail_ime=False
    def __call__(self,argv,**kwargs):
        args=argv[3:];self.calls.append(args);out=b''
        if args==['get-state']:out=b'device'
        elif args==['shell','dumpsys','window','policy']:out=b'showing=false'
        elif args==['shell','dumpsys','activity','activities']:out=('mResumedActivity: ActivityRecord{aa u0 '+self.activity+' t10}').encode()
        elif args[:4]==['shell','content','query','--uri']:
            out=('Row: 0 result='+json.dumps(dict(status='success',result=dict(a11y_tree=self.root,phone_state=dict(packageName=PKG))))).encode()
        elif args==['shell','settings','get','secure','default_input_method']:out=self.ime.encode()
        elif args==['shell','dumpsys','input_method']:
            if self.fail_ime:raise subprocess.TimeoutExpired(argv,kwargs['timeout'])
            out=self.dump.encode()
        elif args==['shell','wm','size']:out=b'Physical size: 1080x2400'
        elif args==['shell','dumpsys','display']:out=b'mCurrentOrientation=0'
        return subprocess.CompletedProcess(argv,0,out,b'')

class ImeFocusTests(unittest.TestCase):
    def make(self):
        f=ImeFixture();c=Controller(Adb('MOCK_ADB_ONLY',runner=f));c._portal_input=Mock(return_value=True);return c,f
    def observe(self,c):return c.observe('IME_FIXTURE',False)
    def synthetic(self,o):return [n for n in o['ui'] if n.get('source')=='ime-focus']
    def test_real_one_frame_layout_gains_only_verified_noncoordinate_focus(self):
        c,f=self.make();o=self.observe(c);nodes=self.synthetic(o)
        self.assertEqual(len(nodes),1,'self-drawn current search editor must become targetable')
        n=nodes[0];self.assertEqual(n['id'],'ui-1');self.assertEqual(n['bounds'],[0,0,0,0])
        self.assertTrue(n['editable'] and n['focused']);self.assertFalse(n['password'] or n['clickable'])
        self.assertEqual(n['text'],'');self.assertNotIn('SECRET_EDITOR_BODY_NEVER_RETURN',json.dumps(o))
        self.assertEqual(o['uiSource'],'portal-full+ime-focus')
    def test_verified_chinese_search_uses_existing_portal_input_once(self):
        c,f=self.make()
        result=c.execute('IME_FIXTURE',dict(kind='text',nodeId='ui-1',text='测试名字'))
        self.assertEqual(result['transport'],'portal-http-adb-forward')
        c._portal_input.assert_called_once_with('IME_FIXTURE','测试名字')
        self.assertFalse(any('input' in call or 'grant' in call for call in f.calls))
    def test_focus_disappearing_before_execute_refuses_input(self):
        c,f=self.make();self.assertEqual(len(self.synthetic(self.observe(c))),1)
        f.dump=DUMP.replace('mInputStarted=true','mInputStarted=false')
        with self.assertRaises(ControllerError):c.execute('IME_FIXTURE',dict(kind='text',nodeId='ui-1',text='测试'))
        c._portal_input.assert_not_called()
    def test_numeric_password_and_unknown_types_never_gain_focus(self):
        for input_type in ('0x2','0x12','0x81','0x91','0xe1','0x21','0x0','garbage'):
            c,f=self.make();f.dump=DUMP.replace('inputType=0x1 imeOptions','inputType='+input_type+' imeOptions')
            self.assertEqual(self.synthetic(self.observe(c)),[],input_type)
    def test_current_short_long_text_flags_accepted_history_type_zero_ignored(self):
        for input_type in ('0x1','0x41','0x51','0x20001'):
            c,f=self.make();f.dump=DUMP.replace('inputType=0x1 imeOptions','inputType='+input_type+' imeOptions')
            self.assertEqual(len(self.synthetic(self.observe(c))),1,input_type)
    def test_stale_package_duplicate_editor_and_missing_current_block_refused(self):
        for dump in (DUMP.replace('packageName=com.tencent.mm fieldId','packageName=com.other.app fieldId'),DUMP+DUMP[DUMP.index('  mInputEditorInfo:'):],DUMP[:DUMP.index('  mInputEditorInfo:')]):
            c,f=self.make();f.dump=dump;self.assertEqual(self.synthetic(self.observe(c)),[])
    def test_historical_editor_block_alone_cannot_supply_focus(self):
        c,f=self.make();current=DUMP[DUMP.index('  mInputEditorInfo:'):]
        f.dump=DUMP[:DUMP.index('  mInputEditorInfo:')]+'  mHistoricalState:\n'+''.join('  '+line+'\n' for line in current.splitlines())
        self.assertEqual(self.synthetic(self.observe(c)),[])
    def test_inactive_keyboard_wrong_ime_unknown_view_and_private_activity_refused(self):
        for key,value in [('dump',DUMP.replace('mInputShown=true','mInputShown=false')),('ime','com.other.ime/.Keyboard'),('dump',DUMP.replace('MMEditText','SecretPasswordView')),('activity','com.tencent.mm/.plugin.wallet.PayUI'),('activity','com.tencent.mm/.plugin.account.LoginUI'),('activity','com.tencent.mm/.UnknownUI')]:
            c,f=self.make();setattr(f,key,value);self.assertEqual(self.synthetic(self.observe(c)),[],str(key))
    def test_existing_editable_or_password_ui_never_queries_ime(self):
        for fields in (dict(isEditable=True,isFocused=True),dict(isPassword=True)):
            c,f=self.make();f.root.update(fields);self.assertEqual(self.synthetic(self.observe(c)),[])
            self.assertFalse(any(call==['shell','dumpsys','input_method'] for call in f.calls))
    def test_helper_read_failure_keeps_old_behavior_no_hidden_input(self):
        c,f=self.make();f.fail_ime=True;self.assertEqual(self.synthetic(self.observe(c)),[])
        with self.assertRaises(ControllerError):c.execute('IME_FIXTURE',dict(kind='text',nodeId='ui-1',text='测试'))
        c._portal_input.assert_not_called()
    def test_qq_splash_container_is_allowed_for_observed_chat_editor(self):
        from ime_focus import DIRECT
        self.assertIn('com.tencent.mobileqq.activity.SplashActivity', DIRECT['com.tencent.mobileqq'])

    def test_launcher_and_global_search_require_explicit_nonprivate_hint(self):
        for activity in ('com.tencent.mm/.ui.LauncherUI','com.tencent.mm/.plugin.fts.ui.FTSMainUI','com.tencent.mm/.plugin.fts.ui.FTSSearchUI'):
            c,f=self.make();f.activity=activity
            self.assertEqual(len(self.synthetic(self.observe(c))),1)
            for hint in ('null','支付密码','银行卡金额','验证码','Unclassified field'):
                f.dump=DUMP.replace('hintText=搜索','hintText='+hint)
                self.assertEqual(self.synthetic(self.observe(c)),[],hint)
    def test_real_launcher_multiline_no_enter_done_is_plain_compose_not_chat_identity(self):
        c,f=self.make();f.activity='com.tencent.mm/.ui.LauncherUI'
        f.dump=DUMP.replace('inputType=0x1 imeOptions=0x10000000','inputType=0x24001 imeOptions=0x44000006').replace('hintText=搜索','hintText=null').replace('\n','\r\n')
        o=self.observe(c);nodes=self.synthetic(o)
        self.assertEqual(len(nodes),1)
        self.assertEqual(nodes[0]['imeEditorRole'],'plain')
        self.assertEqual(nodes[0]['imeOptions'],0x44000006)
        self.assertEqual(nodes[0]['imeInputType'],0x24001)
    def test_launcher_hintless_rule_requires_entire_positive_compose_combination(self):
        base=DUMP.replace('inputType=0x1 imeOptions=0x10000000','inputType=0x24001 imeOptions=0x44000006').replace('hintText=搜索','hintText=null')
        for dump in (base.replace('0x24001','0x1'),base.replace('0x44000006','0x6'),base.replace('0x44000006','0x44000004'),base.replace('hintText=null','hintText=支付密码'),base.replace('mInputShown=true','mInputShown=false'),base.replace('    hintText=null label=null\n','')):
            c,f=self.make();f.activity='com.tencent.mm/.ui.LauncherUI';f.dump=dump
            self.assertEqual(self.synthetic(self.observe(c)),[])
    def test_wrong_served_view_package_and_conflicting_current_state_rejected(self):
        for dump in (DUMP.replace('com.tencent.mm.ui.widget.MMEditText','com.tencent.mobileqq.widget.QQEditText'),DUMP.replace('mInputShown=true','mInputShown=true mInputShown=false'),DUMP.replace('mCurMethodId='+IME,'mCurMethodId=com.other/.IME')):
            c,f=self.make();f.dump=dump;self.assertEqual(self.synthetic(self.observe(c)),[])
    def test_focus_identity_activity_or_type_change_changes_fingerprint(self):
        c,f=self.make();before=self.observe(c)['fingerprint']
        f.dump=DUMP.replace('{abcd1234 ','{ffee1234 ')
        self.assertNotEqual(self.observe(c)['fingerprint'],before)
        f.dump=DUMP;f.activity='com.tencent.mm/.ui.chatting.ChattingUI'
        self.assertNotEqual(self.observe(c)['fingerprint'],before)
        f.activity=ACTIVITY;f.dump=DUMP.replace('inputType=0x1 imeOptions','inputType=0x41 imeOptions')
        self.assertNotEqual(self.observe(c)['fingerprint'],before)
    def test_type_changes_to_password_before_execute_prevent_portal_input(self):
        c,f=self.make();self.assertEqual(len(self.synthetic(self.observe(c))),1)
        f.dump=DUMP.replace('inputType=0x1 imeOptions','inputType=0x81 imeOptions')
        with self.assertRaises(ControllerError):c.execute('IME_FIXTURE',dict(kind='text',nodeId='ui-1',text='abc'))
        c._portal_input.assert_not_called()
    def test_portal_pre_dispatch_failure_does_not_use_legacy_fallback(self):
        c,f=self.make();c._portal_input.side_effect=ControllerError('PORTAL_AUTH_UNAVAILABLE','fixture');c._accessibility_input=Mock()
        with self.assertRaises(ControllerError) as error:c.execute('IME_FIXTURE',dict(kind='text',nodeId='ui-1',text='abc'))
        self.assertEqual(error.exception.code,'IME_FOCUS_UNAVAILABLE');c._accessibility_input.assert_not_called()
    def test_synthetic_editor_cannot_fallback_to_ascii_or_accessibility(self):
        c,f=self.make();c._portal_input.return_value=False;c._accessibility_input=Mock(return_value=True)
        with self.assertRaises(ControllerError):c.execute('IME_FIXTURE',dict(kind='text',nodeId='ui-1',text='abc'))
        c._accessibility_input.assert_not_called()
        self.assertFalse(any(call[:3]==['shell','input','text'] for call in f.calls))

if __name__=='__main__':unittest.main()
