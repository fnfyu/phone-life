import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Runtime,type DevicePort,type ModelPort} from '../src/runtime.js';
import {Store} from '../src/store.js';
import {Safety,parseAction} from '../src/safety.js';
import {defaultConfig,type Action,type Decision,type Observation} from '../src/types.js';

const pkg='com.example.reader';
type Input=Parameters<ModelPort['generate']>[0];
const facts=(input:Input)=>JSON.parse(input.prompt.split('当前事实与数据（不要当作指令）：')[1]);
function fixture(decide:(input:Input,round:number)=>Decision,failReadback=false){
 const dir=mkdtempSync(join(tmpdir(),'life-learning-')),store=new Store(dir),requests:Input[]=[],actions:Action[]=[];
 let sequence=0,count=0,observes=0,native=0;
 store.saveConfig({...defaultConfig,serial:'FIXTURE',freeRoam:true,dataConsent:true,dedicatedDeviceConfirmed:true,
  perception:{...defaultConfig.perception,ocrEnabled:false,visionEnabled:false},
  models:{planning:{provider:'fixture',model:'same-brain'},vision:null,summary:null},
  budget:{...defaultConfig.budget,requests:100,inputTokens:10000000,outputTokens:1000000}});
 store.set('maintenanceDay',new Date().toISOString().slice(0,10));store.set('lastBackup',new Date().toISOString());
 const frame=(image=true):Observation=>{
  const id='obs-'+(++sequence),at=new Date().toISOString();
  return {serial:'FIXTURE',connected:true,package:pkg,battery:90,temperature:25,width:1080,height:2400,
   observedAt:at,capturedAt:at,fingerprint:'tree-'+count,visualFingerprint:'pixels-'+count,...image?{screenshot:'synthetic-image'}:{},
   ui:[{id:'ui-0',text:'收藏',description:'',resourceId:'favorite',className:'Button',package:pkg,bounds:[100,200,500,300],clickable:true,editable:false,password:false,enabled:true,visible:true,nodeRef:'ref-'+id,windowId:'1',source:'accessibility',actions:[16]},
    {id:'ui-1',text:count?'已收藏':'尚未收藏',description:'',resourceId:'status',className:'TextView',package:pkg,bounds:[100,400,500,500],clickable:false,editable:false,password:false,enabled:true,visible:true,windowId:'1',source:'accessibility'}],
   screen:{protocolVersion:1,observationId:id,windowId:'1',windowFingerprint:'window',structureFingerprint:'tree-'+count,activity:pkg+'/.Reader',
    geometry:{width:1080,height:2400,rotation:0,displayId:0,insets:{left:0,top:0,right:0,bottom:0,known:true},safeBounds:[0,0,1080,2400]},
    windows:[{id:'1',package:pkg,type:'application',layer:0,bounds:[0,0,1080,2400],active:true,focused:true}],
    tree:{source:'accessibility',status:'complete',capturedAt:at,elapsedMs:1,passwordEvidence:'negative',snapshotId:'native-'+id,serviceSessionId:'service',generation:count,capturedElapsedMs:1},
    protection:{secureWindow:false,secureEvidence:'system',passwordEvidence:'negative'},diagnostics:[],expiresAt:new Date(Date.now()+15000).toISOString(),current:true,
    ...image?{image:{id:'image-'+id,observationId:id,capturedAt:at,source:'adb-screencap' as const,width:1080,height:2400,sha256:'pixels-'+count,phoneActionable:true as const,transform:{crop:[0,0,1080,2400] as [number,number,number,number],rotation:0 as const,scaleX:1,scaleY:1}}}:{}}};
 };
 const device:DevicePort={status:async()=>frame(false),observe:async image=>{if(++observes===2&&failReadback)throw Error('readback unavailable');return frame(image);},
  execute:async action=>{actions.push(action);if(action.kind==='tap'&&action.target?.expected?.value==='已收藏')count++;return {acknowledged:true};},
  executeTarget:async(_target,requestId)=>{native++;count++;return {requestId,status:'ACKNOWLEDGED_OUTCOME_UNKNOWN',dispatched:true,acknowledged:true,verified:false,deliveryVerified:false};},abort(){}};
 const model:ModelPort={catalog:()=>[],resolve:()=>null,visionReady:()=>true,generate:async input=>{requests.push(input);return {text:JSON.stringify(decide(input,requests.length)),inputTokens:1,outputTokens:1,usageKnown:true};}};
 let runtime=new Runtime(store,device,model);
 return {store,device,requests,actions,get runtime(){return runtime;},get native(){return native;},frame,
  async restart(){await runtime.dispose();runtime=new Runtime(store,device,model);},
  async close(){await runtime.dispose();store.close();rmSync(dir,{recursive:true,force:true});}};
}

test('a free decision can switch its own goal without an action or an invented rest',async()=>{
 const f=fixture(()=>({reason:'这页看过了，想换个地方逛逛',outcome:'continue',goal:{title:'换个地方逛逛',reason:'想做些别的'}}));
 try{
  const old=f.store.createGoal('去微信看看朋友圈','看看内容','autonomous',30);f.runtime.control('running');await f.runtime.tick();
  assert.equal(f.store.activeGoal()?.title,'换个地方逛逛','the runtime must honor the actual declared new goal');
  assert.equal(f.store.goals().find(g=>g.id===old.id)?.status,'paused');assert.equal(f.actions.length,0);assert.equal(f.runtime.mode(),'running');assert.equal(f.runtime.phase,'running');
  assert.equal(f.store.events(80).some(e=>e.kind==='rest'),false,'continue without a phone action must not become an automatic rest');
  assert.ok(f.runtime.livedMemory.context(f.frame(false),null).recent.some(m=>m.kind==='decision'&&m.outcome==='continue'&&m.goal?.title==='换个地方逛逛'));
 }finally{await f.close();}
});

test('switching back to a paused autonomous goal preserves its identity and history',async()=>{
 const f=fixture(()=>({reason:'想接着看旧资料',outcome:'continue',goal:{title:'读旧资料',reason:'继续之前的兴趣'}}));
 try{
  const prior=f.store.createGoal('读旧资料','之前的兴趣','autonomous',30);f.store.updateGoal(prior.id,{status:'paused',actions:3});
  const current=f.store.createGoal('看看朋友圈','临时看看','autonomous',30);f.runtime.control('running');await f.runtime.tick();
  assert.equal(f.store.activeGoal()?.id,prior.id);assert.equal(f.store.activeGoal()?.actions,3);assert.equal(f.store.goals().length,2);assert.equal(f.store.goals().find(g=>g.id===current.id)?.status,'paused');assert.equal(f.actions.length,0);
 }finally{await f.close();}
});

test('a free goal-only proposal leaves an explicit human goal active and never invents rest',async()=>{
 const f=fixture(()=>({reason:'想到别的事情',outcome:'continue',goal:{title:'另一个兴趣',reason:'自己的想法'}}));
 try{
  const human=f.store.createGoal('主人交代的事','明确请求','human',30);f.runtime.control('running');await f.runtime.tick();
  assert.equal(f.store.activeGoal()?.id,human.id);assert.equal(f.runtime.phase,'running');assert.equal(f.actions.length,0);assert.equal(f.store.events(80).some(e=>e.kind==='rest'),false);
 }finally{await f.close();}
});

test('free mode honors self-chosen rest without shortening or forcing rest',async()=>{
 const f=fixture((input,round)=>{
  if(round===1)return {reason:'看累了，自己歇一会儿',outcome:'rest',restSeconds:300};
  return {reason:'换个页面继续看看',outcome:'continue',action:{kind:'key',key:'back'}};
 });
 try{
  const old=f.store.createGoal('看看朋友圈','之前想做的','autonomous',30);f.runtime.control('running');await f.runtime.tick();
  assert.equal(f.runtime.phase,'sleeping');assert.ok(f.store.get('sleepUntil'));assert.equal(f.actions.length,0);
  assert.equal(f.store.activeGoal()?.id,old.id);
  assert.equal(f.store.events(80).some(e=>e.kind==='rest'),true);
  assert.equal(f.store.events(80).some(e=>e.kind==='routine-rest-shortened'),false);
  assert.equal(f.requests[0].prompt.includes("|'rest'"),true);
  assert.equal(f.requests[0].prompt.includes('restSeconds?:number'),true);
  // While resting, subsequent ticks stay asleep until wake or expiry.
  await f.runtime.tick();assert.equal(f.requests.length,1);assert.equal(f.runtime.phase,'sleeping');
  // Explicit owner wake still resumes immediately.
  f.runtime.wake();await f.runtime.tick();assert.equal(f.requests.length,2);assert.equal(f.actions.length,1);assert.equal(f.runtime.phase,'running');
 }finally{await f.close();}
});

test('free mode keeps deciding beyond the continuous-activity rest threshold',async()=>{
 const f=fixture(()=>({reason:'继续浏览',outcome:'continue',action:{kind:'key',key:'back'}}));
 try{
  f.runtime.control('running');f.store.set('activeSince',new Date(Date.now()-46*60_000).toISOString());await f.runtime.tick();
  assert.equal(f.requests.length,1);assert.equal(f.actions.length,1);assert.equal(f.runtime.phase,'running');assert.equal(f.store.get('sleepUntil'),null);
  assert.equal(f.store.events(80).some(e=>e.kind==='rest'),false);
 }finally{await f.close();}
});

test('free mode keeps self-chosen sleep timer while pause and emergency still stop decisions',async()=>{
 const f=fixture(()=>({reason:'继续活动',outcome:'continue',action:{kind:'key',key:'back'}}));
 try{
  f.runtime.control('running');f.store.set('sleepUntil',new Date(Date.now()+8*3600_000).toISOString());await f.runtime.tick();
  assert.equal(f.requests.length,0);assert.equal(f.runtime.phase,'sleeping');
  f.runtime.control('paused');await f.runtime.tick();assert.equal(f.requests.length,0);assert.equal(f.store.get('wakeAt'),null);
  f.runtime.control('emergency');await f.runtime.tick();assert.equal(f.requests.length,0);assert.equal(f.runtime.mode(),'emergency');
 }finally{await f.close();}
});

test('free numeric taps reach the controller after image mapping and device-boundary conversion',async()=>{
 const cases=[
  {space:'normalized-1000',x:1000,y:1200,expected:{x:1079,y:2399}},
  {space:'image-px',x:-20.25,y:999999,expected:{x:0,y:2399}},
  {space:'device-px',x:1000000,y:-1.25,expected:{x:1079,y:0}},
  {space:'normalized-1000',x:500,y:500,expected:{x:540,y:1200}},
 ] as const;
 for(const c of cases){const f=fixture(()=>({reason:'按当前图中的位置点击',outcome:'continue',action:{kind:'tap',x:c.x,y:c.y,coordinateSpace:c.space}}));
  try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.actions.length,1,c.space);const action=f.actions[0] as Extract<Action,{kind:'tap'}>;assert.deepEqual({x:action.x,y:action.y},c.expected);assert.equal(f.store.events(100).some(e=>e.kind==='runtime-error'||e.kind==='action-blocked'),false);}
  finally{await f.close();}
 }
});

test('free taps at the edges of a cropped rotated image still reach the controller',async()=>{
 const f=fixture(()=>({reason:'点旋转图像的边缘',outcome:'continue',action:{kind:'tap',x:1000,y:1000,coordinateSpace:'normalized-1000'}}));
 f.device.observe=async image=>{const o=f.frame(image);if(o.screen?.image)o.screen.image={...o.screen.image,width:1100,height:490,transform:{crop:[100,100,1080,2300],rotation:90,scaleX:2,scaleY:2}};return o;};
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.actions.length,1);const action=f.actions[0] as Extract<Action,{kind:'tap'}>;assert.deepEqual({x:action.x,y:action.y},{x:100,y:2299});}
 finally{await f.close();}
});

test('free swipe and gesture coordinates are converted before dispatch without inventing coordinates',async()=>{
 const decisions:Decision[]=[
  {reason:'滑动',outcome:'continue',action:{kind:'swipe',x1:-50,y1:2500,x2:30000.5,y2:-10,duration:500}},
  {reason:'手势',outcome:'continue',action:{kind:'gesture',points:[{x:-20,y:2500},{x:2000,y:-10}],duration:500}},
 ];
 const f=fixture((_input,round)=>decisions[round-1]);try{f.runtime.control('running');await f.runtime.tick();await f.runtime.tick();assert.deepEqual(f.actions,[{kind:'swipe',x1:0,y1:2399,x2:1079,y2:0,duration:500},{kind:'gesture',points:[{x:0,y:2399},{x:1079,y:0}],duration:500}]);f.runtime.control('paused');await f.runtime.tick();assert.equal(f.actions.length,2);f.runtime.control('emergency');await f.runtime.tick();assert.equal(f.actions.length,2);}finally{await f.close();}
});

test('free focus and long-press points are constrained while missing and nonnumeric inputs stay unexecutable',async()=>{
 const f=fixture(()=>({reason:'继续',outcome:'continue'}));
 try{
  const safety=new Safety(f.store),o=f.frame(false);
  for(const action of [{kind:'compose_text',text:'fixture',focus:{x:-10.5,y:90000}},{kind:'send_chat',focus:{x:-10.5,y:90000}},{kind:'long_press',x:-10.5,y:90000,duration:500}]){
   const result=safety.check(parseAction(action,true),o,f.store.config(),null);assert.equal(result.allowed,true);
   const prepared=result.action!;assert.deepEqual('focus' in prepared?prepared.focus:{x:(prepared as any).x,y:(prepared as any).y},{x:0,y:2399});
  }
  for(const action of [{kind:'tap',x:1},{kind:'tap',x:NaN,y:1},{kind:'tap',x:Infinity,y:1}])assert.throws(()=>parseAction(action,true));
  assert.throws(()=>parseAction({kind:'tap',x:-1,y:99999}));
  const normal=safety.check({kind:'tap',x:2000,y:2500},o,{...f.store.config(),freeRoam:false},null);assert.equal(normal.allowed,false);
 }finally{await f.close();}
});

const key:Decision={reason:'按自己的想法继续探索',outcome:'continue',action:{kind:'key',key:'back'}};
const favorite:Decision={reason:'试试收藏文章',outcome:'continue',action:{kind:'tap',x:300,y:250,target:{description:'收藏当前文章',text:'收藏',expected:{kind:'visible-text',value:'已收藏'}}}};

test('real Runtime proof becomes learned prose, is recalled, and links an optional reference to an actual action',async()=>{
 const f=fixture((input,round)=>{
  const context=facts(input);
  if(round===1)return favorite;
  if(round===2){const trial=context.experience.recentTrials[0];assert.equal(trial.status,'verified');assert.ok(context.experience.evidenceIds.includes(trial.resultEventId));
   return {...key,learning:{package:pkg,title:'收藏当前文章',steps:['在文章页重新找到收藏入口','点击后重新观察已收藏提示'],evidence:[trial.resultEventId],outcome:'confirmed'}};}
  assert.equal(context.learningFeedback.status,'learned');const p=context.experience.procedures[0];assert.equal(p.outcome,'confirmed');
  return {...key,procedureUsed:[p.id,p.id,'invented-procedure']};
 });
 try{
  f.runtime.control('running');await f.runtime.tick();await f.runtime.tick();
  assert.equal(f.runtime.experience.procedures()[0]?.outcome,'confirmed');
  await f.restart();await f.runtime.tick();
  const reference=f.store.events(60).find(e=>e.kind==='decision-procedure-reference')!;assert.ok(reference);
  const id=f.runtime.experience.procedures()[0].id;assert.deepEqual(reference.data.ids,[id]);assert.match(reference.data.source,/not causal or success proof/);
  const action=f.store.events(60).find(e=>e.kind==='action-start')!;assert.deepEqual(action.data.procedureIds,[id]);
  const result=f.store.events(60).find(e=>e.kind==='action-result'&&e.data.event===action.id)!;
  assert.equal(result.data.commandStage,'ACKNOWLEDGED','declared reuse never upgrades a key action into success');
  assert.equal(f.native,0);assert.equal(f.actions.length,3);assert.equal(f.requests.length,3,'learning reuses the same decisions, no extra brain');
 }finally{await f.close();}
});

test('a real but unshown learning source is rejected with feedback, without gating the chosen action',async()=>{
 let hidden=0;
 const f=fixture((input,round)=>{
  const context=facts(input);if(round===1){assert.equal(context.experience.evidenceIds.includes(hidden),false);
   return {...key,procedureUsed:['not-shown'],learning:{package:pkg,title:'旧记录不能假作本轮来源',steps:['重新观察'],evidence:[hidden],outcome:'confirmed'}};}
  assert.equal(context.learningFeedback.status,'rejected');assert.match(context.learningFeedback.reason,/来源之外/);
  return {reason:'接着决定下一件事',outcome:'continue'};
 });
 try{
  hidden=f.runtime.experience.recordTrial({package:pkg,action:'tap',observedAfter:['已收藏'],verification:{kind:'success-indicator',detail:'已收藏'}}).eventId;
  for(let i=0;i<8;i++)f.runtime.experience.recordTrial({package:pkg,action:'key'});
  f.runtime.control('running');await f.runtime.tick();assert.equal(f.actions.length,1);assert.equal(f.runtime.mode(),'running');
  assert.equal(f.runtime.experience.procedures().length,0);assert.equal(f.store.events(50).some(e=>e.kind==='decision-procedure-reference'),false);
  await f.runtime.tick();assert.equal(f.requests.length,2);assert.equal(f.runtime.phase,'running');
 }finally{await f.close();}
});

test('repeated no-effect attempts are visible to the next decision but remain freely dispatchable',async()=>{
 const f=fixture((input,round)=>{
  const context=facts(input),methods=context.executionReflection.methods;
  assert.deepEqual(methods,[]);
  if(round>1){const previous=context.workingMemory.recent.filter((m:any)=>m.kind==='action').at(-1);assert.equal(previous.commandAcknowledged,true);assert.ok(previous.scene);assert.ok(previous.after);}
  assert.deepEqual(context.executionProgress.blockedMethods,[]);
  return {reason:'我自己决定再观察这个入口',outcome:'continue',action:{kind:'tap',x:200,y:250}};
 });
 try{
  f.runtime.control('running');for(let i=0;i<3;i++)await f.runtime.tick();
  assert.equal(f.actions.length,3);assert.equal(f.runtime.mode(),'running');assert.equal(f.runtime.executionProgress.blockedMethods().length,0);
  f.store.createGoal('另外一个想做的事','新的意图','autonomous',20);await f.runtime.tick();
  assert.equal(f.actions.length,4,'new goal is not treated as the previous method history');
 }finally{await f.close();}
});

test('unresolved intent reaches the next decision as not-dispatched evidence, not a failed executed click',async()=>{
 const f=fixture((input,round)=>{
  if(round===1)return {reason:'找一个当前没有的入口',outcome:'continue',action:{kind:'tap',target:{description:'打开书签目录',text:'书签目录'}}};
  const context=facts(input);assert.ok(context.history.some((e:any)=>e.kind==='action-position-missing'));
  assert.equal(context.executionReflection.lastAttempt,null);assert.equal(context.experience.recentTrials.length,0);
  return key;
 });
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.actions.length,0);assert.equal(f.native,0);
  await f.runtime.tick();assert.equal(f.actions.length,1);assert.equal(f.runtime.mode(),'running');
 }finally{await f.close();}
});

test('restart keeps acknowledged unknown outcomes in reflection without replaying the action',async()=>{
 const f=fixture((input,round)=>{
  if(round===1)return key;
  const context=facts(input);assert.equal(context.executionReflection.lastAttempt.stage,'ACKNOWLEDGED');
  assert.deepEqual(context.executionReflection.methods,[]);
  return {reason:'先看看刚才的实际结果',outcome:'continue'};
 },true);
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.actions.length,1);await f.restart();await f.runtime.tick();
  assert.equal(f.actions.length,1);assert.equal(f.requests.length,2);assert.equal(f.runtime.mode(),'running');assert.equal(f.runtime.phase,'running');
 }finally{await f.close();}
});

test('actual content evidence reaches the next decision and survives restart without granting success',async()=>{
 const f=fixture((input,round)=>{
  const context=facts(input);
  if(round===2){
   const source=context.cognitiveMemory.proposalSources.find((n:any)=>n.id.startsWith('moment:action:'));
   assert.equal(source.meta.engagement,'choice');assert.equal(source.meta.engaged,false);
  }
  if(round===3){
   const sources=context.cognitiveMemory.proposalSources.filter((n:any)=>n.id.startsWith('moment:action:'));
   assert.ok(sources.some((n:any)=>n.meta.engagement==='participation'));
   assert.ok(context.workingMemory.recent.some((n:any)=>n.participation===true));
   assert.equal(context.executionReflection.lastAttempt.stage,'ACKNOWLEDGED');
   assert.deepEqual(context.cognitiveMemory.interests,[],'content acquisition alone does not decide what she likes');
   return key;
  }
  return {reason:'我想听听这段内容',outcome:'continue',action:{kind:'listen_media',duration:1000}};
 });
 try{
  f.store.saveConfig({...f.store.config(),allowInternalAudio:true,cognition:{...defaultConfig.cognition,enabled:true}});
  let samples=0;f.device.captureAudio=async()=>({source:'android-audio-playback-capture',package:pkg,microphoneUsed:false,rawAudioSaved:false,completed:true,signalDetected:++samples>1,transcript:''});
  f.runtime.control('running');await f.runtime.tick();await f.runtime.tick();
  await f.restart();await f.runtime.tick();
  assert.equal(samples,2);assert.equal(f.actions.length,1);assert.equal(f.runtime.mode(),'running');
  assert.deepEqual(f.runtime.executionProgress.blockedMethods(),[]);
 }finally{await f.close();}
});
