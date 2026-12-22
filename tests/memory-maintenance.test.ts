import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {Store} from '../src/store.js';
import {Runtime,type ModelPort} from '../src/runtime.js';
import {CognitiveMemory} from '../src/cognitive-memory.js';
import {LifeNotebook} from '../src/notebook.js';
import {cognitionDefaults} from '../src/cognitive-types.js';
import {defaultConfig,type Observation} from '../src/types.js';
import {readMemoryRecord,writeMemoryRecord,type MemoryUpdate} from '../src/memory-records.js';
import {manageMemory} from '../src/memory-management.js';

const signal=new AbortController().signal;
const owner=(operationId:string,content:string,extra:Partial<MemoryUpdate>={}):MemoryUpdate=>({action:'ADD',type:'semantic',content,operationId,evidence:[{sourceId:'owner:'+operationId,kind:'owner',text:content}],...extra});
function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'memory-maintenance-')),store=new Store(dir);
 store.saveConfig({...defaultConfig,cognition:{...cognitionDefaults,enabled:true},dataConsent:true});store.set('mode','paused');
 let phone=0,models=0;
 const runtime=new Runtime(store,{status:async()=>{phone++;throw Error('no phone');},observe:async()=>{phone++;throw Error('no phone');},execute:async()=>{phone++;throw Error('no phone');},abort(){}},{catalog:()=>[],resolve:()=>null,visionReady:()=>false,generate:async()=>{models++;throw Error('no model');}});
 return {dir,store,runtime,get phone(){return phone},get models(){return models},async close(){await runtime.dispose();store.close();rmSync(dir,{recursive:true,force:true});}};
}

test('stable facts retain original evidence, time and history through correction, change and independent reinforcement',async()=>{
 const f=fixture();try{
  const input=owner('address-1','我住在杭州',{occurredAt:'2026-01-01T08:00:00Z',confidence:.8});
  const first=writeMemoryRecord(f.store,input,'owner').record;
  assert.equal(writeMemoryRecord(f.store,input,'owner').duplicate,true);
  const correction=writeMemoryRecord(f.store,owner('address-2','我住在苏州',{id:first.id,action:'CORRECT',expectedRevision:1}),'owner').record;
  const moved=writeMemoryRecord(f.store,owner('address-3','我搬到了上海',{id:first.id,action:'UPDATE',expectedRevision:2,occurredAt:'2026-04-01T09:00:00Z'}),'owner').record;
  assert.equal(moved.id,first.id);assert.equal(moved.recordedAt,first.recordedAt);assert.equal(moved.createdAt,first.createdAt);assert.equal(moved.evidence,'我住在杭州');assert.equal(moved.revision,3);
  assert.throws(()=>writeMemoryRecord(f.store,owner('stale','我住在北京',{id:first.id,action:'CORRECT',expectedRevision:1}),'owner'),/版本/);
  for(let i=0;i<5;i++)writeMemoryRecord(f.store,{...owner('guess-'+i,moved.content),evidence:[{sourceId:'agent:repeat-'+i,kind:'inference',text:moved.content}],confidence:1,subject:'伪造主体',occurredAt:'2027-01-01'},'model');
  const repeated=readMemoryRecord(f.store,first.id).record;
  assert.equal(repeated.confidence,moved.confidence);assert.equal(repeated.count,moved.count);assert.equal(repeated.subject,moved.subject);assert.equal(repeated.occurredAt,moved.occurredAt);
  const reinforced=writeMemoryRecord(f.store,owner('confirm',moved.content,{id:first.id,action:'REINFORCE',expectedRevision:3}),'owner').record;
  assert.equal(reinforced.revision,4);assert.equal(reinforced.count,moved.count+1);assert.ok(reinforced.confidence>moved.confidence);
  const detail=readMemoryRecord(f.store,first.id);assert.deepEqual(detail.history.map(h=>h.operation),['REINFORCE','UPDATE','CORRECT','ADD']);assert.equal(detail.history.at(-1)!.snapshot.content,'我住在杭州');assert.equal(correction.occurredAt,first.occurredAt);
  assert.equal(f.store.memories().length,1);assert.equal(f.runtime.mode(),'paused');
 }finally{await f.close();}
});

test('evidence revisions and quoting the same owner record cannot reinforce its truth in a loop',async()=>{
 const f=fixture();try{
  const record=writeMemoryRecord(f.store,owner('one','我喜欢茶',{confidence:.7,evidence:[{sourceId:'note:original@1',kind:'owner',text:'我喜欢茶'}]}),'owner').record;
  const revision=writeMemoryRecord(f.store,owner('two',record.content,{id:record.id,action:'REINFORCE',expectedRevision:1,evidence:[{sourceId:'note:original@2',kind:'owner',text:'我喜欢茶'}]}),'owner').record;
  assert.equal(revision.count,1);assert.equal(revision.revision,1);assert.equal(revision.confidence,.7);
  f.runtime.cognition.synchronize(true);
  await manageMemory(f.runtime,'memory-write',{action:'REINFORCE',id:record.id,content:record.content,operationId:'self-reference',expectedRevision:1,reason:'引用原记录',sources:['memory:'+record.id]},signal,'external');
  const current=readMemoryRecord(f.store,record.id).record;assert.equal(current.count,1);assert.equal(current.confidence,.7);assert.equal(f.models,0);assert.equal(f.phone,0);
 }finally{await f.close();}
});

test('external inference and external Markdown cannot masquerade as a user fact or overwrite it',async()=>{
 const f=fixture();try{
  const fact=writeMemoryRecord(f.store,owner('actual','我住在苏州'),'owner').record;
  f.runtime.cognition.synchronize(true);
  await assert.rejects(manageMemory(f.runtime,'memory-write',{action:'CORRECT',id:fact.id,content:'我住在北京',operationId:'forged',expectedRevision:1,reason:'我猜的',sources:['memory:'+fact.id]},signal,'external'),/用户原始依据/);
  await manageMemory(f.runtime,'memory-note-save',{path:'user/agent.md',content:'# 推测\n我住在北京',expectedRevision:''},signal,'external');
  const note=(f.store.db.prepare("SELECT id FROM cognitive_nodes WHERE sourceKind='agent-notebook'").get() as any).id;
  const guessed=await manageMemory(f.runtime,'memory-write',{action:'ADD',type:'semantic',content:'我住在北京',operationId:'agent-guess',confidence:1,reason:'笔记中的推测',sources:[note]},signal,'external') as any;
  assert.equal(guessed.record.sourceKind,'inference');assert.equal(guessed.record.confidence,.65);
  const actual=await manageMemory(f.runtime,'memory-write',{action:'ADD',type:'semantic',content:'我明确说我住在苏州',operationId:'another-owner',reason:'我明确说我住在苏州'},signal) as any;
  const corrected=await manageMemory(f.runtime,'memory-write',{action:'CORRECT',id:guessed.record.id,content:actual.record.content,operationId:'quote-conflict',expectedRevision:1,reason:'用户更正',sources:['memory:'+actual.record.id]},signal,'external').catch(e=>e);
  assert.match(String(corrected),/相同内容已有记忆/);
  assert.equal(readMemoryRecord(f.store,fact.id).record.content,'我住在苏州');
  assert.equal(f.runtime.mode(),'paused');assert.equal(f.models,0);assert.equal(f.phone,0);
 }finally{await f.close();}
});

test('topic indices deduplicate and preserve external manual sections while refusing edits inside managed links',async()=>{
 const f=fixture();try{
  const a=writeMemoryRecord(f.store,owner('video','看了B站的鲸鱼纪录片',{type:'episodic'}),'owner').record;
  const b=writeMemoryRecord(f.store,owner('thought','想进一步了解鲸鱼迁徙',{type:'interest'}),'owner').record;
  const link=(title:string,sources:string[])=>manageMemory(f.runtime,'memory-topic-link',{title,category:'topic',sources},signal);
  const first=await link('鲸鱼',['memory:'+a.id]) as any;
  await link('鲸 鱼',['memory:'+a.id]);assert.equal(f.runtime.cognition.topics().length,1);
  const path=f.runtime.notebook.list().find(d=>d.path.startsWith('topics/'))!.path,absolute=join(f.dir,'notebook',path);
  writeFileSync(absolute,readFileSync(absolute,'utf8')+'\n我的补充：想看迁徙地图。\n');
  await link('鲸鱼',['memory:'+b.id]);assert.match(readFileSync(absolute,'utf8'),/我的补充：想看迁徙地图/);
  f.runtime.notebook.sync();f.runtime.notebook.sync();assert.equal(f.runtime.cognition.topics().length,1);
  f.runtime.cognition.synchronize(true);assert.ok((f.store.db.prepare("SELECT text FROM cognitive_nodes WHERE sourceType='notebook'").all() as any[]).some(row=>row.text.includes('我的补充')));
  const graph=f.runtime.cognition.graph({focus:first.topic.id});assert.ok(graph.edges.some(e=>e.source==='memory:'+a.id&&e.target===first.topic.id));assert.ok(graph.edges.some(e=>e.source==='memory:'+b.id&&e.target===first.topic.id));
  const edited=readFileSync(absolute,'utf8').replace('<!-- phone-life:links:start -->','<!-- phone-life:links:start -->\n人工改了关联区');writeFileSync(absolute,edited);
  const result=f.runtime.notebook.sync();assert.ok(result.conflicts.some(c=>c.includes('human index edits')));assert.equal(readFileSync(absolute,'utf8'),edited);assert.equal(f.store.get('memorySyncPending'),true);
 }finally{await f.close();}
});

test('a comment on generated Markdown does not turn its unchanged model prose into owner evidence',async()=>{
 const f=fixture();try{
  f.store.remember('semantic','模型猜测鲸鱼生活在月球',.6,.6,'model inference from fixture');const record=f.store.memories()[0];f.runtime.notebook.sync();
  const absolute=join(f.dir,'notebook','memories/semantic.md');writeFileSync(absolute,readFileSync(absolute,'utf8')+'\n我的备注：这个猜想以后再核实。\n');f.runtime.notebook.sync();f.runtime.cognition.synchronize(true);
  const note=(f.store.db.prepare("SELECT id,text FROM cognitive_nodes WHERE sourceType='notebook'").get() as any);assert.match(note.text,/我的备注/);assert.doesNotMatch(note.text,/鲸鱼生活在月球/);
  const result=await manageMemory(f.runtime,'memory-write',{action:'REINFORCE',id:record.id,content:record.content,expectedRevision:1,operationId:'generated-copy-loop',reason:'引用同一自动导出',sources:[note.id]},signal,'external') as any;
  assert.equal(result.record.sourceKind,'inference');assert.equal(result.record.confidence,record.confidence);assert.equal(result.record.count,1);
 }finally{await f.close();}
});

test('duplicate cognitive prose with the same source versions is not a new fact',async()=>{
 const f=fixture();try{
  const fact=writeMemoryRecord(f.store,owner('learn','今天看了鲸鱼纪录片'),'owner').record,c=f.runtime.cognition;c.synchronize(true);
  for(let i=0;i<3;i++){const batch=c.reflectionSource(true,true)!;c.reserveReflection(batch,false);c.applyReflection(batch,{beliefs:[{text:'我可能对鲸鱼感兴趣',sources:['memory:'+fact.id]}]},true);}
  const rows=f.store.db.prepare("SELECT * FROM cognitive_nodes WHERE sourceType='derived'").all() as any[];assert.equal(rows.length,1);assert.equal(rows[0].grounding,'inferred');assert.ok(rows[0].confidence<=.65);
 }finally{await f.close();}
});

test('the existing consolidation proposal applies sourced CORRECT to the stable record and rejects a stale human conflict',async()=>{
 const f=fixture();try{
  const record=writeMemoryRecord(f.store,owner('old-city','我住在杭州'),'owner').record;
  f.runtime.notebook.save('user/correction.md','# 用户原话\n我住在苏州');f.runtime.cognition.synchronize(true);
  const note=(f.store.db.prepare("SELECT id FROM cognitive_nodes WHERE sourceType='notebook'").get() as any).id,c=f.runtime.cognition;
  const batch=c.reflectionSource(true)!;c.reserveReflection(batch);
  const applied=c.applyReflection(batch,{memoryUpdates:[{action:'CORRECT',id:record.id,expectedRevision:1,content:'我住在苏州',sources:[note]}]});assert.equal(applied.applied,1);assert.equal(readMemoryRecord(f.store,record.id).record.content,'我住在苏州');assert.equal(readMemoryRecord(f.store,record.id).history.length,2);
  c.synchronize(true);const stale=c.reflectionSource(true,true)!;c.reserveReflection(stale,false);
  writeMemoryRecord(f.store,owner('new-owner','主人后来明确搬到上海',{action:'UPDATE',id:record.id,expectedRevision:2}),'owner');
  assert.throws(()=>c.applyReflection(stale,{memoryUpdates:[{action:'CORRECT',id:record.id,expectedRevision:2,content:'我住在苏州',sources:[note]}]},true));assert.equal(readMemoryRecord(f.store,record.id).record.content,'主人后来明确搬到上海');assert.equal(f.models,0);assert.equal(f.phone,0);
 }finally{await f.close();}
});

test('archive retains evidence and restore; confirmed deletion removes authoritative record and versions',async()=>{
 const f=fixture();try{
  const record=writeMemoryRecord(f.store,owner('erase','临时的私人记录'),'owner').record;
  await manageMemory(f.runtime,'memory-archive',{id:record.id,archived:true,expectedRevision:1,operationId:'archive'},signal);
  assert.equal(f.store.memories().length,0);assert.equal(readMemoryRecord(f.store,record.id).history.length,2);
  await manageMemory(f.runtime,'memory-archive',{id:record.id,archived:false,expectedRevision:2,operationId:'restore'},signal);assert.equal(f.store.memories().length,1);
  await assert.rejects(manageMemory(f.runtime,'memory-delete',{id:record.id,expectedRevision:3},signal),/确认/);
  await assert.rejects(manageMemory(f.runtime,'memory-delete',{id:record.id,expectedRevision:1,confirmed:true},signal),/版本/);
  const cognition=f.runtime.cognition,batch=cognition.reflectionSource(true)!;cognition.reserveReflection(batch);cognition.applyReflection(batch,{beliefs:[{text:'由私人内容推测的想法',sources:['memory:'+record.id]}]});
  await manageMemory(f.runtime,'memory-delete',{id:record.id,expectedRevision:3,confirmed:true},signal);
  for(const table of ['memories','memory_versions','memory_evidence','memory_operations'])assert.equal((f.store.db.prepare('SELECT count(*) n FROM '+table).get() as any).n,0);
  assert.equal((f.store.db.prepare('SELECT count(*) n FROM cognitive_reflections').get() as any).n,0,'recovery payloads cannot retain or recreate deleted material');
  assert.equal(f.store.db.prepare('PRAGMA foreign_key_check').all().length,0);
 }finally{await f.close();}
});

test('a failed Markdown projection retains its committed record and recovers without duplicating it',async()=>{
 const f=fixture();try{
  const notebook=f.runtime.notebook as any,write=notebook.atomicWrite.bind(notebook);notebook.atomicWrite=()=>{throw Object.assign(Error('disk failure fixture'),{code:'EACCES'});};
  const payload={action:'ADD',type:'semantic',content:'故障前已经确认的事实',reason:'本人确认',operationId:'disk-retry'};
  const written=await manageMemory(f.runtime,'memory-write',payload,signal) as any;assert.equal(written.syncPending,true);assert.match(written.syncError,/disk failure/);assert.equal(f.store.memories().length,1);
  notebook.atomicWrite=write;
  await manageMemory(f.runtime,'memory-write',payload,signal);assert.equal(f.store.memories().length,1);assert.match(f.runtime.notebook.read('memories/semantic.md').content,/故障前已经确认的事实/);
  assert.equal(f.store.get('memorySyncPending'),false);
 }finally{await f.close();}
});

test('a process exit inside the consolidation transaction recovers the durable prepared result exactly once',()=>{
 const dir=mkdtempSync(join(tmpdir(),'memory-crash-'));let store:Store|undefined,c:CognitiveMemory|undefined;
 try{
  store=new Store(dir);store.saveConfig({...defaultConfig,cognition:{...cognitionDefaults,enabled:true}});
  const record=writeMemoryRecord(store,owner('crash-evidence','明确观察到鲸鱼迁徙'),'owner').record;
  c=new CognitiveMemory(store,undefined,()=>store!.config().cognition);c.synchronize(true);const batch=c.reflectionSource(true)!;c.reserveReflection(batch);c.close();store.close();store=undefined;
  const code=`import {Store} from ${JSON.stringify(new URL('../src/store.ts',import.meta.url).href)};import {CognitiveMemory} from ${JSON.stringify(new URL('../src/cognitive-memory.ts',import.meta.url).href)};const s=new Store(process.env.MEMORY_TEST_DIR);const c=new CognitiveMemory(s,undefined,()=>s.config().cognition);const row=s.db.prepare("SELECT payload FROM cognitive_reflections WHERE payload IS NOT NULL LIMIT 1").get();const batch=JSON.parse(row.payload);const exec=s.db.exec.bind(s.db);s.db.exec=(sql)=>{if(sql==='RELEASE reflection_apply')process.exit(19);return exec(sql)};c.applyReflection(batch,{beliefs:[{text:'鲸鱼迁徙值得继续研究',sources:[${JSON.stringify('memory:'+record.id)}]}]});`;
  const crashed=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',code],{cwd:resolve('.'),env:{...process.env,MEMORY_TEST_DIR:dir},encoding:'utf8',timeout:20000,windowsHide:true});assert.equal(crashed.status,19,crashed.stderr);
  store=new Store(dir);assert.equal((store.db.prepare("SELECT count(*) n FROM cognitive_nodes WHERE sourceType='derived'").get() as any).n,0);
  assert.equal((store.db.prepare('SELECT status FROM cognitive_reflections WHERE id=?').get(batch.id) as any).status,'prepared');
  c=new CognitiveMemory(store,undefined,()=>store!.config().cognition);assert.equal((store.db.prepare("SELECT count(*) n FROM cognitive_nodes WHERE sourceType='derived'").get() as any).n,1);
  assert.equal((store.db.prepare('SELECT checkpoint FROM cognitive_reflections WHERE id=?').get(batch.id) as any).checkpoint,'committed');assert.equal(c.recoverPrepared().recovered,0);assert.equal(c.applyReflection(batch,{}).alreadyApplied,true);assert.equal((store.db.prepare('PRAGMA integrity_check').get() as any).integrity_check,'ok');
 }finally{c?.close();store?.close();rmSync(dir,{recursive:true,force:true});}
});

test('an interrupted job before receiving a model result resumes its original source snapshot',()=>{
 const dir=mkdtempSync(join(tmpdir(),'memory-interrupted-'));let store=new Store(dir),c:CognitiveMemory|undefined;
 try{
  store.saveConfig({...defaultConfig,cognition:{...cognitionDefaults,enabled:true}});writeMemoryRecord(store,owner('unfinished','还未完成整理的经历'),'owner');c=new CognitiveMemory(store,undefined,()=>store!.config().cognition);c.synchronize(true);const batch=c.reflectionSource(true)!;c.reserveReflection(batch);c.close();store.close();store=new Store(dir);c=new CognitiveMemory(store,undefined,()=>store!.config().cognition);
  assert.equal(c.reflectionSource(true)!.id,batch.id);assert.equal((store.db.prepare('SELECT checkpoint FROM cognitive_reflections WHERE id=?').get(batch.id) as any).checkpoint,'interrupted');c.reserveReflection(batch);c.applyReflection(batch,{});assert.equal((store.db.prepare('SELECT status FROM cognitive_reflections WHERE id=?').get(batch.id) as any).status,'done');
 }finally{c?.close();store.close();rmSync(dir,{recursive:true,force:true});}
});

test('legacy summary checkpoints recover while paused and refuse to replace owner-edited source versions',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'memory-summary-recovery-'));let store=new Store(dir),runtime:Runtime|undefined;
 const makeRuntime=()=>new Runtime(store,{status:async()=>{throw Error('no phone')},observe:async()=>{throw Error('no phone')},execute:async()=>{throw Error('no phone')},abort(){}},{catalog:()=>[],resolve:()=>null,generate:async()=>{throw Error('prepared results must not request a model')}});
 try{
  store.saveConfig({...defaultConfig,dataConsent:true});store.set('mode','paused');runtime=makeRuntime();
  const a=writeMemoryRecord(store,owner('summary-source','很久前看到的一次经历',{type:'episodic'}),'owner').record;
  store.db.prepare("INSERT INTO cognitive_reflections(id,at,status,sourceIds,payload,result,kind,checkpoint) VALUES(?,?,'prepared','[]',?,?,?,'result-saved')").run('old-summary',new Date().toISOString(),JSON.stringify({serial:'',source:[a]}),JSON.stringify('那次经历仍有不确定之处。'),'episodes');
  await runtime.dispose();store.close();store=new Store(dir);runtime=makeRuntime();assert.equal(runtime.mode(),'paused');assert.equal(store.memories('那次经历').length,1);assert.equal((store.db.prepare("SELECT status FROM cognitive_reflections WHERE id='old-summary'").get() as any).status,'done');assert.equal(runtime.recoverMemorySummaries().recovered,0);
  const b=writeMemoryRecord(store,owner('human-conflict','待整理的第二次经历',{type:'episodic'}),'owner').record;
  store.db.prepare("INSERT INTO cognitive_reflections(id,at,status,sourceIds,payload,result,kind,checkpoint) VALUES(?,?,'prepared','[]',?,?,?,'result-saved')").run('conflict-summary',new Date().toISOString(),JSON.stringify({serial:'',source:[b]}),JSON.stringify('已经失效的旧总结'),'episodes');
  writeMemoryRecord(store,owner('human-correction','主人补充后的真实经历',{id:b.id,action:'CORRECT',expectedRevision:b.revision}),'owner');
  assert.equal(runtime.recoverMemorySummaries().recovered,0);assert.equal(store.memories('已经失效').length,0);assert.equal(readMemoryRecord(store,b.id).record.content,'主人补充后的真实经历');assert.equal((store.db.prepare("SELECT status FROM cognitive_reflections WHERE id='conflict-summary'").get() as any).status,'conflict');
 }finally{await runtime?.dispose();store.close();rmSync(dir,{recursive:true,force:true});}
});

test('idle maintenance yields to the next decision on the same model channel and never starts a paused runtime',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'memory-priority-')),store=new Store(dir);let decisions=0,maintenance=0,phone=0,inflight=0,maxConcurrent=0,entered!:()=>void;
 const started=new Promise<void>(r=>{entered=r}),observation=():Observation=>({serial:'FIXTURE',connected:true,package:'com.example.reader',battery:90,temperature:25,width:1080,height:2408,ui:[],observedAt:new Date().toISOString(),fingerprint:'priority'});
 store.saveConfig({...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,freeRoam:true,models:{planning:{provider:'fixture',model:'brain'},summary:null,vision:null},budget:{...defaultConfig.budget,requests:100,inputTokens:10000000,outputTokens:1000000}});store.set('lastBackup',new Date().toISOString());
 for(let i=0;i<20;i++){const record=writeMemoryRecord(store,owner('old-'+i,'旧经历'+i,{type:'episodic'}),'owner').record;store.db.prepare('UPDATE memories SET updatedAt=? WHERE id=?').run('2020-01-01T00:00:00Z',record.id);}
 const model:ModelPort={catalog:()=>[],resolve:()=>null,visionReady:()=>false,generate:async input=>{inflight++;maxConcurrent=Math.max(maxConcurrent,inflight);try{if(input.jsonOnly){decisions++;return {text:JSON.stringify({reason:'休息',outcome:'rest',restSeconds:60}),inputTokens:1,outputTokens:1,usageKnown:true};}maintenance++;entered();await new Promise<void>((_,reject)=>{if(input.signal.aborted)reject(input.signal.reason);else input.signal.addEventListener('abort',()=>reject(input.signal.reason),{once:true});});throw Error('unreachable');}finally{inflight--;}}};
 const runtime=new Runtime(store,{status:async()=>observation(),observe:async()=>observation(),execute:async()=>{phone++;return {acknowledged:true}},abort(){}},model);
 try{runtime.control('running');await runtime.tick();await Promise.race([started,new Promise((_,reject)=>setTimeout(()=>reject(Error('maintenance never started')),3000))]);assert.equal(decisions,1);assert.equal(maintenance,1);runtime.control('running');await runtime.tick();runtime.control('paused');await runtime.settleMemoryMaintenance();assert.equal(decisions,2);assert.equal(maxConcurrent,1);assert.equal(phone,0);await runtime.tick();assert.equal(decisions,2);assert.equal(runtime.mode(),'paused');}finally{await runtime.dispose();store.close();rmSync(dir,{recursive:true,force:true});}
});

test('discarded SCREEN_CHANGED observations do not queue background maintenance and repeated aborts enter cooldown',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'memory-abort-guard-')),store=new Store(dir);let summaryCalls=0;let failObserve=true;
 const observation=():Observation=>({serial:'FIXTURE',connected:true,package:'com.example.reader',battery:90,temperature:25,width:1080,height:2408,ui:[],observedAt:new Date().toISOString(),fingerprint:'guard'});
 store.saveConfig({...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,freeRoam:true,intervalSeconds:10,models:{planning:{provider:'fixture',model:'brain'},summary:null,vision:null},budget:{...defaultConfig.budget,requests:100,inputTokens:10000000,outputTokens:1000000}});
 store.set('lastBackup',new Date().toISOString());
 for(let i=0;i<20;i++){const record=writeMemoryRecord(store,owner('old-guard-'+i,'旧经历'+i,{type:'episodic'}),'owner').record;store.db.prepare('UPDATE memories SET updatedAt=? WHERE id=?').run('2020-01-01T00:00:00Z',record.id);}
 let entered!:()=>void;
 const waitStarted=()=>new Promise<void>(r=>{entered=r});
 const model:ModelPort={catalog:()=>[],resolve:()=>null,visionReady:()=>false,generate:async input=>{
  if(input.jsonOnly)return {text:JSON.stringify({reason:'继续',outcome:'continue'}),inputTokens:1,outputTokens:1,usageKnown:true};
  summaryCalls++;entered?.();
  await new Promise<void>((_,reject)=>{if(input.signal.aborted)reject(input.signal.reason);else input.signal.addEventListener('abort',()=>reject(input.signal.reason),{once:true});});
  throw Error('unreachable');
 }};
 const runtime=new Runtime(store,{status:async()=>observation(),observe:async()=>{if(failObserve)throw Object.assign(Error('screen changed'),{code:'SCREEN_CHANGED'});return observation();},execute:async()=>({acknowledged:true}),abort(){}},model);
 (runtime as any).schedule=()=>{};
 try{
  runtime.control('running');
  await runtime.tick();
  await runtime.settleMemoryMaintenance();
  assert.equal(summaryCalls,0,'discarded SCREEN_CHANGED tick must not start maintenance');

  failObserve=false;
  let started=waitStarted();
  await runtime.tick();
  await started;
  assert.equal(summaryCalls,1);

  started=waitStarted();
  await runtime.tick(); // aborts #1, starts #2
  await started;
  assert.equal(summaryCalls,2);

  await runtime.tick(); // aborts #2 -> enters cooldown, must not start #3 immediately
  await runtime.settleMemoryMaintenance();
  assert.equal(summaryCalls,2);
 }finally{await runtime.dispose();store.close();rmSync(dir,{recursive:true,force:true});}
});
