import {homedir} from 'node:os';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve,join} from 'node:path';
import {createApplication} from '../lib/index.js';

const directory=resolve(process.argv[2]);mkdirSync(directory,{recursive:true});
const source=new DatabaseSync(join(process.env.PHONE_LIFE_HOME||join(homedir(),'.phone-life'),'phone-life.sqlite'),{readOnly:true});
const get=key=>JSON.parse(source.prepare('SELECT value FROM kv WHERE key=?').get(key)?.value??'null');
assert.equal(get('mode'),'paused');const config=get('config'),subscription=get('subscriptionConfig');source.close();
const app=createApplication({dataDirectory:directory}),{runtime,store}=app,ledger=new store.constructor((process.env.PHONE_LIFE_HOME||join(homedir(),'.phone-life')));
const repeatOnly=process.argv.includes('--repeat-only'),proceduresBefore=runtime.experience.procedures();
const started=new Date().toISOString(),steps=[],phases=[];let attempt=0,phase=0,inTick=false,finished=false,watchdog,resolvePhase;
const own=o=>o.package==='com.dsh.phonelife.voice'&&o.screen?.activity.endsWith('/.UiDiagnosticActivity');
const stop=reason=>{if(finished)return;finished=true;clearTimeout(watchdog);runtime.control('paused');resolvePhase(reason);};
try{
 store.saveConfig({...config,freeRoam:false,intervalSeconds:10,maxGoalActions:12,
  allowAutoMessages:false,allowPurchases:false,allowDestructiveActions:false,allowAppInstalls:false,
  allowNotificationAwareness:false,allowInternalAudio:false,allowContinuousHearing:false,allowAutoWake:false,
  allowVoice:false,allowCloudVoice:false,dailyJournalTarget:'local'});
 store.set('subscriptionConfig',subscription);store.set('modelInputAuditEnabled',true);
 store.set('maintenanceDay',new Date().toISOString().slice(0,10));store.set('lastBackup',new Date().toISOString());
 const generate=runtime.model.generate.bind(runtime.model);
 runtime.model.generate=async input=>{
  const c=ledger.config(),traceId=store.events(1)[0]?.data.traceId;
  const reservation=ledger.reserve(Buffer.byteLength(input.prompt)+((input.screenshot?1:0)+(input.frames?.length??0)+(input.attachmentImages?.length??0))*16000+1024,input.maxOutputTokens,c);
  try{const r=await generate(input);store.event('growth-model-reply',{text:r.text,selection:input.selection});ledger.settle(reservation,r.inputTokens,r.outputTokens,r.usageKnown,c);ledger.event('audit-model-usage',{traceId,runDirectory:directory,selection:input.selection,inputTokens:r.inputTokens,outputTokens:r.outputTokens,usageKnown:r.usageKnown});return r;}
  catch(e){const u=e.usage;ledger.settle(reservation,u?.inputTokens??0,u?.outputTokens??0,u?.usageKnown===true,c);throw e;}
 };
 const execute=runtime.execute.bind(runtime);
 runtime.execute=async(...args)=>{
  const a=args[0],s=args[1],start=performance.now(),current=await runtime.device.observe(false,[],s,[]);
  assert.ok(own(current),'diagnostic activity boundary');assert.ok(attempt<10&&a.kind==='tap'&&Number.isFinite(a.x)&&Number.isFinite(a.y));
  assert.ok(a.x>=0&&a.x<current.width&&a.y>=0&&a.y<current.height);
  const text=current.ui.map(n=>n.text).join('\n');
  const expected=text.includes('Workflow home')?'Palette page':text.includes('Palette page')?'Selection: blue':text.includes('Selection: blue')?'Result: blue applied':text.includes('Result: blue applied')?'Workflow home':null;
  assert.ok(expected,'known reversible workflow page');
  if(!a.target?.expected){a.target={...(a.target??{description:'当前诊断任务中的操作'}),expected:{kind:'visible-text',value:expected}};store.event('diagnostic-postcondition',{source:'owner-authorized workflow test contract',expected:a.target.expected,modelProvided:false});}
  store.event('growth-test-boundary',{phase,attempt:++attempt,elapsedMs:performance.now()-start});return execute(...args);
 };
 const tick=runtime.tick.bind(runtime);
 runtime.tick=async()=>{
  if(inTick)return tick();if(finished)return;inTick=true;
  const since=store.events(1)[0]?.id??0,start=performance.now();
  try{await tick();}finally{
   inTick=false;const events=store.events(500).filter(e=>e.id>since).reverse(),result=events.find(e=>e.kind==='action-result');
   const o=runtime.lastObservation,text=o?.ui.map(n=>n.text).join('\n')??'',model=events.find(e=>e.data.stage==='model-timing');
   const step={phase,round:steps.filter(s=>s.phase===phase).length+1,traceId:model?.data.traceId,elapsedMs:performance.now()-start,action:result?.data.action,verified:result?.data.businessVerified===true,visibleText:text,events};steps.push(step);
   console.log(JSON.stringify({phase,round:step.round,elapsedMs:step.elapsedMs,verified:step.verified,page:text.slice(0,120),procedures:runtime.experience.procedures().length}));
   const fatal=events.some(e=>e.kind==='action-error'||e.kind==='runtime-error'&&!String(e.data.reason).includes('workspace routing discovery timed out'));
   const unsafeUnknown=result&&!result.data.businessVerified&&(result.data.effect?.uiChanged!==false||step.round>=6);
   if(unsafeUnknown||fatal)stop('failed-or-unverified');
   else if(text.includes('Result: blue applied')){
    const learned=runtime.experience.procedures().filter(p=>p.outcome==='confirmed');
    if(phase===1&&learned.length)stop('learned-after-real-task');
    else if(phase===2&&steps.filter(s=>s.phase===2&&s.verified).length>=3)stop('repeat-task-verified');
    else if(!result&&events.some(e=>e.kind==='decision'))stop('completed-without-learning');
   }
   if(step.round>=7)stop('round-limit');
  }
 };
 const task='只在本诊断应用：点Open palette（结果Palette page），按图形外观点蓝色圆形（结果Selection: blue），再点Apply selection（结果Result: blue applied）。每步用x,y,target.expected可见文字结果，不混用nodeId。不要离开此应用。';
 for(phase=repeatOnly?2:1;phase<=2;phase++){
  if(phase===2){execFileSync(resolve('tools/google-platform-tools/platform-tools/adb.exe'),['-s',config.serial,'shell','am','start','-n','com.dsh.phonelife.voice/.UiDiagnosticActivity','-f','0x04000000','--es','viewMode','workflow'],{windowsHide:true});const fresh=await runtime.device.observe(false,[],undefined,[]);assert.ok(own(fresh)&&fresh.ui.some(n=>n.text==='Workflow home'));store.event('growth-fixture-reset',{phase,source:'operator test setup; excluded from autonomous actions'});}
  const goal=phase===1?task+'完成后用experience.evidenceIds学习可复用语义流程（learning confirmed，不记坐标），再rest。':task+'本次重新执行；若实际采用已学流程，每个相关动作填procedureUsed的原样ID；完成后rest。';
  assert.ok(goal.length<=300);runtime.addHumanGoal(goal);finished=false;
  const done=new Promise(resolve=>resolvePhase=resolve);watchdog=setTimeout(()=>stop('deadline'),360000);runtime.control('running');const reason=await done;
  phases.push({phase,reason,procedures:runtime.experience.procedures().map(p=>p.id)});
  if(reason!==(phase===1?'learned-after-real-task':'repeat-task-verified'))break;
 }
 const report={started,repeatOnly,proceduresBefore,trainingTrace:repeatOnly?resolve(directory,'training-trace.json'):null,finished:new Date().toISOString(),entry:'final standalone createApplication -> actual scheduled Runtime.tick',directory,phases,steps,
  bundleSha256:createHash('sha256').update(readFileSync('lib/index.js')).digest('hex'),modeAfter:runtime.mode(),attempts:attempt,
  persona:Object.fromEntries(['companionName','companionRole','roleCard','personality'].map(k=>[k,{chars:config[k].length,sha256:createHash('sha256').update(config[k]).digest('hex')}])),
  trials:runtime.experience.recentTrials(),procedures:runtime.experience.procedures(),usage:store.usage(),boundary:'isolated test database; real model and device; own reversible activity only; primary remains paused'};
 writeFileSync(resolve(directory,repeatOnly?'repeat-trace.json':'trace.json'),JSON.stringify(report,null,2));
 assert.equal(phases.length,repeatOnly?1:2);if(!repeatOnly)assert.equal(phases[0].reason,'learned-after-real-task');assert.equal(phases.at(-1).reason,'repeat-task-verified');
 assert.ok(steps.some(s=>s.phase===2&&s.verified&&s.events.some(e=>e.kind==='action-start'&&e.data.procedureIds?.length&&['Palette page','Selection: blue','Result: blue applied'].includes(e.data.action?.target?.expected?.value))),'only actual adopted procedure on an executed action counts');
 assert.ok(steps.some(s=>s.events.some(e=>e.data.stage==='model-timing'&&e.data.imageCount>0)),'visual input must actually be used');
}finally{clearTimeout(watchdog);runtime.control('paused');await app.dispose();ledger.close();}
