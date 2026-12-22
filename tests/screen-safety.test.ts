import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {Store} from '../src/store.js';
import {Safety} from '../src/safety.js';
import {defaultConfig,type Action,type Observation} from '../src/types.js';
import type {TargetResolution} from '../src/screen-types.js';

function fixture(run:(s:Safety,o:Observation,r:TargetResolution,a:Action,store:Store)=>void){
 const root=mkdtempSync(join(tmpdir(),'phone-screen-safety-')),store=new Store(root);
 try{
  const at=new Date().toISOString(),expiresAt=new Date(Date.now()+60000).toISOString();
  const o:Observation={serial:'FIXTURE',connected:true,package:'com.tencent.mm',battery:90,temperature:25,width:1080,height:2400,observedAt:at,fingerprint:'tree',screenshot:'synthetic-only',ui:[],screen:{protocolVersion:1,observationId:'obs-1',windowId:'1',windowFingerprint:'window-1',structureFingerprint:'tree',activity:'Chat',geometry:{width:1080,height:2400,rotation:0,displayId:0,insets:{left:0,top:0,right:0,bottom:0,known:true},safeBounds:[0,0,1080,2400]},windows:[],tree:{source:'accessibility',status:'complete',capturedAt:at,elapsedMs:1,passwordEvidence:'negative'},protection:{secureWindow:false,secureEvidence:'system',passwordEvidence:'negative'},diagnostics:[],expiresAt,current:true}};
  const candidate:NonNullable<TargetResolution['candidate']>={id:'candidate',description:'继续',boundsPx:[100,200,500,300],anchorBoundsPx:[100,200,500,300],pointPx:{x:300,y:250},windowId:'1',role:'button',labels:['继续'],sources:['accessibility'],confidenceInfo:[],visible:true,enabled:true,clickable:true,diagnostics:[]};
  const r:TargetResolution={id:'resolution',status:'resolved',observationId:'obs-1',deviceId:'FIXTURE',appId:o.package,windowId:'1',windowFingerprint:'window-1',description:'继续',intent:{description:'继续'},candidate,candidates:[candidate],diagnostics:[],resolvedAt:at,expiresAt,elapsedMs:1};
  run(new Safety(store),o,r,{kind:'tap',target:r.intent,x:300,y:250},store);
 }finally{store.close();assert.equal(dirname(resolve(root)).toLowerCase(),resolve(tmpdir()).toLowerCase());assert.ok(basename(root).startsWith('phone-screen-safety-'));rmSync(root,{recursive:true,force:true});}
}
const config={...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,freeRoam:false,everydayActions:true,allowVisualActions:true,allowAutoMessages:false,allowDestructiveActions:false};

for(const freeRoam of [false,true]){
 test(`current semantic target is allowed (freeRoam=${freeRoam})`,()=>fixture((s,o,r,a)=>assert.equal(s.check(a,o,{...config,freeRoam},null,false,r).allowed,true)));
 for(const fault of ['ambiguous','stale','expired','observation','device','app','window','candidate-window','point','intent','not-current','secure','no-consent','missing-resolution'] as const){
  test(`semantic ${fault} ${freeRoam?'does not gate free-mode dispatch':fault==='missing-resolution'?'keeps explicit coordinate choice':'blocks before policy'} (freeRoam=${freeRoam})`,()=>fixture((s,o,r,a)=>{
   const c={...config,freeRoam};
   switch(fault){
    case 'ambiguous':case 'stale':r.status=fault;break;
    case 'expired':r.expiresAt=new Date(0).toISOString();break;
    case 'observation':r.observationId='old-observation';break;
    case 'device':r.deviceId='OTHER';break;
    case 'app':r.appId='com.other.app';break;
    case 'window':r.windowFingerprint='old-window';break;
    case 'candidate-window':r.candidate!.windowId='other-window';break;
    case 'point':assert.equal(a.kind,'tap');if(a.kind==='tap')a.x=301;break;
    case 'intent':r.intent={description:'different intent'};break;
    case 'not-current':o.screen!.current=false;break;
    case 'secure':o.screen!.protection.secureWindow=true;break;
    case 'no-consent':c.dataConsent=false;break;
   }
   const verdict=s.check(a,o,c,null,true,fault==='missing-resolution'?undefined:r);
   if(freeRoam||fault==='missing-resolution'){assert.equal(verdict.allowed,true);return;}
   assert.equal(verdict.allowed,false);assert.equal(verdict.approval,undefined);assert.equal(verdict.action,undefined);assert.match(verdict.reason,/未派发/);
  }));
 }
}
for(const [label,risk] of [['立即付款','支付/金钱操作'],['删除记录','高风险操作'],['发送','发送消息'],['允许访问','系统授权']]){
 test(`ordinary policy checks actual ${label} label despite benign intent`,()=>fixture((s,o,r,a,store)=>{
  r.candidate!.labels=[label];
  const verdict=s.check(a,o,config,null,true,r);
  assert.equal(verdict.allowed,false);assert.ok(verdict.approval);assert.equal(verdict.approval.risk,risk);
  assert.deepEqual(verdict.approval.targetBinding,{windowFingerprint:r.windowFingerprint,intent:JSON.stringify(r.intent),labels:JSON.stringify([label]),bounds:r.candidate!.boundsPx});
  assert.equal(store.approvals().length,1);
  assert.equal(s.check(a,o,config,null,true,r).approval?.id,verdict.approval.id,'same target reuses pending approval');
 }));
}
for(const change of ['labels','bounds','intent','window'] as const){
 test(`approved semantic target rejects changed ${change}`,()=>fixture((s,o,r,a,store)=>{
  r.candidate!.labels=['付款'];const requested=s.check(a,o,config,null,true,r).approval;assert.ok(requested);
  const approved=s.approve(requested.id,true);
  if(change==='labels')r.candidate!.labels=['转账'];
  if(change==='bounds')r.candidate!.boundsPx=[110,200,510,300];
  if(change==='intent')r.intent={description:'其他操作'};
  if(change==='window'){r.windowFingerprint='window-2';o.screen!.windowFingerprint='window-2';}
  assert.throws(()=>s.consume(approved,o,config,null,r),/语义目标\/窗口\/范围已经变化/);
  assert.notEqual(store.approvals().find(x=>x.id===approved.id)?.status,'consumed');
 }));
}
test('unchanged approved semantic target is consumed once only',()=>fixture((s,o,r,a,store)=>{
 r.candidate!.labels=['付款'];const requested=s.check(a,o,config,null,true,r).approval;assert.ok(requested);
 const approved=s.approve(requested.id,true),action=s.consume(approved,o,config,null,r);
 assert.equal(action.kind,'tap');assert.equal(store.approvals().find(x=>x.id===approved.id)?.status,'consumed');
 assert.throws(()=>s.consume(approved,o,config,null,r),/批准记录不再有效/);
}));
