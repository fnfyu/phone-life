import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {Store} from '../src/store.js';
import {Runtime,type DevicePort,type ModelPort} from '../src/runtime.js';
import {defaultConfig,type Decision,type Observation} from '../src/types.js';

const screen=():Observation=>({serial:'FIXTURE',connected:true,package:'com.example.reader',battery:90,temperature:25,width:1080,height:1920,ui:[{id:'open',text:'阅读',description:'',resourceId:'open',className:'Button',package:'com.example.reader',bounds:[100,100,300,300],clickable:true,editable:false,password:false}],observedAt:new Date().toISOString(),fingerprint:'reader'});
const fault=(code:string,message='Portal full-state foreground differs from current foreground; data discarded')=>Object.assign(new Error(message),{code});
function fixture(options:{status?:DevicePort['status'];observe?:(call:number)=>Promise<Observation>;decide?:(call:number)=>Decision|Promise<Decision>}={}){
 const directory=mkdtempSync(join(tmpdir(),'phone-observation-recovery-'));const store=new Store(directory);const counts={models:0,observations:0,inputs:0};
 store.saveConfig({...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,models:{planning:{provider:'fixture',model:'text'},vision:null,summary:null},budget:{...defaultConfig.budget,inputTokens:10000000,requests:100}});
 store.set('lastBackup',new Date().toISOString());store.set('maintenanceDay',new Date().toISOString().slice(0,10));
 const model:ModelPort={catalog:()=>[],resolve:()=>null,visionReady:()=>false,generate:async()=>{counts.models++;return {text:JSON.stringify(await(options.decide?.(counts.models)??{reason:'正常继续后休息',outcome:'rest',restSeconds:60})),inputTokens:1,outputTokens:1,usageKnown:true};}};
 const runtime=new Runtime(store,{status:options.status??(async()=>screen()),observe:async()=>{counts.observations++;return options.observe?options.observe(counts.observations):screen();},execute:async()=>{counts.inputs++;return {acknowledged:true};},abort(){}},model);
 return {store,runtime,counts,async close(){await runtime.dispose();store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));assert.ok(directory.includes('phone-observation-recovery-'));rmSync(directory,{recursive:true,force:true});}};
}
const click:Decision={reason:'点开阅读',outcome:'continue',action:{kind:'tap',nodeId:'open'}};

test('SCREEN_CHANGED before planning discards the observation and next tick recovers without any input replay',async()=>{
 const f=fixture({observe:async n=>{if(n===1)throw fault('SCREEN_CHANGED');return screen();}});try{
  f.runtime.control('running');await f.runtime.tick();assert.equal(f.runtime.phase,'running',f.runtime.reason);assert.equal(f.runtime.nextAction,null);assert.match(f.runtime.reason,/丢弃|重新|重看/);assert.equal(f.counts.models,0);assert.equal(f.counts.inputs,0);
  const retry=f.store.events(20).find(e=>e.kind==='observation-discarded');assert.ok(retry);assert.ok(retry.data.backoffMs>0&&retry.data.backoffMs<=1000);
  await f.runtime.tick();assert.equal(f.runtime.phase,'sleeping');assert.equal(f.counts.models,1);assert.equal(f.counts.inputs,0);
 }finally{await f.close();}
});

test('SCREEN_CHANGED at the pre-action recheck clears the proposed action and never dispatches it',async()=>{
 let statusCalls=0;const f=fixture({status:async()=>{if(++statusCalls===2)throw fault('SCREEN_CHANGED');return screen();},decide:()=>click});try{
  f.runtime.control('running');await f.runtime.tick();assert.equal(f.counts.models,1);assert.equal(f.counts.inputs,0);assert.equal(f.runtime.nextAction,null);assert.equal(f.runtime.phase,'running');assert.equal(f.store.events(30).some(e=>e.kind==='action-start'),false);
 }finally{await f.close();}
});

test('a command executed before post-action SCREEN_CHANGED is not automatically replayed during recovery',async()=>{
 const f=fixture({observe:async n=>{if(n===2)throw fault('SCREEN_CHANGED');return screen();},decide:call=>call===1?click:{reason:'先核实上一步，不重按',outcome:'rest',restSeconds:60}});try{
  f.runtime.control('running');await f.runtime.tick();assert.equal(f.counts.inputs,1);assert.equal(f.runtime.phase,'running');assert.equal(f.runtime.nextAction,null);assert.match(f.runtime.reason,/不重放|不重复/);
  assert.ok(f.store.events(30).some(e=>e.kind==='action-verification-deferred'));assert.equal(f.store.events(30).some(e=>e.kind==='action-error'),false);
  await f.runtime.tick();assert.equal(f.counts.inputs,1);assert.equal(f.counts.models,2);assert.equal(f.runtime.phase,'sleeping');assert.equal(f.store.events(30).filter(e=>e.kind==='action-start').length,1);
 }finally{await f.close();}
});

test('explicit connection and identity codes wait for the bound device instead of becoming ordinary runtime errors',async()=>{
 for(const code of ['DEVICE_NOT_CONNECTED','DEVICE_AMBIGUOUS','DEVICE_IDENTITY_AMBIGUOUS','DEVICE_IDENTITY_CHANGED','DEVICE_RECOVERY_UNSUPPORTED']){
  const f=fixture({status:async()=>{throw fault(code,'Bound phone connection or identity is not verified');}});try{
   f.runtime.control('running');await f.runtime.tick();assert.equal(f.runtime.phase,'waiting-device',code);assert.equal(f.runtime.nextAction,null);assert.equal(f.counts.models,0);assert.equal(f.counts.inputs,0);
   const waiting=f.store.events(20).find(e=>e.kind==='device-connection-wait');assert.ok(waiting,code);assert.equal(waiting.data.code,code);assert.ok(waiting.data.backoffMs>0&&waiting.data.backoffMs<=30000);assert.equal(f.store.events(20).some(e=>e.kind==='runtime-error'),false);
  }finally{await f.close();}
 }
});

test('repeated screen changes have capped short delays and do not inflate ordinary failure backoff',async()=>{
 let screenChanged=true;const f=fixture({observe:async()=>{throw screenChanged?fault('SCREEN_CHANGED'):new Error('ordinary unrelated failure');}});try{
  f.runtime.control('running');for(let i=0;i<8;i++)await f.runtime.tick();assert.equal(f.runtime.phase,'running');
  const changes=f.store.events(30).filter(e=>e.kind==='observation-discarded');assert.equal(changes.length,8);assert.ok(changes.every(e=>e.data.backoffMs>0&&e.data.backoffMs<=1000));
  screenChanged=false;await f.runtime.tick();assert.equal(f.runtime.phase,'error');const errors=f.store.events(30).filter(e=>e.kind==='runtime-error');assert.equal(errors.length,1);assert.equal(errors[0].data.backoffMs,30000,'only the first genuine failure increments the ordinary failure counter');
 }finally{await f.close();}
});

test('ADB_FAILED and uncoded errors stay errors even when their messages mention disconnection or SCREEN_CHANGED',async()=>{
 for(const error of [fault('ADB_FAILED','device offline; generic adb failure'),new Error('SCREEN_CHANGED or device not connected is just untyped text')]){
  const f=fixture({status:async()=>{throw error;}});try{
   f.runtime.control('running');await f.runtime.tick();assert.equal(f.runtime.phase,'error');assert.ok(f.store.events(20).some(e=>e.kind==='runtime-error'));assert.equal(f.store.events(20).some(e=>e.kind==='device-connection-wait'),false);assert.equal(f.counts.inputs,0);
  }finally{await f.close();}
 }
});

test('pausing while a failed observation is pending never resumes the phone life loop',async()=>{
 let entered!:()=>void;const started=new Promise<void>(resolve=>{entered=resolve;});let reject!:(e:Error)=>void;const observation=new Promise<Observation>((_,rejectPromise)=>{reject=rejectPromise;});
 const f=fixture({observe:async()=>{entered();return observation;}});try{
  f.runtime.control('running');const ticking=f.runtime.tick();await started;f.runtime.control('paused');reject(fault('SCREEN_CHANGED'));await ticking;
  assert.equal(f.runtime.mode(),'paused');assert.equal(f.runtime.phase,'paused');assert.equal(f.store.get('wakeAt'),null);assert.equal(f.counts.models,0);assert.equal(f.counts.inputs,0);
 }finally{await f.close();}
});
