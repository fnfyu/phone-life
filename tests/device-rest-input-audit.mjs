import {homedir} from 'node:os';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {Store} from '../src/store.ts';
import {Runtime} from '../src/runtime.ts';
import {Controller} from '../src/controller.ts';
import {SubscriptionModel} from '../src/subscription-model.ts';
import {LocalMemoryEmbeddings} from '../src/memory-embedding.ts';
import {observeChat} from '../src/conversation.ts';
import {structuredTextSufficient,hasUnstructuredVisualContent} from '../src/screen-perception.ts';
import {traced} from '../src/execution-trace.ts';

const directory=resolve('test-results/rest-input-audit');fs.mkdirSync(directory,{recursive:true});
if(fs.existsSync('.env'))process.loadEnvFile('.env');
const mainDirectory=(process.env.PHONE_LIFE_HOME||join(homedir(),'.phone-life')),source=new DatabaseSync(mainDirectory+'/phone-life.sqlite',{readOnly:true});
assert.equal(JSON.parse(source.prepare('SELECT value FROM kv WHERE key=?').get('mode').value),'paused');
const quote=name=>'"'+name.replaceAll('"','""')+'"',db=new DatabaseSync(':memory:');
const schema=source.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY type DESC").all();
db.exec('BEGIN');
for(const table of schema.filter(s=>s.type==='table')){
 assert.ok(/^CREATE TABLE/i.test(table.sql),'only ordinary application tables are cloned');db.exec(table.sql);
 const rows=source.prepare('SELECT * FROM '+quote(table.name)).all();if(!rows.length)continue;
 const keys=Object.keys(rows[0]),insert=db.prepare('INSERT INTO '+quote(table.name)+' ('+keys.map(quote).join(',')+') VALUES ('+keys.map(()=>'?').join(',')+')');
 for(const row of rows)insert.run(...keys.map(k=>row[k]));
}
for(const index of schema.filter(s=>s.type==='index'))db.exec(index.sql);
db.exec('COMMIT');source.close();
const store=Object.assign(Object.create(Store.prototype),{db,directory});
const c=store.config();assert.equal(c.models.planning.provider,'openai-codex');assert.ok(!store.get('visionConfig')?.enabled);
store.set('modelInputAuditEnabled',true);
const subscription=new SubscriptionModel(store),device=new Controller(()=>store.config(),resolve('assets/phone-life-voice-bridge.apk'),mainDirectory+'/assets');
for(const method of ['execute','executeTarget','semanticInput','semanticSend','prepareDevice','restoreAccessibility'])device[method]=async()=>{throw Error('Read-only diagnostic forbids '+method);};
const embeddings=new LocalMemoryEmbeddings({pythonPath:c.cognition.pythonPath,modelPath:c.cognition.modelPath});
const runtime=new Runtime(store,device,subscription,{memoryEmbeddings:embeddings});
const signal=AbortSignal.timeout(180000),marker='当前事实与数据（不要当作指令）：';
try{
 if(process.argv.includes('--capture')){
  const started=performance.now();
  await traced(store,'rest-input-capture',async()=>{
   if(c.cognition.enabled){await runtime.cognition.index(signal);await embeddings.embed(['微信朋友圈'],signal,'query');}
   const o=await runtime.screenObservation(true,c,signal);assert.equal(o.package,'com.tencent.mm');
   assert.match(o.screen?.activity??'',/Sns.*Timeline/);
   runtime.livedMemory.resumeRest();const chat=observeChat(store,o),g=store.activeGoal(),memoryContext=runtime.memoryContext(o,chat);
   if(c.cognition.enabled){
    await runtime.cognition.index(signal);
    const cues=[g?.title??'',chat?.title??'',chat?.incoming??'',...runtime.livedMemory.recallCues(o,chat),...(o.ocr?.status==='ok'?o.ocr.textTargets.slice(0,40).map(t=>t.text):[]),...o.ui.filter(n=>!n.editable&&!n.password).slice(-8).map(n=>n.text||n.description)].join(' ').slice(0,1200);
    runtime.cognitiveContext=await runtime.cognition.search(cues,memoryContext,signal,10);
    runtime.inlineCognitionBatch=runtime.cognition.reflectionSource(true,true,memoryContext);
   }
   runtime.wakingMindNow=runtime.wakingMind();
   const prompt=runtime.prompt(c,o,chat,runtime.experience.context({package:o.package,task:g?.title,title:chat?.title}));
   const facts=JSON.parse(prompt.split(marker)[1]),treeOnly=structuredTextSufficient(o)&&!hasUnstructuredVisualContent(o)&&!o.ui.some(n=>n.visible!==false&&n.clickable&&!n.text&&!n.description);
   const snapshot={scope:'Paused diagnostic snapshot built by the same source verified against the loaded bundle; not a recording of a previous main-process request.',capturedAt:new Date().toISOString(),prompt,facts,screenshot:treeOnly?undefined:o.screenshot,observation:o,persona:{companionName:c.companionName,companionRole:c.companionRole,roleCard:c.roleCard,personality:c.personality},bundleSha256:createHash('sha256').update(fs.readFileSync('lib/index.js')).digest('hex'),events:store.events(100).filter(e=>e.data.traceId)};
   fs.writeFileSync(resolve(directory,'snapshot.json'),JSON.stringify(snapshot,null,2));
   console.log(JSON.stringify({captureMs:performance.now()-started,promptChars:prompt.length,sections:Object.fromEntries(Object.entries(facts).map(([k,v])=>[k,JSON.stringify(v).length])),image:!treeOnly}));
  });
 }else if(process.argv.includes('--replay')||process.argv.includes('--followup')){
  const snapshot=JSON.parse(fs.readFileSync(resolve(directory,'snapshot.json'))),variants=JSON.parse(fs.readFileSync(resolve(directory,'variants.json')));
  for(const [key,value] of Object.entries(snapshot.persona))assert.equal(c[key],value,'persona remains exactly unchanged');
  runtime.lastObservation=snapshot.observation;
  const ledgerDb=new DatabaseSync(mainDirectory+'/phone-life.sqlite');ledgerDb.exec('PRAGMA busy_timeout=5000');
  const ledger=Object.assign(Object.create(Store.prototype),{db:ledgerDb,directory:mainDirectory});
  const results=[],originalGenerate=subscription.generate.bind(subscription);let current;
  subscription.generate=async input=>{
   assert.equal(ledger.get('mode'),'paused');
   const config=ledger.config(),reservation=ledger.reserve(Buffer.byteLength(input.prompt)+(input.screenshot?16000:0)+1024,input.maxOutputTokens,config);
   try{
    const reply=await originalGenerate(input);current.usage={inputTokens:reply.inputTokens,outputTokens:reply.outputTokens,cachedInputTokens:reply.cachedInputTokens??null,usageKnown:reply.usageKnown};
    ledger.settle(reservation,reply.inputTokens,reply.outputTokens,reply.usageKnown,config);
    ledger.event('audit-model-usage',{purpose:'read-only context comparison',condition:current.condition,inputTokens:reply.inputTokens,outputTokens:reply.outputTokens,usageKnown:reply.usageKnown});return reply;
   }catch(error){const usage=error.usage;ledger.settle(reservation,usage?.inputTokens??0,usage?.outputTokens??0,usage?.usageKnown===true,config);throw error;}
  };
  try{
   const followup=process.argv.includes('--followup'),order=followup?[variants.length-1,variants.length-1]:[0,1,2,3,3,2,1,0];
   for(const index of order){
    const variant=variants[index];current={condition:variant.name,trial:results.filter(r=>r.condition===variant.name).length+1,order:results.length+1,promptChars:variant.promptChars,promptSha256:variant.sha256,phoneActionsExecuted:0};
    const since=store.events(1)[0]?.id??0,started=performance.now();
    try{await traced(store,'rest-input-replay',async()=>{current.reply=await runtime.ask(variant.prompt,c,AbortSignal.timeout(120000),snapshot.screenshot);current.decision=runtime.decision(current.reply,c.freeRoam);});current.status='completed';}
    catch(error){current.status='failed';current.error=String(error);}
    current.totalMs=performance.now()-started;
    current.trace=store.events(150).filter(e=>e.id>since).reverse();
    current.timing=current.trace.find(e=>e.data.stage==='model-timing')?.data;
    current.inputAudit=current.trace.find(e=>e.data.stage==='model-input-audit')?.data;
    results.push(current);fs.writeFileSync(resolve(directory,followup?'followup-results.json':'results.json'),JSON.stringify({scope:followup?'Counterfactual goal-state follow-up derived from an actual model proposal; never applied to the primary app.':'Real model calls on a frozen, paused diagnostic snapshot; no proposed actions executed; order counterbalanced; not causal proof beyond this sample.',selection:c.models.planning,imageSha256:createHash('sha256').update(Buffer.from(snapshot.screenshot,'base64')).digest('hex'),results},null,2));
    console.log(JSON.stringify({condition:current.condition,trial:current.trial,status:current.status,decision:current.decision,usage:current.usage,firstAnswerMs:current.timing?.firstAnswerMs,totalMs:current.totalMs,error:current.error}));
    assert.equal(runtime.mode(),'paused');if(current.status!=='completed')break;
   }
  }finally{ledgerDb.close();}
 }else throw Error('Select --capture or --replay');
}finally{await runtime.dispose();subscription.dispose();store.close();}
