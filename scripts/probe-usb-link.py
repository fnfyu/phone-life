"""Bounded read-only ADB identity probe. Never taps, types, resets, or installs."""
import argparse, datetime, json, re, subprocess, time
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--adb',required=True);p.add_argument('--serial',required=True);p.add_argument('--samples',type=int,default=12);p.add_argument('--report',required=True);a=p.parse_args()
if not Path(a.adb).is_absolute() or not re.fullmatch(r'[A-Za-z0-9_.:-]{1,128}',a.serial) or not 1<=a.samples<=60:raise SystemExit('Invalid bounded probe parameters')
def call(args):
 try:
  r=subprocess.run([a.adb,*args],capture_output=True,timeout=3)
  return r.returncode,r.stdout.decode('utf8','replace').strip()
 except subprocess.TimeoutExpired:return -1,''
def backend():
 code,text=call(['server-status']);m=re.search(r'^usb_backend:\s*(\w+)',text,re.M)
 return m.group(1) if code==0 and m else 'unknown'
start_backend=backend();samples=[];consecutive=0;loss_after_verified=False;seen=False
for i in range(a.samples):
 code,state=call(['-s',a.serial,'get-state']);verified=False
 if code==0 and state=='device':
  ac,aa=call(['-s',a.serial,'shell','getprop','ro.serialno']);bc,bb=call(['-s',a.serial,'shell','getprop','ro.boot.serialno']);verified=ac==0 and bc==0 and aa==a.serial and bb==a.serial
 if seen and not verified:loss_after_verified=True
 seen=seen or verified;consecutive=consecutive+1 if verified else 0
 samples.append({'at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'state':state if state in {'device','offline','unauthorized','recovery'} else 'timeout' if code==-1 else 'unavailable','identityMatch':verified})
 if i+1<a.samples:time.sleep(1)
end_backend=backend();healthy=consecutive>=5 and not loss_after_verified and start_backend==end_backend and start_backend!='unknown'
report={'backendBefore':start_backend,'backendAfter':end_backend,'samples':samples,'consecutiveVerified':consecutive,'lossAfterFirstVerified':loss_after_verified,'healthy':healthy,'phoneActions':0,'resets':0,'limitations':'Short link probe only; not long-term stability or UI acceptance.'}
Path(a.report).write_text(json.dumps(report,indent=2),encoding='utf8');print(json.dumps(report))
raise SystemExit(0 if healthy else 1)
