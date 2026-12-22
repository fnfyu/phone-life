import base64
import os
import shlex
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from android_controller import Adb, ControllerError
from personal_assets import handle_assets

class Fixture:
 def __init__(self):self.calls=[];self.adb=self;self.output='Inserted row content://media/external/file/123'
 def ensure(self,s):pass
 def require_unlocked(self,s):pass
 def run(self,s,args,**kwargs):self.calls.append(args);return b'fixture-image'
 def text(self,s,args,**kwargs):
  self.calls.append(args)
  if 'readlink' in args:return '/storage/emulated/0'+args[-1][len('/sdcard'):]
  return self.output

class PersonalAssetsTests(unittest.TestCase):
 def test_discovery_prioritizes_own_phone_collection_deduplicates_and_does_not_read_contents(self):
  c=Fixture();path='/sdcard/Download/PhoneLife/12345678-1234-1234-1234-123456789abc.png';c.output='\n'.join([path,path,'/data/private.png','/sdcard/Download/../private.png'])
  result=handle_assets(c,'SERIAL','asset-list-phone',{},ControllerError)
  self.assertEqual([x['phonePath'] for x in result['items']],[path]);self.assertFalse(result['contentRead']);self.assertTrue(result['bounded'])
  self.assertIn('find /sdcard/Download/PhoneLife /sdcard/Pictures',c.calls[0][-1]);self.assertIn('head -c 32768',c.calls[0][-1]);self.assertFalse(any('cat' in call for call in c.calls))
 def test_only_selected_public_paths_are_read_and_resolved_before_cat(self):
  c=Fixture();r=handle_assets(c,'SERIAL','asset-read-phone',{'phonePath':'/sdcard/Pictures/QQ/my picture.png'},ControllerError)
  self.assertEqual(base64.b64decode(r['data']),b'fixture-image');script=c.calls[0][-1]
  self.assertIn('readlink -f',script);self.assertIn('case "$resolved"',script);self.assertIn('exec cat "$resolved"',script)
  for path in ['/data/data/private.png','/sdcard/Download/../private.png','/sdcard/Pictures/a.apk','/sdcard/Pictures/a.png\ncmd']:
   with self.subTest(path=path),self.assertRaises(ControllerError):handle_assets(c,'SERIAL','asset-read-phone',{'phonePath':path},ControllerError)
 def test_share_prepares_target_surface_never_claims_recipient_delivery(self):
  with tempfile.TemporaryDirectory() as root,patch.dict(os.environ,{'PHONE_LIFE_ASSET_ROOT':root}):
   name='12345678-1234-1234-1234-123456789abc.txt';Path(root,name).write_text('public fixture',encoding='utf8');c=Fixture()
   result=handle_assets(c,'SERIAL','asset-share',{'filename':name,'target':'wechat','mime':'text/plain'},ControllerError)
   self.assertFalse(result['sent']);self.assertTrue(result['recipientSelectionRequired']);self.assertIn('com.tencent.mm',c.calls[-1]);self.assertFalse(any('input' in call for call in c.calls))
   with self.assertRaises(ControllerError):handle_assets(c,'SERIAL','asset-share',{'filename':'../phone-life.sqlite','target':'wechat','mime':'text/plain'},ControllerError)
 def test_android_content_insert_can_be_silent_but_followup_index_query_proves_uri(self):
  class QuietInsert(Fixture):
   def __init__(self):super().__init__();self.queries=0
   def text(self,s,args,**kwargs):
    self.calls.append(args)
    if 'readlink' in args:return '/storage/emulated/0'+args[-1][len('/sdcard'):]
    if 'query' in args:
     self.queries+=1
     return 'No result found.' if self.queries==1 else 'Row: 0 _id=321, _display_name=fixture, mime_type=text/plain'
    return ''
  with tempfile.TemporaryDirectory() as root,patch.dict(os.environ,{'PHONE_LIFE_ASSET_ROOT':root}):
   name='12345678-1234-1234-1234-123456789abc.txt';Path(root,name).write_text('fixture');c=QuietInsert()
   result=handle_assets(c,'SERIAL','asset-share',{'filename':name,'target':'wechat','mime':'text/plain'},ControllerError)
   self.assertTrue(result['prepared']);self.assertFalse(result['sent']);self.assertIn('content://media/external/file/321',c.calls[-1]);self.assertEqual(sum('insert' in call for call in c.calls),1)
 def test_unconfirmed_media_uri_does_not_open_send_surface_or_retry(self):
  with tempfile.TemporaryDirectory() as root,patch.dict(os.environ,{'PHONE_LIFE_ASSET_ROOT':root}):
   name='12345678-1234-1234-1234-123456789abc.txt';Path(root,name).write_text('fixture');c=Fixture();c.output='unverified'
   with self.assertRaises(ControllerError):handle_assets(c,'SERIAL','asset-share',{'filename':name,'target':'qq','mime':'text/plain'},ControllerError)
   self.assertEqual(sum(call[0]=='push' for call in c.calls),1);self.assertFalse(any('start' in call for call in c.calls))
 def test_recovered_exec_out_keeps_nested_compound_script_as_one_argument(self):
  calls=[]
  def runner(argv,**kwargs):
   calls.append(argv)
   return subprocess.CompletedProcess(argv,0,b'SERIAL\n' if 'getprop' in argv else b'ok',b'')
  adb=Adb(runner=runner);adb._transports['SERIAL']='6';script='if [ -f /sdcard/Pictures/a.png ]; then exec cat /sdcard/Pictures/a.png; fi'
  adb.run('SERIAL',['exec-out','sh','-c',script]);outer=calls[-1][-1]
  self.assertIn('getprop ro.serialno',outer);self.assertEqual(shlex.split(outer.split('\nexec ',1)[1]),['sh','-c',script]);self.assertEqual(sum('exec-out' in call for call in calls),1)

if __name__=='__main__':unittest.main()
