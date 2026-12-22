import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {Runtime} from '../src/runtime.js';
import {Store} from '../src/store.js';
import {defaultConfig,type Observation} from '../src/types.js';
const screen=():Observation=>({serial:'FIXTURE',connected:true,package:'com.example.reader',battery:90,temperature:25,width:1080,height:1920,ui:[],observedAt:new Date().toISOString(),fingerprint:'same-page'});
function fixture(restSeconds?:number,maxRestSeconds?:number){
 const directory=mkdtempSync(join(tmpdir(),'phone-short-rest-')),store=new Store(directory);let calls=0,writes=0,prompt='';
 store.saveConfig({...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,models:{planning:{provider:'fixture',model:'text'},vision:null,summary:null},...(maxRestSeconds===undefined?{}:{maxRestSeconds})});
 store.set('maintenanceDay',new Date().toISOString().slice(0,10));store.set('lastBackup',new Date().toISOString());
 const runtime=new Runtime(store,{status:async()=>screen(),observe:async()=>screen(),execute:async()=>{writes++;return {};},abort(){}},{catalog:()=>[],resolve:()=>null,visionReady:()=>false,generate:async input=>{calls++;prompt=input.prompt;return {text:JSON.stringify({reason:'这件事读完了，先歇一会',outcome:'rest',...(restSeconds===undefined?{}:{restSeconds})}),inputTokens:1,outputTokens:1,usageKnown:true};}});
 return {store,runtime,get calls(){return calls;},get writes(){return writes;},get prompt(){return prompt;},remaining(){return Date.parse(store.get<string>('sleepUntil')!)-Date.now();},async close(){await runtime.dispose();store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));rmSync(directory,{recursive:true,force:true});}};
}

test('unspecified routine rest waits at most one minute instead of the old five minutes',async()=>{
 const f=fixture();try{f.runtime.control('running');await f.runtime.tick();assert.ok(f.remaining()>0&&f.remaining()<=60_000,`default rest: ${f.remaining()} ms`);assert.equal(f.writes,0);assert.match(f.prompt,/"maxRestSeconds":120/);}finally{await f.close();}
});

test('long voluntary rests are bounded by the owner setting without forced phone actions',async()=>{
 for(const limit of [120,90]){const f=fixture(8*3600,limit);try{f.runtime.control('running');await f.runtime.tick();assert.ok(f.remaining()>0&&f.remaining()<=limit*1000,`requested eight hours, limit ${limit}: ${f.remaining()} ms`);assert.equal(f.writes,0);assert.ok(f.store.events(20).some(e=>e.kind==='routine-rest-shortened'));}finally{await f.close();}}
});

test('continuous-activity cooldown is one minute, while the model is not called',async()=>{
 const f=fixture();try{f.runtime.control('running');f.store.set('activeSince',new Date(Date.now()-46*60_000).toISOString());await f.runtime.tick();assert.equal(f.calls,0);assert.ok(f.remaining()>0&&f.remaining()<=60_000,`activity cooldown: ${f.remaining()} ms`);}finally{await f.close();}
});
