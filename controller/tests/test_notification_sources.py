"""Notification source selection/redaction through public seams; no phone access."""
import copy
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bridge_protocol import validate_bridge_result

ROOT = Path(__file__).resolve().parents[2]
JAVA = ROOT / 'android/voice-bridge/app/src/main/java/com/dsh/phonelife/voice'
STAMP = '2026-10-16T10:00:00Z'
STREAM = '12345678-1234-1234-1234-123456789abc'


def result(package='com.example.mail'):
    event = dict(seq=1, package=package, keyHash='a'*64, title='Mail', text='ordinary message', postedAt=STAMP, observedAt=STAMP, redacted=False, coalesced=False)
    return dict(status='completed', events=[event], nextSeq=1, oldestSeq=1, lastSeq=1, gap=False, cursorAhead=False, streamId=STREAM, enabled=True, listenerGranted=True, notificationsPackages='all')


class NotificationProtocolTests(unittest.TestCase):
    def test_all_and_explicit_sources_are_returned_as_data_never_commands(self):
        request = {'after': 0, 'limit': 50, 'notificationsPackages': 'all'}
        out = validate_bridge_result('bridge-notifications', result(), request)
        self.assertEqual(out['events'][0]['package'], 'com.example.mail')
        self.assertEqual(out['notificationsPackages'], 'all')
        limited = result(); limited['notificationsPackages'] = ['com.example.mail']
        self.assertEqual(validate_bridge_result('bridge-notifications', limited, {'after': 0, 'limit': 50})['notificationsPackages'], ['com.example.mail'])
        for package in ('com.android.systemui', 'com.dsh.phonelife.voice', 'com.android.settings'):
            with self.subTest(package=package), self.assertRaises(ValueError):
                validate_bridge_result('bridge-notifications', result(package), request)
        limited['notificationsPackages'] = ['com.tencent.mm']
        with self.assertRaises(ValueError): validate_bridge_result('bridge-notifications', limited, request)

    def test_all_mode_still_redacts_credentials(self):
        data = result(); data['events'][0].update(title='验证码', text='登录 123456')
        out = validate_bridge_result('bridge-notifications', data, {'after': 0, 'limit': 50})
        self.assertTrue(out['events'][0]['redacted'])
        self.assertEqual(out['events'][0]['text'], '')


class NotificationSourceJavaTests(unittest.TestCase):
    @unittest.skipUnless(shutil.which('java') and shutil.which('javac'), 'JDK unavailable')
    def test_configurable_policy_has_compatible_defaults_and_secret_exclusions(self):
        harness = r'''
package com.dsh.phonelife.voice;
import java.util.*;
public final class NotificationHarness {
  static void check(boolean value,String why){if(!value)throw new AssertionError(why);}
  public static void main(String[] args){
    NotificationSourcePolicy defaults=NotificationSourcePolicy.defaults();
    check(defaults.accepts("com.tencent.mm","com.dsh.phonelife.voice"),"WeChat compatibility");
    check(!defaults.accepts("com.example.mail","com.dsh.phonelife.voice"),"no silent broadened default");
    NotificationSourcePolicy all=new NotificationSourcePolicy(true,Collections.emptyList());
    check(all.accepts("com.example.mail","com.dsh.phonelife.voice"),"all mode supports third party sources");
    check(!all.accepts("com.dsh.phonelife.voice","com.dsh.phonelife.voice"),"exclude own notifications");
    check(!all.accepts("com.android.systemui","com.dsh.phonelife.voice"),"exclude system secrets");
    NotificationSourcePolicy chosen=new NotificationSourcePolicy(false,Arrays.asList("com.example.mail"));
    check(chosen.accepts("com.example.mail","self.package")&&!chosen.accepts("com.tencent.mm","self.package"),"explicit package selection");
    try{new NotificationSourcePolicy(false,Arrays.asList("../secret"));throw new AssertionError("invalid accepted");}catch(IllegalArgumentException expected){}
    try{new NotificationSourcePolicy(false,Collections.nCopies(65,"com.example.app"));throw new AssertionError("unbounded accepted");}catch(IllegalArgumentException expected){}
    System.out.println("notification policy checks passed");
  }
}
'''
        with tempfile.TemporaryDirectory(prefix='notifications-java-') as folder:
            path = Path(folder); source = path / 'NotificationHarness.java'; source.write_text(harness, encoding='utf-8')
            compiled = subprocess.run([shutil.which('javac'), '--release', '11', '-encoding', 'UTF-8', '-d', folder, str(JAVA / 'NotificationSourcePolicy.java'), str(source)], capture_output=True, text=True, timeout=20)
            self.assertEqual(compiled.returncode, 0, compiled.stderr)
            run = subprocess.run([shutil.which('java'), '-cp', folder, 'com.dsh.phonelife.voice.NotificationHarness'], capture_output=True, text=True, timeout=10)
            self.assertEqual(run.returncode, 0, run.stderr)
            self.assertIn('notification policy checks passed', run.stdout)


if __name__ == '__main__': unittest.main()
