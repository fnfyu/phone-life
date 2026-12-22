import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {Store} from '../src/store.js';
import {ExecutionProgress} from '../src/execution-progress.js';
import {verifyScreenTarget} from '../src/screen-verification.js';
import {structuredTextSufficient} from '../src/screen-perception.js';
import {defaultConfig,type Action,type Observation,type UiNode} from '../src/types.js';
import type {TargetExpectation,TargetResolution} from '../src/screen-types.js';

function frame(id:string):Observation{
 const at=new Date().toISOString();
 return {serial:'FIXTURE',connected:true,package:'com.example.fixture',battery:90,temperature:25,width:1080,height:2400,observedAt:at,fingerprint:'tree-'+id,visualFingerprint:'pixels-'+id,ui:[],screen:{protocolVersion:1,observationId:id,windowId:'1',windowFingerprint:'window',structureFingerprint:'tree-'+id,activity:'Main',geometry:{width:1080,height:2400,rotation:0,displayId:0,insets:{left:0,top:0,right:0,bottom:0,known:true},safeBounds:[0,0,1080,2400]},windows:[],tree:{source:'accessibility',status:'complete',capturedAt:at,elapsedMs:1,passwordEvidence:'negative'},image:{id:'image-'+id,observationId:id,capturedAt:at,source:'adb-screencap',width:1080,height:2400,sha256:'pixels-'+id,phoneActionable:true,transform:{crop:[0,0,1080,2400],rotation:0,scaleX:1,scaleY:1}},protection:{secureWindow:false,secureEvidence:'system',passwordEvidence:'negative'},diagnostics:[],expiresAt:new Date(Date.now()+60000).toISOString(),current:true}};
}
function node(text:string,extra:Partial<UiNode>={}):UiNode{return {id:'ui-1',text,description:'',resourceId:'fixture:status',className:'TextView',package:'com.example.fixture',bounds:[100,400,500,500],clickable:false,editable:false,password:false,visible:true,enabled:true,...extra};}
function target(expected?:TargetExpectation,label='继续'):TargetResolution{
 const candidate:NonNullable<TargetResolution['candidate']>={id:'candidate',description:label,boundsPx:[100,200,500,300],anchorBoundsPx:[100,200,500,300],pointPx:{x:300,y:250},windowId:'1',role:'button',labels:[label],sources:['accessibility'],confidenceInfo:[],visible:true,enabled:true,clickable:true,diagnostics:[]};
 return {id:'resolution',status:'resolved',observationId:'before',deviceId:'FIXTURE',appId:'com.example.fixture',windowId:'1',windowFingerprint:'window',description:'继续',intent:{description:'继续',expected},candidate,candidates:[candidate],diagnostics:[],resolvedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString(),elapsedMs:1};
}
const action=(r:TargetResolution):Action=>({kind:'tap',target:r.intent,x:300,y:250});
const ack={acknowledged:true,dispatched:true};
function fixture(run:(p:ExecutionProgress,store:Store)=>void){
 const root=mkdtempSync(join(tmpdir(),'phone-screen-verification-')),store=new Store(root);
 try{run(new ExecutionProgress(store),store);}finally{store.close();assert.equal(dirname(resolve(root)).toLowerCase(),resolve(tmpdir()).toLowerCase());assert.ok(basename(root).startsWith('phone-screen-verification-'));rmSync(root,{recursive:true,force:true});}
}
function observed(p:ExecutionProgress,r:TargetResolution,before:Observation,after:Observation,result:unknown=ack){
 const a=action(r),attempt=p.begin(a,before,1,null,'fixture','accessibility',r);p.dispatch(attempt.id);p.acknowledge(attempt.id,result);
 const evidence=verifyScreenTarget(r,a,before,after,result);
 return {evidence,attempt:p.observe(attempt.id,before,after,result,evidence)};
}

for(const kind of ['visible-text','package','activity','node-state'] as const){
 test(`expected ${kind} transition persists sourced limited verification`,()=>fixture(p=>{
  const before=frame('before'),after=frame('after');
  let expected:TargetExpectation={kind,value:'完成'};
  if(kind==='visible-text')after.ui=[node('完成')];
  if(kind==='package'){expected.value='com.example.destination';after.package=expected.value;}
  if(kind==='activity'){expected.value='Details';after.screen!.activity='Details';}
  if(kind==='node-state'){expected={kind,value:'selected',resourceId:'fixture:toggle',property:'selected',state:true};before.ui=[node('',{resourceId:'fixture:toggle',selected:false})];after.ui=[node('',{resourceId:'fixture:toggle',selected:true})];}
  const {evidence,attempt}=observed(p,target(expected),before,after);
  assert.ok(evidence);assert.equal(evidence.source,kind==='package'||kind==='activity'?'system':'accessibility');
  assert.equal(evidence.observationId,'after');assert.equal(evidence.deliveryVerified,false);assert.equal(evidence.goalAchieved,false);
  assert.equal(attempt.stage,'VERIFIED');assert.equal(attempt.goalAchieved,false);assert.deepEqual(p.attempts()[0].businessEvidence,evidence);
  assert.equal(attempt.progress,kind==='package'||kind==='activity'?'navigation-changed':'business-verified');
 }));
}
test('new screenshot-bound OCR text supplies explicit OCR provenance',()=>fixture(p=>{
 const before=frame('before'),after=frame('after');after.screen!.tree={...after.screen!.tree,source:'none',status:'empty'};
 after.ocr={observationId:'after',screenshotId:'image-after',capturedAt:after.observedAt,elapsedMs:2,engine:'fixture',status:'ok',textTargets:[{text:'完成',box:[100,400,500,500],tap:[300,450],confidence:95}]};
 const {evidence,attempt}=observed(p,target({kind:'visible-text',value:'完成'}),before,after);
 assert.equal(evidence?.source,'ocr');assert.equal(attempt.stage,'VERIFIED');
 after.ocr.screenshotId='old-image';assert.equal(verifyScreenTarget(target({kind:'visible-text',value:'完成'}),action(target()),before,after,ack),undefined);
}));

for(const scenario of ['ack-only','hash-only','generic-verified','static-video','send','payment','already-visible','caption','editable','stale-after','wrong-device','secure-after','no-ack'] as const){
 test(`${scenario} is not semantic business verification`,()=>fixture(p=>{
  const before=frame('before'),after=frame('after');let r=target({kind:'visible-text',value:'完成'}),result:Record<string,unknown>={...ack};
  if(scenario==='ack-only'){after.fingerprint=before.fingerprint;after.visualFingerprint=before.visualFingerprint;}
  if(scenario==='generic-verified')result={...ack,verified:true,sent:true,deliveryVerified:true};
  if(scenario==='static-video'){r=target({kind:'visible-text',value:'正在播放'},'播放');after.ui=[node('正在播放')];}
  if(scenario==='send'||scenario==='payment'){r=target({kind:'visible-text',value:'完成'},scenario==='send'?'发送':'付款');after.ui=[node('完成')];}
  if(scenario==='already-visible'){before.ui=[node('完成')];after.ui=[node('完成')];}
  if(scenario==='caption')after.ui=[node('完成',{resourceId:'video:subtitle'})];
  if(scenario==='editable')after.ui=[node('完成',{editable:true})];
  if(scenario==='stale-after'){after.ui=[node('完成')];after.screen!.current=false;}
  if(scenario==='wrong-device'){after.ui=[node('完成')];after.serial='OTHER';}
  if(scenario==='secure-after'){after.ui=[node('完成')];after.screen!.protection.secureWindow=true;}
  if(scenario==='no-ack'){after.ui=[node('完成')];result={acknowledged:false};}
  const {evidence,attempt}=observed(p,r,before,after,result);
  assert.equal(evidence,undefined);assert.equal(attempt.stage,scenario==='no-ack'?'DISPATCH_OUTCOME_UNKNOWN':'ACKNOWLEDGED_OUTCOME_UNKNOWN');assert.equal(attempt.businessEvidence,undefined);assert.equal(attempt.goalAchieved,false);
 }));
}

for(const freeRoam of [false,true])for(const acknowledged of [false,true])for(const label of ['发送','付款','删除','分享','安装','授权']){
 test(`unknown ${label} ${freeRoam?"keeps free-mode dispatch available":"cannot replay across strategies"} (freeRoam=${freeRoam}, ACK=${acknowledged})`,()=>fixture((p,store)=>{
  store.saveConfig({...defaultConfig,freeRoam,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true});
  const before=frame('before'),r=target(undefined,label),a=action(r);
  assert.equal(p.assess(a,before,'accessibility',r).allowed,true);
  const attempt=p.begin(a,before,1,null,'fixture','accessibility',r);p.dispatch(attempt.id);
  if(acknowledged)p.acknowledge(attempt.id,ack);
  const after=frame('after'); // New image/tree hashes cannot erase unknown business effects.
  for(const strategy of ['ocr','vision','adb-coordinate']){
   const assessment=p.assess(a,after,strategy,r);assert.equal(assessment.allowed,freeRoam);
   if(!assessment.allowed)assert.equal(assessment.kind,'uncertain-repeat');
  }
  const raw=p.assess({kind:'tap',x:300,y:250},after,'legacy');assert.equal(raw.allowed,freeRoam);
  if(!raw.allowed)assert.equal(raw.kind,'uncertain-repeat');
  assert.equal(p.attempts().length,1);assert.equal(p.attempts()[0].stage,freeRoam?(acknowledged?'ACKNOWLEDGED':'SUBMITTED'):(acknowledged?'ACKNOWLEDGED_OUTCOME_UNKNOWN':'DISPATCH_OUTCOME_UNKNOWN'));
  assert.equal(store.events(20).some(e=>e.kind==='execution-repeat-prevented'&&e.data.noReplay===true),!freeRoam);
 }));
}
test('explicit NOT_DISPATCHED is not mistaken for an unknown semantic side effect',()=>fixture(p=>{
 const before=frame('before'),r=target(undefined,'发送'),a=action(r),attempt=p.begin(a,before,1,null,'fixture','accessibility',r);
 p.dispatch(attempt.id);p.acknowledge(attempt.id,{dispatched:false,acknowledged:false});
 assert.equal(p.attempts()[0].stage,'NOT_DISPATCHED');assert.equal(p.assess(a,frame('after'),'vision',r).allowed,true);
 // This only permits reconsideration: fresh Safety/Runtime checks still own dispatch.
}));

test('structuredTextSufficient rejects IME-only or lone input trees so screenshots stay attached',()=>{
 const imeOnly=frame('ime-only');
 imeOnly.package='com.tencent.mm';
 imeOnly.ui=[node('Switch',{package:'com.dsh.phonelife.voice',clickable:true})];
 assert.equal(structuredTextSufficient(imeOnly),false);

 const loneEditor=frame('lone-editor');
 loneEditor.package='com.tencent.mm';
 loneEditor.ui=[
  node('改好啦，现在叫小鲸鱼~',{package:'com.tencent.mm',editable:true,clickable:true}),
  node('Switch',{package:'com.dsh.phonelife.voice',clickable:true}),
 ];
 assert.equal(structuredTextSufficient(loneEditor),false);

 const richForeground=frame('rich-fg');
 richForeground.package='com.tencent.mm';
 richForeground.ui=[
  node('alice',{id:'ui-1',package:'com.tencent.mm'}),
  node('发送',{id:'ui-2',package:'com.tencent.mm',clickable:true}),
 ];
 assert.equal(structuredTextSufficient(richForeground),true);
});
