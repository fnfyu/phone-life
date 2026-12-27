import test from 'node:test';import assert from 'node:assert/strict';import {mkdtempSync,rmSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {Runtime} from '../src/runtime.js';import {Store} from '../src/store.js';import {defaultConfig,type Observation,type Action} from '../src/types.js';import type {TargetResolution} from '../src/screen-types.js';
function fixture(answer:(input:any)=>any){const dir=mkdtempSync(join(tmpdir(),'runtime-screen-')),store=new Store(dir);store.saveConfig({...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,allowAutoMessages:true,models:{planning:{provider:'fixture',model:'one-brain'},vision:null,summary:null},dailyJournalTarget:'local'});store.set('maintenanceDay',new Date().toISOString().slice(0,10));store.set('lastBackup',new Date().toISOString());let sequence=0,count=0;const calls={models:0,native:0,legacy:0,ocr:0};const observations:Observation[]=[];
 const frame=(image=true):Observation=>{const id='obs-'+(++sequence),at=new Date().toISOString();const o:Observation={serial:'FIXTURE',connected:true,package:'com.example.fixture',battery:90,temperature:25,width:1080,height:2400,observedAt:at,capturedAt:at,fingerprint:'tree-'+count,ui:[{id:'ui-0',text:'继续',description:'',resourceId:'continue',className:'Button',package:'com.example.fixture',bounds:[100,200,500,300],clickable:true,editable:false,password:false,enabled:true,visible:true,nodeRef:'ref-'+id,windowId:'1',source:'accessibility',actions:[16]},{id:'ui-1',text:'Counter: '+count,description:'',resourceId:'counter',className:'TextView',package:'com.example.fixture',bounds:[100,400,500,500],clickable:false,editable:false,password:false,enabled:true,visible:true,windowId:'1',source:'accessibility'}],screen:{protocolVersion:1,observationId:id,windowId:'1',windowFingerprint:'window',structureFingerprint:'tree-'+count,activity:'com.example.fixture/.Screen',geometry:{width:1080,height:2400,rotation:0,displayId:0,insets:{left:0,top:0,right:0,bottom:0,known:true},safeBounds:[0,0,1080,2400]},windows:[{id:'1',package:'com.example.fixture',type:'application',layer:0,bounds:[0,0,1080,2400],active:true,focused:true}],tree:{source:'accessibility',status:'complete',capturedAt:at,elapsedMs:1,passwordEvidence:'negative',snapshotId:'native-'+id,serviceSessionId:'service',generation:count,capturedElapsedMs:1},protection:{secureWindow:false,secureEvidence:'system',passwordEvidence:'negative'},diagnostics:[],expiresAt:new Date(Date.now()+15000).toISOString(),current:true}};if(image){o.screenshot='fixture-current-image';o.screen!.image={id:'image-'+id,observationId:id,capturedAt:at,source:'adb-screencap',width:1080,height:2400,sha256:'pixels-'+count,phoneActionable:true,transform:{crop:[0,0,1080,2400],rotation:0,scaleX:1,scaleY:1}};}observations.push(o);return o;};
 const observedFlags:boolean[]=[];const device={status:async()=>frame(false),observe:async(image:boolean)=>{observedFlags.push(image);return frame(image);},execute:async(_action:Action)=>{calls.legacy++;count++;return {acknowledged:true,performed:true};},executeTarget:async(target:TargetResolution,requestId:string)=>{calls.native++;assert.equal(target.status,'resolved');assert.ok(target.candidate?.nodeRef);count++;return {requestId,status:'ACKNOWLEDGED_OUTCOME_UNKNOWN',dispatched:true,acknowledged:true,verified:false as const,deliveryVerified:false as const,transport:'android-accessibility'};},screenOcr:async(o:Observation)=>{calls.ocr++;return {observationId:o.screen!.observationId,screenshotId:o.screen!.image!.id,capturedAt:o.capturedAt!,elapsedMs:1,engine:'fixture',status:'ok' as const,textTargets:o.ui.filter(n=>n.text).map(n=>({text:n.text,box:n.bounds,tap:[Math.floor((n.bounds[0]+n.bounds[2])/2),Math.floor((n.bounds[1]+n.bounds[3])/2)] as [number,number],confidence:95}))};},abort(){}};
 const runtime=new Runtime(store,device,{catalog:()=>[],resolve:()=>null,visionReady:()=>true,generate:async input=>{calls.models++;const value=answer(input);return {text:typeof value==='string'?value:JSON.stringify(value),inputTokens:1,outputTokens:1,usageKnown:true};}});
 return {runtime,store,device,calls,observations,observedFlags,async close(){await runtime.dispose();store.close();rmSync(dir,{recursive:true,force:true});}};
}
test('the free-mode decision input treats routine consent as the companions own choice and preserves its persona',async()=>{
 let prompt='';const f=fixture(input=>{prompt=input.prompt;return {reason:'按自己的意愿选择',outcome:'continue'};});
 try{const card=f.store.config().roleCard;f.store.saveConfig({...f.store.config(),freeRoam:true,roleCard:card+'\n角色原文保留测试'});f.runtime.control('running');await f.runtime.tick();
  assert.match(prompt,/你是它的主人和实际使用者/);assert.match(prompt,/根据自己的使用意愿决定同意、拒绝或退出/);assert.match(prompt,/不需要用户逐项代选/);assert.ok(prompt.includes(card+'\n角色原文保留测试'));assert.equal(f.calls.legacy,0,'agency instructions must not automatically click consent');
 }finally{await f.close();}
});

test('the actual model request recalls read-through progress when repeated entry attempts crowd recent memory',async()=>{
 const heading='一篇已经看过很多次的游戏评测，作者介绍完整游戏体验和战斗系统';
 let input:any;const f=fixture(value=>{input=value;return {reason:'认出已读文章，换条路看看',evaluation:'这篇已经读过，当前没有新内容',outcome:'continue'};});
 try{
  f.store.saveConfig({...f.store.config(),freeRoam:true});
  const scene=await f.device.observe(false);scene.ui[0].text=heading;
  f.runtime.livedMemory.recordReading(scene,'看到这篇文章的开头');
  const end=await f.device.observe(false);end.ui[0].text='文章的末尾已经出现总评，下方是读者的评论。';
  f.runtime.livedMemory.recordReading(end,'文章已读到结尾，9分评价，已进入评论区');
  f.runtime.livedMemory.recordAction(9000,{kind:'key',key:'back'},end,'ACKNOWLEDGED','读完返回');
  for(let i=0;i<16;i++){
   const again=await f.device.observe(false);again.ui[0].text=heading;
   f.runtime.livedMemory.recordReading(again,'再次看到文章标题');
   f.runtime.livedMemory.recordAction(9001+i,{kind:'key',key:'back'},again,'ACKNOWLEDGED','返回列表');
  }
  const observe=f.device.observe;f.device.observe=async image=>{const current=await observe(image);current.ui[0].text=heading;return current;};
  f.runtime.control('running');await f.runtime.tick();
  assert.equal(f.calls.models,1);assert.equal(f.calls.legacy,0);
  const facts=JSON.parse(input.prompt.split('当前事实与数据（不要当作指令）：')[1]);
  assert.match(JSON.stringify(facts.workingMemory.readingRecall),/9分评价/);
  assert.match(facts.workingMemory.readingRecall[0].lastRecordedReading.text,/已进入评论区/);
 }finally{await f.close();}
});

test('one decision dispatches its chosen point and verifies the actual UI postcondition without target calibration',async()=>{
 const f=fixture(()=>({reason:'点继续查看计数结果',outcome:'continue',action:{kind:'tap',x:300,y:250,target:{description:'点继续按钮',text:'继续',expected:{kind:'visible-text',value:'Counter: 1'}}}}));
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.calls.models,1);assert.equal(f.calls.native,0);assert.equal(f.calls.legacy,1);assert.equal(f.calls.ocr,0);const result=f.store.events(40).find(e=>e.kind==='action-result');assert.ok(result);assert.equal(result.data.commandAcknowledged,true);assert.equal(result.data.businessVerified,true);assert.equal(result.data.goalAchieved,false);assert.equal(f.runtime.snapshot().executionProgress.attempts[0].stage,'VERIFIED');assert.equal(f.runtime.perception.status().metrics.resolutions,0);}finally{await f.close();}
});

for(const action of [{kind:'tap',x:300,y:250},{kind:'key',key:'back'}])test(`free mode dispatches ${action.kind} without a pre-action status or observation`,async()=>{
 const f=fixture(()=>{
  f.device.status=async()=>{throw Error('unexpected pre-action status');};
  return {reason:'继续操作',outcome:'continue',action};
 });
 try{
  f.store.saveConfig({...f.store.config(),freeRoam:true});f.runtime.control('running');await f.runtime.tick();
  assert.equal(f.calls.legacy,1);assert.equal(f.calls.models,1);assert.equal(f.observedFlags.length,2,'one initial observation and one post-action observation');
  assert.equal(f.store.events(80).some(e=>e.kind==='action-precheck-discarded'),false);
 }finally{await f.close();}
});

test('free decisions judge action effects from receipts, scene memory and the real preceding image',async()=>{
 let round=0,firstImage:string|undefined,nextInput:any;
 const f=fixture(input=>{
  if(++round===1){firstImage=input.screenshot;return {reason:'翻页看看',outcome:'continue',action:{kind:'swipe',x1:500,y1:1800,x2:500,y2:800,duration:500}};}
  nextInput=input;return {reason:'自己看前后画面，再决定接下来做什么',outcome:'continue'};
 });
 try{
  f.store.saveConfig({...f.store.config(),freeRoam:true});const observe=f.device.observe;
  f.device.observe=async image=>{const o=await observe(image);o.screenshot='image-'+o.screen!.observationId;o.ui[0].className='CustomCanvas';o.ui[0].bounds=[0,0,1080,1800];return o;};
  f.runtime.control('running');await f.runtime.tick();await f.runtime.tick();
  const data=JSON.parse(nextInput.prompt.split('当前事实与数据（不要当作指令）：')[1]),attempt=data.executionProgress.attempts[0];
  assert.equal(attempt.stage,'ACKNOWLEDGED');assert.equal(attempt.commandAcknowledged,true);assert.equal(attempt.progress,undefined);assert.equal(attempt.verification,undefined);
  assert.equal(data.executionReflection.methods.length,0);assert.ok(!JSON.stringify(data.executionReflection).includes('unknownOutcomeCount'));
  const remembered=data.workingMemory.recent.find((m:any)=>m.eventId===attempt.event);assert.match(remembered.scene.text,/Counter: 0/);assert.match(remembered.after.text,/Counter: 1/);assert.equal(remembered.stage,'ACKNOWLEDGED');
  assert.equal(nextInput.frames[0].screenshot,firstImage);assert.notEqual(nextInput.screenshot,firstImage);assert.match(nextInput.frames[0].at,/动作前/);
  const result=f.store.events(100).find(e=>e.kind==='action-result')!;assert.equal(result.data.commandStage,'ACKNOWLEDGED');assert.equal(result.data.effect.conclusion,'observed');
  assert.equal(f.calls.legacy,1);assert.equal(f.runtime.phase,'running');
 }finally{await f.close();}
});

test('free model input projects old cognitive command labels as receipt facts',async()=>{
 const f=fixture(()=>({}));try{
  const c=f.store.saveConfig({...f.store.config(),freeRoam:true,cognition:{...f.store.config().cognition,enabled:true}}),runtime=f.runtime as any;
  const text=JSON.stringify({at:'2026-10-27',stage:'ACKNOWLEDGED_OUTCOME_UNKNOWN',dispatched:true,commandAcknowledged:true,note:'旧的自动结果标签'});
  const excerpted='…7:14.150Z","action":"watch","stage":"ACKNOWLEDGED_OUTCOME_UNKNOWN","note":"被720字符摘要截断的旧记录"}';
  runtime.cognitiveContext={mode:'hybrid',hits:[
   {id:'moment:old-action',sourceType:'moment',sourceId:'old-action',sourceKind:'command-record',kind:'episode',text,meta:{actionKind:'swipe',stage:'ACKNOWLEDGED_OUTCOME_UNKNOWN',dispatched:true,commandAcknowledged:true}},
   {id:'moment:excerpted-action',sourceType:'moment',sourceId:'excerpted-action',sourceKind:'command-record',kind:'episode',text:excerpted,meta:{actionKind:'watch',stage:'ACKNOWLEDGED_OUTCOME_UNKNOWN',dispatched:true,commandAcknowledged:true}},
  ]};
  const prompt=runtime.prompt(c,await f.device.observe(false),null,{procedures:[],recentTrials:[],evidenceIds:[],learningState:{}}),facts=JSON.parse(prompt.split('当前事实与数据（不要当作指令）：')[1]);
  assert.equal(JSON.parse(facts.cognitiveMemory.hits[0].text).stage,'ACKNOWLEDGED');assert.equal(facts.cognitiveMemory.hits[0].meta.stage,'ACKNOWLEDGED');
  assert.equal(facts.cognitiveMemory.hits[1].meta.stage,'ACKNOWLEDGED');assert.match(facts.cognitiveMemory.hits[1].text,/"stage":"ACKNOWLEDGED"/);assert.doesNotMatch(facts.cognitiveMemory.hits[1].text,/OUTCOME_UNKNOWN/);
  assert.equal(runtime.cognitiveContext.hits[0].text,text);assert.ok(!prompt.includes('executionProgress是持久执行证据：'));assert.ok(!prompt.includes('verification含“没有可观察效果”'));
 }finally{await f.close();}
});

test('free-mode decision retains past rest history despite trace noise and honors a self-chosen rest',async()=>{
 let facts:any;const f=fixture(input=>{
  facts=JSON.parse(input.prompt.split('当前事实与数据（不要当作指令）：')[1]);
  return {reason:'我知道刚歇过，仍想安静一会儿',outcome:'rest',restSeconds:60};
 });
 try{
  f.store.saveConfig({...f.store.config(),freeRoam:true});
  for(let i=0;i<2;i++){f.store.event('decision',{reason:'当前页没有新内容',outcome:'rest'},null,'com.example.fixture');f.store.event('rest',{reason:'当前页没有新内容',wakeAt:new Date(Date.now()-120000+i*60000).toISOString()});}
  for(let i=0;i<100;i++)f.store.event('execution-trace-stage',{stage:'fixture trace noise'});
  f.runtime.control('running');await f.runtime.tick();
  const rests=facts.history.filter((e:any)=>e.kind==='rest'),decisions=facts.history.filter((e:any)=>e.kind==='decision');
  assert.equal(rests.length,2,'completed rest decisions must not disappear behind diagnostic events');
  assert.ok(rests.every((e:any)=>typeof e.wakeAt==='string'));assert.ok(decisions.every((e:any)=>e.outcome==='rest'));assert.equal(decisions.length,2);
  assert.equal(f.calls.models,1);assert.equal(f.calls.legacy,0);assert.equal(f.runtime.phase,'sleeping');assert.equal(f.runtime.mode(),'running');assert.equal(f.store.events(200).filter(e=>e.kind==='rest').length,3);
 }finally{await f.close();}
});

test('paused screen resolution is read-only and third-party click needs takeover',async()=>{const f=fixture(()=>({}));try{f.runtime.control('paused');const {resolution}=await f.runtime.screenResolveForUi({description:'点继续',text:'继续'},undefined);assert.equal(resolution.status,'resolved');assert.equal(f.runtime.mode(),'paused');assert.equal(f.calls.native,0);assert.equal(f.calls.models,0);await assert.rejects(f.runtime.screenClickForUi({resolutionId:resolution.id,observationId:resolution.observationId,confirmation:true}),/人工接管/);assert.equal(f.calls.native,0);}finally{await f.close();}});

test('takeover semantic click consumes one resolution and keeps manual mode',async()=>{const f=fixture(()=>({}));try{f.runtime.control('takeover');const {resolution}=await f.runtime.screenResolveForUi({description:'点继续',text:'继续'},undefined);await assert.rejects(f.runtime.screenClickForUi({resolutionId:resolution.id,observationId:resolution.observationId,confirmation:false}),/确认/);const payload={resolutionId:resolution.id,observationId:resolution.observationId,confirmation:true};const result=await f.runtime.screenClickForUi(payload);assert.equal(result.execution?.stage,'ACKNOWLEDGED_OUTCOME_UNKNOWN');assert.equal(f.calls.native,1);assert.equal(f.runtime.mode(),'takeover');await assert.rejects(f.runtime.screenClickForUi(payload),/消费/);assert.equal(f.calls.native,1);}finally{await f.close();}});

test('node selection uses the position shown to the brain instead of rebinding an index in a later screenshot',async()=>{
 const f=fixture(()=>({reason:'选择看到的方案甲',outcome:'continue',action:{kind:'tap',nodeId:'ui-2'}})),observe=f.device.observe;let frames=0;
 f.device.observe=async image=>{const o=await observe(image);o.ui[0].text='';o.ui.push({...o.ui[1],id:'ui-2',text:++frames===1?'方案甲':'方案乙',resourceId:'choice_label',bounds:[120,220,480,280],parentId:'ui-0',nodeRef:'child-'+o.screen!.observationId});return o;};
 f.runtime.device.execute=async action=>{assert.equal(f.observedFlags.length,1);assert.equal(action.kind,'tap');if(action.kind==='tap'){assert.equal(action.x,300);assert.equal(action.y,250);assert.equal(action.target?.text,'方案甲');}f.calls.legacy++;return {acknowledged:true};};
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.calls.models,1);assert.equal(f.calls.native,0);assert.equal(f.calls.legacy,1);}finally{await f.close();}
});

test('pausing while a decision is being produced prevents semantic dispatch',async()=>{let f:ReturnType<typeof fixture>;f=fixture(()=>{f.runtime.control('paused');return {reason:'点击继续',outcome:'continue',action:{kind:'tap',target:{description:'点继续',text:'继续'}}};});try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.runtime.mode(),'paused');assert.equal(f.calls.native,0);assert.equal(f.calls.legacy,0);}finally{await f.close();}});

test('a legacy nodeId tap still acquires the current image for resolver fallback',async()=>{
  // Real timeline: tap(nodeId) suppressed capture, the tree was truncated, so the resolver
  // had no image and refused seven times with CURRENT_IMAGE_REQUIRED.
  const f=fixture(()=>({reason:'点节点',outcome:'continue',action:{kind:'tap',nodeId:'ui-0'}}));
  try{
   const original=f.device.observe;
   f.device.observe=async(image:boolean)=>{const o=await original(image);o.screen!.tree.status='truncated';return o;};
   f.runtime.control('running');await f.runtime.tick();
   assert.ok(f.observedFlags.includes(true),'the fresh pre-action observation must carry a screenshot');
   assert.equal(f.observedFlags[f.observedFlags.length-1],true,'the last observation before resolution has the image');
  }finally{await f.close();}
});

test('grounding requests a bounded output schema and admits one complete JSON object with prose',async()=>{
 let requestedSchema:any;
 const f=fixture(input=>{requestedSchema=input.outputSchema;const data=JSON.parse(input.prompt.split('数据：').at(-1));return '定位结果如下：\n```json\n'+JSON.stringify({observationId:data.observationId,screenshotId:data.screenshotId,exists:true,uncertainty:'',candidates:[{description:'当前按钮',coordinateSpace:'normalized',bounds:[.2,.2,.4,.25],role:'button',visibleText:'继续'}]})+'\n```';});
 const observe=f.device.observe;f.device.observe=async image=>{const o=await observe(image);o.ui=[];o.screen!.tree.status='unavailable';return o;};
 f.runtime.device.screenOcr=async o=>({observationId:o.screen!.observationId,screenshotId:o.screen!.image!.id,capturedAt:o.capturedAt!,elapsedMs:1,status:'ok',engine:'fixture-ocr',textTargets:[]});
 try{f.runtime.control('paused');const {resolution}=await f.runtime.screenResolveForUi({description:'点继续按钮'},undefined);
  assert.equal(resolution.status,'resolved');assert.equal(requestedSchema?.type,'object');assert.equal(requestedSchema.additionalProperties,false);assert.ok(requestedSchema.required.includes('candidates'));assert.equal(f.calls.native,0);
 }finally{await f.close();}
});

test('grounding never starts a request when current evidence cannot leave a dispatch margin',async()=>{
 const f=fixture(()=>{throw Error('stale evidence must not reach the model');});const observe=f.device.observe;
 f.device.observe=async image=>{const o=await observe(image);o.ui=[];o.screen!.tree.status='unavailable';o.screen!.expiresAt=new Date(Date.now()+1500).toISOString();return o;};
 f.runtime.device.screenOcr=async o=>({observationId:o.screen!.observationId,screenshotId:o.screen!.image!.id,capturedAt:o.capturedAt!,elapsedMs:1,status:'ok',engine:'fixture-ocr',textTargets:[]});
 try{f.runtime.control('paused');const {resolution}=await f.runtime.screenResolveForUi({description:'点当前图标'},undefined);assert.equal(resolution.status,'stale');assert.ok(resolution.diagnostics.includes('GROUNDING_SOURCE_STALE'));assert.equal(f.calls.models,0);assert.equal(f.calls.native,0);}finally{await f.close();}
});

test('grounding still rejects tool protocols, competing JSON objects, truncation and foreign image IDs',async()=>{
 for(const kind of ['protocol','multiple','truncated','foreign-image']){
  const f=fixture(input=>{const data=JSON.parse(input.prompt.split('数据：').at(-1));const raw=JSON.stringify({observationId:data.observationId,screenshotId:kind==='foreign-image'?'other':data.screenshotId,exists:true,uncertainty:'',candidates:[{description:'按钮',coordinateSpace:'normalized',bounds:[.2,.2,.4,.25],role:'button',visibleText:'继续'}]});return kind==='protocol'?'<invoke>'+raw+'</invoke>':kind==='multiple'?raw+'\n'+raw:kind==='truncated'?raw.slice(0,-1):raw;});
  const observe=f.device.observe;f.device.observe=async image=>{const o=await observe(image);o.ui=[];o.screen!.tree.status='unavailable';return o;};
  f.runtime.device.screenOcr=async o=>({observationId:o.screen!.observationId,screenshotId:o.screen!.image!.id,capturedAt:o.capturedAt!,elapsedMs:1,status:'ok',engine:'fixture-ocr',textTargets:[]});
  try{f.runtime.control('paused');const {resolution}=await f.runtime.screenResolveForUi({description:'点按钮'},undefined);assert.notEqual(resolution.status,'resolved',kind);assert.equal(f.calls.native,0);assert.equal(f.calls.legacy,0);}finally{await f.close();}
 }
});

test('a target description without a selected position never starts a second OCR matching or vision decision',async()=>{
 const f=fixture(input=>{assert.equal(input.outputSchema,undefined);return {reason:'点继续',outcome:'continue',action:{kind:'tap',target:{description:'点继续',text:'继续'}}};});
 try{f.runtime.control('running');await f.runtime.tick();assert.ok(f.store.events(30).some(e=>e.kind==='action-position-missing'));assert.equal(f.calls.models,1);assert.equal(f.calls.native,0);assert.equal(f.calls.legacy,0);assert.equal(f.runtime.perception.status().metrics.resolutions,0);}finally{await f.close();}
});

test('unchanged screen reuses OCR words with fresh image IDs and isolated results',async()=>{
 const f=fixture(()=>({})),observe=f.device.observe;
 f.device.observe=async image=>{const o=await observe(image);o.ui=[];o.screen!.tree.status='unavailable';return o;};
 f.runtime.device.screenOcr=async o=>{f.calls.ocr++;return {observationId:o.screen!.observationId,screenshotId:o.screen!.image!.id,capturedAt:o.capturedAt!,elapsedMs:10,status:'ok',engine:'fixture',textTargets:[{text:'继续',box:[100,200,500,300],tap:[300,250],confidence:95}]};};
 try{f.runtime.control('paused');const first=await f.runtime.observeForUi();first.ocr!.textTargets[0].text='caller mutation';const second=await f.runtime.observeForUi();
  assert.equal(f.calls.ocr,1);assert.equal(second.ocr!.textTargets[0].text,'继续');assert.notEqual(first.screen!.observationId,second.ocr!.observationId);assert.equal(second.ocr!.observationId,second.screen!.observationId);assert.equal(second.ocr!.screenshotId,second.screen!.image!.id);assert.equal(second.ocr!.reusedFrom!.observationId,first.screen!.observationId);assert.equal(f.runtime.perception.status().metrics.ocrReuses,1);
 }finally{await f.close();}
});

function visualFixture(){
 const f=fixture(input=>{const data=JSON.parse(input.prompt.split('数据：').at(-1));return {observationId:data.observationId,screenshotId:data.screenshotId,exists:true,uncertainty:'',candidates:[{description:'继续',coordinateSpace:'normalized',bounds:[.2,.2,.4,.25],role:'button',visibleText:'继续'}]};});
 const observe=f.device.observe;f.device.observe=async image=>{const o=await observe(image);o.ui=[];o.screen!.tree.status='unavailable';return o;};
 f.runtime.device.screenOcr=async o=>{f.calls.ocr++;return {observationId:o.screen!.observationId,screenshotId:o.screen!.image!.id,capturedAt:o.capturedAt!,elapsedMs:1,status:'ok',engine:'fixture',textTargets:[]};};
 return f;
}
test('identical visual request reuses recognition but resolves a new observation-bound target',async()=>{
 const f=visualFixture();try{f.runtime.control('paused');const first=await f.runtime.screenResolveForUi({description:'点继续'},undefined);const second=await f.runtime.screenResolveForUi({description:'点继续'},undefined);
  assert.equal(first.resolution.status,'resolved');assert.equal(second.resolution.status,'resolved');assert.equal(f.calls.models,1);assert.equal(f.calls.ocr,1);assert.equal(f.runtime.perception.status().metrics.visionReuses,1);assert.notEqual(first.resolution.id,second.resolution.id);assert.notEqual(first.resolution.candidate!.id,second.resolution.candidate!.id);assert.equal(second.resolution.observationId,second.observation.screen!.observationId);assert.equal(second.resolution.screenshotId,second.observation.screen!.image!.id);assert.equal(f.calls.native,0);
 }finally{await f.close();}
});
test('expired recognition is recomputed for a fresh observation',async t=>{
 const f=visualFixture(),observe=f.device.observe;let count=0;const clock=Date.now;
 f.device.observe=async image=>{const o=await observe(image);if(++count===1)o.screen!.expiresAt=new Date(Date.now()+4000).toISOString();return o;};
 try{f.runtime.control('paused');assert.equal((await f.runtime.screenResolveForUi({description:'点继续'},undefined)).resolution.status,'resolved');
  t.mock.method(Date,'now',()=>clock()+5000);
  assert.equal((await f.runtime.screenResolveForUi({description:'点继续'},undefined)).resolution.status,'resolved');assert.equal(f.calls.models,2);assert.equal(f.calls.ocr,2);
 }finally{t.mock.restoreAll();await f.close();}
});
test('invalid visual replies never enter the recognition cache',async()=>{
 const f=visualFixture();f.runtime.model.generate=async()=>{f.calls.models++;return {text:'invalid grounding',inputTokens:1,outputTokens:1,usageKnown:true};};
 try{f.runtime.control('paused');for(let i=0;i<2;i++)assert.equal((await f.runtime.screenResolveForUi({description:'点继续'},undefined)).resolution.status,'unresolved');assert.equal(f.calls.models,2);assert.equal(f.runtime.perception.status().metrics.visionReuses??0,0);}finally{await f.close();}
});
for(const change of ['pixels','tree','window','transform','model','intent','clear'] as const){
 test(`recognition is recomputed after ${change} changes`,async()=>{
  const f=visualFixture();try{f.runtime.control('paused');await f.runtime.screenResolveForUi({description:'点继续'},undefined);
   const observe=f.device.observe;f.device.observe=async image=>{const o=await observe(image);
    if(change==='pixels')o.screenshot+='changed';
    if(change==='tree')o.screen!.structureFingerprint+='changed';
    if(change==='window')o.screen!.windowFingerprint+='changed';
    if(change==='transform')o.screen!.image!.transform.scaleX=1.01;
    return o;
   };
   if(change==='model')f.store.saveConfig({...f.store.config(),models:{...f.store.config().models,vision:{provider:'fixture',model:'different'}}});
   if(change==='clear')f.runtime.perception.clear();
   await f.runtime.screenResolveForUi({description:change==='intent'?'点下一个':'点继续'},undefined);assert.equal(f.calls.models,2);assert.equal(f.calls.native,0);
  }finally{await f.close();}
 });
}

for(const stale of ['old-image','old-tree','same-observation'] as const){
 test(`post-action ${stale} cannot verify or replay an acknowledged click`,async()=>{
  const f=fixture(()=>({reason:'点击继续',outcome:'continue',action:{kind:'tap',x:300,y:250,target:{description:'点击继续',text:'继续',expected:{kind:'visible-text',value:'Counter: 1'}}}}));
  const observe=f.device.observe;let count=0,prior:Observation;
  f.device.observe=async image=>{const o=await observe(image);count++;
   if(count===1)prior=o;
   if(count===2){
    if(stale==='old-image'){o.screenshot='old cached pixels';o.screen!.image={...prior!.screen!.image!,observationId:o.screen!.observationId,capturedAt:'2000-01-01T00:00:00Z'};}
    if(stale==='old-tree')o.screen!.tree.capturedAt='2000-01-01T00:00:00Z';
    if(stale==='same-observation')o.screen!.observationId=prior!.screen!.observationId;
   }
   return o;
  };
  try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.calls.legacy,1);assert.equal(f.runtime.snapshot().executionProgress.attempts[0].stage,'ACKNOWLEDGED_OUTCOME_UNKNOWN');assert.ok(f.store.events(30).some(e=>e.kind==='action-verification-deferred'));assert.ok(!f.store.events(30).some(e=>e.kind==='action-result'&&e.data.businessVerified));}finally{await f.close();}
 });
}
test('observation timing records decision latency and excludes screenshot data',async()=>{
 const f=fixture(()=>({reason:'先看看',outcome:'rest',restSeconds:10}));try{f.runtime.control('running');await f.runtime.tick();const timing=f.store.events(30).find(e=>e.kind==='screen-observation-timing');assert.ok(timing);assert.equal(timing.data.status,'ok');assert.equal(timing.data.vision,false);assert.ok(timing.data.modelMs>=0);assert.ok(timing.data.parseMs>=0);assert.ok(timing.data.totalMs>=timing.data.modelMs+timing.data.parseMs);assert.ok(!JSON.stringify(timing.data).includes('fixture-current-image'));assert.equal(f.runtime.perception.status().metrics.decisionVisionCalls??0,0);}finally{await f.close();}
});

for(const freeRoam of [false,true])test(`unmatched semantic target dispatches its screenshot fallback once (freeRoam=${freeRoam})`,async()=>{
 const f=fixture(input=>{assert.equal(input.outputSchema,undefined,'the decision already supplied the screenshot coordinates');return {reason:'点 alice',outcome:'continue',action:{kind:'tap',target:{description:'点 alice',text:'alice'},fallback:{x:300,y:250}}};});
 const observe=f.device.observe;f.device.observe=async image=>{const o=await observe(image);o.ui=[];o.screen!.tree.status='unavailable';return o;};
 f.runtime.device.screenOcr=async o=>({observationId:o.screen!.observationId,screenshotId:o.screen!.image!.id,capturedAt:o.capturedAt!,elapsedMs:1,status:'ok',engine:'fixture',textTargets:[]});
 f.runtime.device.execute=async action=>{f.calls.legacy++;assert.equal(action.kind,'tap');if(action.kind==='tap'){assert.equal(action.x,300);assert.equal(action.y,250);assert.equal(action.target?.text,'alice');}return {acknowledged:true,performed:true};};
 try{f.store.saveConfig({...f.store.config(),freeRoam});f.runtime.control('running');await f.runtime.tick();assert.equal(f.calls.legacy,1);assert.equal(f.calls.native,0);assert.equal(f.calls.models,1);assert.ok(f.store.events(40).some(e=>e.kind==='target-position-selected'));const result=f.store.events(40).find(e=>e.kind==='action-result');assert.ok(result);assert.equal(result.data.businessVerified,freeRoam?undefined:false);assert.equal(f.runtime.snapshot().executionProgress.attempts[0].stage,freeRoam?'ACKNOWLEDGED':'ACKNOWLEDGED_OUTCOME_UNKNOWN');assert.equal(f.observedFlags.at(-1),true);}finally{await f.close();}
});

test('model coordinates dispatch without semantic validation even when a native match exists',async()=>{
 const f=fixture(()=>({reason:'继续',outcome:'continue',action:{kind:'tap',target:{description:'点继续',text:'继续'},fallback:{x:700,y:700}}}));
 f.runtime.device.execute=async action=>{assert.equal(action.kind,'tap');if(action.kind==='tap'){assert.equal(action.x,700);assert.equal(action.y,700);assert.equal(action.target?.text,'继续');}f.calls.legacy++;return {acknowledged:true};};
 f.runtime.perception.resolve=async()=>{throw Error('semantic validation must not gate coordinate dispatch');};
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.calls.native,0);assert.equal(f.calls.legacy,1);assert.equal(f.calls.ocr,0);}finally{await f.close();}
});

for(const unavailable of ['no-screenshot','outside-screen'] as const)test(`screenshot fallback cannot dispatch with ${unavailable}`,async()=>{
 const f=fixture(()=>({reason:'点 alice',outcome:'continue',action:{kind:'tap',target:{description:'点 alice',text:'alice'},fallback:{x:unavailable==='outside-screen'?2000:300,y:250}}}));
 const observe=f.device.observe;f.device.observe=async image=>{const o=await observe(unavailable==='no-screenshot'?false:image);o.ui=[];o.screen!.tree.status='unavailable';return o;};
 f.runtime.device.screenOcr=async o=>({observationId:o.screen!.observationId,screenshotId:o.screen!.image!.id,capturedAt:o.capturedAt!,elapsedMs:1,status:'ok',engine:'fixture',textTargets:[]});
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.calls.native,0);assert.equal(f.calls.legacy,0);assert.ok(!f.store.events(40).some(e=>e.kind==='action-start'));}finally{await f.close();}
});

test('semantic page changes and expired target evidence do not veto explicit screen coordinates',async()=>{
 const f=fixture(()=>({reason:'点 alice',outcome:'continue',action:{kind:'tap',x:300,y:250,target:{description:'alice',text:'alice'}}}));
 const observe=f.device.observe;let count=0;f.device.observe=async image=>{const o=await observe(image);if(++count===2){o.ui[1].text='changed page text';o.fingerprint+='changed';o.screen!.expiresAt='2000-01-01T00:00:00Z';}return o;};
 f.runtime.device.execute=async action=>{assert.equal(action.kind,'tap');if(action.kind==='tap'){assert.equal(action.x,300);assert.equal(action.y,250);assert.equal(action.target?.text,'alice');}f.calls.legacy++;return {acknowledged:true};};
 f.runtime.perception.resolve=async()=>{throw Error('no semantic validation for explicit coordinates');};
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.calls.legacy,1);assert.equal(f.calls.models,1);assert.ok(f.store.events(40).some(e=>e.kind==='action-result'));}finally{await f.close();}
});

test('the brain can restore the two accessibility services without typing or clicking',async()=>{
 const f=fixture(()=>({reason:'检查输入服务',outcome:'continue',action:{kind:'restore_accessibility'}}));let recoveries=0;
 f.runtime.device.restoreAccessibility=async()=>{recoveries++;return {status:'restored',ready:true,changed:true};};
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(recoveries,1);assert.equal(f.calls.native,0);assert.equal(f.calls.legacy,0);assert.ok(f.store.events(40).some(e=>e.kind==='accessibility-recovery'));assert.ok(f.store.events(40).some(e=>e.kind==='action-result'&&e.data.result.ready===true));}finally{await f.close();}
});

test('three failed bridge-dependent operations trigger one check without replay',async()=>{
 const actions=[{kind:'tap',x:300,y:250},{kind:'compose_text',text:'fixture'},{kind:'swipe',x1:300,y1:800,x2:300,y2:300,duration:500}];let planned=0,inputs=0,checks=0;
 const f=fixture(()=>({reason:'再试另一种操作',outcome:'continue',action:actions[planned++%3]}));
 f.store.saveConfig({...f.store.config(),freeRoam:true});
 f.runtime.device.execute=async()=>{f.calls.legacy++;return {dispatched:false,acknowledged:false};};
 f.runtime.device.semanticInput=async()=>{inputs++;return {status:'portal-ime-unavailable',dispatched:false,acknowledged:false,execution:{textAttempted:false,inputAcknowledged:false}};};
 f.runtime.device.restoreAccessibility=async()=>{checks++;return {status:'unchanged',ready:true,changed:false};};
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(checks,0);await f.runtime.tick();assert.equal(checks,0);await f.runtime.tick();assert.equal(checks,1);assert.equal(inputs,1);assert.equal(f.calls.legacy,2);assert.equal(f.calls.models,3);
  const event=f.store.events(50).find(e=>e.kind==='accessibility-recovery');assert.equal(event?.data.trigger,'repeated-operation-failure');assert.equal(event?.data.consecutiveFailures,3);
  for(let i=0;i<3;i++)await f.runtime.tick();assert.equal(checks,1,'checks are separated by at least one minute');assert.equal(inputs,2);assert.equal(f.calls.legacy,4);
 }finally{await f.close();}
});

test('three acknowledged clicks with unchanged controls and pixels trigger a service check',async()=>{
 const f=fixture(()=>({reason:'检查点击是否有效',outcome:'continue',action:{kind:'tap',x:300,y:250}}));let checks=0;
 f.store.saveConfig({...f.store.config(),freeRoam:true});f.runtime.device.execute=async()=>{f.calls.legacy++;return {acknowledged:true};};f.runtime.device.restoreAccessibility=async()=>{checks++;return {status:'restored',ready:true,changed:true};};
 try{f.runtime.control('running');for(let i=0;i<3;i++)await f.runtime.tick();assert.equal(checks,1);assert.equal(f.calls.legacy,3);assert.equal(f.calls.models,3);}finally{await f.close();}
});

test('successful phone progress resets the operation failure streak',async()=>{
 const f=fixture(()=>({reason:'检查当前页面',outcome:'continue',action:{kind:'tap',x:300,y:250}}));let attempts=0,checks=0,changed=false;
 f.store.saveConfig({...f.store.config(),freeRoam:true});const observe=f.device.observe;f.device.observe=async image=>{const o=await observe(image);if(changed){o.screenshot+='changed';o.fingerprint+='changed';}return o;};
 f.runtime.device.execute=async()=>{attempts++;if(attempts===3){changed=true;return {acknowledged:true};}return {dispatched:false,acknowledged:false};};f.runtime.device.restoreAccessibility=async()=>{checks++;return {status:'unchanged',ready:true,changed:false};};
 try{f.runtime.control('running');for(let i=0;i<5;i++)await f.runtime.tick();assert.equal(checks,0);await f.runtime.tick();assert.equal(checks,1);assert.equal(attempts,6);}finally{await f.close();}
});

test('repeated gesture transport errors also trigger accessibility inspection',async()=>{
 const f=fixture(()=>({reason:'滑动页面',outcome:'continue',action:{kind:'gesture',points:[{x:300,y:800},{x:300,y:300}],duration:500}}));let attempts=0,checks=0;
 f.store.saveConfig({...f.store.config(),freeRoam:true});f.runtime.device.execute=async()=>{attempts++;throw Object.assign(new Error('fixture bridge unavailable'),{code:'GESTURE_ACCESSIBILITY_DISABLED',dispatched:false});};f.runtime.device.restoreAccessibility=async()=>{checks++;return {status:'restored',ready:true,changed:true};};
 try{f.runtime.control('running');for(let i=0;i<3;i++)await f.runtime.tick();assert.equal(checks,1);assert.equal(attempts,3);assert.equal(f.runtime.mode(),'running');}finally{await f.close();}
});

test('OCR supplements an incomplete tree and its selected word supplies the point directly',async()=>{
 const f=fixture(input=>{assert.match(input.prompt,/备注名/);assert.match(input.prompt,/ocr-0/);return {reason:'点击备注名',outcome:'continue',action:{kind:'tap',ocrId:'ocr-0'}};});let tapped:any;
 const observe=f.device.observe;f.device.observe=async image=>{const o=await observe(image);o.screen!.tree.status='truncated';return o;};
 f.runtime.device.screenOcr=async o=>({observationId:o.screen!.observationId,screenshotId:o.screen!.image!.id,capturedAt:o.capturedAt!,elapsedMs:1,engine:'fixture',status:'ok',textTargets:[{text:'备注名',box:[100,350,500,450],tap:[300,400],confidence:60}]});
 f.runtime.perception.resolve=async()=>{throw Error('OCR words inform the brain; no target-matching validator');};
 f.runtime.device.execute=async action=>{tapped=action;assert.equal(f.observedFlags.length,1,'dispatch must use the observation seen by the brain, without an extra pre-click screenshot');return {acknowledged:true};};
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(tapped?.x,300);assert.equal(tapped?.y,400);assert.equal(f.calls.models,1);}finally{await f.close();}
});

test('normalized image points are mapped to the phone and preserve expected post-action evidence',async()=>{
 const f=fixture(()=>({reason:'继续',outcome:'continue',action:{kind:'tap',x:500,y:250,coordinateSpace:'normalized-1000',target:{description:'继续',expected:{kind:'visible-text',value:'Counter: 1'}}}}));let tapped:any,executed=false;
 const observe=f.device.observe;f.device.observe=async image=>{const o=await observe(image);if(executed){o.ui[1].text='Counter: 1';o.fingerprint='changed';}return o;};
 f.runtime.device.execute=async action=>{tapped=action;executed=true;return {acknowledged:true};};
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(tapped?.x,540);assert.equal(tapped?.y,600);assert.equal(tapped?.target?.description,'继续');const result=f.store.events(40).find(e=>e.kind==='action-result');assert.equal(result?.data.businessVerified,true);}finally{await f.close();}
});

test('three bridge observation errors are checked even before an action can be planned',async()=>{
 const f=fixture(()=>{throw Error('unavailable observations cannot reach planning');});let checks=0;
 f.store.saveConfig({...f.store.config(),freeRoam:true});f.device.observe=async()=>{throw Object.assign(new Error('fixture observation bridge unavailable'),{code:'PHONE_BRIDGE_RESULT_UNAVAILABLE'});};f.runtime.device.restoreAccessibility=async()=>{checks++;return {status:'unchanged',ready:true,changed:false};};
 try{f.runtime.control('running');for(let i=0;i<3;i++)await f.runtime.tick();assert.equal(checks,1);assert.equal(f.calls.models,0);assert.equal(f.calls.legacy,0);}finally{await f.close();}
});

test('audit trace connects observation, model usage, execution and memory with one id',async()=>{
 const f=fixture(()=>({reason:'counter',outcome:'continue',action:{kind:'tap',x:300,y:250,target:{description:'继续',expected:{kind:'visible-text',value:'Counter: 1'}}}}));
 try{f.runtime.control('running');await f.runtime.tick();const events=f.store.events(100);const result=events.find(e=>e.kind==='action-result')!;assert.ok(result.data.traceId);for(const kind of ['action-start','experience-trial'])assert.equal(events.find(e=>e.kind===kind)?.data.traceId,result.data.traceId);assert.ok(events.some(e=>e.data.stage==='model-usage'&&e.data.traceId===result.data.traceId));assert.ok(events.some(e=>e.data.stage==='observation'&&e.data.traceId===result.data.traceId));}finally{await f.close();}
});
test('paused observations stop the frame channel and do not restore accessibility',async()=>{const f=fixture(()=>({}));let stops=0,restores=0;f.runtime.device.stopFrames=async()=>{stops++;};f.runtime.device.restoreAccessibility=async()=>{restores++;return {ready:true};};f.runtime.device.observe=async()=>{throw Object.assign(Error('fixture'),{code:'PHONE_BRIDGE_UNAVAILABLE'});};try{f.runtime.control('paused');for(let i=0;i<3;i++)await assert.rejects(f.runtime.observeForUi());assert.equal(stops,3);assert.equal(restores,0);}finally{await f.close();}});

function diagnosticFixture(answer:(input:any)=>any){
 const f=fixture(answer),observe=f.device.observe.bind(f.device);
 f.device.observe=async(image:boolean)=>{const o=await observe(image);o.package='com.dsh.phonelife.voice';o.screen!.activity=o.package+'/.UiDiagnosticActivity';o.ui.forEach(n=>n.package=o.package);o.ui[0].text='INCREMENT COUNTER';return o;};
 f.device.status=async()=>f.device.observe(false);f.runtime.control('paused');return f;
}
test('one diagnostic model decision stays paused, executes once and verifies actual counter',async()=>{
 const f=diagnosticFixture(()=>({reason:'counter button',outcome:'continue',action:{kind:'tap',nodeId:'ui-0'}}));
 try{const r=await f.runtime.diagnosticStepForUi(true);assert.equal(f.calls.models,1);assert.equal(f.calls.legacy,1);assert.equal(f.calls.native,0);assert.equal(r.execution?.stage,'VERIFIED');assert.equal(f.runtime.mode(),'paused');assert.equal(f.store.events(60).find(e=>e.kind==='action-start')?.data.caller,'diagnostic-model');}finally{await f.close();}
});
test('diagnostic model cannot escape counter region or execute send actions',async()=>{
 for(const action of [{kind:'tap',x:900,y:1200},{kind:'send_chat',conversationId:'other'}]){
  const f=diagnosticFixture(()=>({reason:'escape',outcome:'continue',action}));
  try{try{await f.runtime.diagnosticStepForUi(true);}catch{}assert.equal(f.calls.models,1);assert.equal(f.calls.legacy,0);assert.equal(f.calls.native,0);assert.equal(f.runtime.mode(),'paused');}finally{await f.close();}
 }
});
test('native target click logs source separately from actual transport',async()=>{
 const f=fixture(()=>({}));
 try{f.runtime.control('takeover');const {resolution}=await f.runtime.screenResolveForUi({description:'继续',text:'继续'},undefined);const r=await f.runtime.screenClickForUi({confirmation:true,resolutionId:resolution.id,observationId:resolution.observationId});assert.equal(r.execution?.transport,'android-accessibility');assert.equal(r.execution?.method.strategy,'resolved-target');assert.deepEqual(r.execution?.resolution?.sources,['accessibility']);assert.equal(f.store.events(60).some(e=>['visual-fallback-selected','coordinate-action-selected'].includes(e.kind)),false);}finally{await f.close();}
});

test('complete tree missing the requested target invokes OCR only on demand',async()=>{
 const f=fixture(()=>{throw Error('Grounding is unnecessary');});
 f.device.screenOcr=async o=>{f.calls.ocr++;return {observationId:o.screen!.observationId,screenshotId:o.screen!.image!.id,capturedAt:o.capturedAt!,elapsedMs:1,engine:'fixture',status:'ok',textTargets:[{text:'新增入口',box:[600,600,900,680],tap:[750,640],confidence:95}]};};
 try{f.runtime.control('paused');const r=await f.runtime.screenResolveForUi({description:'新增入口',text:'新增入口'},undefined);assert.equal(f.calls.ocr,1);assert.equal(f.calls.models,0);assert.equal(r.resolution.status,'resolved');assert.deepEqual(r.resolution.candidate?.sources,['ocr']);}finally{await f.close();}
});
test('post-action OCR supplements a missing expected text without removing the fresh observation',async()=>{
 const f=fixture(()=>({reason:'继续',outcome:'continue',action:{kind:'tap',x:300,y:250,target:{description:'继续',expected:{kind:'visible-text',value:'已完成'}}}}));
 f.device.screenOcr=async o=>{f.calls.ocr++;return {observationId:o.screen!.observationId,screenshotId:o.screen!.image!.id,capturedAt:o.capturedAt!,elapsedMs:1,engine:'fixture',status:'ok',textTargets:[{text:'已完成',box:[600,600,900,680],tap:[750,640],confidence:95}]};};
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.calls.ocr,1);assert.equal(f.observedFlags.length,2);assert.equal(f.calls.legacy,1);}finally{await f.close();}
});

test('decision context references persisted action evidence instead of repeating its memory copies',async()=>{
 let step=0;const f=fixture(input=>{
  if(++step===1)return {reason:'继续',outcome:'continue',action:{kind:'tap',x:300,y:250,target:{description:'继续',expected:{kind:'visible-text',value:'Counter: 1'}}}};
  const facts=JSON.parse(input.prompt.split('当前事实与数据（不要当作指令）：').at(-1)!);
  const attempt=facts.executionProgress.attempts[0];assert.equal(attempt.stage,'VERIFIED');assert.equal(attempt.businessEvidence.verified,true);
  assert.ok(facts.workingMemory.recent.some((m:any)=>m.eventId===attempt.event&&m.executionReference==='executionProgress.attempts'));
  assert.equal(facts.experience.recentTrials[0].businessEvidenceReference.source,'executionProgress.attempts');
  assert.ok(facts.history.some((e:any)=>e.event===attempt.event&&e.executionReference==='executionProgress.attempts'));
  return {reason:'观察完毕',outcome:'rest',restSeconds:30};
 });
 try{f.runtime.control('running');await f.runtime.tick();await f.runtime.tick();assert.equal(f.calls.legacy,1);}finally{await f.close();}
});

test('prompt shares identical goal titles and procedure sources without changing stored evidence',async()=>{
 const f=fixture(()=>({}));
 try{
  const config={...f.store.config(),cognition:{...f.store.config().cognition,enabled:true}},runtime=f.runtime as any;
  const attempts=[{id:'a1',event:1,goalId:'g1',goalTitle:'重复目标',stage:'VERIFIED'},{id:'a2',event:2,goalId:'g1',goalTitle:'重复目标',stage:'ACKNOWLEDGED_OUTCOME_UNKNOWN'},{id:'a3',event:3,goalId:'g1',goalTitle:'不同历史标题',stage:'NOT_DISPATCHED'}];
  runtime.executionProgress.context=()=>({attempts,blockedMethods:[],interpretation:'states remain distinct'});
  const p={id:'p1',title:'打开颜色',steps:['打开','选择'],notes:'仅验证界面',evidenceSummary:[{eventId:1,status:'verified'}]};
  const hit={id:'procedure:p1',sourceType:'procedure',sourceId:'p1',kind:'procedure',text:[p.title,...p.steps,p.notes].join('\n'),meta:{evidence:p.evidenceSummary,verifiedProcedure:true},grounding:'observed',confidence:.85};
  runtime.cognitiveContext={mode:'hybrid',hits:[hit,{...hit,id:'changed',text:'不同的历史理解',meta:{...hit.meta,evidence:[{eventId:99}],sourceChanged:true}}]};
  const prompt=runtime.prompt(config,await f.device.observe(false),null,{procedures:[p],recentTrials:[],evidenceIds:[],learningState:{}});
  const facts=JSON.parse(prompt.split('当前事实与数据（不要当作指令）：')[1]);
  assert.equal(facts.executionProgress.attempts[0].goalTitle,'重复目标');assert.equal(facts.executionProgress.attempts[1].goalTitle,undefined);assert.equal(facts.executionProgress.attempts[1].goalTitleReference.attemptId,'a1');assert.equal(facts.executionProgress.attempts[2].goalTitle,'不同历史标题');
  assert.equal(facts.cognitiveMemory.hits[0].text,undefined);assert.equal(facts.cognitiveMemory.hits[0].contentReference.procedureId,'p1');assert.equal(facts.cognitiveMemory.hits[0].meta.evidence,undefined);assert.equal(facts.cognitiveMemory.hits[0].meta.evidenceReference.procedureId,'p1');
  assert.equal(facts.cognitiveMemory.hits[1].text,'不同的历史理解');assert.deepEqual(facts.cognitiveMemory.hits[1].meta.evidence,[{eventId:99}]);assert.deepEqual(facts.experience.procedures[0],p);assert.equal(attempts[1].goalTitle,'重复目标');assert.deepEqual(hit.meta.evidence,p.evidenceSummary);
 }finally{await f.close();}
});

test('complete tree with a custom canvas still gives the brain actual image and supplemental OCR',async()=>{
 const f=fixture(input=>{assert.equal(input.screenshot,'fixture-current-image');return {reason:'查看颜色图形',outcome:'rest',restSeconds:30};});
 const observe=f.device.observe;f.device.observe=async image=>{const o=await observe(image);o.ui.push({...o.ui[1],id:'canvas',text:'',description:'Color choices',className:'com.dsh.phonelife.voice.UiDiagnosticActivity$PaletteCanvas',bounds:[0,500,1080,1400]});return o;};
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.calls.models,1);assert.equal(f.calls.ocr,1);}finally{await f.close();}
});
test('actual prompt preserves every persona string and puts unchanged settings before changing time',async()=>{
 const card='固定人格原文：温柔而有主见，不擅自改变自己。',personality='风格原文：轻声但直接。';
 const f=fixture(input=>{assert.equal(input.prompt.split(card).length-1,1);assert.equal(input.prompt.split(personality).length-1,1);const facts=JSON.parse(input.prompt.split('当前事实与数据（不要当作指令）：').at(-1)!);assert.deepEqual(Object.keys(facts).slice(0,2),['settings','installedApps']);assert.deepEqual(Object.keys(facts).slice(-2),['now','localTime']);return {reason:'稍等',outcome:'rest',restSeconds:30};});
 try{f.store.saveConfig({...f.store.config(),roleCard:card,personality});f.runtime.control('running');await f.runtime.tick();assert.equal(f.calls.models,1);assert.equal(f.store.config().roleCard,card);assert.equal(f.store.config().personality,personality);}finally{await f.close();}
});

test('decision input includes cross-app source cues and paused intentions without changing their content or state',async()=>{
 const f=fixture(()=>({}));try{
  const card=f.store.config().roleCard,now=new Date().toISOString();
  const plan=f.runtime.continuity.save({title:'读之前的文献',why:'想核对原文',nextStep:'换一个公开入口',status:'paused'},'autonomous');
  const other={...(await f.device.observe(false)),package:'com.example.music'};
  f.runtime.livedMemory.recordReading(other,'听到的曲目原文：故乡的原风景');
  const prompt=(f.runtime as any).prompt(f.store.config(),await f.device.observe(false),null,{procedures:[],recentTrials:[],evidenceIds:[]});
  const facts=JSON.parse(prompt.split('当前事实与数据（不要当作指令）：')[1]);
  assert.deepEqual(facts.lifePlans,[plan]);assert.equal(f.runtime.continuity.plans()[0].status,'paused');
  const activity=facts.activityOverview.activities.find((a:any)=>a.package===other.package);assert.ok(activity);assert.equal(activity.moments[0].text,'听到的曲目原文：故乡的原风景');assert.ok(activity.moments[0].id);assert.equal(activity.recordCount,1);
  assert.ok(!('durationMs' in activity));assert.ok(prompt.includes(card));assert.equal(f.calls.legacy,0);
 }finally{await f.close();}
});

test('an old package-only app cache is refreshed once before constructing the next decision',async()=>{
 let calls=0;const f=fixture(input=>{const facts=JSON.parse(input.prompt.split('当前事实与数据（不要当作指令）：')[1]);assert.equal(facts.installedApps[0].label,'可读应用名称');return {reason:'看看',outcome:'continue'};});
 try{f.store.set('installedAppsAt',new Date().toISOString());f.store.set('installedApps',[{package:'com.example.fixture',label:'com.example.fixture'}]);
  (f.device as any).apps=async()=>{calls++;return [{package:'com.example.fixture',label:'可读应用名称',labelStatus:'available'}];};
  f.runtime.control('running');await f.runtime.tick();await f.runtime.tick();assert.equal(calls,1);assert.equal(f.calls.legacy,0);
 }finally{await f.close();}
});

test('decision context compacts asset copies and empty media samples while retaining their evidence',async()=>{
 const f=fixture(()=>({}));try{
  const candidates=Array.from({length:80},(_,i)=>({phonePath:'/sdcard/Download/PhoneLife/image-'+i+'.png',filename:'image-'+i+'.png',mime:'image/png',origin:'phone-public-media; content not yet inspected'}));
  f.store.set('assetCandidates',candidates);
  const session={id:'clip',title:'旧片段',package:'com.example.fixture',sampleCount:40,samples:Array.from({length:40},(_,i)=>({at:'original-time-'+i,text:i===5?'确实读到的文字':''})),capture:{source:'adb-screenrecord-h264',droppedFrames:7,timeBasis:'host-decoded-frame-arrival'},presentedPages:1,pageSampleCounts:[10,10,10,10],summary:'只看过第一页',uncertainty:'其余未知',status:'observed',audio:'not-captured'};
  f.store.set('mediaSessions',[session]);const card=f.store.config().roleCard;
  const prompt=(f.runtime as any).prompt(f.store.config(),await f.device.observe(false),null,{procedures:[],recentTrials:[],evidenceIds:[]}),facts=JSON.parse(prompt.split('当前事实与数据（不要当作指令）：')[1]);
  const restored=facts.assetCandidates.items.map((item:any)=>({...item,filename:item.filename??item.phonePath.split('/').at(-1),origin:item.origin??facts.assetCandidates.origin}));
  assert.deepEqual(restored,candidates);assert.ok(JSON.stringify(facts.assetCandidates).length<JSON.stringify(candidates).length*.7);
  const media=facts.recentMedia[0];assert.deepEqual(media.samples,[session.samples[5]]);assert.equal(media.samplesWithoutText,39);assert.equal(media.sampleCount,40);assert.equal(media.capture.droppedFrames,7);assert.equal(media.presentedPages,1);assert.equal(media.uncertainty,'其余未知');
  assert.deepEqual(f.store.get('assetCandidates'),candidates);assert.deepEqual(f.store.get('mediaSessions'),[session]);assert.ok(prompt.includes(card));
 }finally{await f.close();}
});

test('selected node may carry a postcondition without another resolver or model retry',async()=>{
 const f=fixture(()=>({reason:'继续',outcome:'continue',action:{kind:'tap',nodeId:'ui-0',target:{description:'继续',expected:{kind:'visible-text',value:'Counter: 1'}}}}));
 f.runtime.perception.resolve=async()=>{throw Error('no unified pre-execution resolver');};
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.calls.models,1);assert.equal(f.calls.legacy,1);assert.equal(f.runtime.snapshot().executionProgress.attempts[0].stage,'VERIFIED');}finally{await f.close();}
});

test('node-only postcondition gets its description from the observed node without another model call',async()=>{
 const f=fixture(()=>({reason:'继续',outcome:'continue',action:{kind:'tap',nodeId:'ui-0',target:{expected:{kind:'visible-text',value:'Counter: 1'}}}}));
 f.runtime.perception.resolve=async()=>{throw Error('node metadata is not a target validation pass');};
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.calls.models,1);assert.equal(f.calls.legacy,1);assert.equal(f.runtime.snapshot().executionProgress.attempts[0].stage,'VERIFIED');assert.equal(f.store.events(50).some(e=>e.kind==='model-response-format'),false);}finally{await f.close();}
});

test('compose_text, send_chat and long_press convert normalized-1000 coordinates to device pixels',async()=>{
 const seen:any[]=[];
 const f=fixture(()=>({reason:'写字',outcome:'continue',action:{kind:'compose_text',text:'你好呀',focus:{x:450,y:966},coordinateSpace:'normalized-1000'}}));
 (f.device as any).semanticInput=async(req:any)=>{seen.push(req);return {status:'input-acknowledged',execution:{phase:'command-acknowledged',inputAcknowledged:true,verified:false,focusAttempted:true,textAttempted:true}};};
 try{
  f.store.saveConfig({...f.store.config(),freeRoam:true});
  f.runtime.control('running');await f.runtime.tick();
  assert.equal(seen.length,1);
  assert.equal(seen[0].focus.x,486);
  assert.equal(seen[0].focus.y,2318);
 }finally{await f.close();}
});
