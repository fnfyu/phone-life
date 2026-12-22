import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {Store} from '../src/store.js';
import {LifeNotebook} from '../src/notebook.js';
import {ExperienceMemory} from '../src/experience.js';
function fixture(){const directory=mkdtempSync(join(tmpdir(),'phone-experience-'));const store=new Store(directory);return {store,directory,memory:new ExperienceMemory(store),close(){store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));assert.ok(directory.includes('phone-experience-'));rmSync(directory,{recursive:true,force:true});}};}

function verifiedTrial(f:ReturnType<typeof fixture>,label:string){const pkg='com.tencent.mm',businessEvidence={verified:true,kind:'visible-text',scope:'ui-only',detail:'当前界面新出现预期文字：'+label,observationId:'after-'+label,source:'accessibility',deliveryVerified:false,goalAchieved:false};const resultEventId=f.store.event('action-result',{action:{kind:'tap',target:{description:label,expected:{kind:'visible-text',value:label}}},beforeObservationId:'before',commandStage:'VERIFIED',commandAcknowledged:true,businessVerified:true,businessEvidence},null,pkg);return f.memory.recordTrial({package:pkg,action:'tap',resultEventId,observedAfter:[label]});}

test('observed menu and changed pixels are attempts, not proof of a saved image',()=>{
 const f=fixture();try{
  const trial=f.memory.recordTrial({package:'com.tencent.mm',action:{kind:'long_press',x:500,y:600},beforeFingerprint:'a',afterFingerprint:'b',visibleMenu:['保存图片','收藏','添加到表情'],effect:{visualChanged:true,uiChanged:true}});
  const learned=f.memory.learn({package:'com.tencent.mm',title:'保存聊天图片',steps:['长按聊天图片','观察菜单后选择保存图片'],evidence:[trial.eventId],outcome:'confirmed'});
  assert.equal(learned.status,'rejected');assert.equal(f.memory.recall({package:'com.tencent.mm',task:'保存聊天图片'}).length,0);
 }finally{f.close();}
});

test('a later unverified attempt cannot borrow an earlier success as workflow completion',()=>{
 const f=fixture();try{
  const old=f.memory.recordTrial({package:'com.tencent.mm',action:'tap',observedAfter:['已收藏'],verification:{kind:'success-indicator',detail:'已收藏'}});
  const later=f.memory.recordTrial({package:'com.tencent.mm',action:'tap',effect:{uiChanged:true,visualChanged:true}});
  const result=f.memory.learn({package:'com.tencent.mm',title:'保存聊天图片',steps:['长按图片后选择保存图片'],evidence:[old.eventId,later.eventId],outcome:'confirmed'});
  assert.equal(result.status,'rejected');
 }finally{f.close();}
});

test('learning never stores payment/password recipes or reusable absolute-coordinate scripts',()=>{
 const f=fixture();try{
  const t=f.memory.recordTrial({package:'com.tencent.mm',action:'long_press',visibleMenu:['收藏'],observedAfter:['已收藏'],verification:{kind:'success-indicator',detail:'已收藏'}});
  for(const change of [{steps:['输入支付密码完成付款']},{steps:['点击(100,300)，然后点击(900,1600)']},{notes:'以后直接输入支付密码进行付款'}]){
   const result=f.memory.learn({package:'com.tencent.mm',title:'收藏消息',steps:['长按消息，观察菜单后选择收藏'],evidence:[t.eventId],outcome:'confirmed',...change});assert.equal(result.status,'rejected');
  }
  assert.equal(f.memory.procedures().length,0);
 }finally{f.close();}
});

test('malformed learning proposals are rejected rather than silently truncating a method',()=>{
 const f=fixture();try{
  const t=f.memory.recordTrial({package:'com.tencent.mm',action:'long_press',visibleMenu:['收藏']});
  for(const change of [{steps:['长按',null]},{steps:Array(21).fill('点击')},{title:'x'.repeat(241)},{notes:'x'.repeat(1001)}]){
   assert.equal(f.memory.learn({package:'com.tencent.mm',title:'收藏消息',steps:['长按消息'],evidence:[t.eventId],outcome:'uncertain',...change}).status,'rejected');
  }
  assert.equal(f.memory.procedures().length,0);
 }finally{f.close();}
});

test('only real same-application trial event IDs may support learning, not arbitrary result IDs',()=>{
 const f=fixture();try{
  assert.throws(()=>f.memory.recordTrial({package:'com.tencent.mm',action:'long_press',resultEventId:999999,observedAfter:['已收藏'],verification:{kind:'success-indicator',detail:'已收藏'}}),/result event/i);
  const rejected=f.memory.learn({package:'com.tencent.mm',title:'收藏消息',steps:['长按消息，选择收藏'],evidence:[999999],outcome:'confirmed'});
  assert.equal(rejected.status,'rejected');
  const unrelated=f.store.event('diary-entry',{content:'not an action result'},null,'com.tencent.mm');
  assert.throws(()=>f.memory.recordTrial({package:'com.tencent.mm',action:'tap',resultEventId:unrelated}),/result event/i);
  const other=f.memory.recordTrial({package:'com.tencent.mobileqq',action:'long_press',visibleMenu:['收藏']});
  assert.equal(f.memory.learn({package:'com.tencent.mm',title:'收藏消息',steps:['长按消息，选择收藏'],evidence:[other.eventId],outcome:'confirmed'}).status,'rejected');
 }finally{f.close();}
});

test('semantic verification becomes durable searchable Markdown and survives recreation without owner editing',()=>{
 const f=fixture();try{
  const menu=verifiedTrial(f,'保存图片');
  const saved=verifiedTrial(f,'已保存到手机');
  const result=f.memory.learn({package:'com.tencent.mm',title:'保存聊天图片',steps:['长按聊天图片，观察当前菜单','选择保存图片，看到已保存提示后确认'],evidence:[menu.eventId,saved.eventId],outcome:'confirmed'});
  assert.equal(result.status,'learned');if(result.status!=='learned')return;
  assert.equal(result.procedure.outcome,'confirmed');
  assert.ok('evidenceSummary' in result.procedure&&Array.isArray(result.procedure.evidenceSummary),'long-term rules retain semantic evidence even after the recent-trial window expires');
  assert.match(JSON.stringify(result.procedure.evidenceSummary),/已保存到手机/);
  const notebook=new LifeNotebook(f.store);notebook.sync();
  const hit=notebook.search('com.tencent.mm 保存聊天图片').find(d=>d.category==='procedural');assert.ok(hit,'procedural Memory must be Markdown searchable by application and task');
  const content=notebook.read(hit.path).content;assert.match(content,/长按聊天图片/);assert.match(content,/已保存到手机/);assert.match(content,/证据/);assert.doesNotMatch(content,/\"x\":|\"y\":/,'old coordinates are not reusable rules');
  assert.ok(notebook.list().some(d=>d.category==='experiences'),'actual trials, including uncertainty, are auto-archived too');
  const again=new ExperienceMemory(f.store).recall({package:'com.tencent.mm',title:'保存聊天图片'});assert.equal(again[0].id,result.procedure.id);
 }finally{f.close();}
});

test('learning evidence scope rejects real unlisted IDs and aliases without weakening legacy validation',()=>{
 const f=fixture();try{
  const pkg='com.tencent.mm',resultEventId=f.store.event('action-result',{},null,pkg);
  const shown=f.memory.recordTrial({package:pkg,action:'long_press',resultEventId,visibleMenu:['收藏']});
  const unlisted=f.memory.recordTrial({package:pkg,action:'tap',observedAfter:['已收藏'],verification:{kind:'success-indicator',detail:'已收藏'}});
  const proposal={package:pkg,title:'收藏消息',steps:['长按消息后观察收藏菜单'],evidence:[shown.eventId],outcome:'confirmed'};
  const source:readonly number[]=[shown.eventId];
  for(const evidence of [[unlisted.eventId],[shown.eventId,unlisted.eventId],[resultEventId],[999999]]){
   const rejected=f.memory.learn({...proposal,evidence},{evidenceIds:source});assert.equal(rejected.status,'rejected');if(rejected.status==='rejected')assert.match(rejected.reason,/来源之外/);
  }
  const empty=f.memory.learn(proposal,{evidenceIds:[]});assert.equal(empty.status,'rejected');if(empty.status==='rejected')assert.match(empty.reason,/来源之外/);
  assert.equal(f.memory.procedures().length,0);
  for(const evidence of [[shown.eventId],[resultEventId]]){
   const learned=f.memory.learn({...proposal,evidence},{evidenceIds:[...source,resultEventId]});assert.equal(learned.status,'rejected','an allowed source is not success proof');
  }
  assert.equal(f.memory.learn({...proposal,evidence:[999999]},{evidenceIds:[999999]}).status,'rejected','membership cannot fabricate a real trial');
  const other=f.memory.recordTrial({package:'com.example.reader',action:'tap'});
  assert.equal(f.memory.learn({...proposal,evidence:[other.eventId]},{evidenceIds:[other.eventId]}).status,'rejected','membership cannot permit cross-application evidence');
  for(const options of [undefined,{}, {evidenceIds:undefined}]){
   const legacy=f.memory.learn({...proposal,evidence:[unlisted.eventId]},options);assert.equal(legacy.status,'rejected');
  }
 }finally{f.close();}
});

test('experience context binds a bounded application snapshot to its displayed learnable evidence',()=>{
 const f=fixture();try{
  const pkg='com.tencent.mm';
  assert.deepEqual(f.memory.context({package:pkg}),{procedures:[],recentTrials:[],evidenceIds:[],learningState:{procedureCount:0,trialCount:0,learnableTrialCount:0,verifiedTrialCount:0}});
  const old=verifiedTrial(f,'已收藏');
  const uncertain=f.memory.recordTrial({package:pkg,action:'tap'});
  assert.equal(f.memory.learn({package:pkg,title:'收藏消息',steps:['长按消息后收藏'],evidence:[old.eventId],outcome:'confirmed'}).status,'learned');
  assert.equal(f.memory.learn({package:pkg,title:'浏览帮助',steps:['阅读说明'],evidence:[uncertain.eventId],outcome:'uncertain'}).status,'rejected');
  for(let i=0;i<8;i++)f.memory.recordTrial({package:pkg,action:'tap'});
  const linked=verifiedTrial(f,'新收藏'),resultEventId=linked.resultEventId!;
  const privateTrial=f.memory.recordTrial({package:pkg,action:'输入支付密码'});
  const other=f.memory.recordTrial({package:'com.example.reader',action:'tap'});
  assert.equal(f.memory.learn({package:other.package,title:'收藏消息',steps:['收藏条目'],evidence:[other.eventId],outcome:'uncertain'}).status,'rejected');
  const eventsBefore=f.store.events(500).length,snapshot=f.memory.context({package:pkg,task:'收藏消息'});
  assert.equal(f.store.events(500).length,eventsBefore,'context only reads reference material');
  assert.deepEqual(snapshot.procedures,f.memory.recall({package:pkg,task:'收藏消息'}));assert.equal(snapshot.procedures.length,1);
  assert.deepEqual(snapshot.recentTrials,f.memory.recentTrials(pkg));assert.equal(snapshot.recentTrials.length,8);
  assert.deepEqual(snapshot.evidenceIds,[...new Set(snapshot.recentTrials.filter(t=>t.learnable&&t.status==='verified'&&t.businessEvidence).flatMap(t=>t.resultEventId===undefined?[t.eventId]:[t.eventId,t.resultEventId]))]);
  for(const id of [linked.eventId,resultEventId])assert.ok(snapshot.evidenceIds.includes(id));
  for(const id of [old.eventId,privateTrial.eventId,other.eventId])assert.ok(!snapshot.evidenceIds.includes(id),'historical procedure evidence and unrelated/private trials do not expand sources');
  assert.deepEqual(snapshot.learningState,{procedureCount:1,trialCount:12,learnableTrialCount:11,verifiedTrialCount:2});
  const serialized=JSON.stringify(snapshot),later=f.memory.recordTrial({package:pkg,action:'tap'});
  assert.equal(JSON.stringify(snapshot),serialized,'later trials cannot change an already supplied snapshot');
  for(const evidence of [[old.eventId],[later.eventId]]){
   const rejected=f.memory.learn({package:pkg,title:'本轮收藏经验',steps:['重新观察菜单'],evidence,outcome:'confirmed'},{evidenceIds:snapshot.evidenceIds});
   assert.equal(rejected.status,'rejected');if(rejected.status==='rejected')assert.match(rejected.reason,/来源之外/);
  }
  assert.equal(f.memory.context({}).learningState.trialCount,14,'an unscoped query reports all applications');
 }finally{f.close();}
});

test('review sources retain semantic preconditions targets verification and uncertainty',()=>{
 const f=fixture();try{
  const pkg='com.example.settings',proof={verified:true,kind:'visible-text',scope:'ui-only',detail:'当前界面新出现预期文字：显示设置',observationId:'after',source:'accessibility',deliveryVerified:false,goalAchieved:false} as const;
  const origin=f.store.event('action-start',{action:{kind:'tap'}},null,pkg);
  const resultEventId=f.store.event('action-result',{event:origin,action:{kind:'tap'},resolution:{id:'resolved',observationId:'before',expected:{kind:'visible-text',value:'显示设置'}},commandStage:'VERIFIED',commandAcknowledged:true,businessVerified:true,businessEvidence:proof},null,pkg);
  const context={preconditions:{package:pkg,activity:'Settings',window:'main'},target:{description:'打开显示设置',text:'显示',role:'button',resourceId:'settings/display',context:'设置列表'},verificationSteps:['重新观察当前设置页','确认出现显示设置标题']};
  const verified=f.memory.recordTrial({package:pkg,action:'tap',resultEventId,...context,businessEvidence:proof,strategy:'semantic-input',goalId:'settings-goal'});
  const unknown=f.memory.recordTrial({package:pkg,action:'tap',...context,observedAfter:['已收藏'],verification:{kind:'success-indicator',detail:'已收藏'},failureReason:'没有独立结果核验'});
  f.memory.recordTrial({package:pkg,action:'输入密码'});
  const source=f.memory.reviewSource(undefined);assert.equal(source.length,2);
  for(const row of source){assert.deepEqual(row.preconditions,context.preconditions);assert.deepEqual(row.target,context.target);assert.deepEqual(row.verificationSteps,context.verificationSteps);}
  const success=source.find(t=>t.eventId===verified.eventId)!;assert.equal(success.resultEventId,resultEventId);assert.equal(success.at,verified.at);assert.equal(success.goalId,'settings-goal');assert.equal(success.strategy,'semantic-input');assert.equal(success.status,'verified');assert.deepEqual(success.businessEvidence,proof);assert.deepEqual(success.evidenceStrength,verified.evidenceStrength);assert.equal(success.verificationKind,proof.kind);assert.equal(success.verificationDetail,proof.detail);
  const attempt=source.find(t=>t.eventId===unknown.eventId)!;assert.equal(attempt.status,'unknown');assert.equal(attempt.failureReason,'没有独立结果核验');assert.equal(attempt.evidenceStrength?.level,'unverified');assert.equal(attempt.businessEvidence,undefined);
  assert.deepEqual(f.memory.reviewSource(undefined,1).map(t=>t.eventId),[unknown.eventId]);assert.deepEqual(f.memory.reviewSource('2999-01-01T00:00:00.000Z'),[]);
 }finally{f.close();}
});

test('trial and result identifiers keep both provenance ids but do not duplicate one evidence summary',()=>{
 const f=fixture();try{const t=verifiedTrial(f,'已收藏');const learned=f.memory.learn({package:t.package,title:'收藏条目',steps:['选择收藏并回读结果'],evidence:[t.eventId,t.resultEventId!],outcome:'confirmed'});assert.equal(learned.status,'learned');if(learned.status==='learned'){assert.equal(learned.procedure.evidence.length,2);assert.equal(learned.procedure.evidenceSummary!.length,1);assert.equal(learned.procedure.evidenceSummary![0].resultEventId,t.resultEventId);}}finally{f.close();}
});
