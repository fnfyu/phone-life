import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../src/store.js';
import {LivedMemory,localMemoryDay} from '../src/lived-memory.js';
import {ExecutionProgress} from '../src/execution-progress.js';
import {defaultConfig,type Observation,type Conversation} from '../src/types.js';
const o=():Observation=>({serial:'FIXTURE',connected:true,package:'com.tencent.mm',battery:90,temperature:25,width:1080,height:2408,ui:[],observedAt:new Date().toISOString(),fingerprint:'canvas',screenshot:'fixture-image'});
const chat=(id='peer-a',title='朋友'):Conversation=>({id,title,channel:'wechat',personId:null,observedAt:new Date().toISOString(),visible:'incoming: 晚上好',incoming:'晚上好',outgoing:'',handledIncoming:''});
function fixture(){const dir=mkdtempSync(join(tmpdir(),'lived-memory-')),store=new Store(dir);let now=new Date(2026,9,20,18).getTime();const memory=new LivedMemory(store,()=>now);return {store,memory,get now(){return now},advance(ms:number){now+=ms},close(){store.close();rmSync(dir,{recursive:true,force:true});}};}

test('activity overview spans apps with original sources and never infers continuous time or successful activity',()=>{
 const f=fixture();try{
  f.memory.recordAction(901,{kind:'key',key:'back'},o(),'SUBMITTED','尝试离开游戏',undefined,{dispatched:true,commandAcknowledged:false});
  f.memory.recordReading({...o(),serial:'OTHER',package:'com.example.private'},'另一台手机');
  f.advance(3600000);f.memory.recordReading({...o(),package:'com.example.music'},'听歌原话');
  const readingId=(f.store.db.prepare("SELECT id FROM lived_moments WHERE package='com.example.music' ORDER BY seq DESC LIMIT 1").get() as {id:string}).id;
  const before=f.memory.sourceMoments([readingId])[0],view=f.memory.activityOverview('FIXTURE');
  assert.deepEqual(view.activities.map(a=>a.package),['com.example.music','com.tencent.mm']);assert.equal(view.activities[0].moments[0].text,'听歌原话');assert.equal(view.activities[0].moments[0].id,readingId);
  assert.equal(view.activities[1].moments[0].commandAcknowledged,false);assert.ok(!JSON.stringify(view).includes('durationMs'));assert.deepEqual(f.memory.sourceMoments([readingId])[0],before);
  f.advance(8*86400000);assert.equal(f.memory.activityOverview('FIXTURE').activities.length,0);
 }finally{f.close();}
});

test('free recall presents command facts and scenes without rewriting an old automatic outcome label',()=>{
 const f=fixture();try{
  f.store.saveConfig({...f.store.config(),serial:'FIXTURE',freeRoam:true});
  const old=f.memory.recordAction(700,{kind:'swipe',x1:500,y1:1800,x2:500,y2:800,duration:500},o(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','翻页',undefined,{dispatched:true,commandAcknowledged:true,verification:'旧的自动效果判断',afterObservation:o()});
  const recalled=f.memory.context(o(),null).recent.find(m=>m.id===old.id)!;
  assert.equal(recalled.stage,'ACKNOWLEDGED');assert.equal(recalled.verification,undefined);assert.ok(recalled.scene);assert.ok(recalled.after);
  assert.equal(f.memory.sourceMoments([old.id])[0].stage,'ACKNOWLEDGED_OUTCOME_UNKNOWN','original historical records remain intact');
 }finally{f.close();}
});

test('rest persists across restart and becomes recent when the runtime actually resumes',()=>{
 const f=fixture();try{
  f.store.saveConfig({...f.store.config(),serial:'FIXTURE'});const wakeAt=new Date(f.now+8*3600000).toISOString();
  const rest=f.memory.recordRest(800,wakeAt,'已经看过两组动态，想休息',o());assert.equal(rest.rest?.resumedAt,undefined);
  f.advance(8*3600000);const restarted=new LivedMemory(f.store,()=>f.now);
  assert.equal(restarted.sourceMoments([rest.id])[0].rest?.resumedAt,undefined,'passing the planned wake time does not fabricate a real resume');
  restarted.resumeRest();const remembered=restarted.context(o(),null).recent.find(m=>m.id===rest.id)!;
  assert.equal(remembered.rest?.wakeAt,wakeAt);assert.equal(remembered.rest?.resumedAt,new Date(f.now).toISOString());assert.equal(remembered.source,'runtime-record');assert.equal(remembered.stage,undefined);
  assert.ok(restarted.daySource()?.moments.some(m=>m.id===rest.id&&m.rest?.resumedAt),'the existing day-consolidation source includes the same rest facts');
 }finally{f.close();}
});

test('a past completion decision is recalled by its goal without becoming verified success',()=>{
 const f=fixture();try{
  const moment=f.memory.recordDecision(801,'completed',o(),'这件事先告一段落',{id:'g1',title:'极乐城游戏动态'});f.advance(31*60000);
  const current={...o(),ocr:{observationId:'current',screenshotId:'image',capturedAt:new Date(f.now).toISOString(),elapsedMs:1,engine:'fixture',status:'ok' as const,textTargets:[{text:'极乐城游戏动态',box:[10,100,500,200] as [number,number,number,number],tap:[250,150] as [number,number],confidence:90}]}};
  const restarted=new LivedMemory(f.store,()=>f.now),remembered=restarted.context(current,null).recalled.find(m=>m.id===moment.id)!;
  assert.ok(remembered);assert.equal(remembered.outcome,'completed');assert.equal(remembered.source,'model-decision');assert.equal(remembered.stage,undefined);assert.match(remembered.note,/不证明/);
 }finally{f.close();}
});
test('OCR cues recall an already-viewed item after it leaves the latest twelve moments',()=>{
 const f=fixture();try{
  f.memory.recordAction(1,{kind:'key',key:'back'},o(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','alice 的 Joker 1 九宫格已经看到最后一张，返回动态');
  for(let i=0;i<14;i++){f.advance(60000);f.memory.recordAction(i+2,{kind:'tap',x:100,y:100},o(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','打开其他页面 '+i);}
  const current={...o(),ocr:{observationId:'current',screenshotId:'image',capturedAt:new Date(f.now).toISOString(),elapsedMs:1,engine:'fixture',status:'ok' as const,textTargets:[{text:'alice Joker 1 九宫格',box:[10,100,500,200] as [number,number,number,number],tap:[250,150] as [number,number],confidence:90}]}};
  const context=f.memory.context(current,null);assert.ok(!context.recent.some(m=>m.eventId===1));assert.ok(context.recalled.some(m=>m.eventId===1),'relevant experiences within the last half hour must not fall into a retrieval gap');
 }finally{f.close();}
});

test('action memory retains the selected point and actual before/after reading without screenshot bytes',()=>{
 const f=fixture();try{
  const before=o(),after=o();before.ui=[{id:'ui-0',text:'朋友资料',description:'',resourceId:'header',className:'TextView',package:before.package,bounds:[0,0,100,100],clickable:false,editable:false,password:false}];after.ui=[{...before.ui[0],text:'备注名'}];
  f.memory.recordAction(1,{kind:'tap',x:480,y:815},before,'ACKNOWLEDGED_OUTCOME_UNKNOWN','尝试打开朋友圈',undefined,{dispatched:true,commandAcknowledged:true,afterObservation:after} as any);
  const moment=f.memory.sourceMoments(['action:1'])[0] as any;assert.deepEqual(moment.point,[480,815]);assert.match(moment.scene.text,/朋友资料/);assert.match(moment.after.text,/备注名/);assert.equal(moment.stage,'ACKNOWLEDGED_OUTCOME_UNKNOWN');assert.ok(!JSON.stringify(moment).includes('fixture-image'));
 }finally{f.close();}
});

test('a fresh observation fills missing post-action memory without claiming verified success',()=>{
 const f=fixture();try{
  const before={...o(),observedAt:new Date(f.now).toISOString()},after={...o(),observedAt:new Date(f.now+5000).toISOString(),ui:[{id:'ui-0',text:'朋友资料',description:'',resourceId:'header',className:'TextView',package:'com.tencent.mm',bounds:[0,0,100,100] as [number,number,number,number],clickable:false,editable:false,password:false}]};
  f.memory.recordAction(1,{kind:'tap',x:480,y:815},before,'ACKNOWLEDGED_OUTCOME_UNKNOWN','尝试打开动态');f.memory.observeAfterAction(after);
  const moment=f.memory.sourceMoments(['action:1'])[0];assert.match(moment.after!.text,/朋友资料/);assert.equal(moment.stage,'ACKNOWLEDGED_OUTCOME_UNKNOWN');assert.equal(moment.after!.at,after.observedAt);
 }finally{f.close();}
});

test('large recent observations leave room for a relevant earlier reading',()=>{
 const f=fixture();try{
  const noisy={...o(),ui:Array.from({length:12},(_,i)=>({id:'ui-'+i,text:'页面正文'.repeat(70)+i,description:'',resourceId:'body-'+i,className:'TextView',package:'com.tencent.mm',bounds:[0,100,100,200] as [number,number,number,number],clickable:false,editable:false,password:false}))};
  f.memory.recordAction(1,{kind:'key',key:'back'},noisy,'ACKNOWLEDGED_OUTCOME_UNKNOWN','alice Joker 1 已经看完',undefined,{dispatched:true,commandAcknowledged:true,afterObservation:noisy});
  for(let i=0;i<14;i++){f.advance(60000);f.memory.recordAction(i+2,{kind:'key',key:'back'},noisy,'ACKNOWLEDGED_OUTCOME_UNKNOWN','其他内容',undefined,{dispatched:true,commandAcknowledged:true,afterObservation:noisy});}
  const current={...o(),ocr:{observationId:'current',screenshotId:'image',capturedAt:new Date(f.now).toISOString(),elapsedMs:1,engine:'fixture',status:'ok' as const,textTargets:[{text:'alice Joker 1',box:[10,100,500,200] as [number,number,number,number],tap:[250,150] as [number,number],confidence:90}]}};
  assert.ok(f.memory.context(current,null).recalled.some(m=>m.eventId===1));
 }finally{f.close();}
});

test('read content is remembered independently of clicks and cannot become self-sent chat evidence',()=>{
 const f=fixture();try{f.memory.recordReading(o(),'Joker 1 九宫格已看到最后一张');const context=f.memory.context(o(),null);const reading=context.recent.find(m=>m.kind==='screen-reading');assert.equal(reading?.text,'Joker 1 九宫格已看到最后一张');assert.equal(reading?.source,'same-brain-vision');assert.equal(reading?.stage,undefined);assert.equal(context.currentThread.ownRecentWords.length,0);assert.ok(!JSON.stringify(reading).includes('fixture-image'));}finally{f.close();}
});

test('upgrade recovers recent command content and acknowledgement without inventing a recipient',()=>{
 const f=fixture();try{f.store.saveConfig({...f.store.config(),serial:'FIXTURE'});f.store.set('livedMemoryInitializedV1',false);f.store.event('decision',{reason:'回一句问候'});const event=f.store.event('action-start',{action:{kind:'compose_text',text:'我已经回过这句'}},null,'com.tencent.mm');f.store.event('command-acknowledged',{event,stage:'ACKNOWLEDGED_OUTCOME_UNKNOWN'},null,'com.tencent.mm');
 const restored=new LivedMemory(f.store);const recent=restored.context(o(),null).recent;assert.equal(recent.length,1);assert.equal(recent[0].text,'我已经回过这句');assert.equal(recent[0].stage,'ACKNOWLEDGED_OUTCOME_UNKNOWN');assert.equal(recent[0].threadId,undefined);assert.match(recent[0].note,/未保存会话归属/);
 }finally{f.close();}
});
test('free mode retains action recollection without reinstating shelves',()=>{
 const f=fixture();try{f.store.saveConfig({...defaultConfig,serial:'FIXTURE',freeRoam:true});const ep=new ExecutionProgress(f.store),event=f.store.event('action-start',{});const a=ep.begin({kind:'tap',x:900,y:2200},o(),event,null,'按了发送');ep.acknowledge(a.id,{acknowledged:true});assert.equal(ep.freeContext().attempts.length,1);assert.deepEqual(ep.freeContext().blockedMethods,[]);assert.equal(ep.assess({kind:'tap',x:900,y:2200},o()).allowed,true);}finally{f.close();}
});
test('actual words survive event churn, app changes and reconstruction with honest uncertain outcomes',()=>{
 const f=fixture();try{f.memory.recordAction(1,{kind:'compose_text',text:'晚上好呀，我在呢'},o(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','回问候',chat());f.memory.recordAction(2,{kind:'tap',x:980,y:2200},o(),'DISPATCH_OUTCOME_UNKNOWN','点发送',chat());for(let i=0;i<100;i++)f.store.event('noise',{});
 const reopened=new LivedMemory(f.store,()=>f.now);const c=reopened.context({...o(),package:'com.example.music'},null);assert.equal(c.recent.length,2);assert.equal(c.recent[0].text,'晚上好呀，我在呢');assert.equal(c.recent[1].stage,'DISPATCH_OUTCOME_UNKNOWN');assert.match(c.recent[1].note,/不能当作没做过/);assert.equal(c.recent[0].source,'command-record');}finally{f.close();}
});
test('Switch-only canvas visual reading recalls prior own words without account or direction proof',()=>{
 const f=fixture();try{f.memory.observeChat(o(),null,{title:'alice',messages:[{text:'你叫什么名字',direction:'incoming'}]});f.memory.recordAction(1,{kind:'compose_text',text:'我叫小鲸鱼'},o(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','回答名字',{title:'alice'});f.memory.recordAction(1,{kind:'compose_text',text:'我叫小鲸鱼'},o(),'VERIFIED','回答名字',{title:'alice'});f.advance(31*60000);
 f.memory.observeChat(o(),null,{title:'alice',messages:[{text:'我叫小鲸鱼',direction:'unknown'}]});const c=f.memory.context(o(),null);assert.equal(c.recalled.filter(m=>m.kind==='action').length,1);assert.equal(c.currentThread.ownRecentWords[0].seenAgain,true);assert.equal(c.currentThread.ownRecentWords[0].text,'我叫小鲸鱼');assert.equal(c.currentThread.lastSeen?.source,'same-brain-vision');assert.match(c.currentThread.identity,/不是账号核验/);
  // The previously unknown direction of her own acknowledged words is now resolved to self;
  // that is direction recall, not new account or delivery proof.
  assert.equal(c.currentThread.lastSeen?.messages?.[0].direction,'self');assert.equal(c.currentThread.lastSeen?.messages?.[0].selfBasis,'own-acknowledged-command');}finally{f.close();}
});
test('unchanged chat screenshots do not turn old messages into new incoming events',()=>{
 const f=fixture();try{for(let i=0;i<20;i++){f.memory.observeChat(o(),chat());f.advance(1000);}assert.equal(f.memory.context(o(),chat()).recent.filter(m=>m.kind==='chat-reading').length,1);}finally{f.close();}
});
test('known different conversation ids and other phones do not share own-reply recollection',()=>{
 const f=fixture();try{f.memory.recordAction(1,{kind:'compose_text',text:'发给甲的内容'},o(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','回答',chat('a'));assert.equal(f.memory.context(o(),chat('b')).currentThread.ownRecentWords.length,0);assert.equal(f.memory.context({...o(),serial:'OTHER'},chat('a')).recent.length,0);}finally{f.close();}
});
test('same-name known threads cannot borrow self attribution through visual or UI readings',()=>{
 const f=fixture();try{
  const a=chat('a','同名朋友'),b=chat('b','同名朋友'),text='陶笛 故乡 昨天的话';
  f.memory.recordAction(1,{kind:'compose_text',text},o(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','陶笛 故乡',a);
  f.memory.observeChat(o(),b,{title:b.title,messages:[{text,direction:'incoming',background:'tinted'}]});
  let current=f.memory.context(o(),b).currentThread;
  assert.equal(current.lastSeen!.messages![0].direction,'incoming');assert.equal(current.lastSeen!.messages![0].selfBasis,undefined);assert.deepEqual(current.ownRecentWords,[]);
  f.memory.observeChat(o(),{...b,visible:'incoming: '+text});current=f.memory.context(o(),b).currentThread;
  assert.equal(current.lastSeen!.source,'ui-reading');assert.equal(current.lastSeen!.messages![0].direction,'incoming');
  f.advance(31*60000);assert.equal(f.memory.context(o(),{...b,visible:'incoming: '+text}).recalled.some(m=>m.id==='action:1'),false,'topic overlap must not bypass conflicting ids');
  f.memory.observeChat(o(),a,{title:a.title,messages:[{text,direction:'unknown',background:'tinted'}]});
  current=f.memory.context(o(),a).currentThread;assert.equal(current.lastSeen!.messages![0].direction,'self');assert.equal(current.ownRecentWords[0].seenAgain,true);
  assert.equal(f.memory.context(o(),chat('a','改名之后')).currentThread.ownRecentWords[0].text,text,'the same known id survives a title change');
 }finally{f.close();}
});
test('bubble ownership never crosses phone, app, missing thread or a different canvas title',()=>{
 const cases=[
  {name:'other phone',observation:{...o(),serial:'OTHER'},thread:{id:'a',title:'乙'}},
  {name:'other app',observation:{...o(),package:'com.tencent.mobileqq'},thread:{id:'a',title:'乙'}},
  {name:'unscoped action',observation:o(),thread:undefined},
  {name:'other canvas title',observation:o(),thread:{title:'甲'}}
 ];
 for(const c of cases){const f=fixture();try{
  f.memory.recordAction(1,{kind:'compose_text',text:'相同的文字'},c.observation,'ACKNOWLEDGED_OUTCOME_UNKNOWN','回复',c.thread);
  f.memory.observeChat(o(),null,{title:'乙',messages:[{text:'相同的文字',direction:'incoming',background:'tinted'}]});
  const current=f.memory.context(o(),null).currentThread;
  assert.equal(current.lastSeen!.messages![0].direction,'incoming',c.name);assert.equal(current.lastSeen!.messages![0].selfBasis,undefined,c.name);assert.deepEqual(current.ownRecentWords,[],c.name);
 }finally{f.close();}}
});
test('a visual title replaces a mismatched structured cue before own-word lookup',()=>{
 const f=fixture();try{
  f.memory.recordAction(1,{kind:'compose_text',text:'给甲的句子'},o(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','回复',chat('a','甲'));
  f.memory.recordAction(2,{kind:'compose_text',text:'给乙的句子'},o(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','回复',{title:'乙'});
  f.memory.observeChat(o(),chat('a','甲'),{title:'乙',messages:[{text:'给甲的句子',direction:'incoming',background:'tinted'},{text:'给乙的句子',direction:'unknown',background:'tinted'}]});
  const current=f.memory.context(o(),null).currentThread;
  assert.equal(current.title,'乙');assert.equal(current.threadId,undefined);assert.equal(current.lastSeen!.messages![0].direction,'incoming');assert.equal(current.lastSeen!.messages![1].direction,'self');assert.deepEqual(current.ownRecentWords.map(m=>m.text),['给乙的句子']);
 }finally{f.close();}
});
test('ambiguous title-only cues cannot bridge known same-name ids or replace exact-thread readings',()=>{
 const f=fixture();try{
  const title='同名朋友',a=chat('a',title),b=chat('b',title);
  f.memory.recordAction(1,{kind:'compose_text',text:'陶笛 故乡 甲的句子'},o(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','回复',a);
  f.memory.recordAction(2,{kind:'compose_text',text:'陶笛 故乡 乙的句子'},o(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','回复',b);
  f.memory.recordAction(3,{kind:'compose_text',text:'陶笛 故乡 标题暂记'},o(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','回复',{title});
  f.memory.observeChat(o(),b,{title,messages:[{text:'陶笛 故乡 乙的句子',direction:'unknown',background:'tinted'}]});
  const exact=f.memory.context(o(),b).currentThread.lastSeen!;f.advance(31*60000);
  f.memory.observeChat(o(),null,{title,messages:[{text:'陶笛 故乡 甲的句子',direction:'incoming',background:'tinted'},{text:'陶笛 故乡 标题暂记',direction:'incoming',background:'tinted'}]});
  const uncertain=f.memory.context(o(),null);
  assert.equal(uncertain.currentThread.threadId,undefined);assert.deepEqual(uncertain.currentThread.ownRecentWords,[]);assert.ok(uncertain.currentThread.lastSeen!.messages!.every(m=>m.direction==='incoming'));assert.equal(uncertain.recalled.some(m=>m.kind==='action'),false,'overlapping topic words cannot revive ambiguous ownership');
  const known=f.memory.context(o(),b).currentThread;assert.equal(known.lastSeen!.id,exact.id);assert.deepEqual(known.ownRecentWords.map(m=>m.text),['陶笛 故乡 乙的句子']);assert.deepEqual(f.memory.recallCues(o(),b),[title,'陶笛 故乡 乙的句子']);
 }finally{f.close();}
});
test('unambiguous title-only recollection remains a cue without becoming account or delivery proof',()=>{
 const f=fixture();try{
  const title='暂态朋友',text='记得这次问候';f.memory.recordAction(1,{kind:'compose_text',text},o(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','问候',{title});
  f.memory.observeChat(o(),chat('new-id',title),{title,messages:[{text,direction:'unknown',background:'tinted'},{text,direction:'incoming',background:'white'}]});
  const current=f.memory.context(o(),chat('new-id',title)).currentThread;
  assert.equal(current.ownRecentWords[0].text,text);assert.equal(current.ownRecentWords[0].seenAgain,true);assert.equal(current.lastSeen!.messages![0].selfBasis,'own-words-and-tinted-bubble');assert.equal(current.lastSeen!.messages![1].direction,'incoming');assert.match(current.identity,/不是账号核验/);assert.match(current.ownRecentWords[0].interpretation,/不能升级为已发送证据/);assert.equal(f.memory.sourceMoments(['action:1'])[0].threadId,undefined,'title fallback must not persist an identity merge');
 }finally{f.close();}
});
test('cross-day consolidation is idempotent, source-backed and keeps uncertain source moments',()=>{
 const f=fixture();try{f.memory.recordAction(1,{kind:'send_chat',conversationId:'a',expectedText:'明天再聊'},o(),'DISPATCH_OUTCOME_UNKNOWN','想约下次',chat());assert.equal(f.memory.daySource(),null);const yesterday=localMemoryDay(f.now);f.advance(86400000);const source=f.memory.daySource()!;assert.equal(source.day,yesterday);assert.equal(source.moments[0].stage,'DISPATCH_OUTCOME_UNKNOWN');f.memory.consolidate(source,'尝试说了明天再聊，发送结果未确认。');f.memory.consolidate(source,'不能再生成第二份');assert.equal(f.memory.daySource(),null);const summaries=f.store.memoriesOfType('episodic');assert.equal(summaries.length,1);assert.match(summaries[0].evidence,/action:1/);assert.equal(f.memory.sourceMoments(source.ids).length,1);assert.ok(summaries[0].confidence<1);}finally{f.close();}
});
test('failed or invented summary evidence cannot claim a day was consolidated',()=>{
 const f=fixture();try{f.memory.recordAction(1,{kind:'key',key:'back'},o(),'VERIFIED','回去');f.advance(86400000);const source=f.memory.daySource()!;assert.throws(()=>f.memory.consolidate(source,''));assert.throws(()=>f.memory.consolidate({...source,ids:['invented']},'伪造'));assert.ok(f.memory.daySource());assert.equal(f.store.memories().length,0);}finally{f.close();}
});
test('a previous peer cannot be inherited by a new unscoped action and existing drafts are not self-attributed',()=>{
 const f=fixture();try{f.memory.observeChat(o(),chat('a','甲'));f.memory.recordAction(1,{kind:'compose_text',text:'新画面的话'},o(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','输入');assert.equal(f.memory.sourceMoments(['action:1'])[0].title,undefined);
 f.memory.recordAction(2,{kind:'compose_text',text:'本来就有的草稿'},o(),'VERIFIED','确认草稿',chat('a','甲'),{dispatched:false,commandAcknowledged:false,verification:'本轮未写入或发送'});assert.equal(f.memory.context(o(),chat('a','甲')).currentThread.ownRecentWords.length,0);
 const at=f.memory.context(o(),chat('a','甲')).currentThread.lastSeen!.at;f.advance(180000);f.memory.observeChat(o(),chat('a','甲'));const seen=f.memory.context(o(),chat('a','甲')).currentThread.lastSeen!;assert.equal(seen.at,at);assert.notEqual(seen.lastSeenAt,at);
 }finally{f.close();}
});

test('her own acknowledged words mark same-text bubbles as hers, and foreign same-text stays the owners',()=>{
 const f=fixture();try{
  // She wrote this herself earlier and the command was acknowledged.
  f.memory.recordAction(1,{kind:'compose_text',text:'看到了，正在搞～头像我挑一张，其他的再整理一下'},o(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','回复',chat('a','alice'));
  // A fresh visual reading sees that same text on screen — direction guessed as incoming by the model.
  f.memory.observeChat(o(),chat('a','alice'),{title:'alice',messages:[{text:'看到了，正在搞～头像我挑一张，其他的再整理一下',direction:'incoming'}]});
  const context=f.memory.context(o(),chat('a','alice'));
  const seen=context.currentThread.lastSeen!.messages!.at(-1)!;
  assert.equal(seen.direction,'self','a message identical to her own acknowledged words is hers, not the owners');
  assert.equal(seen.selfBasis,'own-acknowledged-command','the attribution names its actual basis');
  // A different text she never wrote keeps the model-guessed direction untouched.
  f.memory.observeChat(o(),chat('a','alice'),{title:'alice',messages:[{text:'你自己挑吧，我都行',direction:'incoming'}]});
  const context2=f.memory.context(o(),chat('a','alice'));
  const foreign=context2.currentThread.lastSeen!.messages!.at(-1)!;
  assert.equal(foreign.direction,'incoming','owner text is never reattributed to her');
  assert.equal(foreign.selfBasis,undefined);
  // Owner-stated canvas convention: tinted bubble + her acknowledged words => hers;
  // white bubble with her exact words is NOT marked hers (background wins).
  f.memory.observeChat(o(),chat('a','alice'),{title:'alice',messages:[{text:'看到了，正在搞～头像我挑一张，其他的再整理一下',direction:'incoming',background:'tinted'},{text:'看到了，正在搞～头像我挑一张，其他的再整理一下',direction:'incoming',background:'white'}]});
  const context3=f.memory.context(o(),chat('a','alice'));
  const msgs=context3.currentThread.lastSeen!.messages!;
  assert.equal(msgs.at(-2)!.direction,'self','tinted bubble with her words is hers');
  assert.equal(msgs.at(-2)!.selfBasis,'own-words-and-tinted-bubble');
  assert.equal(msgs.at(-1)!.direction,'incoming','white bubble is never hers even with same words');
 }finally{f.close();}
});
test('pending archive survives a busy day and day reflection advances through bounded resumable parts',()=>{
 const f=fixture();try{f.store.db.exec('BEGIN');for(let i=0;i<2005;i++)f.memory.recordAction(i+1,{kind:'compose_text',text:'一段需要保留的详细内容'.repeat(20)},o(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','继续聊天',chat());f.store.db.exec('COMMIT');f.advance(86400000);let source=f.memory.daySource()!,parts=0;assert.equal(source.total,2005);assert.equal(source.ids[0],'action:1');assert.ok(JSON.stringify(source).length<20000);
 while(source){f.memory.consolidate(source,'本段有尝试写入，发送结果未确认。');parts++;source=f.memory.daySource()!;}assert.ok(parts>1);assert.equal(f.memory.sourceMoments(['action:1','action:2005']).length,2);
 }finally{f.close();}
});
test('an exact named cue reaches low-importance archive rows beyond the baseline pool and types keep recall slots',()=>{
 const f=fixture();try{f.store.db.exec('BEGIN');for(let i=0;i<2005;i++)f.store.remember('goal','无关的活动'+i,.99,1,'fixture');f.store.remember('semantic','alice 喜欢陶笛',.12,.6,'fixture');f.store.remember('procedural','读书时记住下一页',.5,.8,'fixture');f.store.db.exec('COMMIT');const m=f.store.memories('alice')[0];f.store.db.prepare('UPDATE memories SET updatedAt=? WHERE id=?').run(new Date(f.now-365*86400000).toISOString(),m.id);
 const result=f.memory.recallLongTerm('alice',16);assert.ok(result.some(x=>x.id===m.id&&x.recalledByCue));assert.ok(result.some(x=>x.type==='procedural'));assert.ok(JSON.stringify(result).length<10000);
 }finally{f.close();}
});
test('reviewed day status remains durable beyond 400 days',()=>{
 const f=fixture();try{for(let i=0;i<402;i++){f.memory.recordAction(i+1,{kind:'key',key:'back'},o(),'VERIFIED','回到上页');f.advance(86400000);const source=f.memory.daySource()!;assert.ok(source);f.memory.consolidate(source,'回到上一页，尚有待续打算。');}assert.equal(f.memory.daySource(),null);assert.equal(f.memory.sourceMoments(['action:1']).length,1);}finally{f.close();}
});
test('long term fading affects retrieval, a relevant cue revives memory without deleting or upgrading confidence',()=>{
 const f=fixture();try{f.store.remember('episodic','与朋友一起听陶笛故乡的原风景',.2,.6,'fixture');const m=f.store.memories()[0];f.store.db.prepare('UPDATE memories SET updatedAt=? WHERE id=?').run(new Date(f.now-365*86400000).toISOString(),m.id);assert.equal(f.memory.recallLongTerm('').some(x=>x.id===m.id),false);const recalled=f.memory.recallLongTerm('陶笛故乡的原风景');assert.equal(recalled[0].id,m.id);assert.equal(recalled[0].recalledByCue,true);assert.equal(recalled[0].confidence,.6);assert.ok(f.memory.recallLongTerm('').some(x=>x.id===m.id));const count=f.store.get<Record<string,{count:number}>>('memoryAccessV1')![m.id].count;for(let i=0;i<10;i++)f.memory.recallLongTerm('陶笛故乡的原风景');assert.equal(f.store.get<Record<string,{count:number}>>('memoryAccessV1')![m.id].count,count);f.store.compactLocal();assert.equal(f.store.memories().length,1);}finally{f.close();}
});
