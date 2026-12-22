// Explicit physical self-test fixtures; never a representation of lived experience.
import {DatabaseSync} from 'node:sqlite';
import {join,resolve} from 'node:path';
import {readFileSync,writeFileSync} from 'node:fs';
import {Store} from '../src/store.js';
import {AssetLibrary} from '../src/assets.js';
import {Controller} from '../src/controller.js';
const directory=process.argv[2];const png=process.argv[3];
if(!directory||!png||process.argv[4]!=='--create-self-test-fixtures')throw new Error('Explicit data directory, fixture PNG and confirmation required');
const check=new DatabaseSync(join(directory,'phone-life.sqlite'),{readOnly:true});
const mode=JSON.parse((check.prepare("SELECT value FROM kv WHERE key='mode'").get() as any)?.value??'"stopped"');
const reservations=(check.prepare('SELECT count(*) AS n FROM reservations').get() as any).n;check.close();
if(mode==='running'||reservations)throw new Error('Pause the real companion and finish active model requests first');
const store=new Store(directory);const assets=new AssetLibrary(store);const c=store.config();
const device=new Controller(()=>c,undefined,assets.root);
try{
 if(!c.dataConsent||!c.dedicatedDeviceConfirmed||!c.allowVoice)throw new Error('Existing device/data/voice consent required');
 const file=assets.add({title:'验收样本：公开测试文件（非生活记忆）',filename:'test.txt',data:Buffer.from('Phone Life multimedia acceptance fixture. This file is intentionally public and contains no private memory.\n'),origin:'acceptance-fixture-not-lived-experience',shareable:true});
 const image=assets.add({title:'验收样本：OK表情图片',filename:'test.png',data:readFileSync(png),kind:'sticker',tags:['acceptance','OK'],origin:'acceptance-fixture-not-lived-experience',shareable:true});
 const speech=await device.synthesizeAsset('你好，这是离线语音文件测试。');
 const audio=assets.add({title:'验收样本：离线合成语音文件',filename:speech.filename,data:Buffer.from(speech.data,'base64'),kind:'audio',origin:'offline-tts-acceptance; not a voice bubble',shareable:true});
 const result={at:new Date().toISOString(),fixtures:[file,image,audio].map(({filename,sha256,...a})=>a),rawRecordedAudio:false,voiceBubble:false,messagesSent:0};
 writeFileSync(resolve('artifacts/phone-0.4.0-personal-assets.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
}finally{device.abort();store.close();}
