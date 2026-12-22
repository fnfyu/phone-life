import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {Store} from '../src/store.js';
import {Continuity} from '../src/continuity.js';
import {MediaJournal} from '../src/media.js';
import {Runtime} from '../src/runtime.js';
import {defaultConfig,type Observation} from '../src/types.js';

function fixture(){const directory=mkdtempSync(join(tmpdir(),'phone-life-loop-'));const store=new Store(directory);return {store,directory,close(){store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));assert.ok(directory.includes('phone-life-loop-'));rmSync(directory,{recursive:true,force:true});}};}
const screen=(n=0):Observation=>({serial:'FIXTURE',connected:true,package:'com.example.video',battery:80,temperature:30,width:1080,height:1920,ui:[{id:'ui-0',text:'星空观察',description:'',resourceId:'title',className:'TextView',package:'com.example.video',bounds:[0,0,100,100],clickable:false,editable:false,password:false}],screenshot:Buffer.from([137,80,78,71,13,10,26,10]).toString('base64'),observedAt:new Date(Date.now()+n).toISOString(),fingerprint:'same-player'});

test('plans survive restart and remain intentions; terminal statuses are explicit',()=>{
 const f=fixture();try{
  const p=new Continuity(f.store).save({title:'继续看星空',why:'兴趣',nextStep:'下次从上次片段继续',dueAt:'2026-10-15T12:00:00Z'});
  assert.equal(new Continuity(f.store).context()[0].id,p.id);
  assert.equal(f.store.journalEntries().length,0,'planning is not a fabricated diary event');
  const changed=new Continuity(f.store).save({id:p.id,status:'completed'});
  assert.equal(changed.nextStep,p.nextStep);assert.equal(new Continuity(f.store).context().length,0);
  assert.throws(()=>new Continuity(f.store).save({title:'x',nextStep:'y',dueAt:'bad-time'}));
 }finally{f.close();}
});

test('media observations retain timestamps/text, not images/audio; interrupted samples cannot become reflections',async()=>{
 const f=fixture();try{
  const journal=new MediaJournal(f.store);let count=0;
  const result=await journal.sample(5000,async()=>screen(count++),new AbortController().signal,async()=>{});
  assert.equal(result.frames.length,3);assert.equal(journal.sessions()[0].audio,'not-captured');
  assert.equal(JSON.stringify(journal.sessions()).includes('screenshot'),false);
  journal.reflect(result.session.id,'字幕介绍了星空','不知后续内容');assert.match(journal.sessions()[0].uncertainty!,/未采集音轨/);
  await assert.rejects(journal.sample(5000,async()=>({...screen(),sensitive:true}),new AbortController().signal,async()=>{}));
  assert.equal(journal.sessions()[0].status,'interrupted');journal.reflect(journal.sessions()[0].id,'invented','');assert.equal(journal.sessions()[0].summary,undefined);
 }finally{f.close();}
});

test('one brain prepares device, recalls edited Markdown, observes timed frames then records a bounded reflection',async()=>{
 const f=fixture();let runtime:Runtime|undefined;try{
  f.store.saveConfig({...defaultConfig,serial:'FIXTURE',dedicatedDeviceConfirmed:true,dataConsent:true,allowAutoWake:true,allowMediaObservation:true,models:{planning:{provider:'fixture',model:'image'},vision:null,summary:null},budget:{...defaultConfig.budget,inputTokens:10000000,outputTokens:1000000,requests:100}});
  let calls=0,prepares=0,actions=0;
  runtime=new Runtime(f.store,{status:async()=>screen(),observe:async image=>({...screen(),screenshot:image?screen().screenshot:undefined}),prepareDevice:async()=>{prepares++;return {ready:true,woke:false,dismissed:false,reason:'ready'};},execute:async()=>{actions++;return {};},abort(){}},{catalog:()=>[],resolve:()=>null,visionReady:()=>true,generate:async input=>{
   calls++;assert.match(input.prompt,/主人手写的天文兴趣/);
   if(calls===1)return {text:JSON.stringify({reason:'观察当前星空片段',outcome:'continue',plan:{title:'明天继续星空主题',nextStep:'接着了解星座'},action:{kind:'watch',duration:5000}}),inputTokens:100,outputTokens:30,usageKnown:true};
   assert.equal(input.frames?.length,3);assert.ok(input.screenshot);assert.match(input.prompt,/未采集/);
   return {text:JSON.stringify({reason:'记下片段后休息',outcome:'rest',restSeconds:60,mediaReflection:{sessionId:runtime!.media.sessions()[0].id,summary:'可见字幕涉及星空',uncertainty:'没有音轨，也没看完整'},diary:'观察了星空画面片段，想下次继续。'}),inputTokens:100,outputTokens:30,usageKnown:true};
  }});
  runtime.notebook.save('user/astronomy.md','# 星空观察\n主人手写的天文兴趣');
  runtime.control('running');await runtime.tick();await runtime.tick();
  assert.equal(calls,2);assert.equal(prepares,1,'adjacent rounds reuse the fresh device-preparation cache');assert.equal(actions,0,'watch samples do not become device input actions');
  assert.equal(runtime.continuity.plans()[0].status,'active');assert.match(runtime.media.sessions()[0].summary??'',/字幕/,JSON.stringify({phase:runtime.phase,reason:runtime.reason,events:f.store.events(3)}));
  const diary=runtime.notebook.list().find(d=>d.path.startsWith('journal/'))!;assert.ok(diary);
  assert.match(runtime.notebook.read(diary.path).content,/星空画面片段/);
  const backup=await runtime.backup();assert.ok(JSON.parse(readFileSync(backup.notebookPath,'utf8')).documents.some((d:any)=>d.path==='user/astronomy.md'));
  assert.equal(f.store.events(30).filter(e=>e.kind==='action-start').length,1);
 }finally{await runtime?.dispose();f.close();}
});

test('invalid Markdown file does not stop the DB-backed life loop or feed stale recall',async()=>{
 const f=fixture();let runtime:Runtime|undefined;try{
  f.store.saveConfig({...defaultConfig,serial:'FIXTURE',dedicatedDeviceConfirmed:true,dataConsent:true,models:{planning:{provider:'x',model:'y'},vision:null,summary:null}});
  let called=false;runtime=new Runtime(f.store,{status:async()=>screen(),observe:async()=>screen(),execute:async()=>({}),abort(){}},{catalog:()=>[],resolve:()=>null,generate:async input=>{called=true;assert.match(input.prompt,/"recalledNotebook":\[\]/);return {text:JSON.stringify({reason:'照常休息',outcome:'rest'}),inputTokens:1,outputTokens:1,usageKnown:true};}});
  writeFileSync(join(f.directory,'notebook','oversized.md'),'x'.repeat(1024*1024+1));
  runtime.control('running');await runtime.tick();assert.equal(called,true);assert.ok(runtime.notebook.status().conflicts.some(c=>c.includes('ERROR')));
 }finally{await runtime?.dispose();f.close();}
});

test('human cancellation during model wait is not undone by a stale model plan update',async()=>{
 const f=fixture();let runtime:Runtime|undefined;try{
  f.store.saveConfig({...defaultConfig,serial:'FIXTURE',dedicatedDeviceConfirmed:true,dataConsent:true,models:{planning:{provider:'x',model:'y'},vision:null,summary:null}});
  const p=new Continuity(f.store).save({title:'星空',nextStep:'继续'});
  runtime=new Runtime(f.store,{status:async()=>screen(),observe:async()=>screen(),execute:async()=>({}),abort(){}},{catalog:()=>[],resolve:()=>null,generate:async()=>{
   runtime!.continuity.save({id:p.id,status:'cancelled'});
   return {text:JSON.stringify({reason:'旧计划',outcome:'rest',plan:{id:p.id,status:'active'}}),inputTokens:1,outputTokens:1,usageKnown:true};
  }});
  runtime.control('running');await runtime.tick();assert.equal(runtime.continuity.plans()[0].status,'cancelled');assert.ok(f.store.events(30).some(e=>e.kind==='stale-life-plan-skipped'));
 }finally{await runtime?.dispose();f.close();}
});

test('secure/unconfirmed preparation stops before screenshot or model; feature defaults remain opt-in',async()=>{
 const f=fixture();let runtime:Runtime|undefined;try{
  assert.equal(defaultConfig.allowAutoWake,false);assert.equal(defaultConfig.allowMediaObservation,false);
  f.store.saveConfig({...defaultConfig,serial:'FIXTURE',dedicatedDeviceConfirmed:true,dataConsent:true,allowAutoWake:true,models:{planning:{provider:'x',model:'y'},vision:null,summary:null}});
  runtime=new Runtime(f.store,{status:async()=>screen(),observe:async()=>{throw new Error('must not observe');},prepareDevice:async()=>({ready:false,woke:false,dismissed:false,reason:'secure_keyguard'}),execute:async()=>{throw new Error('must not act');},abort(){}},{catalog:()=>[],resolve:()=>null,generate:async()=>{throw new Error('must not call model');}});
  runtime.control('running');await runtime.tick();assert.equal(runtime.phase,'waiting-device');assert.match(runtime.reason,/secure_keyguard/);
 }finally{await runtime?.dispose();f.close();}
});
