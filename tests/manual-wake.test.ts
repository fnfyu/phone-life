import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {Runtime,type ModelPort} from '../src/runtime.js';
import {Store} from '../src/store.js';
import {defaultConfig,type Observation} from '../src/types.js';

const screen=():Observation=>({serial:'FIXTURE',connected:true,package:'com.example.reader',battery:90,temperature:25,width:1080,height:1920,ui:[],observedAt:new Date().toISOString(),fingerprint:'same-page'});
const sleepDecision={reason:'今晚读完了，直接睡到早上',outcome:'rest',restSeconds:8*3600};
function fixture(generate?:ModelPort['generate']){
 const directory=mkdtempSync(join(tmpdir(),'phone-manual-wake-')),store=new Store(directory);const prompts:string[]=[];let writes=0;
 store.saveConfig({...defaultConfig,maxRestSeconds:86400,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,models:{planning:{provider:'fixture',model:'text'},vision:null,summary:null}});
 store.set('maintenanceDay',new Date().toISOString().slice(0,10));store.set('lastBackup',new Date().toISOString());
 const runtime=new Runtime(store,{status:async()=>screen(),observe:async()=>screen(),execute:async()=>{writes++;return {};},abort(){}},{catalog:()=>[],resolve:()=>null,visionReady:()=>false,generate:async input=>{prompts.push(input.prompt);return generate?generate(input):{text:JSON.stringify(sleepDecision),inputTokens:1,outputTokens:1,usageKnown:true};}});
 return {store,runtime,prompts,get writes(){return writes;},async close(){await runtime.dispose();store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));rmSync(directory,{recursive:true,force:true});}};
}

test('manual wake tells the same brain the owner woke it and prevents immediate eight-hour sleep',async()=>{
 const f=fixture();try{
  f.runtime.control('running');await f.runtime.tick();assert.ok(Date.parse(f.store.get<string>('sleepUntil')!)-Date.now()>7*3600_000);
  f.runtime.wake();assert.equal(f.store.get('sleepUntil'),null);await f.runtime.tick();
  const remaining=Date.parse(f.store.get<string>('sleepUntil')!)-Date.now();assert.ok(remaining>0&&remaining<=60_000,`woke then slept ${remaining} ms`);
  assert.match(f.prompts.at(-1)!,/"manualWake":\{/);assert.match(f.prompts.at(-1)!,/主人.*唤醒/);assert.equal(f.writes,0,'no forced phone action');
  assert.ok(f.store.events(20).some(e=>e.kind==='manual-wake-rest-shortened'));
 }finally{await f.close();}
});

test('manual wake from paused mode also limits only voluntary rest, not later normal sleep',async t=>{
 const f=fixture();try{
  f.runtime.wake();await f.runtime.tick();assert.ok(Date.parse(f.store.get<string>('sleepUntil')!)-Date.now()<=60_000);
  const marker=f.store.get<{at:string;activeUntil:string}>('manualWake')!;assert.ok(marker);assert.equal(Date.parse(marker.activeUntil)-Date.parse(marker.at),10*60_000);
  const future=Date.parse(marker.activeUntil)+1;t.mock.method(Date,'now',()=>future);await f.runtime.tick();
  assert.match(f.prompts.at(-1)!,/"manualWake":null/);assert.ok(Date.parse(f.store.get<string>('sleepUntil')!)-future>7*3600_000);
 }finally{await f.close();}
});

test('pausing after manual wake stays paused without a model call or lingering wake intent',async()=>{
 const f=fixture();try{
  f.runtime.wake();f.runtime.control('paused');await f.runtime.tick();assert.equal(f.prompts.length,0);assert.equal(f.runtime.mode(),'paused');assert.equal(f.store.get('wakeAt'),null);assert.equal(f.store.get('manualWake'),null);
 }finally{await f.close();}
});

test('a manual wake during an older model decision prevents its stale sleep result from taking effect',async()=>{
 let entered!:()=>void,complete!:(value:any)=>void;const started=new Promise<void>(r=>entered=r);
 const f=fixture(async()=>{entered();return new Promise(r=>complete=r);});try{
  f.runtime.control('running');const pending=f.runtime.tick();await started;f.runtime.wake();complete({text:JSON.stringify(sleepDecision),inputTokens:1,outputTokens:1,usageKnown:true});await pending;
  assert.equal(f.store.get('sleepUntil'),null);assert.equal(f.runtime.mode(),'running');assert.equal(f.store.events(20).some(e=>e.kind==='rest'),false);
 }finally{await f.close();}
});
