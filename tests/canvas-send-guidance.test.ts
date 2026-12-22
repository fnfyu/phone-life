import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {Runtime} from '../src/runtime.js';
import {Store} from '../src/store.js';
import {defaultConfig,type Observation} from '../src/types.js';
const wechat=():Observation=>({serial:'FIXTURE',connected:true,package:'com.tencent.mm',battery:90,temperature:25,width:1080,height:2408,ui:[],observedAt:new Date().toISOString(),fingerprint:'canvas-chat'});
function fixture(){
 const directory=mkdtempSync(join(tmpdir(),'phone-canvas-send-')),store=new Store(directory);const prompts:string[]=[];
 store.saveConfig({...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,allowAutoMessages:true,models:{planning:{provider:'fixture',model:'text'},vision:null,summary:null}});
 store.set('maintenanceDay',new Date().toISOString().slice(0,10));store.set('lastBackup',new Date().toISOString());
 const runtime=new Runtime(store,{status:async()=>wechat(),observe:async()=>wechat(),execute:async()=>({acknowledged:true}),abort(){},semanticSend:async()=>({dispatched:true})},{catalog:()=>[],resolve:()=>null,visionReady:()=>false,generate:async input=>{prompts.push(input.prompt);return {text:JSON.stringify({reason:'把写好的草稿发出去',outcome:'continue',action:{kind:'send_chat',conversationId:'alice',expectedText:'好嘞，那我先琢磨下改成什么~'}}),inputTokens:1,outputTokens:1,usageKnown:true};}});
 return {store,runtime,prompts,async close(){await runtime.dispose();store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));rmSync(directory,{recursive:true,force:true});}};
}

test('a canvas send refused for control evidence teaches the human route: verify then tap send once',async()=>{
 const f=fixture();try{
  f.runtime.control('running');await f.runtime.tick();       // send_chat NOT_DISPATCHED (wechatCurrentConversationId null)
  assert.match(f.runtime.reason,/按人的办法坐标点一次发送/);
  const hint=f.store.get<{kind:string;code?:string;text?:string}>('lastInputHint');
  assert.equal(hint?.kind,'send');assert.equal(hint?.code,'CHAT_SCOPE_CHANGED');assert.equal(hint?.text,undefined,'error layer stores structured fact without prompt prose');
  await f.runtime.tick();
  assert.match(f.prompts[1],/"inputHint":\{/);assert.match(f.prompts[1],/像人一样来/);assert.match(f.prompts[1],/点发送按钮一次/);
  assert.match(f.prompts[1],/send_chat命令被拦/);assert.match(f.prompts[1],/坐标点发送一次/);assert.match(f.prompts[1],/回读聊天记录确认/);assert.match(f.prompts[1],/不要反复点/);
 }finally{await f.close();}
});
