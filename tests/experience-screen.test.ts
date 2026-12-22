import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {Store} from '../src/store.js';
import {ExperienceMemory,type TrialInput} from '../src/experience.js';
import type {UiVerification} from '../src/screen-verification.js';
function fixture(){const directory=mkdtempSync(join(tmpdir(),'experience-screen-'));const store=new Store(directory);return {store,memory:new ExperienceMemory(store),close(){store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));assert.ok(directory.includes('experience-screen-'));rmSync(directory,{recursive:true,force:true});}};}
const pkg='com.example.settings';
const proof:UiVerification={verified:true,kind:'visible-text',scope:'ui-only',detail:'当前界面新出现预期文字：显示设置',observationId:'after-1',source:'accessibility',deliveryVerified:false,goalAchieved:false};
function persisted(store:Store,changes:Record<string,unknown>={},origin=pkg){const event=store.event('action-start',{action:{kind:'tap',target:{description:'显示设置'}}},null,origin);return store.event('action-result',{event,action:{kind:'tap',target:{description:'显示设置'}},resolution:{id:'resolution-1',observationId:'before-1',expected:{kind:'visible-text',value:'显示设置'}},commandStage:'VERIFIED',commandAcknowledged:true,businessVerified:true,businessEvidence:proof,...changes},null,pkg);}
function input(resultEventId?:number):TrialInput{return {package:pkg,action:'tap',resultEventId,preconditions:{package:pkg,activity:'Settings',window:'main'},target:{description:'打开显示设置',text:'显示',role:'button',resourceId:'settings/display',context:'设置列表'},verificationSteps:['重新观察当前设置页','确认出现显示设置标题'],businessEvidence:proof};}
function learn(memory:ExperienceMemory,id:number,title='打开显示设置'){return memory.learn({package:pkg,title,steps:['在当前设置列表重新定位显示入口','点击后回读显示设置标题'],evidence:[id],outcome:'confirmed'});}

test('a neutral command receipt admits only independently observed learning evidence',()=>{const f=fixture();try{
 f.store.saveConfig({...f.store.config(),freeRoam:true});
 const observed=f.memory.recordTrial(input(persisted(f.store,{commandStage:'ACKNOWLEDGED'})));assert.equal(observed.status,'verified');assert.equal(learn(f.memory,observed.eventId).status,'learned');
 const receipt=f.memory.recordTrial({package:pkg,action:'swipe',resultEventId:f.store.event('action-result',{action:{kind:'swipe'},commandStage:'ACKNOWLEDGED',commandAcknowledged:true},null,pkg)});
 assert.equal(receipt.status,'recorded');assert.equal(learn(f.memory,receipt.eventId,'翻页').status,'rejected');
 }finally{f.close();}});
test('persisted sourced UI proof confirms semantic prose and durable provenance, not raw observedAfter text',()=>{const f=fixture();try{
 const id=persisted(f.store),trial=f.memory.recordTrial(input(id));assert.equal(trial.status,'verified');assert.deepEqual(trial.observedAfter,[]);
 const learned=learn(f.memory,id);assert.equal(learned.status,'learned');if(learned.status!=='learned')return;
 const p=learned.procedure;assert.equal(p.outcome,'confirmed');assert.deepEqual(p.preconditions,input().preconditions);assert.deepEqual(p.target,input().target);assert.deepEqual(p.verificationSteps,input().verificationSteps);assert.equal(p.evidenceStrength?.level,'verified-ui');assert.equal(p.evidenceStrength?.source,'accessibility');assert.equal(p.evidenceSummary?.[0].resultEventId,id);assert.deepEqual(p.evidenceSummary?.[0].businessEvidence,proof);assert.equal(p.reusePolicy,'reobserve-and-verify-each-step');assert.match(p.notes,/不证明发送送达/);
 const row=f.store.db.prepare('SELECT data FROM events WHERE id=?').get(trial.eventId) as {data:string};assert.deepEqual(JSON.parse(row.data).businessEvidence,proof);
 assert.equal(learn(f.memory,id,'发送消息').status,'rejected');assert.equal(f.memory.procedures().some(p=>p.title==='发送消息'),false);
 }finally{f.close();}});
test('supplied success cannot elevate absent, mismatched, unknown, or unsourced persisted proof',()=>{const f=fixture();try{
 const ids=[undefined,persisted(f.store,{businessEvidence:undefined}),persisted(f.store,{commandStage:'ACKNOWLEDGED_OUTCOME_UNKNOWN'}),persisted(f.store,{businessVerified:false}),persisted(f.store,{commandAcknowledged:false}),persisted(f.store,{businessEvidence:{...proof,source:'model'}}),persisted(f.store,{businessEvidence:{...proof,detail:'伪造成功'}}),persisted(f.store,{resolution:{id:'r',observationId:'b',expected:{kind:'visible-text',value:'other'}}}),persisted(f.store,{action:{kind:'tap',target:{description:'发送'}}})];
 for(const id of ids){const trial=f.memory.recordTrial({...input(id),observedAfter:['已收藏'],verification:{kind:'success-indicator',detail:'已收藏'},failureReason:'结果没有独立核验'});assert.notEqual(trial.status,'verified');const learned=learn(f.memory,trial.eventId);assert.equal(learned.status,'rejected');}
 const mismatch=f.memory.recordTrial({...input(persisted(f.store)),businessEvidence:{...proof,observationId:'forged'}});assert.equal(mismatch.status,'unknown');
 assert.throws(()=>f.memory.recordTrial(input(999999)),/real same-application/);
 const other=f.store.event('action-result',{},null,'com.other.app');assert.throws(()=>f.memory.recordTrial(input(other)),/same-application/);
 }finally{f.close();}});
test('navigation preserves originating application instead of misclassifying it as the destination',()=>{const f=fixture();try{
 const navigation:UiVerification={...proof,kind:'destination-state',scope:'navigation-only',source:'system',detail:'目标应用前台已核验：'+pkg};
 const id=persisted(f.store,{businessEvidence:navigation,resolution:{id:'r',observationId:'before',expected:{kind:'package',value:pkg}}},'com.example.launcher');
 const trial=f.memory.recordTrial({...input(id),preconditions:{package:'com.example.launcher'},businessEvidence:navigation});assert.equal(trial.status,'verified');assert.equal(trial.package,pkg);assert.equal(trial.preconditions?.package,'com.example.launcher');
 const learned=learn(f.memory,trial.eventId);assert.equal(learned.status,'learned');if(learned.status==='learned')assert.equal(learned.procedure.preconditions?.package,'com.example.launcher');
 assert.throws(()=>f.memory.recordTrial({...input(id),businessEvidence:navigation}),/originating/);
 }finally{f.close();}});
test('node state proof works; arbitrary target pixels, coordinate recipes and oversized context are rejected',()=>{const f=fixture();try{
 const node:UiVerification={...proof,kind:'node-state',detail:'目标控件 theme 的 selected 已回读为 true'};
 const id=persisted(f.store,{businessEvidence:node,resolution:{id:'r',observationId:'before',expected:{kind:'node-state',resourceId:'theme',property:'selected',state:true}}});
 const trial=f.memory.recordTrial({...input(id),businessEvidence:node});assert.equal(trial.status,'verified');
 for(const change of [{target:{description:'点击 (12,34)'}},{target:{description:'设置',within:[1,2,3,4]}},{verificationSteps:['点击 x=10 y=20']},{verificationSteps:Array(13).fill('观察')},{failureReason:'x'.repeat(601)}])assert.throws(()=>f.memory.recordTrial({...input(id),...change} as TrialInput),/Semantic/);
 assert.equal(f.memory.learn({package:pkg,title:'设置',steps:['点击(1,2)'],evidence:[trial.eventId],outcome:'confirmed'}).status,'rejected');
 const legacy=f.memory.recordTrial({package:pkg,action:{kind:'tap',x:12,y:34},observedAfter:['已收藏'],verification:{kind:'success-indicator',detail:'已收藏'}});assert.equal(legacy.status,'verified');assert.equal(legacy.evidenceStrength?.level,'legacy-observation');
 }finally{f.close();}});

test('coordinate action postcondition can supply persisted learning evidence without pre-action resolution',()=>{const f=fixture();try{const id=persisted(f.store,{resolution:undefined,beforeObservationId:'before',action:{kind:'tap',x:100,y:100,target:{description:'显示设置',expected:{kind:'visible-text',value:'显示设置'}}}});const trial=f.memory.recordTrial(input(id));assert.equal(trial.status,'verified');assert.equal(learn(f.memory,id).status,'learned');}finally{f.close();}});
