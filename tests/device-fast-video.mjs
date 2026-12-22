import {homedir} from 'node:os';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {resolve,join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {Store} from '../src/store.ts';
import {Controller} from '../src/controller.ts';
import {SubscriptionModel} from '../src/subscription-model.ts';
import {Runtime} from '../src/runtime.ts';
import {traced} from '../src/execution-trace.ts';
import {validateScreenshot} from '../src/vision-model.ts';

const directory=resolve('test-results/fast-video-live');fs.mkdirSync(directory,{recursive:true});
if(fs.existsSync('.env'))process.loadEnvFile('.env');
const primaryDirectory=(process.env.PHONE_LIFE_HOME||join(homedir(),'.phone-life')),primary=new DatabaseSync(primaryDirectory+'/phone-life.sqlite');primary.exec('PRAGMA busy_timeout=5000');
const get=key=>{const row=primary.prepare('SELECT value FROM kv WHERE key=?').get(key);return row?JSON.parse(row.value):undefined;};
assert.equal(get('mode'),'paused');const controlId=primary.prepare("SELECT MAX(id) id FROM events WHERE kind='runtime-control'").get().id;
const db=new DatabaseSync(':memory:');for(const row of primary.prepare("SELECT sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY type DESC").all())db.exec(row.sql);
const store=Object.assign(Object.create(Store.prototype),{db,directory}),config=get('config');assert.ok(config.serial);
store.saveConfig({...config,allowInternalAudio:false});store.set('subscriptionConfig',get('subscriptionConfig'));store.set('modelInputAuditEnabled',true);store.set('mode','paused');
const ledger=Object.assign(Object.create(Store.prototype),{db:primary,directory:primaryDirectory});
const device=new Controller(()=>store.config()),model=new SubscriptionModel(store),runtime=new Runtime(store,device,model),abort=new AbortController();
const guard=setInterval(()=>{if(get('mode')!=='paused'||primary.prepare("SELECT MAX(id) id FROM events WHERE kind='runtime-control'").get().id!==controlId)abort.abort(new Error('Primary control changed'));},200);
const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(300000)]),calls=[],transitions=[];
const adb=args=>execFileSync(config.adbPath,['-s',config.serial,...args],{windowsHide:true,timeout:15000}).toString();
const open=mode=>{const response=adb(['shell','am','start','-W','-f','0x10018000','-n','com.dsh.phonelife.voice/.UiDiagnosticActivity','--es','viewMode',mode]);assert.ok(!response.includes('Activity not started'),response);transitions.push({mode,at:new Date().toISOString()});};
const original=model.generate.bind(model);
model.generate=async input=>{assert.equal(get('mode'),'paused');const c=ledger.config(),reservation=ledger.reserve(Buffer.byteLength(input.prompt)+(input.frames?.length??0)*16000+1024,input.maxOutputTokens,c),started=performance.now();try{const reply=await original(input);ledger.settle(reservation,reply.inputTokens,reply.outputTokens,reply.usageKnown,c);calls.push({elapsedMs:performance.now()-started,inputTokens:reply.inputTokens,outputTokens:reply.outputTokens,reply:reply.text});return reply;}catch(error){ledger.settle(reservation,error.usage?.inputTokens??0,error.usage?.outputTokens??0,error.usage?.usageKnown===true,c);throw error;}};
const sourceHashes=Object.fromEntries(['src/runtime.ts','src/media.ts','src/controller.ts','src/model.ts','src/subscription-model.ts','src/screen-types.ts','src/types.ts','controller/video_capture.py'].map(p=>[p,createHash('sha256').update(fs.readFileSync(p)).digest('hex')]));
let result;
try{
 await traced(store,'fast-video-safe-diagnostic',async()=>{
  open('native');
  const before=await device.observe(true,[],signal);
  await runtime.armPreRoll({kind:'tap',x:100,y:100,target:{description:'Play video intro'}},before,signal);
  const scenes=(async()=>{await wait(150,undefined,{signal});for(const mode of ['canvas','workflow','dialog','native']){signal.throwIfAborted();open(mode);await wait(350,undefined,{signal});}})();
  await runtime.preRoll.done;await scenes;await runtime.collectPreRoll(store.config(),signal);
  const watch={kind:'automatic-pre-action-capture',primaryMode:get('mode')};
  const pending=runtime.pendingMedia,session=runtime.media.sessions()[0];assert.ok(pending?.frames.length);assert.equal(session.capture.source,'adb-screenrecord-h264');
  for(let i=0;i<pending.frames.length;i++){validateScreenshot(pending.frames[i].screenshot);fs.writeFileSync(resolve(directory,'storyboard-'+(i+1)+'.png'),Buffer.from(pending.frames[i].screenshot,'base64'));}
  result={scope:'Owned UiDiagnosticActivity transitions only; primary paused. True hardware screenrecord + PyAV decoding + same configured model reading real storyboards. No external messages or autonomous life. Audio not tested.',sourceHashes,watch,session:runtime.media.sessions()[0],transitions,reviews:[],calls,events:store.events(500)};
  fs.writeFileSync(resolve(directory,'results.json'),JSON.stringify(result,null,2));
  const pids=()=>{try{return adb(['shell','pidof','screenrecord']).trim().split(/\s+/).filter(Boolean);}catch(e){if(e.status===1)return [];throw e;}};
  const prior=pids(),cancel=new AbortController(),probe=device.startVideo(5000,[],AbortSignal.any([signal,cancel.signal]));
  const stopped=probe.done.then(()=>{throw Error('Cancellation did not interrupt capture');},error=>String(error));await probe.ready;
  const active=pids();assert.ok(active.some(p=>!prior.includes(p)),'cancellation test must start an actual recorder');cancel.abort();const abortResult=await stopped;await wait(750,undefined,{signal});
  const remaining=pids().filter(p=>!prior.includes(p));result.cancellation={active,remaining,abortResult};fs.writeFileSync(resolve(directory,'results.json'),JSON.stringify(result,null,2));assert.equal(remaining.length,0,'Owned screenrecord must stop on cancellation');
  const reviews=result.reviews;
  signal.throwIfAborted();const frames=pending.frames,prompt='这是已授权的只读视频采样诊断。附图是刚才真实手机连续采集并解码生成的全部分镜，在本次回复前按图中编号与时间顺序读完全部分镜。只报告实际看清的页面标题或场景变化，英文标题优先照录；看不清就明确未知，不猜测缺失片段，不执行任何手机操作。只返回JSON {states:[按顺序看到的标题或场景],uncertainty:string}。来源元数据：'+JSON.stringify({source:session.capture,range:{from:1,to:frames.length},totalPages:frames.length});
  const reply=JSON.parse(await runtime.ask(prompt,store.config(),signal,undefined,false,frames));reviews.push({from:1,to:frames.length,...reply});runtime.media.presented(session.id,frames.length);
  Object.assign(result,{session:runtime.media.sessions()[0],reviews,calls,events:store.events(500)});
  fs.writeFileSync(resolve(directory,'results.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({samples:session.sampleCount,decodedFrames:session.capture.decodedFrames,droppedFrames:session.capture.droppedFrames,pages:pending.frames.length,reviews,calls:calls.map(c=>({ms:c.elapsedMs,input:c.inputTokens,output:c.outputTokens}))}));
  const observed=JSON.stringify(reviews).toLowerCase();for(const keyword of ['native','canvas','workflow','occlusion'])assert.ok(observed.includes(keyword),'Actual model did not report '+keyword);
 });
 result.events=store.events(500);result.completed=true;fs.writeFileSync(resolve(directory,'results.json'),JSON.stringify(result,null,2));
}catch(error){fs.writeFileSync(resolve(directory,'failure-'+Date.now()+'.json'),JSON.stringify({error:String(error),result,calls,transitions,events:store.events(500)},null,2));throw error;}
finally{clearInterval(guard);await runtime.dispose();model.dispose();device.abort('Bounded fast-video diagnostic completed');db.close();primary.close();}
