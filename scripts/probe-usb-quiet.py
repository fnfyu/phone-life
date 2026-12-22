"""Explicit one-shot diagnostic: suspend host polling, keep native collection intact.
No taps/text/install/reset; always restore the original config if no owner edit intervened.
"""
import argparse,json,sqlite3,subprocess,sys,time
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--data-dir',required=True);p.add_argument('--adb',required=True);p.add_argument('--serial',required=True);p.add_argument('--report',required=True);a=p.parse_args()
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'controller'))
from android_controller import Controller,Adb,ControllerError
root=Path(a.data_dir);db=sqlite3.connect(root/'phone-life.sqlite',timeout=5);report={'phoneActions':0,'adbResets':0,'nativeNotificationConfigChanged':False,'systemSettingsChanged':False};disabled=None;original=None
try:
 db.execute('BEGIN IMMEDIATE');mode=json.loads(db.execute("SELECT value FROM kv WHERE key='mode'").fetchone()[0]);original=db.execute("SELECT value FROM kv WHERE key='config'").fetchone()[0];cfg=json.loads(original)
 if mode!='paused' or cfg['serial']!=a.serial or db.execute('SELECT COUNT(*) FROM reservations').fetchone()[0]:raise RuntimeError('Paused matching device with no model reservation required')
 disabled={**cfg,'allowNotificationAwareness':False};db.execute("UPDATE kv SET value=? WHERE key='config'",(json.dumps(disabled,ensure_ascii=False),));db.commit();report['hostPollingTemporarilyPaused']=True
 # Existing notice RPC has12s timeout; allow it to finish without starting a new one.
 time.sleep(13)
 subprocess.run([a.adb,'-s',a.serial,'wait-for-device'],capture_output=True,timeout=45,check=True)
 errors=[]
 def runner(argv,**kwargs):
  r=subprocess.run(argv,**kwargs)
  if r.returncode:
   text=r.stderr.decode('utf8','replace').lower();labels=[x for x in ['offline','not found','closed','protocol fault','permission denied'] if x in text]
   errors.append({'command':argv[3:6],'returnCode':r.returncode,'errorClass':labels or ['other']})
  return r
 c=Controller(Adb(a.adb,runner=runner));c.ensure(a.serial)
 identities=[c.adb.text(a.serial,['shell','getprop',k]).strip() for k in ['ro.serialno','ro.boot.serialno']]
 report['identityMatches']=identities==[a.serial,a.serial]
 if not report['identityMatches']:raise RuntimeError('Identity not established; no UI read')
 o=c.observe(a.serial,True);report.update(ok=True,package=o['package'],uiSource=o.get('uiSource'),sensitive=o.get('sensitive',False),hasScreenshot=bool(o.get('screenshot')),observationElapsedMs=o.get('observationElapsedMs'),errors=errors)
except Exception as e:
 report.update(ok=False,errorCode=getattr(e,'code',type(e).__name__),errors=locals().get('errors',[]));db.rollback()
finally:
 if disabled is not None:
  db.execute('BEGIN IMMEDIATE');current=json.loads(db.execute("SELECT value FROM kv WHERE key='config'").fetchone()[0])
  if current==disabled:db.execute("UPDATE kv SET value=? WHERE key='config'",(original,));report['originalHostConfigRestored']=True
  else:report['originalHostConfigRestored']=False;report['ownerChangedConfig']=True
  db.commit()
 db.close();Path(a.report).write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8');print(json.dumps(report,ensure_ascii=False))
raise SystemExit(0 if report.get('ok') else 1)
