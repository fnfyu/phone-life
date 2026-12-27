import { mkdir, cp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
if(process.platform!=='win32')throw new Error('Voice bridge release packaging currently requires Windows PowerShell and the local Android toolchain');
await mkdir('runtime',{recursive:true});
if(resolve(process.execPath)!==resolve('runtime/node.exe')){
 await cp(process.execPath,'runtime/node.exe');
 await cp(join(dirname(process.execPath),'LICENSE'),'runtime/LICENSE');
}
if(process.argv.includes('--host-only')){const apk=await readFile('assets/phone-life-voice-bridge.apk');if(apk.length<1024||apk.subarray(0,2).toString()!=='PK')throw new Error('Host-only packaging requires an existing built APK');console.log('Explicit host-only release: reuse existing phone APK; no Android build or install.');}
else execFileSync(process.env.PHONE_LIFE_POWERSHELL??'powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File','scripts/build-voice-bridge.ps1'],{stdio:'inherit'});
execFileSync(process.execPath,['scripts/build.mjs'],{stdio:'inherit'});
await mkdir('artifacts',{recursive:true});
const pnpm=process.env.PHONE_LIFE_PNPM_SCRIPT;
if(pnpm)execFileSync(process.execPath,[pnpm,'pack','--pack-destination','artifacts'],{stdio:'inherit'});else execFileSync(process.platform==='win32'?'pnpm.cmd':'pnpm',['pack','--pack-destination','artifacts'],{stdio:'inherit',shell:process.platform==='win32'});
const pkg=JSON.parse(await readFile('package.json','utf8'));const folder=join('release',`dsh-phone-life-${pkg.version}`);const absolute=resolve(folder);if(dirname(absolute)!==resolve('release')||!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$/.test(pkg.version))throw new Error('Unsafe release staging target');console.log('Recreate verified release staging directory:',absolute);await rm(absolute,{recursive:true,force:true});await mkdir(absolute,{recursive:true});
for(const name of ['src','lib','web','electron','runtime','controller','scripts','docs','tests','android','assets','package.json','pnpm-lock.yaml','pnpm-workspace.yaml','tsconfig.json','start.cmd','stop.cmd','config.example.json','README.md','.gitignore','.npmignore'])await cp(name,join(folder,name),{recursive:true,filter:s=>!s.includes('__pycache__')&&!s.endsWith('.pyc')&&!s.endsWith('.tsbuildinfo')&&!s.replaceAll('\\','/').includes('docs/session')&&!s.replaceAll('\\','/').includes('docs/private')&&!s.replaceAll('\\','/').endsWith('scripts/stage-host-rpc-fix.py')&&!s.replaceAll('\\','/').includes('android/voice-bridge/app/build/')&&!s.replaceAll('\\','/').includes('android/voice-bridge/build/')&&!s.replaceAll('\\','/').includes('android/voice-bridge/.gradle/')&&!s.replaceAll('\\','/').endsWith('android/voice-bridge/local.properties')});
// Ship the optional local processors as source, never their downloaded models,
// private job audio, fixture outputs, diagnostics, or virtual environments.
await mkdir(join(folder,'voice-worker','vendor'),{recursive:true});
for(const name of ['worker.py','models.lock.json','requirements.txt','constraints.txt','README.md'])await cp(join('voice-worker',name),join(folder,'voice-worker',name));
await cp('voice-worker/vendor/seed-vc',join(folder,'voice-worker/vendor/seed-vc'),{recursive:true,filter:s=>!s.includes('__pycache__')&&!s.split(/[\\/]/).includes('.git')&&(!/\.[^\\/]+$/.test(s)||/\.(?:py|yml|yaml|json)$/.test(s)||s.endsWith('LICENSE'))});
for(const name of ['requirements-asr.txt','requirements-asr.lock.txt','requirements-memory.txt'])await cp(name,join(folder,name));
const artifact=`dsh-phone-life-${pkg.version}.tgz`;await mkdir(join(folder,'artifacts'),{recursive:true});await cp(join('artifacts',artifact),join(folder,'artifacts',artifact));
if(process.platform==='win32'){execFileSync(process.env.PHONE_LIFE_POWERSHELL??'powershell.exe',['-NoProfile','-Command',`$ErrorActionPreference='Stop'; Compress-Archive -Path '${folder.replaceAll("'","''")}\\*' -DestinationPath 'release\\dsh-phone-life-${pkg.version}.zip' -Force`],{stdio:'inherit'});}else throw new Error('ZIP packaging currently requires Windows PowerShell');
console.log(`Source and prebuilt distribution: release/dsh-phone-life-${pkg.version}.zip`);
