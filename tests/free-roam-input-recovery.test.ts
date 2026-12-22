import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Runtime} from '../src/runtime.js';
import {Store} from '../src/store.js';
import {Controller} from '../src/controller.js';
import {Safety} from '../src/safety.js';
import {defaultConfig,type Observation} from '../src/types.js';
const screen=():Observation=>({serial:'FIXTURE',connected:true,package:'com.tencent.mobileqq',battery:90,temperature:25,width:1080,height:2408,observedAt:new Date().toISOString(),fingerprint:'qq',ui:[{id:'ui-40',text:'',description:'输入框',resourceId:'editor',className:'EditText',package:'com.tencent.mobileqq',bounds:[100,2000,900,2100],clickable:true,editable:true,password:false,focused:true}]});
function fixture(response:string){
 const directory=mkdtempSync(join(tmpdir(),'phone-free-input-')),store=new Store(directory);const calls:any[]=[];const prompts:string[]=[];
 store.saveConfig({...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,freeRoam:true,models:{planning:{provider:'fixture',model:'decision'},vision:null,summary:null}});
 store.set('maintenanceDay',new Date().toISOString().slice(0,10));store.set('lastBackup',new Date().toISOString());
 const runtime=new Runtime(store,{status:async()=>screen(),observe:async()=>screen(),execute:async action=>{calls.push(action);return {acknowledged:true};},semanticInput:async request=>{calls.push(request);return {dispatched:true,acknowledged:true,execution:{textAttempted:true,inputAcknowledged:true},verified:false};},abort(){}},{catalog:()=>[],resolve:()=>null,visionReady:()=>false,generate:async input=>{prompts.push(input.prompt);return {text:response,inputTokens:1,outputTokens:1,usageKnown:true};}});
 return {store,runtime,calls,prompts,async close(){await runtime.dispose();store.close();rmSync(directory,{recursive:true,force:true});}};
}
test('free input carries owner mode to adapter and ignores stale focus instructions',async()=>{
 const f=fixture(JSON.stringify({reason:'Switch 已出现，写进去',outcome:'continue',action:{kind:'compose_text',text:'你好',nodeId:'ui-40'}}));try{
  f.store.set('lastInputHint',{until:new Date(Date.now()+600000).toISOString(),kind:'focus',text:'旧的强制再聚焦提示'});
  f.runtime.control('running');await f.runtime.tick();assert.equal(f.calls.length,1);assert.equal(f.calls[0].freeRoam,true);
  assert.equal(f.calls[0].text,'你好');assert.match(f.prompts[0],/白底蓝字.*Switch/i);assert.doesNotMatch(f.prompts[0],/旧的强制再聚焦提示/);
 }finally{await f.close();}
});
test('free mode resolves actual QQ node clicks before ADB execution',async()=>{
 const f=fixture(JSON.stringify({reason:'点输入框',outcome:'continue',action:{kind:'tap',nodeId:'ui-40'}}));try{
  f.runtime.control('running');await f.runtime.tick();assert.equal(f.calls[0].kind,'tap');assert.equal(f.calls[0].x,500);assert.equal(f.calls[0].y,2050);
  const s=new Safety(f.store),c=f.store.config();assert.equal(s.check({kind:'tap',nodeId:'missing'},screen(),c,null).allowed,false);
  const o=screen();o.ui[0].bounds=[0,0,0,0];assert.equal(s.check({kind:'tap',nodeId:'ui-40'},o,c,null).allowed,false);
 }finally{await f.close();}
});
test('free mode accepts one complete decision surrounded by prose and defaults omitted outcome/reason',async()=>{
 const f=fixture('我先回去。\n```json\n'+JSON.stringify({action:{kind:'key',key:'back'}})+'\n```\n就这一步。');try{
  f.runtime.control('running');await f.runtime.tick();assert.deepEqual(f.calls,[{kind:'key',key:'back'}]);assert.equal(f.store.events(30).some(e=>e.kind==='model-response-format'),false);
 }finally{await f.close();}
});
test('free mode does not pause after three unusable model outputs or invent actions',async()=>{
 const f=fixture('not a decision');try{
  f.runtime.control('running');for(let i=0;i<4;i++)await f.runtime.tick();assert.equal(f.runtime.mode(),'running');assert.equal(f.calls.length,0);
  assert.ok(f.store.events(40).filter(e=>e.kind==='model-response-format').every(e=>!e.data.paused));
 }finally{await f.close();}
});
test('free mode never guesses between two decisions or executes a native protocol wrapper',async()=>{
 for(const response of ['{"action":{"kind":"key","key":"back"}} {"action":{"kind":"key","key":"home"}}','<invoke>'+JSON.stringify({reason:'x',outcome:'continue',action:{kind:'key',key:'back'}})+'</invoke>']){
  const f=fixture(response);try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.calls.length,0);}finally{await f.close();}
 }
});
test('controller forwards free mode from configuration rather than caller supplied flags',async()=>{
 for(const freeRoam of [false,true]){
  const c=new Controller(()=>({...defaultConfig,serial:'FIXTURE',freeRoam}));let params:any;
  c.call=async(_method,p)=>{params=p;return {execution:{}} as any;};
  await c.semanticInput({text:'你好',freeRoam:!freeRoam} as any);assert.equal(params.freeRoam,freeRoam);
 }
});
