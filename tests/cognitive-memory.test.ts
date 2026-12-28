import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {Store} from '../src/store.js';import {LifeNotebook} from '../src/notebook.js';import {LivedMemory} from '../src/lived-memory.js';
import {CognitiveMemory} from '../src/cognitive-memory.js';import {cognitionDefaults} from '../src/cognitive-types.js';import type {MemoryEmbeddingPort} from '../src/memory-embedding.js';
import {cognitiveRpc} from '../src/cognitive-rpc.js';
const screen=()=>({serial:'FIXTURE',connected:true,package:'com.example.video',battery:90,temperature:25,width:1080,height:2408,ui:[],observedAt:new Date().toISOString(),fingerprint:'fixture'});
class Vectors implements MemoryEmbeddingPort {modelKey='fixture-semantic@1';dimensions=3;closed=0;async embed(texts:string[]){return texts.map(t=>/伦敦|枭雄|工业革命|Industrial/.test(t)?[1,0,0]:/鲸鱼|海洋/.test(t)?[0,0,1]:[0,1,0]);}status(){return {state:'ready',modelKey:this.modelKey,dimensions:3,localOnly:true as const};}close(){this.closed++;}}
function fixture(){const dir=mkdtempSync(join(tmpdir(),'cognitive-memory-')),store=new Store(dir),embedding=new Vectors();let now=Date.now();const config={...cognitionDefaults,enabled:true};const lived=new LivedMemory(store,()=>now),memory=new CognitiveMemory(store,embedding,()=>config,()=>now);return {store,embedding,lived,memory,config,get now(){return now},advance(ms:number){now+=ms},source(content:string,type:'semantic'|'interest'|'episodic'='semantic',evidence='model inference from fixture'){store.remember(type,content,.7,.8,evidence);return 'memory:'+store.memories(content)[0].id},batch(){memory.synchronize();const b=memory.reflectionSource(true)!;assert.ok(b);memory.reserveReflection(b);return b;},close(){memory.close();store.close();rmSync(dir,{recursive:true,force:true});}};}

test('rest and completion decisions join semantic recall with separate evidence meanings',async()=>{
 const f=fixture();try{
  f.store.saveConfig({...f.store.config(),serial:'FIXTURE'});
  const rest=f.lived.recordRest(900,new Date(f.now+60000).toISOString(),'看过游戏动态后休息',screen());
  const decision=f.lived.recordDecision(901,'completed',screen(),'游戏动态先看到这里',{id:'g',title:'游戏动态'});
  await f.memory.index();const recalled=await f.memory.search('游戏动态');assert.ok(recalled.hits.some(h=>h.id==='moment:'+rest.id));assert.ok(recalled.hits.some(h=>h.id==='moment:'+decision.id));
  const fact=f.memory.explain('moment:'+rest.id).node,claim=f.memory.explain('moment:'+decision.id).node;
  assert.equal(fact.grounding,'observed');assert.equal(fact.sourceKind,'runtime-record');assert.equal(claim.grounding,'inferred');assert.equal(claim.sourceKind,'model-decision');assert.equal(claim.meta.engaged,false);
  f.advance(60000);f.lived.resumeRest();f.memory.synchronize();const resumed=f.memory.explain('moment:'+rest.id).node;
  assert.ok(resumed.revision>fact.revision);assert.equal(JSON.parse(resumed.text).rest.resumedAt,new Date(f.now).toISOString());assert.deepEqual(f.memory.interests(),[]);
 }finally{f.close();}
});

test('memory graph returns saved relations and current revision sources without invoking embeddings',()=>{
 const f=fixture();try{
  const a=f.source('讨论海洋与鲸鱼'),b=f.source('想继续了解海洋');
  f.memory.applyReflection(f.batch(),{beliefs:[{text:'也许对海洋有兴趣',sources:[a]}],links:[{from:a,to:b,kind:'related',sources:[a,b],reason:'两次谈到海洋'}]});
  f.embedding.embed=async()=>{throw Error('graph must not invoke embeddings');};
  const graph=f.memory.graph(),belief=graph.nodes.find(node=>node.sourceType==='derived')!;
  assert.ok(belief);assert.equal(graph.edges.length,2);
  assert.ok(graph.edges.some(edge=>edge.source===a&&edge.target===b&&edge.kind==='related'&&edge.current));
  assert.ok(graph.edges.some(edge=>edge.source===belief.id&&edge.target===a&&edge.kind==='source'&&edge.current&&edge.revision===belief.revision));
  for(const edge of graph.edges){assert.ok(graph.nodes.some(node=>node.id===edge.source));assert.ok(graph.nodes.some(node=>node.id===edge.target));}
  const countsBefore=f.memory.status().counts;f.memory.graph();assert.deepEqual(f.memory.status().counts,countsBefore);
 }finally{f.close();}
});

test('memory graph separates invalidated evidence and historical understanding from current relations',()=>{
 const f=fixture();try{
  const a=f.source('朋友明确喜欢咖啡'),b=f.source('一起讨论过咖啡');
  f.memory.applyReflection(f.batch(),{beliefs:[{text:'朋友可能喜欢咖啡',sources:[a]}],links:[{from:a,to:b,kind:'related',sources:[a,b]}]});
  const belief=f.memory.graph().nodes.find(node=>node.sourceType==='derived')!;
  f.store.db.prepare('UPDATE memories SET content=? WHERE id=?').run('朋友更正：自己喜欢茶',a.slice('memory:'.length));
  const current=f.memory.graph();assert.equal(current.nodes.some(node=>node.id===belief.id),false);assert.equal(current.edges.length,0);
  const historical=f.memory.graph({includeHistory:true});assert.ok(historical.nodes.some(node=>node.id===belief.id&&node.status==='archived'));
  assert.ok(historical.edges.some(edge=>edge.kind==='source'&&!edge.current));assert.ok(historical.edges.some(edge=>edge.kind==='related'&&!edge.current));
  f.memory.sourceRemoved(a);const removed=f.memory.graph({includeHistory:true});assert.equal(removed.nodes.some(node=>node.id===a),false);assert.equal(removed.edges.some(edge=>edge.source===a||edge.target===a),false);
 }finally{f.close();}
});

test('memory graph filters the full store, bounds results and retains connected memories ahead of isolated ones',()=>{
 const f=fixture();try{
  const a=f.source('最早的海洋线索'),b=f.source('另一个海洋线索');
  f.memory.applyReflection(f.batch(),{links:[{from:a,to:b,kind:'related',sources:[a,b]}]});
  f.advance(1000);for(let i=0;i<405;i++)f.source('独立经历 '+i,'episodic');
  const graph=f.memory.graph();assert.equal(graph.nodes.length,400);assert.equal(graph.total,407);assert.equal(graph.truncated,true);assert.ok(graph.nodes.some(node=>node.id===a));assert.equal(graph.edges.length,1);
  const search=f.memory.graph({query:'最早的海洋'});assert.equal(search.total,1);assert.equal(search.nodes[0].id,a);assert.equal(search.edges.length,0);
  assert.equal(f.memory.graph({query:'%'}).nodes.length,0,'search terms are literal, not SQL wildcards');
  const focus=f.memory.graph({focus:a});assert.deepEqual(new Set(focus.nodes.map(node=>node.id)),new Set([a,b]));assert.equal(focus.edges.length,1);
  const episodes=f.memory.graph({kind:'episode'});assert.equal(episodes.total,405);assert.ok(episodes.nodes.every(node=>node.kind==='episode'));
 }finally{f.close();}
});

test('memory graph RPC validates external filters and never starts a model or phone operation',async()=>{
 const f=fixture();try{
  f.source('已保存的图谱来源');const runtime={cognition:f.memory} as any,signal=new AbortController().signal;
  const result:any=await cognitiveRpc(runtime,'cognition-graph',{},signal);assert.equal(result.nodes.length,1);
  for(const payload of [{kind:'invalid'},{kind:{}},{query:'x'.repeat(501)},{focus:'x'.repeat(301)},{includeHistory:'true'}])await assert.rejects(cognitiveRpc(runtime,'cognition-graph',payload,signal));
 }finally{f.close();}
});

test('graph projects lived moments into readable titles while preserving the original evidence',()=>{
 const f=fixture();try{
  f.lived.recordAction(700,{kind:'watch',duration:5000},screen(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','想看看海洋内容',{title:'和朋友聊海洋'},{dispatched:true,commandAcknowledged:true});
  f.lived.recordReading(screen(),'书店里发现了一本喜欢的书');
  const graph=f.memory.graph(),action=graph.nodes.find(node=>node.id==='moment:action:700')!;
  assert.equal(action.label,'和朋友聊海洋');assert.match(action.text,/想看看海洋内容/);assert.equal(action.grounding,'command');
  assert.ok(graph.nodes.some(node=>node.label.includes('书店里发现')));
  assert.ok(graph.nodes.every(node=>!node.label.startsWith('{')&&!node.text.startsWith('{')));
  assert.match(f.memory.explain(action.id).node.text,/"dispatched":true/,'full original evidence is unchanged');
 }finally{f.close();}
});

test('hybrid semantic recall bridges different wording and graph activation stays separate from truth',async()=>{const f=fixture();try{const london=f.source('我们聊过刺客信条枭雄里的维多利亚时期伦敦'),food=f.source('晚饭吃水果和面条'),friend=f.source('与朋友讨论历史');await f.memory.index();const b=f.batch();f.memory.applyReflection(b,{links:[{from:london,to:friend,kind:'related',sources:[london,friend],reason:'历史话题的联想，不证明身份'}]});const r=await f.memory.search('英国工业革命');assert.equal(r.mode,'hybrid');assert.equal(r.hits[0].id,london);assert.ok(r.hits.some(n=>n.id===friend&&n.scoreParts.graph>0));assert.equal(r.hits.some(n=>n.id===food),false);const before=f.memory.explain(london).node.confidence;for(let i=0;i<20;i++)await f.memory.search('英国工业革命');assert.equal(f.memory.explain(london).node.confidence,before);assert.equal(f.memory.explain(london).node.grounding,'inferred');}finally{f.close();}});

test('new evidence revises a belief with immutable version history; contradictory alternatives remain visible',()=>{const f=fixture();try{const a=f.source('第一次认识时以为朋友喜欢咖啡'),b=f.source('后来朋友明确说更喜欢茶');let batch=f.batch();f.memory.applyReflection(batch,{beliefs:[{text:'朋友可能喜欢咖啡',subject:'朋友',predicate:'饮品偏好',sources:[a]}]});const id=(f.store.db.prepare("SELECT id FROM cognitive_nodes WHERE sourceType='derived'").get() as any).id;f.store.db.prepare('INSERT OR REPLACE INTO cognitive_queue VALUES(?,?,?,?)').run(b,f.memory.explain(b).node.hash,1,new Date(f.now).toISOString());batch=f.batch();f.memory.applyReflection(batch,{beliefs:[{text:'朋友更喜欢茶，之前理解需要修正',subject:'朋友',predicate:'饮品偏好',replaces:id,sources:[b]}]});const explained=f.memory.explain(id);assert.equal(explained.node.revision,2);assert.equal(explained.revisions.length,2);assert.match(explained.revisions[1].text,/咖啡/);assert.match(explained.node.text,/茶/);assert.ok(explained.sources.some(n=>n.id===a));}finally{f.close();}});

test('forged sources, stale sources and unverified delivery/procedure claims cannot become knowledge',()=>{const f=fixture();try{const id=f.source('尝试点过发送，结果未知');const b=f.batch();assert.throws(()=>f.memory.applyReflection(b,{beliefs:[{text:'消息已送达',sources:[id]}]}));assert.throws(()=>f.memory.applyReflection(b,{beliefs:[{text:'伪造',sources:['invented']}]}));assert.throws(()=>f.memory.applyReflection(b,{beliefs:[{text:'一个可复用操作方法',kind:'procedural',sources:[id]}]}));f.store.remember('semantic','尝试点过发送，结果未知',.7,.8,'new evidence');f.store.db.prepare('UPDATE memories SET content=? WHERE id=?').run('后来实际观察到另一条记录',id.slice(7));f.memory.synchronize();assert.throws(()=>f.memory.applyReflection(b,{beliefs:[{text:'过期认知',sources:[id]}]}));assert.equal((f.store.db.prepare("SELECT count(*) n FROM cognitive_nodes WHERE sourceType='derived'").get() as any).n,0);}finally{f.close();}});

test('a single expression or repeated same-day actions do not form stable interests; distinct evidence days do',()=>{const f=fixture();try{const expression=f.source('我喜欢鲸鱼和海洋','interest');let lastBatch:any;for(let day=0;day<3;day++){f.lived.recordAction(day+1,{kind:'watch',duration:5000},screen(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','主动看海洋内容',{title:'海洋'},{dispatched:true,commandAcknowledged:true,participation:true});const b=f.batch();lastBatch=b;const ids=['moment:action:'+(day+1),...(day===0?[expression]:[])];f.memory.applyReflection(b,{interests:[{topic:'海洋生物',stance:'positive',explicit:true,sources:ids}]});const i=f.memory.interests()[0];assert.equal(i.days,day+1);assert.equal(i.state,day<2?'emerging':'stable');if(day<2)f.advance(86400000);}assert.ok(f.memory.suggestions().some(s=>s.title.includes('海洋')));const count=f.memory.interests()[0].days;f.memory.applyReflection(lastBatch,{interests:[{topic:'海洋生物',stance:'positive',sources:['moment:action:3',expression]}]});assert.equal(f.memory.interests()[0].days,count);}finally{f.close();}});

test('owner revisions use optimistic versions, are not overwritten by later model proposals, and never edit sources',()=>{const f=fixture();try{const source=f.source('旧的推断');const b=f.batch();f.memory.applyReflection(b,{beliefs:[{text:'暂时理解为甲',sources:[source]}]});const id=(f.store.db.prepare("SELECT id FROM cognitive_nodes WHERE sourceType='derived'").get() as any).id;const corrected=f.memory.revise(id,'主人说明应为乙','明确纠正',1).node;assert.equal(corrected.revision,2);assert.equal(corrected.meta.actor,'owner');assert.throws(()=>f.memory.revise(id,'并发覆盖','旧版本',1));assert.match(f.memory.explain(source).node.text,/旧的推断/);f.store.db.prepare('INSERT OR REPLACE INTO cognitive_queue VALUES(?,?,?,?)').run(source,f.memory.explain(source).node.hash,1,new Date(f.now).toISOString());const retry=f.batch();assert.throws(()=>f.memory.applyReflection(retry,{beliefs:[{text:'模型又猜回甲',sources:[source],replaces:id}]}));assert.equal(f.memory.explain(id).node.text,'主人说明应为乙');}finally{f.close();}});

test('deleting a memory purges vectors, links, dependent beliefs and revision prose, not just rank',async()=>{const f=fixture();try{const source=f.source('需要真正删除的私人内容'),other=f.source('无关的公开知识');await f.memory.index();let b=f.batch();f.memory.applyReflection(b,{beliefs:[{text:'由私人内容推断出的理解',sources:[source]}],links:[{from:source,to:other,kind:'related',sources:[source,other]}]});const derived=(f.store.db.prepare("SELECT id FROM cognitive_nodes WHERE sourceType='derived'").get() as any).id;const r=f.memory.forget(source);assert.equal(r.sourceDeleted,true);assert.ok(r.deletedIds.includes(derived));assert.equal((f.store.db.prepare('SELECT count(*) n FROM cognitive_versions WHERE nodeId=?').get(derived) as any).n,0);assert.equal((f.store.db.prepare('SELECT count(*) n FROM cognitive_vectors WHERE nodeId=?').get(source) as any).n,0);f.memory.synchronize();assert.throws(()=>f.memory.explain(source));assert.throws(()=>f.memory.explain(derived));assert.ok(f.memory.explain(other));}finally{f.close();}});

test('late embedding completion cannot resurrect a deleted source',async()=>{const f=fixture();try{const source=f.source('待删除的向量来源');let finish!:(v:number[][])=>void;f.embedding.embed=async()=>new Promise<number[][]>(resolve=>{finish=resolve});const indexing=f.memory.index();await Promise.resolve();f.memory.forget(source);finish([[1,0,0]]);await indexing;assert.equal(f.memory.status().counts.vectors,0);assert.equal(f.memory.status().counts.nodes,0);}finally{f.close();}});

test('legacy compression archives sources, and erasure also clears dependent raw summaries',()=>{const f=fixture();try{const id=f.source('需要归档保留的旧经历','episodic','fixture');const raw=id.slice('memory:'.length);f.store.db.prepare('UPDATE memories SET updatedAt=? WHERE id=?').run('2020-01-01T00:00:00.000Z',raw);f.store.mergeEpisodes([raw],'旧经历的概括');assert.equal(f.store.oldEpisodes().length,0);assert.ok(f.store.memories().some(m=>m.id===raw));f.memory.synchronize();const summary=f.store.memories('概括')[0];assert.ok(f.memory.explain('memory:'+summary.id).sources.some(s=>s.id===id));f.memory.forget(id);assert.equal(f.store.memories().some(m=>m.id===summary.id||m.id===raw),false);f.memory.synchronize();assert.throws(()=>f.memory.explain('memory:'+summary.id));}finally{f.close();}});

test('source revisions withdraw unsupported beliefs and preserve the exact old evidence used',async()=>{const f=fixture();try{const notes=new LifeNotebook(f.store);const old=notes.save('user/friend.md','# 朋友\n朋友喜欢咖啡');f.memory.synchronize();const source=(f.store.db.prepare("SELECT id FROM cognitive_nodes WHERE sourceType='notebook'").get() as any).id;let b=f.batch();f.memory.applyReflection(b,{beliefs:[{text:'朋友可能更喜欢咖啡',subject:'朋友',predicate:'偏好',sources:[source]}]});const id=(f.store.db.prepare("SELECT id FROM cognitive_nodes WHERE sourceType='derived'").get() as any).id;notes.save(old.path,'# 朋友\n朋友明确说更喜欢茶',old.revision);f.memory.synchronize();const withdrawn=f.memory.explain(id);assert.equal(withdrawn.node.status,'archived');assert.equal(withdrawn.node.meta.sourceChanged,true);assert.ok(withdrawn.sources.some(s=>'text' in s&&s.text?.includes('咖啡')));assert.ok(withdrawn.sources.some(s=>'currentSourceChanged' in s&&s.currentSourceChanged));assert.equal((await f.memory.search('咖啡')).hits.some(n=>n.id===id),false);b=f.batch();assert.ok(b.sources.some(s=>s.id===id&&s.meta.sourceChanged));assert.ok(b.sources.some(s=>s.id===source));f.memory.applyReflection(b,{beliefs:[{text:'朋友更喜欢茶，之前理解需修正',subject:'朋友',predicate:'偏好',replaces:id,sources:[source]}]});const revised=f.memory.explain(id);assert.equal(revised.node.status,'active');assert.equal(revised.node.revision,3);assert.equal(revised.revisions.length,3);assert.match(notes.read(old.path).content,/茶/);}finally{f.close();}});

test('deleting before first cognitive sync also deletes newly created compressed summaries',()=>{const f=fixture();try{const source=f.source('需要彻底清除的旧来源','episodic','fixture'),raw=source.slice('memory:'.length);f.memory.synchronize();f.store.mergeEpisodes([raw],'包含旧来源的私有概括');const summary=f.store.memories('私有概括')[0];const receipt=f.memory.forgetMemory(raw);assert.equal(receipt.sourceDeleted,true);assert.ok(receipt.deletedIds.includes('memory:'+summary.id));assert.equal(f.store.memories().length,0);f.memory.synchronize();assert.equal(f.memory.status().counts.nodes,0);}finally{f.close();}});

test('accepted large batch settings respect the real embedding aggregate boundary and make progress',async()=>{const f=fixture();try{f.config.embeddingBatch=128;f.store.db.exec('BEGIN');for(let i=0;i<100;i++)f.store.remember('semantic','长'.repeat(2980)+'条目'+i,.5,.5,'fixture');f.store.db.exec('COMMIT');const sizes:number[]=[];f.embedding.embed=async texts=>{const size=texts.reduce((n,t)=>n+t.length,0);assert.ok(size<=240000);sizes.push(size);return texts.map(()=>[1,0,0]);};await f.memory.index();assert.ok(f.memory.status().counts.pending>0);await f.memory.index();assert.equal(f.memory.status().counts.pending,0);assert.equal(sizes.length,2);}finally{f.close();}});

test('reflection budget and failure deferral are independent, source-retaining, and do not change phone mode',()=>{const f=fixture();try{f.config.reflectionRequests=1;const source=f.source('值得记住的经历');f.store.set('mode','paused');const b=f.batch();f.memory.deferReflection(b);assert.equal(f.memory.reflectionSource(true),null);assert.ok(f.memory.explain(source));assert.equal(f.store.get('mode'),'paused');f.advance(16*60000);assert.equal(f.memory.reflectionSource(true),null,'daily memory budget remains spent');assert.equal(f.memory.status().usage.requests,1);}finally{f.close();}});

test('launches, passive exposure and content commands without content evidence cannot manufacture a stable interest',()=>{
 const f=fixture();try{
  const expression=f.source('我对天文学很好奇','interest');
  for(let day=0;day<3;day++){
   f.lived.recordAction(day*2+1,{kind:'launch',package:screen().package},screen(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','看看推荐',{title:'天文学'},{dispatched:true,commandAcknowledged:true});
   f.lived.recordAction(day*2+2,{kind:'watch',duration:5000},screen(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','想看天文学',{title:'天文学'},{dispatched:true,commandAcknowledged:true});
   const b=f.batch();f.memory.applyReflection(b,{interests:[{topic:'天文学',stance:'positive',explicit:true,sources:[...(day===0?[expression]:[]),'moment:action:'+(day*2+1),'moment:action:'+(day*2+2)]}]});
   assert.equal(f.memory.interests()[0].days,0);assert.equal(f.memory.interests()[0].state,'emerging');
   if(day<2)f.advance(86400000);
  }
  assert.equal(f.memory.explain('moment:action:1').node.meta.engagement,'choice');
  assert.equal(f.memory.suggestions().length,0);
  // Even an old persisted optimistic interpretation is re-evaluated.
  f.store.db.prepare('UPDATE cognitive_interest_evidence SET engaged=1,explicit=1').run();
  assert.equal(f.memory.interests()[0].days,0);
 }finally{f.close();}
});

test('independent participation needs a preference expression; negative evidence and elapsed time can revise it',()=>{
 const f=fixture();try{
  for(let day=0;day<3;day++){
   f.lived.recordAction(day+1,{kind:'watch',duration:5000},screen(),'ACKNOWLEDGED_OUTCOME_UNKNOWN','主动看海洋',{title:'海洋'},{dispatched:true,commandAcknowledged:true,participation:true});
   const b=f.batch();f.memory.applyReflection(b,{interests:[{topic:'海洋',stance:'positive',explicit:true,sources:['moment:action:'+(day+1)]}]});
   if(day<2)f.advance(86400000);
  }
  assert.equal(f.memory.interests()[0].days,3);assert.equal(f.memory.interests()[0].explicit,false);
  assert.equal(f.memory.interests()[0].state,'emerging','the proposal flag cannot substitute for a preference expression');
  const expression=f.source('我喜欢海洋，也想继续了解鲸鱼','interest');
  f.memory.applyReflection(f.batch(),{interests:[{topic:'海洋',stance:'positive',sources:[expression]}]});
  assert.equal(f.memory.interests()[0].state,'stable');
  const stableScore=f.memory.interests()[0].score;
  const passive=f.source('推荐页又出现了海洋视频','episodic');
  f.memory.applyReflection(f.batch(),{interests:[{topic:'海洋',stance:'negative',sources:[passive]}]});
  assert.equal(f.memory.interests()[0].score,stableScore,'mere exposure does not imply disliking a topic either');
  const dislike=f.source('今天不喜欢这些海洋视频，想换个话题','interest');
  f.memory.applyReflection(f.batch(),{interests:[{topic:'海洋',stance:'negative',sources:[dislike]}]});
  assert.ok(f.memory.interests()[0].score<stableScore);
  f.advance(365*86400000);
  assert.equal(f.memory.interests()[0].state,'emerging');assert.equal(f.memory.suggestions().length,0);
 }finally{f.close();}
});

test('personal recall, derived beliefs, notebook copies and suggestions stay with their conversation',async()=>{
 const f=fixture();try{
  f.store.rememberCompanion('a',{name:'同名朋友',fact:'天文学：甲的私人约定',pending:'继续甲的话题'});
  f.store.rememberCompanion('b',{name:'同名朋友',fact:'天文学：乙的私人约定',pending:'继续乙的话题'});
  new LifeNotebook(f.store).sync();const publicId=f.source('天文学可以了解太阳系');
  const batch=f.batch();f.memory.applyReflection(batch,{
   beliefs:[{text:'天文学：乙有一个未聊完的私人话题',sources:['person:b']}],
   suggestions:[{title:'继续乙的天文学话题',reason:'记得乙的约定',sources:['person:b']}],
   interests:[{topic:'与乙的天文学约定',stance:'positive',sources:['person:b']}],
  },true);
  const scope={package:'com.tencent.mm',conversationId:'thread-a',personIds:['a']};
  const hits=(await f.memory.search('天文学',scope)).hits;
  assert.ok(hits.some(n=>n.id==='person:a'));assert.ok(hits.some(n=>n.id===publicId));
  assert.equal(hits.some(n=>/乙的|与乙/.test(n.text)),false);
  assert.equal(f.memory.suggestions(scope).length,0);assert.equal(f.memory.interests(scope).length,0);
  const inline=f.memory.reflectionSource(true,true,scope)!;
  assert.equal(inline.sources.some(n=>/乙的|与乙/.test(n.text)),false,'inline proposal sources use the same scope as recall');
  const unknown={package:'com.tencent.mm',conversationId:'',personIds:[]};
  assert.equal((await f.memory.search('天文学',unknown)).hits.some(n=>/私人|继续甲/.test(n.text)),false);
  assert.ok((await f.memory.search('天文学')).hits.some(n=>n.id==='person:b'),'outside a conversation she can remember a friend and choose to contact them');
  assert.equal(f.memory.suggestions().length,1);
 }finally{f.close();}
});

test('synchronize skips repeated writes for summaries with missing sources and links them once present',()=>{
 const f=fixture();try{
  const present=f.source('已存在片段','episodic','test').slice('memory:'.length);
  f.store.remember('episodic','压缩汇总条目',.6,.7,`compressed evidence:${present},missing-late-1`);
  const summaryMemId=f.store.memories('压缩汇总条目')[0].id;
  f.store.db.prepare("UPDATE memories SET sourceKind='summary' WHERE id=?").run(summaryMemId);
  f.memory.synchronize(true);
  const summaryNodeId='memory:'+summaryMemId;
  const linked1=(f.store.db.prepare('SELECT sourceId FROM cognitive_sources WHERE nodeId=?').all(summaryNodeId) as {sourceId:string}[]).map(r=>r.sourceId);
  assert.deepEqual(linked1,['memory:'+present]);

  // Trigger another unrelated source change and count cognitive_sources writes -> must be 0!
  f.source('无关新记忆','episodic','test');
  const origPrepare=f.store.db.prepare.bind(f.store.db);
  let sourceWrites=0;
  (f.store.db as any).prepare=(sql:string)=>{
   if(typeof sql==='string'&&sql.includes('INSERT OR IGNORE INTO cognitive_sources'))sourceWrites++;
   return origPrepare(sql);
  };
  try{f.memory.synchronize(true);}finally{(f.store.db as any).prepare=origPrepare;}
  assert.equal(sourceWrites,0);

  // Now the missing source arrives with matching id -> next synchronize links it automatically
  const nowIso=new Date().toISOString();
  f.store.db
   .prepare(
    'INSERT INTO memories(id,type,content,importance,confidence,evidence,createdAt,updatedAt,count,hash,revision,status,recordedAt,sourceKind) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
   )
   .run('missing-late-1','episodic','晚到的原始片段',0.6,0.7,'test',nowIso,nowIso,1,'hash-missing-late-1',1,'active',nowIso,'legacy');
  f.memory.synchronize(true);
  const linked2=(f.store.db.prepare('SELECT sourceId FROM cognitive_sources WHERE nodeId=? ORDER BY sourceId').all(summaryNodeId) as {sourceId:string}[]).map(r=>r.sourceId);
  assert.ok(linked2.includes('memory:'+present));
  assert.ok(linked2.includes('memory:missing-late-1'));
 }finally{f.close();}
});

test('reflectionSource abandons batches deferred 4+ times while keeping sources intact',()=>{
 const f=fixture();try{
  f.config.reflectionRequests=10;
  const sources:string[]=[];
  for(let i=0;i<6;i++)sources.push(f.source(`首批历史片段 ${i}`));
  f.memory.synchronize();
  const batch1=f.memory.reflectionSource(true)!;
  assert.ok(batch1);
  // 1st attempt: reserve (attempts=0) + defer (attempts=1)
  f.memory.reserveReflection(batch1);f.memory.deferReflection(batch1);
  // 2nd + 3rd attempts: reserve (+1) + defer (+1) -> attempts reaches 5 >= 4
  for(let i=0;i<2;i++){
   f.advance(16*60000);
   const retry=f.memory.reflectionSource(true)!;
   assert.equal(retry.id,batch1.id);
   f.memory.reserveReflection(retry);f.memory.deferReflection(retry);
  }
  f.advance(16*60000);
  // With only the abandoned batch's sources remaining, no zombie batch is revived
  assert.equal(f.memory.reflectionSource(true),null);
  const row=f.store.db.prepare('SELECT status,checkpoint FROM cognitive_reflections WHERE id=?').get(batch1.id) as {status:string;checkpoint:string};
  assert.equal(row.status,'abandoned');assert.equal(row.checkpoint,'max-attempts');
  // Add a fresh source so a new batch is eligible after abandoning the stalled one
  const fresh=f.source('最新高优先经历');
  f.memory.synchronize();
  const nextBatch=f.memory.reflectionSource(true)!;
  assert.ok(nextBatch);
  assert.notEqual(nextBatch.id,batch1.id);
  assert.ok(nextBatch.sources.some(s=>s.id===fresh));
  for(const s of sources)assert.ok(f.memory.explain(s),'original sources must never be deleted');
 }finally{f.close();}
});
