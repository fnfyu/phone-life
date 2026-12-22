import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../src/store.js';
import {LivedMemory} from '../src/lived-memory.js';
import type {Observation} from '../src/types.js';

const heading='玩了40小时《影之刃零》，这是我本世代玩过最好的动作RPG之一';
function fixture(){
 const directory=mkdtempSync(join(tmpdir(),'reading-recall-')),store=new Store(directory);let now=Date.now()-3600000,seq=0;
 const memory=new LivedMemory(store,()=>now);
 const observation=(text:string,activity='article',serial='FIXTURE',pkg='com.example.reader'):Observation=>({serial,package:pkg,connected:true,width:1080,height:2400,battery:90,temperature:25,observedAt:new Date(now).toISOString(),fingerprint:'frame-'+seq,screen:{activity} as Observation['screen'],ui:[{id:'text',text,description:'',resourceId:'',className:'TextView',package:pkg,bounds:[0,0,1080,2400],clickable:false,editable:false,password:false}]});
 const read=(body:string,summary:string,activity='article',serial='FIXTURE',pkg='com.example.reader')=>{now+=1000;seq++;memory.recordReading(observation(body,activity,serial,pkg),summary);};
 const back=()=>{now+=1000;memory.recordAction(++seq,{kind:'key',key:'back'},observation('正文'),'ACKNOWLEDGED','返回列表',undefined,{dispatched:true,commandAcknowledged:true});};
 return {store,memory,observation,read,back,advance(ms:number){now+=ms;},close(){store.close();rmSync(directory,{recursive:true,force:true});}};
}

test('reopening a passage recalls the earlier ending and comments instead of only repeated openings',()=>{
 const f=fixture();try{
  f.read(heading,'看到文章标题');
  for(let i=0;i<20;i++)f.read('正文中不同的长段落，正在介绍战斗武器与地图设计，章节编号'+i,'已读章节'+i);
  f.read('文章最后一段评价内容，没有再次显示文章标题。','已读到文章末尾，9分评价');
  f.read('评论区玩家讨论战斗和地图设计，没有图集入口。','已经进入评论区');f.back();
  for(let i=0;i<12;i++){f.read(heading,'又看到文章开头');f.back();}
  const context=f.memory.context(f.observation(heading),null),recall=context.readingRecall;
  assert.match(JSON.stringify(recall),/9分评价/);assert.match(JSON.stringify(recall),/已经进入评论区/);
  const ids=recall.flatMap(v=>[v.anchor.id,...v.following.map(r=>r.id)]);assert.equal(f.memory.sourceMoments(ids).length,ids.length);
  assert.match(context.interpretation,/不是整篇内容身份/);
  assert.ok(JSON.stringify(context).length<15000);
 }finally{f.close();}
});

test('the current passage finds old source readings beyond the latest 2000 unrelated moments',()=>{
 const f=fixture();try{
  f.read(heading,'第一次看到标题');f.read('这篇文章已经读到末尾，现在开始显示评论。','旧阅读末尾');f.back();
  f.store.db.exec('BEGIN');for(let i=0;i<2005;i++)f.read('其他应用的正文内容和新闻话题，和当前文章没有关系。','其他阅读'+i,'feed','FIXTURE','com.example.other');f.store.db.exec('COMMIT');
  assert.match(JSON.stringify(f.memory.context(f.observation(heading),null).readingRecall),/旧阅读末尾/);
 }finally{f.close();}
});

test('navigation boundaries do not attach later unrelated reading to the matched passage',()=>{
 const f=fixture();try{
  f.read(heading,'看过原文');f.read('本篇文章的后续内容，介绍一段具体的战斗机制。','本篇后文');f.back();
  f.read('另一篇文章的内容已经读完，这是完全不同的话题。','另一篇已读完');
  const recalled=JSON.stringify(f.memory.context(f.observation(heading),null).readingRecall);
  assert.match(recalled,/本篇后文/);assert.doesNotMatch(recalled,/另一篇已读完/);
 }finally{f.close();}
});

test('read recall respects phone, package, protected input and specific visible passages without forgetting a changed view',()=>{
 const f=fixture();try{
  f.read(heading,'读过这篇');f.read('正文后文讲到了游戏的整体评价与不足。','后文');
  for(const o of [f.observation(heading,'article','OTHER'),f.observation(heading,'article','FIXTURE','com.other.app'),{...f.observation(heading),sensitive:true},f.observation('关注 · 评论 · 点赞'),f.observation('一篇标题和内容完全不同的文章，并没有之前那些具体的文字。')])assert.deepEqual(f.memory.context(o,null).readingRecall,[]);
  assert.match(JSON.stringify(f.memory.context(f.observation(heading,'feed'),null).readingRecall),/后文/);
 }finally{f.close();}
});

test('bounded reading context retains the last recorded progress of a long visit',()=>{
 const f=fixture();try{
  f.read(heading,'看到标题');
  for(let i=0;i<70;i++)f.read('正文段落的真实内容与当前文章标题不同，章节编号'+i,('第'+i+'节的阅读内容。').repeat(15));
  f.read('正文已到最后一页，下面显示作者的总结与致谢。','最后一页已读');f.back();
  const recall=f.memory.context(f.observation(heading),null).readingRecall;
  assert.ok(JSON.stringify(recall).length<6100);assert.match(JSON.stringify(recall),/最后一页已读/);
  assert.ok(recall[0].omitted>0,'truncated excerpts must not pretend that all history was supplied');
 }finally{f.close();}
});

test('a click into another article closes the reading trail even when the activity stays the same',()=>{
 const f=fixture();try{
  f.read(heading,'原文标题');f.memory.recordAction(20,{kind:'tap',x:100,y:100},f.observation('正文'),'ACKNOWLEDGED','点另一篇文章');f.advance(1000);
  f.read('这是另一篇文章里面完全不同的后续段落内容。','另一篇的结尾');
  assert.doesNotMatch(JSON.stringify(f.memory.context(f.observation(heading),null).readingRecall),/另一篇的结尾/);
 }finally{f.close();}
});

test('remembered entry attempts retain the intended destination and the actual following reading',()=>{
 const f=fixture();try{
  f.memory.recordAction(80,{kind:'tap',x:540,y:2012},f.observation(heading,'feed'),'ACKNOWLEDGED','想打开14张图集',undefined,{dispatched:true,commandAcknowledged:true});
  f.read(heading,'实际打开的是文章正文');f.read('本篇文章最后的总评和评论已经显示在屏幕上。','文章末尾已读');f.back();
  const recall=f.memory.context(f.observation(heading,'feed'),null).readingRecall[0];
  assert.equal(recall.previousEntries[0].attempt.reason,'想打开14张图集');
  assert.deepEqual(recall.previousEntries[0].attempt.point,[540,2012]);
  assert.equal(recall.previousEntries[0].observed.text,'实际打开的是文章正文');
  assert.match(recall.lastRecordedReading.text,/末尾已读/);
 }finally{f.close();}
});
