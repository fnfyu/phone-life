"""Audit local TGZ/ZIP delivery contents without extracting or printing secret values."""
import argparse, json, pathlib, re, tarfile, zipfile
p=argparse.ArgumentParser();p.add_argument('--tgz',required=True);p.add_argument('--zip',required=True);a=p.parse_args()
errors=[]; scanned=0
required={'package.json','lib/index.js','lib/server.js','lib/cli.js','web/index.html','web/app.js','start.cmd','controller/server.py','controller/android_controller.py','README.md','config.example.json','src/runtime.ts','scripts/install.ps1','assets/phone-life-voice-bridge.apk','android/voice-bridge/NOTICE-vosk.md','android/voice-bridge/LICENSE-APACHE-2.0.txt','android/voice-bridge/app/src/main/assets/vosk-model-small-cn-0.22.zip','android/voice-bridge/app/src/main/assets/THIRD_PARTY_NOTICES.txt','android/voice-bridge/app/src/main/assets/LICENSE-APACHE-2.0.txt'}
required.update({'runtime/node.exe','runtime/LICENSE','scripts/setup-reading.py','scripts/setup-reading.ps1','scripts/setup-asr.py','requirements-asr.txt','requirements-asr.lock.txt','controller/document_reader.py','voice-worker/worker.py','voice-worker/models.lock.json','voice-worker/requirements.txt','voice-worker/constraints.txt','voice-worker/vendor/seed-vc/LICENSE'})
required.update({'controller/semantic_input.py','controller/continuous_hearing.py','controller/ime_focus.py','src/hearing.ts','src/reading.ts','src/voice-studio.ts','android/voice-bridge/app/src/main/java/com/dsh/phonelife/voice/ContinuousHearingSession.java','android/voice-bridge/app/src/main/java/com/dsh/phonelife/voice/NotificationSourcePolicy.java'})
required.update({'src/cognitive-memory.ts','src/cognitive-types.ts','src/cognitive-rpc.ts','src/memory-embedding.ts','src/cognition-panel.tsx','controller/memory_embeddings.py','scripts/setup-memory.py','scripts/setup-memory.ps1','requirements-memory.txt','docs/cognitive-memory.md','lib/cognition.js','src/cognition-maintenance.ts','scripts/cognition-maintenance.mjs'})
required.update({'src/screen-types.ts','src/screen-target.ts','src/screen-geometry.ts','src/screen-perception.ts','src/screen-verification.ts','src/screen-panel.tsx','controller/screen_observation.py','controller/screen_target.py','controller/text_targets.py','scripts/setup-ocr.ps1','docs/screen-protocol.md','android/voice-bridge/app/src/main/java/com/dsh/phonelife/voice/UiActionSession.java','android/voice-bridge/app/src/main/java/com/dsh/phonelife/voice/UiAccessibility.java','android/voice-bridge/app/src/main/java/com/dsh/phonelife/voice/UiBridge.java','android/voice-bridge/app/src/main/java/com/dsh/phonelife/voice/UiDiagnosticActivity.java','android/voice-bridge/app/src/test/java/com/dsh/phonelife/voice/UiActionSessionTest.java'})
required.update({'tests/device-screen-acceptance.ts','android/voice-bridge/app/src/main/java/com/dsh/phonelife/voice/UiEvidenceScope.java','android/voice-bridge/app/src/test/java/com/dsh/phonelife/voice/UiEvidenceScopeTest.java'})
secret=re.compile(r'(?:(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)')
def audit(name,data):
 global scanned
 normalized=name.replace('\\','/')
 if '__pycache__' in normalized or normalized.endswith('.pyc') or '/docs/session/' in '/'+normalized or '/docs/private/' in '/'+normalized or '/.research/' in '/'+normalized or normalized.endswith('scripts/stage-host-rpc-fix.py') or pathlib.PurePosixPath(normalized).name.startswith('app.asar'):errors.append('forbidden delivery path: '+name)
 if re.search(r'(?:^|/)(?:\.venv[^/]*|\.toolchain|node_modules)(?:/|$)',normalized) or re.search(r'(?:^|/)voice-worker/(?:models|downloads|jobs|fixtures)(?:/|$)',normalized) or normalized.endswith(('voice-worker/installed-code.json','voice-worker/installed-models.json','voice-worker/last-diagnostic.log','voice-worker/gpu.lock')):errors.append('local processor data: '+name)
 if normalized.endswith(('.sqlite','.sqlite-wal','.sqlite-shm')) or pathlib.PurePosixPath(normalized).name=='.env':errors.append('private data file: '+name)
 max_bytes=240*1024*1024 if 'artifacts/' in normalized and normalized.endswith('.tgz') else 120*1024*1024 if normalized.endswith(('assets/phone-life-voice-bridge.apk','runtime/node.exe')) else 50*1024*1024
 if len(data)>max_bytes:errors.append('oversize file: '+name)
 if normalized.endswith(('.ts','.tsx','.js','.mjs','.py','.json','.md','.ps1','.yaml','.yml')):
  scanned+=1
  try:text=data.decode('utf-8-sig')
  except UnicodeDecodeError:errors.append('non UTF-8 text: '+name);return
  if secret.search(text):errors.append('potential credential/private key in '+name)
with tarfile.open(a.tgz,'r:gz') as t:
 names=set()
 for m in t.getmembers():
  if not m.isfile():continue
  name=m.name.removeprefix('package/');names.add(name);audit(name,t.extractfile(m).read())
 errors.extend('TGZ missing: '+n for n in sorted(required-names))
with zipfile.ZipFile(a.zip) as z:
 for name in z.namelist():
  if not name.endswith('/'):audit(name,z.read(name))
 if not any(n.endswith('pnpm-lock.yaml') for n in z.namelist()):errors.append('source ZIP missing dependency lock')
 zip_names={n.replace('\\','/') for n in z.namelist()}
 errors.extend('source ZIP missing: '+n for n in sorted(required) if not any(p==n or p.endswith('/'+n) for p in zip_names))
print(json.dumps({'ok':not errors,'textFilesScanned':scanned,'findings':errors,'limitations':'Pattern scan is not an exhaustive credential detector.'},ensure_ascii=False,indent=2))
raise SystemExit(1 if errors else 0)
