import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { observeChat } from '../src/conversation.js';
import type { Observation, UiNode } from '../src/types.js';
function observation():Observation {
 const node=(text:string,resourceId:string,bounds:UiNode['bounds'],editable=false):UiNode=>({id:resourceId,text,description:'',resourceId,className:'TextView',package:'com.tencent.mobileqq',bounds,clickable:false,editable,password:false});
 return {serial:'fixture',connected:true,package:'com.tencent.mobileqq',battery:80,temperature:25,width:1080,height:1920,observedAt:'2026-01-01T00:00:00.000Z',fingerprint:'legacy',ui:[node('旧朋友','title',[200,50,800,120]),node('昨天说好了','message',[30,300,500,380]),node('','composer',[20,1700,850,1800],true)]};
}
test('a historical manual title binding keeps its person, handled watermark and rolecard without asserting account proof',()=>{
 const directory=mkdtempSync(join(tmpdir(),'conversation-legacy-'));const store=new Store(directory);
 try {
  const title='旧朋友';const id='qq:title:'+createHash('sha256').update(title).digest('hex').slice(0,20);
  store.companionPerson('owner','主人');store.rememberCompanion('owner',{topic:'原有共同经历'});
  const config=store.config();config.roleCard='角色卡原文';store.saveConfig(config);
  store.observeConversation({id,channel:'qq',title,visible:'incoming: 昨天说好了',incoming:'昨天说好了',outgoing:'',observedAt:'2025-12-31T00:00:00.000Z'});
  store.bindConversation(id,'owner');store.markConversationHandled(id,'昨天说好了');
  const result=observeChat(store,observation())!;
  assert.equal(result.id,id);assert.equal(result.personId,'owner');
  assert.equal(result.handledIncoming,'昨天说好了');
  assert.equal(result.identityConfidence,'manual');assert.equal(result.needsInspection,true);
  assert.match(store.companionContext('owner'),/原有共同经历/);
  assert.equal(store.config().roleCard,'角色卡原文');
 } finally {store.close();rmSync(directory,{recursive:true,force:true});}
});
