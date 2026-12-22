import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {Runtime} from '../src/runtime.js';
import {Store} from '../src/store.js';
import {defaultConfig,type Observation} from '../src/types.js';
const o=():Observation=>({serial:'FIXTURE',connected:true,package:'com.example.reader',battery:90,temperature:25,width:1080,height:1920,ui:[],observedAt:new Date().toISOString(),fingerprint:'same'});
const seed=(store:Store)=>{const trial=(eventId:number,verified:boolean):any=>({id:'trial-'+eventId,eventId,package:'com.example.reader',action:'launch',at:new Date().toISOString(),goalId:null,visibleMenu:[],observedAfter:['目标应用前台已核验'],effect:{uiChanged:true,visualChanged:null,conclusion:'screen-changed'},status:verified?'verified':'unknown',verification:verified?{kind:'destination-state',detail:'目标应用前台已核验'}:undefined,learnable:true});
 store.set('experienceTrials',Array.from({length:12},(_,i)=>trial(900+i,i===0||i===1)));};
function fixture(review?:(prompt:string)=>{text:string}){
 const directory=mkdtempSync(join(tmpdir(),'phone-exp-review-')),store=new Store(directory);
 store.saveConfig({...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,models:{planning:{provider:'fixture',model:'text'},vision:null,summary:null}});
 store.set('lastBackup',new Date().toISOString());store.set('maintenanceDay',new Date(Date.now()-86400000).toISOString().slice(0,10));seed(store);
 const runtime=new Runtime(store,{status:async()=>o(),observe:async()=>o(),execute:async()=>({acknowledged:true,assets:[]}),abort(){}},{catalog:()=>[],resolve:()=>null,visionReady:()=>false,generate:async input=>{
  if(input.prompt.includes('可学习的真实操作流水')){if(review)return{...review(input.prompt),inputTokens:10,outputTokens:10,usageKnown:true};throw new Error('unexpected review call');}
  return {text:JSON.stringify({reason:'收一收今天的经历',outcome:'continue',action:{kind:'key',key:'back'}}),inputTokens:1,outputTokens:1,usageKnown:true};}});
 return {store,runtime,async close(){await runtime.dispose();store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));rmSync(directory,{recursive:true,force:true});}};
}

test('weekly reflection rejects fabricated IDs and legacy success claims without persisted UI proof',async()=>{
 const f=fixture(()=>({text:JSON.stringify([
  {package:'com.example.reader',title:'从主页进入目标应用',steps:['在启动器按主页回到桌面','点目标应用图标进入'],evidence:[900,901],outcome:'confirmed',notes:'两次都到前台'},
  {package:'com.example.reader',title:'编造证据',steps:['虚构'],evidence:[99999],outcome:'confirmed'},
  {package:'com.example.reader',title:'读到的菜单再决定',steps:['打开菜单后按可见选项决定'],evidence:[902,903],outcome:'uncertain'},
 ])}));
 try{f.runtime.control('running');await f.runtime.tick();await f.runtime.settleMemoryMaintenance();
  const procedures=f.store.get<any[]>('proceduralExperiences')??[];
  assert.equal(procedures.length,0,'unsourced success claims cannot become reusable procedures');
  const reviewed=f.store.events(60).find(e=>e.kind==='experience-reviewed')!;assert.equal(reviewed.data.learned,0);assert.equal(reviewed.data.proposals,3);assert.ok(f.store.get('experienceReviewAt'));
  assert.ok(f.store.events(60).some(e=>e.kind==='experience-learning-rejected'&&/来源之外/.test(e.data.reason)));
 }finally{await f.close();}
});

test('a thin learnable history skips the review model and still claims the week',async()=>{
 const f=fixture(()=>{throw new Error('review must not be called for a thin history');});
 try{f.store.set('experienceTrials',[]);f.runtime.control('running');await f.runtime.tick();await f.runtime.settleMemoryMaintenance();
  assert.ok(f.store.events(60).some(e=>e.kind==='experience-review-skipped'));assert.ok(f.store.get('experienceReviewAt'));
 }finally{await f.close();}
});

test('a failing review defers six hours without claiming the week or losing daily maintenance',async()=>{
 const f=fixture(()=>{throw new Error('review transport failure');});
 try{f.runtime.control('running');await f.runtime.tick();await f.runtime.settleMemoryMaintenance();
  const deferred=f.store.events(60).find(e=>e.kind==='experience-review-deferred');assert.ok(deferred);
  assert.ok(Date.parse(deferred.data.retryAt)-Date.now()>5*3600000&&Date.parse(deferred.data.retryAt)-Date.now()<=6*3600000+60000);
  assert.equal(f.store.get('experienceReviewAt'),undefined,'a failed review must not claim the week');
  assert.equal(f.store.get('proceduralExperiences'),undefined);
  assert.equal(f.store.get('maintenanceDay'),new Date().toISOString().slice(0,10),'daily maintenance completed independently of the review failure');
 }finally{await f.close();}
});
