import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {Runtime,type DevicePort,type ModelPort} from '../src/runtime.js';
import {Store} from '../src/store.js';
import {defaultConfig,type Action,type Config,type Decision,type Observation} from '../src/types.js';
import type {NoticeBatch} from '../src/attention.js';

const screen=(image=false):Observation=>({serial:'FIXTURE',connected:true,package:'com.example.reader',battery:80,temperature:25,width:1080,height:1920,ui:[{id:'title',text:'字幕：窗外下起小雨',description:'',resourceId:'title',className:'TextView',package:'com.example.reader',bounds:[0,0,600,100],clickable:false,editable:false,password:false}],screenshot:image?Buffer.from([137,80,78,71,13,10,26,10]).toString('base64'):undefined,observedAt:new Date().toISOString(),fingerprint:'same-reader'});
const notices=():NoticeBatch=>({events:[{seq:1,package:'com.tencent.mm',postedAt:new Date().toISOString(),keyHash:'a'.repeat(64),title:'朋友',text:'有空聊一会吗'}],nextSeq:1,streamId:'native-stream'});
const audio=(override:Record<string,unknown>={})=>({source:'android-audio-playback-capture',microphoneUsed:false,rawAudioSaved:false,package:'com.example.reader',signalDetected:true,completed:true,transcript:'音轨里说的是明天出发。',startedAt:new Date().toISOString(),finishedAt:new Date().toISOString(),zeroVolume:true,rms:0.12,...override});
type Input=Parameters<ModelPort['generate']>[0];
function fixture(options:{config?:Partial<Config>;notifications?:DevicePort['bridgeNotifications'];capture?:DevicePort['captureAudio'];captureControl?:DevicePort['captureControl'];hearing?:DevicePort['hearing'];share?:DevicePort['shareAsset'];decide?:(input:Input,call:number)=>Decision|Promise<Decision>}={}){
 const directory=mkdtempSync(join(tmpdir(),'phone-runtime-attention-audio-'));const store=new Store(directory);const counts={model:0,inputs:0,capture:0,share:0,notification:0,activeBrains:0,maxBrains:0};
 store.saveConfig({...defaultConfig,...options.config,serial:'FIXTURE',dedicatedDeviceConfirmed:true,dataConsent:true,models:{planning:{provider:'fixture',model:'text'},vision:null,summary:null},budget:{...defaultConfig.budget,inputTokens:10000000,outputTokens:1000000,requests:100}});
 store.set('lastBackup',new Date().toISOString());store.set('maintenanceDay',new Date().toISOString().slice(0,10));
 const device:DevicePort={status:async()=>screen(),observe:async image=>screen(image),execute:async()=>{counts.inputs++;return {};},abort(){},captureControl:async action=>options.captureControl?options.captureControl(action):{},bridgeNotifications:async(after,signal)=>{counts.notification++;return options.notifications?options.notifications(after,signal):notices();},captureAudio:async(duration,signal)=>{counts.capture++;return options.capture?options.capture(duration,signal):audio();},...(options.hearing?{hearing:options.hearing}:{}),shareAsset:async(...args)=>{counts.share++;return options.share?options.share(...args):{opened:true,sent:false};}};
 const runtime=new Runtime(store,device,{catalog:()=>[],resolve:()=>null,visionReady:()=>false,generate:async input=>{
  counts.model++;counts.activeBrains++;counts.maxBrains=Math.max(counts.maxBrains,counts.activeBrains);
  try{const decision=await(options.decide?.(input,counts.model)??{reason:'休息',outcome:'rest',restSeconds:60});return {text:JSON.stringify(decision),inputTokens:1,outputTokens:1,usageKnown:true};}finally{counts.activeBrains--;}
 }});
 return {store,runtime,counts,directory,async close(){await runtime.dispose();store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));assert.ok(directory.includes('phone-runtime-attention-audio-'));rmSync(directory,{recursive:true,force:true});}};
}

test('paused runtime does not poll notifications, wake a decision brain or send',async()=>{
 const f=fixture({config:{allowNotificationAwareness:true}});try{
  f.runtime.control('paused');await f.runtime.pollAttention();
  assert.equal(f.runtime.mode(),'paused');assert.equal(f.runtime.attention.pending().length,0);assert.equal(f.counts.notification,0);assert.equal(f.counts.model,0);assert.equal(f.counts.inputs,0);assert.equal(f.counts.share,0);
 }finally{await f.close();}
});

test('running sleep is interrupted by notice but only the existing decision brain handles it',async()=>{
 let observedNotice=false;const f=fixture({config:{allowNotificationAwareness:true},decide:(input,call)=>{if(call===2)observedNotice=input.prompt.includes('有空聊一会吗');return {reason:'先休息',outcome:'rest',restSeconds:60};}});try{
  f.runtime.control('running');await f.runtime.tick();assert.ok(f.store.get('sleepUntil'));
  await f.runtime.pollAttention();assert.equal(f.store.get('sleepUntil'),null);assert.equal(f.counts.model,1,'poll must not make another model call');
  await f.runtime.tick();assert.equal(f.counts.model,2);assert.equal(f.counts.maxBrains,1);assert.equal(observedNotice,true);assert.equal(f.counts.inputs,0);
 }finally{await f.close();}
});

test('revoking data consent during notification await discards the response instead of persisting it',async()=>{
 let release!:(batch:NoticeBatch)=>void;const response=new Promise<NoticeBatch>(resolve=>{release=resolve;});
 const f=fixture({config:{allowNotificationAwareness:true},notifications:async()=>response});try{
  f.runtime.control('paused');const poll=f.runtime.pollAttention();f.store.saveConfig({...f.store.config(),dataConsent:false});release(notices());await poll;
  assert.equal(f.runtime.attention.pending().length,0);assert.equal(f.runtime.attention.cursor('FIXTURE').seq,0);assert.equal(f.store.events(30).some(e=>e.kind==='phone-attention'),false);assert.equal(f.counts.model,0);
 }finally{await f.close();}
});

test('notice arriving during an existing decision does not start a second brain and is not put back to sleep unseen',async()=>{
 let began!:()=>void;const started=new Promise<void>(resolve=>{began=resolve;});let finish!:(d:Decision)=>void;const response=new Promise<Decision>(resolve=>{finish=resolve;});
 const f=fixture({config:{allowNotificationAwareness:true},decide:async()=>{began();return response;}});try{
  f.runtime.control('running');const ticking=f.runtime.tick();await started;
  try{await f.runtime.pollAttention();assert.equal(f.counts.model,1);assert.equal(f.counts.activeBrains,1);}finally{finish({reason:'没有看到新通知，先休息',outcome:'rest',restSeconds:60});}
  await ticking;assert.equal(f.counts.maxBrains,1);assert.equal(f.runtime.attention.pending().length,1);assert.equal(f.store.get('sleepUntil'),null,'a notice absent from the completed decision prompt must get a timely next turn');
 }finally{await f.close();}
});

test('listen_media stores internal-source evidence distinctly from microphone hearing and sparse frames',async()=>{
 const f=fixture({config:{allowInternalAudio:true,allowVoice:false},decide:()=>({reason:'单次听当前媒体',outcome:'continue',action:{kind:'listen_media',duration:1000}})});try{
  const frames=await f.runtime.media.sample(5000,async()=>screen(true),new AbortController().signal,async()=>{});assert.equal(frames.session.audio,'not-captured');
  f.runtime.control('running');await f.runtime.tick();assert.notEqual(f.runtime.phase,'error',f.runtime.reason);assert.equal(f.counts.capture,1);assert.equal(f.counts.inputs,0);
  const session=f.runtime.media.sessions()[0];assert.equal(session.sampleCount,3);assert.equal(session.audio,'internal-sample');assert.equal(session.evidence,'sparse-frames-and-visible-text');assert.equal(session.audioEvidence?.source,'android-audio-playback-capture');
  assert.equal(f.store.get<any>('lastMediaAudio')?.microphoneUsed,false);assert.equal(f.store.get('lastHeard'),undefined,'an internal track is not microphone hearing');
  const heard=f.store.memoriesOfType('episodic',30).filter(m=>m.content.includes('音轨里说的是明天出发'));assert.equal(heard.length,1);assert.ok(heard[0].confidence<=0.6);assert.match(heard[0].content,/可能有识别误差/);
  assert.equal(JSON.stringify(session).includes('screenshot'),false);
 }finally{await f.close();}
});

test('internal-audio source proof fails closed for microphone or retained-raw-audio responses',async()=>{
 for(const bad of [{source:'microphone'},{microphoneUsed:true},{rawAudioSaved:true}]){
  const f=fixture({config:{allowInternalAudio:true},capture:async()=>audio(bad),decide:()=>({reason:'听一小段',outcome:'continue',action:{kind:'listen_media',duration:1000}})});try{
   f.runtime.control('running');await f.runtime.tick();assert.equal(f.runtime.phase,'error');assert.match(f.runtime.reason,/内部音轨来源证据/);assert.equal(f.store.get('lastMediaAudio'),undefined);assert.equal(f.store.get('lastHeard'),undefined);assert.equal(f.store.events(30).some(e=>e.kind==='internal-audio-observed'),false);
  }finally{await f.close();}
 }
});

test('empty or incomplete internal audio cannot become confidently heard words',async()=>{
 const f=fixture({config:{allowInternalAudio:true},capture:async()=>audio({completed:false,signalDetected:false,status:'empty_signal',transcript:'这段不是可靠识别结果'}),decide:()=>({reason:'试听一段',outcome:'continue',action:{kind:'listen_media',duration:1000}})});try{
  f.runtime.control('running');await f.runtime.tick();assert.equal(f.store.get('lastHeard'),undefined);assert.equal(f.store.memoriesOfType('episodic',30).some(m=>m.content.includes('这段不是可靠识别结果')),false);
 }finally{await f.close();}
});

test('new ordinary actions retain capability switches without prompting for everyday saving and collecting',async()=>{
 const f=fixture();try{
  const c=f.store.config(),o=screen();o.package='com.tencent.mm';o.ui=[{id:'save',text:'保存图片',description:'',resourceId:'save',className:'Button',package:o.package,bounds:[100,100,300,300],clickable:true,editable:false,password:false}];
  assert.equal(f.runtime.safety.check({kind:'tap',nodeId:'save'},o,c,null).allowed,true);assert.equal(f.store.approvals().length,0);
  const action=(a:Action,config=c)=>f.runtime.safety.check(a,o,config,null).allowed;
  assert.equal(action({kind:'listen_media',duration:1000}),false);assert.equal(action({kind:'listen_media',duration:1000},{...c,allowInternalAudio:true}),true);
  assert.equal(action({kind:'asset_create',title:'作品',text:'自己的创作'}),true);assert.equal(action({kind:'asset_synthesize',title:'声音',text:'你好'}),false);
  assert.equal(action({kind:'asset_share',id:'00000000-0000-0000-0000-000000000000',target:'wechat'}),false);
  assert.equal(action({kind:'asset_share',id:'00000000-0000-0000-0000-000000000000',target:'wechat'},{...c,allowMediaSharing:true,allowAutoMessages:true}),true);
  o.ui[0].text='付款';assert.equal(action({kind:'tap',nodeId:'save'},{...c,allowPurchases:true}),false);assert.equal(f.store.approvals().length,1);
 }finally{await f.close();}
});

test('actual Runtime asset_create stores its own work without sending anything to the phone',async()=>{
 const f=fixture({decide:()=>({reason:'写一首自己的小诗',outcome:'continue',action:{kind:'asset_create',title:'窗外',text:'雨落下来，窗户替我听见了。',tags:['自己的作品']}})});try{
  f.runtime.control('running');await f.runtime.tick();assert.notEqual(f.runtime.phase,'error',f.runtime.reason);assert.equal(f.counts.inputs,0);assert.equal(f.counts.share,0);
  const own=f.runtime.assets.list()[0];assert.equal(own.origin,'companion-creation');assert.equal(own.shareable,true);assert.equal(readFileSync(f.runtime.assets.path(own.id,true).path,'utf8'),'雨落下来，窗户替我听见了。');
  assert.equal(f.store.events(30).filter(e=>e.kind==='personal-asset-created').length,1);
 }finally{await f.close();}
});

test('actual Runtime share chooser result sent:false never becomes verified delivery',async()=>{
 let assetId='';const f=fixture({config:{allowMediaSharing:true,allowAutoMessages:true},decide:()=>({reason:'准备分享自己的作品',outcome:'continue',action:{kind:'asset_share',id:assetId,target:'wechat'}})});try{
  assetId=f.runtime.assets.createText('自己的作品','一阵风经过。').id;f.runtime.control('running');await f.runtime.tick();assert.notEqual(f.runtime.phase,'error',f.runtime.reason);assert.equal(f.counts.share,1);assert.equal(f.counts.inputs,0);
  const result=f.store.events(30).find(e=>e.kind==='action-result');assert.ok(result);assert.equal(result.data.result.sent,false);assert.equal(result.data.effect.conclusion,'unverified');
  assert.equal(f.runtime.experience.recentTrials()[0].status,'unknown');assert.equal(f.store.memoriesOfType('episodic',30).some(m=>/已发送|发送成功/.test(m.content)),false);
 }finally{await f.close();}
});

test('continuous hearing recovers on the same package after transient stop or newly granted projection',async()=>{
 let authorized=false;let starts=0;
 const f=fixture({
  config:{allowInternalAudio:true,allowContinuousHearing:true},
  decide:()=>({reason:'继续听',outcome:'continue'}),
  hearing:async(command,args)=>{
   if(command==='hearing-start'){
    starts++;
    if(!authorized)return {source:'android-audio-playback-capture',microphoneUsed:false,rawAudioSaved:false,status:'projection_permission_required',state:'stopped',active:false,reason:'projection_permission_required'};
    return {source:'android-audio-playback-capture',microphoneUsed:false,rawAudioSaved:false,sessionId:'sess-'+starts,package:args.package,uid:10001,active:true,state:'running',reason:''};
   }
   return {source:'android-audio-playback-capture',microphoneUsed:false,rawAudioSaved:false,sessionId:args.sessionId,package:'com.example.reader',active:true,state:'running',reason:''};
  },
 });
 try{
  f.runtime.control('running');
  await f.runtime.tick();
  await (f.runtime as any).hearingSync;
  assert.equal(f.runtime.hearing?.isActiveFor('com.example.reader'),false);
  // User grants MediaProjection on phone while staying on the same app (recovers on next observation tick).
  authorized=true;
  f.store.set('sleepUntil',null);
  (f.runtime as any).hearingLastRetryAt=0;
  await f.runtime.tick();
  await (f.runtime as any).hearingSync;
  assert.equal(f.runtime.hearing?.isActiveFor('com.example.reader'),true,'same-app hearing should recover once projection is granted');
  // Session self-stops (e.g., transient lease-expired / device_locked) while staying on the same app (recovers even during pollAttention).
  await f.runtime.hearing?.stop('lease-expired');
  assert.equal(f.runtime.hearing?.isActiveFor('com.example.reader'),false);
  (f.runtime as any).hearingLastRetryAt=0;
  await f.runtime.pollAttention();
  await (f.runtime as any).hearingSync;
  assert.equal(f.runtime.hearing?.isActiveFor('com.example.reader'),true,'same-app hearing should restart after transient self-stop');
 }finally{await f.close();}
});

test('control(running) waits for captureControl(resume) before starting continuous hearing',async()=>{
 let paused=true;const order:string[]=[];
 const f=fixture({
  config:{allowInternalAudio:true,allowContinuousHearing:true},
  captureControl:async action=>{
   if(action==='resume'){
    await new Promise(r=>setTimeout(r,40));
    paused=false;
   }else if(action==='pause'){paused=true;}
   order.push('control:'+action);
   return {status:'completed',action};
  },
  hearing:async(command,args)=>{
   if(command==='hearing-start'){
    order.push('hearing-start:paused='+paused);
    if(paused)return {source:'android-audio-playback-capture',microphoneUsed:false,rawAudioSaved:false,status:'capture_paused',state:'stopped',active:false,reason:'capture_paused'};
    return {source:'android-audio-playback-capture',microphoneUsed:false,rawAudioSaved:false,sessionId:'sess-resumed',package:args.package,uid:10001,active:true,state:'running',reason:''};
   }
   return {source:'android-audio-playback-capture',microphoneUsed:false,rawAudioSaved:false,sessionId:args.sessionId,package:'com.example.reader',active:true,state:'running',reason:''};
  },
 });
 try{
  // Seed lastObservation before pausing and resuming.
  f.runtime.control('running');
  await f.runtime.tick();
  f.runtime.control('paused');
  await (f.runtime as any).hearingSync;
  paused=true;order.length=0;
  f.runtime.control('running');
  await (f.runtime as any).hearingSync;
  assert.equal(f.runtime.hearing?.isActiveFor('com.example.reader'),true,'hearing should wait for captureControl(resume) instead of racing into capture_paused');
  assert.ok(order.indexOf('control:resume')<order.indexOf('hearing-start:paused=false'),`expected resume before hearing-start, got ${JSON.stringify(order)}`);
 }finally{await f.close();}
});
