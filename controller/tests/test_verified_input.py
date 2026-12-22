"""Hardware-free tests compile the production Java module against a fake editor port.
No Android/ADB/Gradle/network; callers and tests cross the same module interface.
"""
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / 'android/voice-bridge/app/src/main/java/com/dsh/phonelife/voice/VerifiedInputSession.java'
HARNESS = r'''
package com.dsh.phonelife.voice;
import java.util.*;
public final class VerifiedInputHarness {
  static void check(boolean yes,String why) { if(!yes) throw new AssertionError(why); }
  static final String PKG="com.tencent.mm";
  static final class Clock implements VerifiedInputSession.Clock { long now=100; public long now(){return now;} }
  static final class Editor implements VerifiedInputSession.Port {
    Clock clock; VerifiedInputSession owner;
    boolean selected=true,connected=true,active=true,unlocked=true,partial=false,nullText=false;
    boolean ack=true,throwsCommit=false,hideAfter=false,changeAfter=false;
    String pkg=PKG,hints="",text=""; int type=1,start=0,end=0,reads=0,commits=0; long readDelay=0;
    Object identity=new Object();
    Runnable commitHook,readHook;boolean stateFailsAfter=false;
    String beforeOverride,afterOverride;
    int offset=0,partialEnd=-1;
    void onRead(){if(readHook!=null){Runnable once=readHook;readHook=null;once.run();}}
    Editor(Clock clock){this.clock=clock;}
    public VerifiedInputSession.State state(){return new VerifiedInputSession.State(selected,connected,active,unlocked,pkg,type,hints,identity);}
    public VerifiedInputSession.Extract extract(){reads++;clock.now+=readDelay;return nullText?null:new VerifiedInputSession.Extract(text,0,partial?0:-1,-1,start,end);}
    public String before(int max){reads++;return text.substring(0,start);}
    public String after(int max){reads++;return text.substring(end);}
    public String selectedText(){reads++;return text.substring(start,end);}
    public boolean commit(String value){commits++;if(throwsCommit)throw new IllegalStateException("fixture");text=value;start=end=value.length();if(hideAfter)nullText=true;if(changeAfter)owner.invalidate();return ack;}
  }
  static final class Fixture {
    Clock clock=new Clock();Editor editor=new Editor(clock);VerifiedInputSession module=new VerifiedInputSession(editor,clock);
    Fixture(){editor.owner=module;}
    VerifiedInputSession.Ticket ticket(){return new VerifiedInputSession.Ticket(clock.now+2000);}
    VerifiedInputSession.Reply probe(){return module.probe(PKG,ticket());}
    VerifiedInputSession.Reply compose(VerifiedInputSession.Reply proof,String id,String text){return module.compose(PKG,proof.snapshotId,id,text,ticket());}
  }
  static String id(){return UUID.randomUUID().toString();}
  public static void main(String[] args) {
    String which=args[0];
    if(which.equals("probe")) {
      Fixture f=new Fixture();VerifiedInputSession.Reply ready=f.probe();
      check(ready.status.equals("ready") && ready.complete && ready.draft.equals("") && ready.snapshotId!=null && ready.sessionId!=null,"empty is proven, not inferred");
      check(f.editor.reads>=4 && f.editor.commits==0,"explicit complete extraction and prefix/suffix verification");
      for(int type:new int[]{0,2,3,0x81,0x91,0xe1,0x12,0x21,0xd1}){
        f=new Fixture();f.editor.type=type;check(f.probe().status.equals("private-editor-refused") && f.editor.reads==0,"private InputType before text read");
      }
      f=new Fixture();f.editor.hints="password";check(f.probe().status.equals("private-editor-refused")&&f.editor.reads==0,"private hints before text read");
      f=new Fixture();f.editor.selected=false;check(f.probe().status.equals("ime-not-selected")&&f.editor.reads==0,"no switching");
      f=new Fixture();f.editor.pkg="other";check(f.probe().status.equals("needs-focus")&&f.editor.reads==0,"exact package");
      f=new Fixture();f.editor.partial=true;check(f.probe().status.equals("draft-unavailable"),"partial is not empty");
      f=new Fixture();f.editor.nullText=true;check(f.probe().status.equals("draft-unavailable"),"null is not empty");
      f=new Fixture();f.editor.text="验证码123456";f.editor.start=f.editor.end=f.editor.text.length();VerifiedInputSession.Reply secret=f.probe();
      check(secret.status.equals("private-editor-refused")&&secret.draft==null,"credential draft never exported");
    } else if(which.equals("compose")) {
      for(String pkg:new String[]{PKG,"com.tencent.mobileqq"}) {
        Fixture f=new Fixture();f.editor.pkg=pkg;
        VerifiedInputSession.Reply proof=f.module.probe(pkg,f.ticket());
        VerifiedInputSession.Reply result=f.module.compose(pkg,proof.snapshotId,id(),"你好 world",f.ticket());
        check(result.status.equals("text-visible") && result.verified && result.inputAcknowledged && result.textAttempted && result.postObservationAvailable,"one acknowledged exact readback");
        check(f.editor.commits==1 && f.editor.text.equals("你好 world"),"one commit only");
      }
      Fixture f=new Fixture();f.editor.text="already here";f.editor.start=f.editor.end=12;
      VerifiedInputSession.Reply result=f.compose(f.probe(),id(),"already here");
      check(result.status.equals("already-present")&&result.verified&&result.postObservationAvailable&&!result.textAttempted&&!result.inputAcknowledged&&result.phase.equals("not-dispatched")&&f.editor.commits==0,"whole draft already present, never sent");
      f=new Fixture();f.editor.text="other draft";f.editor.start=f.editor.end=11;
      result=f.compose(f.probe(),id(),"new");check(result.status.equals("draft-conflict")&&f.editor.commits==0&&result.draft==null,"never clear unknown draft");
      for(String bad:new String[]{"","a\nb","a\u0000b","123456","password: hi"}) {
        f=new Fixture();VerifiedInputSession.Reply proof=f.probe();int reads=f.editor.reads;
        result=f.compose(proof,id(),bad);check(!result.textAttempted&&f.editor.commits==0&&f.editor.reads==reads,"invalid or credential payload before draft read");
      }
    } else throw new AssertionError("unknown case: "+which);
    System.out.println(which+" passed");
  }
}
'''


class VerifiedInputJavaTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        javac, java = shutil.which('javac'), shutil.which('java')
        if not javac or not java:
            raise unittest.SkipTest('standalone JDK unavailable')
        cls.java = java
        cls.temp = tempfile.TemporaryDirectory(prefix='verified-input-java-')
        cls.addClassCleanup(cls.temp.cleanup)
        cls.target = Path(cls.temp.name)
        harness = cls.target / 'VerifiedInputHarness.java'
        harness.write_text(HARNESS, encoding='utf-8')
        compiled = subprocess.run([javac, '--release', '11', '-encoding', 'UTF-8', '-d', str(cls.target), str(SOURCE), str(harness)], capture_output=True, text=True, timeout=30)
        if compiled.returncode:
            raise AssertionError('Production module compilation failed:\n' + compiled.stderr)

    def run_case(self, case):
        result = subprocess.run([self.java, '-cp', str(self.target), 'com.dsh.phonelife.voice.VerifiedInputHarness', case], capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(case + ' passed', result.stdout)

    def test_complete_probe_and_privacy_before_read(self):
        self.run_case('probe')

    def test_one_shot_compose_conflict_and_already_present(self):
        self.run_case('compose')


if __name__ == '__main__':
    unittest.main()
