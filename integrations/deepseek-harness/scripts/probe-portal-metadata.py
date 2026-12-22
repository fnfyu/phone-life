"""Read only Portal tree metadata/geometry; never print or persist UI text or screenshots."""
import hashlib, json, re, sqlite3, sys
from collections import Counter
from pathlib import Path
sys.path.insert(0,str(Path.home()/'.dsh/profiles/desktop/node_modules/dsh-phone-life/controller'))
from android_controller import Adb, Controller, ControllerError
db_file = (Path.home()/'.dsh/phone-life/phone-life.sqlite').as_posix()
with sqlite3.connect(f'file:{db_file}?mode=ro', uri=True) as db:
    c=json.loads(db.execute("SELECT value FROM kv WHERE key='config'").fetchone()[0])
adb=Adb(c['adbPath']); controller=Controller(adb);serial=c['serial']
expected=controller._allowed_foreground(serial,set(c['denyApps']+c['sensitiveApps']),set())
raw=adb.text(serial,['shell','content','query','--uri','content://com.mobilerun.portal/state_full?filter=false'],timeout=4)
match=re.fullmatch(r'\s*(?:Row:\s*0\s+result=)?(\{.*\})\s*',raw,re.S)
report=dict(expectedPackage=expected,bytes=len(raw.encode()),sha256=hashlib.sha256(raw.encode()).hexdigest(),envelopeMatched=bool(match))
if match:
    envelope=json.loads(match.group(1));state=envelope.get('result');state=json.loads(state) if isinstance(state,str) else state
    report['status']=envelope.get('status');report['phonePackage']=(state.get('phone_state') or {}).get('packageName')
    tree=state.get('a11y_tree');stack=list(tree) if isinstance(tree,list) else [tree] if isinstance(tree,dict) else []
    packages=Counter();inverted=[];nodes=unknown=passwords=0
    while stack and nodes<10000:
        item=stack.pop();nodes+=1;packages[item.get('packageName')]+=1
        unknown+=type(item.get('isPassword')) is not bool;passwords+=item.get('isPassword') is True
        bounds=item.get('boundsInScreen') or {};rect=[bounds.get(k) for k in ('left','top','right','bottom')]
        if all(type(v) is int for v in rect) and (rect[2]<rect[0] or rect[3]<rect[1]):inverted.append(dict(package=item.get('packageName'),className=item.get('className'),bounds=rect,clickable=item.get('isClickable'),editable=item.get('isEditable'),focused=item.get('isFocused')))
        stack.extend(item.get('children') or [])
    report.update(nodes=nodes,packages=dict(packages),invertedCount=len(inverted),invertedExamples=inverted[:6],unknownPasswordFlags=unknown,passwordNodes=passwords)
report['foregroundAfter']=controller._allowed_foreground(serial,set(c['denyApps']+c['sensitiveApps']),set())
report.update(inputActions=0,screenshots=False)
Path('artifacts/portal-geometry-probe.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(report,ensure_ascii=False,indent=2))
