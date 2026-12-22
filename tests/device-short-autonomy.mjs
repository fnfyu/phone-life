import {homedir} from 'node:os';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve,join} from 'node:path';
import {createApplication} from '../lib/index.js';

// This harness bounds the real scheduler; it supplies no model replies or device results.
const directory=resolve(process.argv[2]??'test-results/short-autonomy-runtime');
mkdirSync(directory,{recursive:true});
const source=new DatabaseSync(join(process.env.PHONE_LIFE_HOME||join(homedir(),'.phone-life'),'phone-life.sqlite'),{readOnly:true});
const read=key=>JSON.parse(source.prepare('SELECT value FROM kv WHERE key=?').get(key)?.value??'null');
assert.equal(read('mode'),'paused');
const config=read('config'),subscription=read('subscriptionConfig');source.close();
const app=createApplication({dataDirectory:directory}),{runtime,store}=app;
const ledger=new store.constructor((process.env.PHONE_LIFE_HOME||join(homedir(),'.phone-life')));
const generate=runtime.model.generate.bind(runtime.model);
runtime.model.generate=async input=>{
 const c=ledger.config(),traceId=store.events(1)[0]?.data.traceId;
 const reservation=ledger.reserve(Buffer.byteLength(input.prompt)+((input.screenshot?1:0)+(input.frames?.length??0)+(input.attachmentImages?.length??0))*16000+1024,input.maxOutputTokens,c);
 try{const r=await generate(input);ledger.settle(reservation,r.inputTokens,r.outputTokens,r.usageKnown,c);ledger.event('audit-model-usage',{traceId,runDirectory:directory,selection:input.selection,inputTokens:r.inputTokens,outputTokens:r.outputTokens,usageKnown:r.usageKnown});return r;}
 catch(e){const u=e.usage;ledger.settle(reservation,u?.inputTokens??0,u?.outputTokens??0,u?.usageKnown===true,c);ledger.event('audit-model-usage',{traceId,runDirectory:directory,selection:input.selection,usageKnown:u?.usageKnown===true,failed:true});throw e;}
};
const rows=[],started=new Date().toISOString();let attempts=0,finished=false,timeout;
let complete;const done=new Promise(resolve=>complete=resolve);
const finish=reason=>{if(finished)return;finished=true;clearTimeout(timeout);runtime.control('paused');complete(reason);};
try{
 store.saveConfig({...store.config(),...config,freeRoam:false,intervalSeconds:10,maxGoalActions:3,models:{...config.models,planning:{provider:'openai-codex',model:'gpt-6-luna'},vision:{provider:'openai-codex',model:'gpt-6-luna'}},
  allowAutoMessages:false,allowPurchases:false,allowDestructiveActions:false,allowAppInstalls:false,
  allowNotificationAwareness:false,allowInternalAudio:false,allowContinuousHearing:false,allowAutoWake:false,
  allowVoice:false,allowCloudVoice:false,dailyJournalTarget:'local'});
 store.set('subscriptionConfig',subscription);
 store.set('maintenanceDay',new Date().toISOString().slice(0,10));store.set('lastBackup',new Date().toISOString());
 const current=await runtime.device.observe(false,[],undefined,[]);
 const own=o=>o.package==='com.dsh.phonelife.voice'&&o.screen?.activity.endsWith('/.UiDiagnosticActivity');
 assert.ok(own(current));const initial=current.ui.find(n=>/^Counter: \d+$/.test(n.text))?.text;assert.ok(initial);
 const originalExecute=runtime.execute.bind(runtime);
 runtime.execute=async(...args)=>{
  const action=args[0],signal=args[1],start=performance.now();
  const fresh=await runtime.device.observe(false,[],signal,[]);
  const button=fresh.ui.find(n=>n.text.toUpperCase()==='INCREMENT COUNTER'&&n.clickable);
  assert.ok(own(fresh)&&button,'safe run must remain on the diagnostic page');
  assert.ok(attempts<3&&action.kind==='tap'&&Number.isFinite(action.x)&&Number.isFinite(action.y));
  assert.ok(action.x>=button.bounds[0]&&action.x<button.bounds[2]&&action.y>=button.bounds[1]&&action.y<button.bounds[3],'model action must stay inside the counter button');
  store.event('short-run-boundary',{elapsedMs:performance.now()-start,attempt:++attempts});
  return originalExecute(...args);
 };
 const originalTick=runtime.tick.bind(runtime);let inTick=false;
 runtime.tick=async()=>{
  if(inTick)return originalTick();
  if(finished)return;inTick=true;
  const startedAt=new Date().toISOString(),start=performance.now(),before=store.events(1)[0]?.id??0;
  try{await originalTick();}finally{
   inTick=false;const events=store.events(500).filter(e=>e.id>before).reverse();
   const result=events.find(e=>e.kind==='action-result'),model=events.find(e=>e.data.stage==='model-timing');
   rows.push({step:rows.length+1,startedAt,elapsedMs:performance.now()-start,traceId:model?.data.traceId,
    verified:result?.data.businessVerified===true,events});
   console.log(JSON.stringify({step:rows.length,elapsedMs:rows.at(-1).elapsedMs,verified:rows.at(-1).verified}));
   if(!result||!result.data.businessVerified)finish('unverified-or-no-action');else if(rows.length>=3)finish('three-verified-steps');
  }
 };
 runtime.addHumanGoal('仅在当前 Phone Life UI Diagnostic 页连续点击 INCREMENT COUNTER 三次，每步只点一次。依据当前树选择按钮位置，点击使用 x,y,target，不混用nodeId；target.expected 使用 visible-text 和下一计数文字。只点该按钮，不离页、不发消息。参考已验证经验；有效时可learning记录语义方法，证据引用experience.evidenceIds，不记固定坐标。');
 timeout=setTimeout(()=>finish('deadline'),240000);
 runtime.control('running');const reason=await done;
 const report={entry:'built createApplication -> Runtime.startScheduler -> Runtime.tick (three consecutive scheduled cycles)',
  started,finished:new Date().toISOString(),reason,initialCounter:initial,modeAfter:runtime.mode(),attempts,
  bundleSha256:createHash('sha256').update(readFileSync('lib/index.js')).digest('hex'),
  dataDirectory:directory,isolation:'fresh local test database; same configured model and real controller; primary application remains paused',
  boundary:'test-harness counter-only guard, timed separately; no mocked observations, model output, or execution results',
  budgetLedger:'main application usage ledger; separate test ledger is diagnostic only',cognitionEnabled:store.config().cognition.enabled,steps:rows,trials:runtime.experience.recentTrials(),procedures:runtime.experience.procedures(),usage:store.usage()};
 writeFileSync('test-results/short-autonomy-trace.json',JSON.stringify(report,null,2));
 assert.equal(reason,'three-verified-steps');assert.equal(rows.length,3);assert.equal(attempts,3);assert.equal(runtime.mode(),'paused');
}finally{clearTimeout(timeout);runtime.control('paused');await app.dispose();ledger.close();}
