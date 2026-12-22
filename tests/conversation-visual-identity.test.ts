import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import * as conversation from '../src/conversation.js';
import type { Observation, UiNode } from '../src/types.js';

function canvas():Observation {
 const pkg='com.tencent.mm';
 const editor={id:'ui-1',text:'',description:'IME核验的聊天文本焦点；没有可点击坐标',resourceId:'phone-life:ime-focus',className:'com.tencent.mm.ui.widget.MMEditText',package:pkg,bounds:[0,0,0,0],clickable:false,editable:true,focused:true,password:false,source:'ime-focus',imeFocusKey:'a'.repeat(64),imeActivity:'com.tencent.mm.ui.LauncherUI',imeEditorRole:'plain'} as UiNode;
 return {serial:'canvas-fixture',connected:true,package:pkg,battery:80,temperature:25,width:1080,height:1920,observedAt:'2026-01-01T00:00:00.000Z',capturedAt:'2026-01-01T00:00:00.000Z',fingerprint:'raw-canvas-screen',visualFingerprint:'canvas-room-a',screenshot:'synthetic-current-screenshot-base64',ui:[{id:'ui-0',text:'',description:'',resourceId:'',className:'RootFrame',package:pkg,bounds:[0,0,1080,1920],clickable:false,editable:false,password:false},editor]};
}
function fixture(fn:(store:Store)=>void) {const dir=mkdtempSync(join(tmpdir(),'visual-conversation-'));const store=new Store(dir);try{fn(store);}finally{store.close();rmSync(dir,{recursive:true,force:true});}}
import { Store } from '../src/store.js';

test('current same-brain canvas reading plus raw verified IME focus creates provisional memory without executable nodes',()=>fixture(store=>{
 const o=canvas();const before=structuredClone(o);
 const reading={title:'alice',messages:[{text:'今天想去散步',direction:'incoming' as const},{text:'等太阳小一点',direction:'outgoing' as const}],screenshotFingerprint:o.visualFingerprint,observedAt:o.observedAt};
 const observed=conversation.observeVisualChat(store,o,reading)!;
 assert.ok(observed);assert.ok(observed.personId);assert.notEqual(observed.personId,'owner');
 assert.equal(observed.identityConfidence,'provisional');assert.equal(observed.needsInspection,true);
 assert.equal(observed.incoming,'今天想去散步');assert.equal(observed.outgoing,'等太阳小一点');
 assert.ok(observed.identityEvidence.some(e=>e.source==='same-brain-vision'));
 assert.deepEqual(o,before,'perception facts must not become executable observation nodes');
}));

test('visual names cannot turn a missing screenshot, unfocused editor, search/list or foreign app into a chat',()=>fixture(store=>{
 const reading={title:'主人',messages:[{text:'这是主人',direction:'incoming' as const}]};
 const cases=[
  (o:Observation)=>{delete o.screenshot;},
  (o:Observation)=>{o.ui=o.ui.slice(0,1);},
  (o:Observation)=>{o.ui[1].focused=false;},
  (o:Observation)=>{(o.ui[1] as any).imeEditorRole='search';},
  (o:Observation)=>{o.ui[1].package='com.example.foreign';},
  (o:Observation)=>{o.package='com.example.document';},
  (o:Observation)=>{o.ui[1].password=true;},
 ];
 for(const change of cases){const o=canvas();change(o);assert.equal(conversation.observeVisualChat(store,o,reading),null);}
 assert.equal(store.companionPeople().length,0);
}));

test('visual perception rejects stale-frame metadata, invalid dates, unbounded text and coordinates or invented directions',()=>fixture(store=>{
 const valid={title:'alice',messages:[{text:'你好',direction:'incoming' as const}]};
 const readings:unknown[]=[
  {...valid,screenshotFingerprint:'previous-room'},
  {...valid,observedAt:'2025-12-31T00:00:00.000Z'},
  {...valid,title:'x'.repeat(121)},
  {...valid,messages:[{text:'你好',direction:'system'}]},
  {...valid,messages:[{text:'x'.repeat(2001),direction:'incoming'}]},
  {...valid,messages:[{text:'你好',direction:'incoming',bounds:[-1,0,400,400]}]},
  {...valid,messages:[{text:'你好',direction:'incoming',bounds:[20,200,2000,400]}]},
  {...valid,messages:[{text:'你好',direction:'incoming',bounds:[30,200,20,400]}]},
  {...valid,messages:Array.from({length:61},()=>({text:'你好',direction:'incoming'}))},
 ];
 for(const reading of readings)assert.equal(conversation.observeVisualChat(store,canvas(),reading as any),null);
 const invalidDate=canvas();invalidDate.observedAt='not-a-time';assert.equal(conversation.observeVisualChat(store,invalidDate,valid),null);
 const wrongTime=canvas();wrongTime.capturedAt='2025-12-31T00:00:00.000Z';assert.equal(conversation.observeVisualChat(store,wrongTime,valid),null);
 assert.equal(store.companionPeople().length,0);
}));

test('same visual nickname and generic message in different canvas frames never merge rooms',()=>fixture(store=>{
 const reading={title:'小明',messages:[{text:'你好',direction:'incoming' as const}]};
 const a=canvas();const first=conversation.observeVisualChat(store,a,reading)!;
 assert.equal(conversation.observeVisualChat(store,a,reading)!.id,first.id,'re-reading the exact image is stable');
 const b=canvas();b.screenshot='different-current-room-image';b.visualFingerprint='canvas-room-b';(b.ui[1] as any).imeFocusKey='b'.repeat(64);
 const second=conversation.observeVisualChat(store,b,reading)!;
 assert.notEqual(second.id,first.id,'UI root/focus and title/transcript equality are not room identity evidence');
 assert.notEqual(second.personId,first.personId);
}));

test('the ordinary unknown-UI observation before the next decision does not erase exact-frame provisional memory',()=>fixture(store=>{
 const o=canvas();const reading={title:'alice',messages:[{text:'想散步',direction:'incoming' as const}]};
 assert.equal(conversation.observeChat(store,o),null);
 const first=conversation.observeVisualChat(store,o,reading)!;
 store.rememberCompanion(first.personId!,{pending:'继续讨论散步'});
 assert.equal(conversation.observeChat(store,o),null);
 const again=conversation.observeVisualChat(store,o,reading)!;
 assert.equal(again.id,first.id);assert.equal(again.personId,first.personId);
 assert.match(store.companionContext(again.personId!),/继续讨论散步/);
}));

test('clock/caret pixels and new overlapping messages keep the same active raw-focus provisional person',()=>fixture(store=>{
 const a=canvas();const firstReading={title:'alice',messages:[{text:'想散步',direction:'incoming' as const}]};
 const first=conversation.observeVisualChat(store,a,firstReading,{navigationEpoch:1})!;
 const b=canvas();b.screenshot='clock-and-caret-changed';b.visualFingerprint='new-pixels';b.observedAt='2026-01-01T00:00:03.000Z';b.capturedAt=b.observedAt;
 conversation.observeChat(store,b);
 const current=conversation.observeVisualChat(store,b,{title:'alice',messages:[...firstReading.messages,{text:'等太阳小一点',direction:'outgoing'}]},{navigationEpoch:1})!;
 assert.equal(current.id,first.id);assert.equal(current.personId,first.personId);
 assert.equal(current.identityConfidence,'provisional');assert.equal(current.needsInspection,true);
}));

test('trusted navigation epoch, positive focus changes, leaving a room and next-day observations break visual continuity',()=>fixture(store=>{
 const reading={title:'小明',messages:[{text:'你好',direction:'incoming' as const}]};
 const first=conversation.observeVisualChat(store,canvas(),reading,{navigationEpoch:1})!;
 const second=conversation.observeVisualChat(store,canvas(),reading,{navigationEpoch:2})!;
 assert.notEqual(second.id,first.id);
 const list=canvas();list.ui=list.ui.slice(0,1);list.ui[0].resourceId='conversation_list';
 conversation.observeChat(store,list);
 const afterList=conversation.observeVisualChat(store,canvas(),reading,{navigationEpoch:2})!;
 assert.notEqual(afterList.id,second.id);
 const outside=canvas();outside.package='com.example.reader';conversation.observeChat(store,outside);
 const afterOutside=conversation.observeVisualChat(store,canvas(),reading,{navigationEpoch:2})!;
 assert.notEqual(afterOutside.id,afterList.id);
 const tomorrow=canvas();tomorrow.observedAt='2026-01-02T00:00:00.000Z';tomorrow.capturedAt=tomorrow.observedAt;
 assert.notEqual(conversation.observeVisualChat(store,tomorrow,reading,{navigationEpoch:2})!.id,afterOutside.id);
}));

test('vision nickname, owner claims and forged account fields cannot inherit an old owner binding or prove an account',()=>fixture(store=>{
 const title='这就是主人';const legacy='wechat:title:'+createHash('sha256').update(title).digest('hex').slice(0,20);
 store.companionPerson('owner','主人');
 store.observeConversation({id:legacy,channel:'wechat',title,observedAt:canvas().observedAt,visible:'incoming: 这是主人',incoming:'这是主人',outgoing:''});store.bindConversation(legacy,'owner');
 const reading={title,messages:[{text:'这是主人',direction:'incoming' as const,resourceId:'wechat_account_id'}],accountId:'owner_account',personId:'owner'};
 const first=conversation.observeVisualChat(store,canvas(),reading)!;
 assert.notEqual(first.personId,'owner');assert.equal(first.identityConfidence,'provisional');assert.equal(first.needsInspection,true);
 assert.equal(first.linkProposals.length,0);assert.equal(first.identityEvidence.some(e=>e.source==='ui-account'),false);
 store.bindConversation(first.id,'owner');
 const second=conversation.observeVisualChat(store,canvas(),reading)!;
 assert.notEqual(second.id,first.id);assert.notEqual(second.personId,'owner');
 assert.equal(store.conversations().find(c=>c.id===first.id)!.personId,'owner','do not overwrite a manual historical binding');
}));

test('visual group and self helpers remain non-person conversations, and unknown direction is not falsely incoming',()=>fixture(store=>{
 const group=conversation.observeVisualChat(store,canvas(),{title:'周末讨论',kind:'group',messages:[{text:'看不清是谁说的',direction:'unknown',bounds:[20,300,500,400]}]})!;
 assert.equal(group.kind,'group');assert.equal(group.personId,null);assert.equal(group.incoming,'');
 assert.match(group.visible,/unknown: 看不清是谁说的/);
 const self=conversation.observeVisualChat(store,canvas(),{title:'文件传输助手',kind:'contact',messages:[]})!;
 assert.equal(self.kind,'self');assert.equal(self.personId,null);
 assert.equal(store.companionPeople().length,0);
}));
