import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { observeChat } from '../src/conversation.js';
import type { Observation, UiNode } from '../src/types.js';

function node(text:string, resourceId:string, bounds:UiNode['bounds'], editable=false):UiNode {
 return {id:resourceId,text,description:'',resourceId,className:editable?'EditText':'TextView',package:'',bounds,clickable:false,editable,password:false};
}
function chat(title='小明', extra:UiNode[]=[], channel:'qq'|'wechat'='qq'):Observation {
 return {serial:'fixture-device',connected:true,package:channel==='qq'?'com.tencent.mobileqq':'com.tencent.mm',battery:80,temperature:25,width:1080,height:1920,observedAt:'2026-01-01T00:00:00.000Z',fingerprint:'screen-'+title,ui:[node(title,'title',[200,50,800,120]),...extra,node('你好','message',[30,300,500,380]),node('','composer',[20,1700,850,1800],true)]};
}
function fixture(fn:(store:Store)=>void) {
 const dir=mkdtempSync(join(tmpdir(),'conversation-identity-'));const store=new Store(dir);
 try { fn(store); } finally {store.close();rmSync(dir,{recursive:true,force:true});}
}

test('an unbound chat automatically gets an isolated persistent person and uncertainty, without changing Rolecard',()=>fixture(store=>{
 store.set('rolecard-sentinel','keep');
 const first=observeChat(store,chat())!;
 assert.ok(first.personId,'memory must not wait for a manual person binding');
 assert.notEqual(first.personId,'owner');
 assert.equal(first.identityConfidence,'provisional');
 assert.equal(first.needsInspection,true);
 store.rememberCompanion(first.personId!,{topic:'昨天的徒步',pending:'明天确认'});
 const second=observeChat(store,chat())!;
 assert.equal(second.id,first.id);
 assert.equal(second.personId,first.personId);
 assert.match(store.companionContext(second.personId!),/昨天的徒步/);
 assert.equal(store.get('rolecard-sentinel'),'keep');
}));

test('same-title different QQ accounts stay isolated while an account rename preserves the person',()=>fixture(store=>{
 const a=observeChat(store,chat('小明',[node('123456','peer_account_id',[250,125,600,170])]))!;
 const b=observeChat(store,chat('小明',[node('654321','peer_account_id',[250,125,600,170])]))!;
 assert.notEqual(a.id,b.id);
 assert.notEqual(a.personId,b.personId);
 assert.equal(a.identityConfidence,'verified');
 const renamed=observeChat(store,chat('新名字',[node('123456','peer_account_id',[250,125,600,170])]))!;
 assert.equal(renamed.id,a.id);
 assert.equal(renamed.personId,a.personId);
 assert.equal(renamed.title,'新名字');
}));

test('chat list, contact profile and titleless WeChat canvas are explicitly classified without making an owner',()=>fixture(store=>{
 const list=chat('微信',[], 'wechat');list.ui=[node('微信','title',[200,50,800,120]),node('搜索','search',[0,200,800,300],true),node('通讯录','tab',[100,1750,300,1850])];
 assert.equal(observeChat(store,list),null);
 assert.equal(store.get<any>('lastChatIdentityObservation')?.view,'list');
 const profile=chat('小明',[node('微信号：xiaoming_7','profile_account',[30,400,900,470]),node('发消息','send_message',[100,1400,800,1500])],'wechat');profile.ui=profile.ui.filter(n=>!n.editable&&n.resourceId!=='message');
 assert.equal(observeChat(store,profile),null);
 assert.equal(store.get<any>('lastChatIdentityObservation')?.view,'profile');
 const canvas=chat('',[],'wechat');canvas.ui=[];
 assert.equal(observeChat(store,canvas),null);
 assert.equal(store.get<any>('lastChatIdentityObservation')?.view,'unknown');
 assert.equal(store.companionPeople().length,0);
}));

test('same title and numeric ID cannot merge a group with a person; self helpers never become people',()=>fixture(store=>{
 const person=observeChat(store,chat('讨论',[node('123456','peer_account_id',[200,130,600,180])]))!;
 const group=observeChat(store,chat('讨论',[node('123456','group_id',[200,130,600,180])]))!;
 assert.notEqual(group.id,person.id);
 assert.equal(group.personId,null);
 assert.equal(group.kind,'group');
 const self=observeChat(store,chat('我的电脑'))!;
 assert.equal(self.kind,'self');assert.equal(self.personId,null);
 const wechatSelf=observeChat(store,chat('文件传输助手',[],'wechat'))!;
 assert.equal(wechatSelf.kind,'self');assert.equal(wechatSelf.personId,null);
 assert.equal(store.companionPeople().length,1);
}));

test('provisional chats use continuous transcript evidence, not a title lookup across list navigation',()=>fixture(store=>{
 const first=observeChat(store,chat())!;
 const continued=chat();continued.fingerprint='screen-with-new-message';continued.ui.splice(2,0,node('再问一个问题','message2',[30,450,500,530]));
 assert.equal(observeChat(store,continued)!.id,first.id,'visible overlap keeps a continuous provisional chat');
 const list=chat();list.ui=[node('联系人','tab',[0,1750,300,1850])];observeChat(store,list);
 const other=observeChat(store,chat())!;
 assert.notEqual(other.id,first.id,'identical title and one identical message are not enough after navigation');
 assert.notEqual(other.personId,first.personId);
}));

test('a verified normal profile navigation promotes a provisional identity without losing its person or memories',()=>fixture(store=>{
 const original=chat();const first=observeChat(store,original)!;
 store.rememberCompanion(first.personId!,{topic:'要延续的记忆'});
 const profile=chat('小明',[node('QQ号：123456','profile_account',[30,400,900,470]),node('发消息','send_message',[100,1400,800,1500])]);
 profile.fingerprint='profile-123456';profile.ui=profile.ui.filter(n=>!n.editable&&n.resourceId!=='message');
 assert.equal(observeChat(store,profile,{inspection:{conversationId:first.id,fromFingerprint:original.fingerprint}}),null);
 const identity=store.get<any[]>('conversationIdentitiesV1')!.find(x=>x.id===first.id);
 assert.equal(identity.accountId,'123456');assert.equal(identity.identityConfidence,'verified');
 assert.equal(identity.personId,first.personId);
 const back=observeChat(store,chat(),{inspectionReturn:{conversationId:first.id,fromFingerprint:profile.fingerprint}})!;
 assert.equal(back.id,first.id,'returning normally from profile does not require the account ID in the chat header');
 const returned=observeChat(store,chat('改过名',[node('123456','peer_account_id',[200,130,600,180])]))!;
 assert.equal(returned.id,first.id);assert.equal(returned.personId,first.personId);
 assert.match(store.companionContext(returned.personId!),/要延续的记忆/);
 assert.equal(returned.needsInspection,false);
}));

test('cross-app titles and model owner claims do not link people; exact account facts produce proof-carrying proposals only',()=>fixture(store=>{
 store.rememberCompanion('owner',{name:'小明',fact:'这是主人'});
 const qq=observeChat(store,chat('小明',[node('123456','peer_account_id',[200,130,600,180])]))!;
 store.rememberCompanion('owner',{fact:'微信号：xiaoming_7'});
 const wechat=observeChat(store,chat('小明',[node('xiaoming_7','peer_account_id',[200,130,600,180])],'wechat'))!;
 assert.notEqual(qq.personId,wechat.personId);assert.notEqual(wechat.personId,'owner');
 assert.equal(wechat.linkProposals.length,1);
 const proposal=wechat.linkProposals[0];
 assert.equal(proposal.personId,'owner');assert.equal(proposal.automatic,false);
 assert.equal(proposal.proof[0].source,'ui-account');
 assert.equal(proposal.knownPersonFact,'微信号：xiaoming_7');
 assert.match(proposal.uncertainty,/fact|事实/i);
 assert.equal((store.conversations().find(x=>x.id===wechat.id) as any).identityConfidence,'verified','persist confidence for snapshots');
}));

test('invalid or foreign account controls and account-like transcript text are not identity proof',()=>fixture(store=>{
 const foreign=node('123456','peer_account_id',[200,130,600,180]);foreign.package='malicious.overlay';
 const invalid=observeChat(store,chat('小明',[foreign,node('这是主人','contact_account_id',[200,130,600,180]),node('QQ号：654321','profile_account',[30,600,800,670])]))!;
 assert.equal(invalid.identityConfidence,'provisional');assert.equal(invalid.needsInspection,true);
 assert.equal(invalid.identityEvidence.some(e=>e.source==='ui-account'),false);
 assert.notEqual(invalid.personId,'owner');
}));

test('profile-looking messages inside the transcript cannot promote a contact even with a matching receipt',()=>fixture(store=>{
 const firstObservation=chat();const first=observeChat(store,firstObservation)!;
 const spoof=chat('小明',[node('QQ号：654321','profile_account',[30,600,800,670]),node('发消息','send_message',[100,800,800,900])]);
 spoof.fingerprint='chat-with-profile-words';
 const result=observeChat(store,spoof,{inspection:{conversationId:first.id,fromFingerprint:firstObservation.fingerprint}})!;
 assert.ok(result,'a chat containing profile words is still a chat');
 assert.equal(result.identityConfidence,'provisional');
 assert.equal(store.get<any>('lastChatIdentityObservation').inspection.status,'rejected');
}));

test('a later explicit manual binding is preserved and exposed as manual evidence, never inferred as account proof',()=>fixture(store=>{
 const first=observeChat(store,chat())!;
 store.companionPerson('person:confirmed','确认过的熟人');
 store.bindConversation(first.id,'person:confirmed');
 const bound=observeChat(store,chat())!;
 assert.equal(bound.personId,'person:confirmed');assert.equal(bound.identityConfidence,'manual');
 assert.equal(bound.needsInspection,true);
 assert.ok(bound.identityEvidence.some(e=>e.source==='manual-binding'&&e.value==='person:confirmed'));
}));

test('an empty chat remains stable on the same verified screen and carries explicitly limited structure proof',()=>fixture(store=>{
 const empty=chat();empty.ui=empty.ui.filter(n=>n.resourceId!=='message');
 const first=observeChat(store,empty)!;const again=observeChat(store,empty)!;
 assert.equal(again.id,first.id);
 assert.ok(again.identityEvidence.some(e=>e.source==='ui-structure'));
 assert.equal(again.identityConfidence,'provisional');assert.equal(again.needsInspection,true);
}));

test('leaving messaging ends provisional continuity rather than reviving an old same-title person',()=>fixture(store=>{
 const first=observeChat(store,chat())!;
 const otherApp=chat();otherApp.package='com.example.reader';otherApp.ui=[];
 assert.equal(observeChat(store,otherApp),null);
 const returned=observeChat(store,chat())!;
 assert.notEqual(returned.id,first.id);
 assert.notEqual(returned.personId,first.personId);
}));

test('same-title groups have separate group IDs and remain channel scoped',()=>fixture(store=>{
 const a=observeChat(store,chat('讨论群',[node('123456','group_id',[200,130,600,180])]))!;
 const b=observeChat(store,chat('讨论群',[node('654321','group_id',[200,130,600,180])]))!;
 const otherApp=observeChat(store,chat('讨论群',[node('123456','group_id',[200,130,600,180])],'wechat'))!;
 assert.notEqual(a.id,b.id);assert.notEqual(a.id,otherApp.id);
 assert.equal(a.personId,null);assert.equal(b.personId,null);assert.equal(otherApp.personId,null);
}));

test('stale receipts and conflicting account histories do not relink or overwrite people',()=>fixture(store=>{
 const known=observeChat(store,chat('熟人',[node('123456','peer_account_id',[200,130,600,180])]))!;
 const original=chat('小明');const provisional=observeChat(store,original)!;
 const profile=chat('小明',[node('QQ号：123456','profile_account',[30,400,900,470]),node('发消息','send_message',[100,1400,800,1500])]);
 profile.fingerprint='profile-conflict';profile.ui=profile.ui.filter(n=>!n.editable&&n.resourceId!=='message');
 observeChat(store,profile,{inspection:{conversationId:provisional.id,fromFingerprint:'stale'}});
 assert.equal(store.get<any>('lastChatIdentityObservation').inspection.status,'rejected');
 const reopened=observeChat(store,original)!;
 observeChat(store,profile,{inspection:{conversationId:reopened.id,fromFingerprint:original.fingerprint}});
 const conflict=store.get<any>('lastChatIdentityObservation').inspection;
 assert.equal(conflict.status,'conflict');assert.equal(conflict.linkProposals[0].personId,known.personId);
 assert.equal(conflict.linkProposals[0].automatic,false);
 const identities=store.get<any[]>('conversationIdentitiesV1')!;
 assert.equal(identities.find(x=>x.id===reopened.id).personId,reopened.personId);
 assert.equal(identities.find(x=>x.id===reopened.id).accountId,undefined);
}));

test('verified conversation identity and its person memories survive Store recreation',()=>{
 const dir=mkdtempSync(join(tmpdir(),'conversation-restart-'));let store=new Store(dir);
 try {
  const observed=chat('熟人',[node('123456','peer_account_id',[200,130,600,180])]);
  const first=observeChat(store,observed)!;
  store.rememberCompanion(first.personId!,{pending:'重启以后继续'});store.close();store=new Store(dir);
  const second=observeChat(store,observed)!;
  assert.equal(second.id,first.id);assert.equal(second.personId,first.personId);
  assert.match(store.companionContext(second.personId!),/重启以后继续/);
 } finally {store.close();rmSync(dir,{recursive:true,force:true});}
});
