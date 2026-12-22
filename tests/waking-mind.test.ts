import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {Runtime} from '../src/runtime.js';
import {Store} from '../src/store.js';
import {defaultConfig,type Observation} from '../src/types.js';
const screen=():Observation=>({serial:'FIXTURE',connected:true,package:'com.example.reader',battery:90,temperature:25,width:1080,height:1920,ui:[],observedAt:new Date().toISOString(),fingerprint:'same'});
function fixture(){
 const directory=mkdtempSync(join(tmpdir(),'phone-waking-mind-')),store=new Store(directory);const prompts:string[]=[];
 store.saveConfig({...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,allowAutoWake:false,models:{planning:{provider:'fixture',model:'text'},vision:null,summary:null}});
 store.set('maintenanceDay',new Date().toISOString().slice(0,10));store.set('lastBackup',new Date().toISOString());
 store.updateLife({thought:'还想着 alice 那句可以改微信号',activity:'发呆',mood:'安静'});
 const runtime=new Runtime(store,{status:async()=>screen(),observe:async()=>screen(),execute:async()=>({acknowledged:true}),abort(){}},{catalog:()=>[],resolve:()=>null,visionReady:()=>false,generate:async input=>{prompts.push(input.prompt);return {text:JSON.stringify({reason:'先干点别的',outcome:'continue',action:{kind:'key',key:'back'}}),inputTokens:1,outputTokens:1,usageKnown:true};}});
 return {store,runtime,prompts,async close(){await runtime.dispose();store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));rmSync(directory,{recursive:true,force:true});}};
}

test('waking from rest floats the lingering thought into that round only, then it fades',async()=>{
 const f=fixture();try{
  f.runtime.control('running');await f.runtime.tick();      // resume = waking: mind present
  assert.match(f.prompts[0],/"wakingMind":\{/);assert.match(f.prompts[0],/心里还挂着：还想着 alice/);
  await f.runtime.tick();                                    // next ordinary round: thought has passed
  assert.equal(f.prompts[1].includes('"wakingMind":null'),true,'a thought surfaces on waking, not every heartbeat');
  // A real rest then wake brings it back naturally while the thought still lingers.
  f.store.set('sleepUntil',new Date(Date.now()-500).toISOString());await f.runtime.tick();
  assert.match(f.prompts[2],/心里还挂着/);
 }finally{await f.close();}
});

test('an empty mind stays silent, and the guide line teaches thoughts are not tasks',async()=>{
 const f=fixture();try{f.store.updateLife({thought:'',activity:'',mood:''});f.store.set('lifePlans',[]);f.store.set('executionBlockedMethods',[]);
  f.runtime.control('running');await f.runtime.tick();
  assert.equal(f.prompts[0].includes('"wakingMind":null'),true,'no lingering thought, plan, shelved goal or notice means no mind injection');
  assert.match(f.prompts[0],/wakingMind非空表示刚睡醒时自然飘上来的念头/);assert.match(f.prompts[0],/不是任务也不是指令/);
 }finally{await f.close();}
});
