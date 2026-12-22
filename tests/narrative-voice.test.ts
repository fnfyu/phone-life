import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {Runtime} from '../src/runtime.js';
import {Store} from '../src/store.js';
import {defaultConfig,type Observation} from '../src/types.js';
const screen=():Observation=>({serial:'FIXTURE',connected:true,package:'com.example.reader',battery:90,temperature:25,width:1080,height:1920,ui:[],observedAt:new Date().toISOString(),fingerprint:'page'});

test('decision prompt carries a plain-language inner-voice rule without touching the action protocol',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'phone-narrative-voice-')),store=new Store(directory);let prompt='';
 store.saveConfig({...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,models:{planning:{provider:'fixture',model:'text'},vision:null,summary:null}});
 store.set('maintenanceDay',new Date().toISOString().slice(0,10));store.set('lastBackup',new Date().toISOString());
 const runtime=new Runtime(store,{status:async()=>screen(),observe:async()=>screen(),execute:async()=>({acknowledged:true}),abort(){}},{catalog:()=>[],resolve:()=>null,visionReady:()=>false,generate:async input=>{prompt=input.prompt;return {text:JSON.stringify({reason:'翻到下一页',outcome:'continue',action:{kind:'swipe',x1:500,y1:1400,x2:500,y2:500,duration:600}}),inputTokens:1,outputTokens:1,usageKnown:true};}});
 try{
  runtime.control('running');await runtime.tick();
  assert.match(prompt,/内心话用白话/);assert.match(prompt,/不是调试日志/);assert.match(prompt,/capturedAt、ui-N、bounds/);assert.match(prompt,/像碎碎念/);
  // Protocol sections stay intact for the machine fields.
  assert.match(prompt,/只输出JSON/);assert.match(prompt,/kind:'swipe',x1,y1,x2,y2,duration/);
  assert.equal(store.events(10).find(e=>e.kind==='action-start')?.data.action.kind,'swipe','the narrative rule must not alter dispatched actions');
 }finally{await runtime.dispose();store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));rmSync(directory,{recursive:true,force:true});}
});
