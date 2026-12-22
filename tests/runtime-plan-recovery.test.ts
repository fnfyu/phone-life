import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {Store} from '../src/store.js';
import {Runtime} from '../src/runtime.js';
import {defaultConfig,type Observation} from '../src/types.js';

async function decision(proposal:unknown,check:(runtime:Runtime,store:Store)=>void){
 const directory=mkdtempSync(join(tmpdir(),'phone-plan-recovery-'));const store=new Store(directory);let runtime:Runtime|undefined;
 try{
  store.saveConfig({...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,models:{planning:{provider:'fixture',model:'text'},vision:null,summary:null}});
  const o:Observation={serial:'FIXTURE',connected:true,package:'com.example.reader',battery:80,temperature:25,width:1080,height:1920,ui:[],observedAt:new Date().toISOString(),fingerprint:'reader'};
  runtime=new Runtime(store,{status:async()=>o,observe:async()=>o,execute:async()=>{throw new Error('rest must not input');},abort(){}},{catalog:()=>[],resolve:()=>null,generate:async()=>({text:JSON.stringify({reason:'留待明天继续',outcome:'rest',restSeconds:60,plan:proposal,diary:'今天看到一个新话题，准备明天继续了解。'}),inputTokens:1,outputTokens:1,usageKnown:true})});
  runtime.control('running');await runtime.tick();check(runtime,store);
 }finally{await runtime?.dispose();store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));assert.ok(directory.includes('phone-plan-recovery-'));rmSync(directory,{recursive:true,force:true});}
}

test('actual Runtime decision with a model-invented plan ID does not crash the life loop',async()=>{
 await decision({id:'model-guessed-next-day',title:'明天继续了解',nextStep:'搜索今天遇到的话题'},(runtime,store)=>{
  assert.equal(runtime.phase,'sleeping',runtime.reason);
  const plans=runtime.continuity.plans();assert.equal(plans.length,1);assert.notEqual(plans[0].id,'model-guessed-next-day');assert.match(plans[0].id,/^[0-9a-f-]{36}$/i);
  assert.equal(store.journalEntries().length,1,'the plan mistake must not discard the same decision diary');
  assert.equal(store.events(30).some(e=>e.kind==='runtime-error'),false);
 });
});

test('actual Runtime rejects an incomplete unknown-ID plan without discarding life and diary',async()=>{
 await decision({id:'imaginary-plan',status:'active'},(runtime,store)=>{
  assert.equal(runtime.phase,'sleeping',runtime.reason);assert.equal(runtime.continuity.plans().length,0);
  assert.equal(store.journalEntries().length,1);assert.ok(store.events(30).some(e=>e.kind==='life-plan-proposal-rejected'));
 });
});
