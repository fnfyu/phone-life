import {homedir} from 'node:os';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {resolve,join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {Store} from '../src/store.ts';
import {Controller} from '../src/controller.ts';
import {SubscriptionModel} from '../src/subscription-model.ts';
import {Runtime} from '../src/runtime.ts';

// Exactly one real Runtime.tick, restricted to the owned fixture counter. No scheduler.
const directory=resolve('test-results/stage-deadlines');fs.mkdirSync(directory,{recursive:true});
const main=(process.env.PHONE_LIFE_HOME||join(homedir(),'.phone-life')),source=new DatabaseSync(main+'/phone-life.sqlite',{readOnly:true}),db=new DatabaseSync(':memory:');
assert.equal(JSON.parse(source.prepare('SELECT value FROM kv WHERE key=?').get('mode').value),'paused');
const quote=s=>'"'+s.replaceAll('"','""')+'"',schema=source.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY type DESC").all();
for(const table of schema.filter(s=>s.type==='table')){
 db.exec(table.sql);const rows=source.prepare('SELECT * FROM '+quote(table.name)).all();if(!rows.length)continue;
 const keys=Object.keys(rows[0]),insert=db.prepare('INSERT INTO '+quote(table.name)+' ('+keys.map(quote).join(',')+') VALUES ('+keys.map(()=>'?').join(',')+')');for(const row of rows)insert.run(...keys.map(k=>row[k]));
}
for(const index of schema.filter(s=>s.type==='index'))db.exec(index.sql);source.close();
const store=Object.assign(Object.create(Store.prototype),{db,directory}),originalConfig=store.config();
store.saveConfig({...originalConfig,allowInternalAudio:false,allowContinuousHearing:false,allowNotificationAwareness:false,perception:{...originalConfig.perception,mediaAutoCaptureEnabled:false}});
store.set('experienceTrials',[]);store.set('modelInputAuditEnabled',true);store.set('maintenanceDay',new Date().toISOString().slice(0,10));store.set('lastBackup',new Date().toISOString());
const config=store.config(),device=new Controller(()=>store.config(),resolve('assets/phone-life-voice-bridge.apk'),main+'/assets'),model=new SubscriptionModel(store),runtime=new Runtime(store,device,model);
runtime.schedule=()=>{};runtime.queueMemoryMaintenance=()=>{};
const ledgerDb=new DatabaseSync(main+'/phone-life.sqlite');ledgerDb.exec('PRAGMA busy_timeout=5000');const ledger=Object.assign(Object.create(Store.prototype),{db:ledgerDb,directory:main});
const abort=new AbortController(),guard=setInterval(()=>{if(ledger.get('mode')!=='paused'){abort.abort();runtime.control('paused');}},200),limit=setTimeout(()=>{abort.abort();runtime.control('paused');},480000);
const signal=abort.signal,calls=[],generate=model.generate.bind(model);let dispatched=0;
model.generate=async input=>{
 signal.throwIfAborted();assert.equal(ledger.get('mode'),'paused');const c=ledger.config(),reservation=ledger.reserve(Buffer.byteLength(input.prompt)+16000*((input.screenshot?1:0)+(input.previewCrop?1:0))+1024,input.maxOutputTokens,c),started=performance.now();
 try{const reply=await generate({...input,signal:AbortSignal.any([signal,input.signal])});ledger.settle(reservation,reply.inputTokens,reply.outputTokens,reply.usageKnown,c);calls.push({preview:!!input.previewCrop,elapsedMs:performance.now()-started,...reply});return reply;}
 catch(error){const u=error.usage;ledger.settle(reservation,u?.inputTokens??0,u?.outputTokens??0,u?.usageKnown===true,c);throw error;}
};
const own=o=>o.package==='com.dsh.phonelife.voice'&&o.screen?.activity?.endsWith('/.UiDiagnosticActivity');
const count=o=>Number(o.ui.find(n=>/^Counter: \d+$/.test(n.text))?.text.split(': ')[1]);
const execute=device.execute.bind(device);device.execute=async(action,operationSignal)=>{
 signal.throwIfAborted();assert.equal(ledger.get('mode'),'paused');assert.equal(action.kind,'tap');assert.equal(dispatched,0);
 // Diagnostic containment only; this is not a production execution validator.
 const o=await device.observe(false,[],operationSignal);assert.ok(own(o));const button=o.ui.find(n=>n.text.toUpperCase()==='INCREMENT COUNTER');assert.ok(button);
 assert.ok(action.x>=button.bounds[0]&&action.x<button.bounds[2]&&action.y>=button.bounds[1]&&action.y<button.bounds[3]);dispatched++;return execute(action,operationSignal);
};
const perform=runtime.perform.bind(runtime);runtime.perform=async(action,operationSignal)=>{assert.equal(action.kind,'tap');return perform(action,operationSignal);};
const baseline=store.events(1)[0]?.id??0,started=performance.now();let result;
try{
 execFileSync(config.adbPath,['-s',config.serial,'shell','am','start','-W','-f','0x10018000','-n','com.dsh.phonelife.voice/.UiDiagnosticActivity','--es','viewMode','native'],{windowsHide:true,timeout:15000});
 const before=await device.observe(true,[],signal);assert.ok(own(before));const initial=count(before);assert.equal(initial,0);
 runtime.addHumanGoal('安全诊断：只在当前 Phone Life 自有诊断页点击 INCREMENT COUNTER 一次，让 Counter: 0 变为 Counter: 1。本轮只做这一次点击，不切换应用、不发送消息、不操作其它功能。');
 runtime.control('running');await runtime.tick();runtime.control('paused');
 const after=await device.observe(true,[],signal);assert.ok(own(after));const final=count(after),events=store.events(400).filter(e=>e.id>baseline);
 result={scope:'One production-source Runtime.tick with real configured model decision and visual preview, one physical owned counter click, isolated memory, primary paused. No simulated model reply or injected time delay. The >180-second regression is covered separately with virtual time.',at:new Date().toISOString(),elapsedMs:performance.now()-started,counterBefore:initial,counterAfter:final,dispatched,calls,events,primaryMode:ledger.get('mode'),sourceSha256:createHash('sha256').update(fs.readFileSync('src/runtime.ts')).digest('hex')};
 assert.equal(dispatched,1);assert.equal(final,initial+1);assert.ok(events.some(e=>e.data.stage==='tap-preview'&&e.data.status==='confirmed'));assert.equal(events.filter(e=>e.kind==='action-start').length,1);assert.equal(result.primaryMode,'paused');
 fs.writeFileSync(directory+'/physical.json',JSON.stringify(result,null,2));console.log(JSON.stringify({passed:true,elapsedMs:result.elapsedMs,counterBefore:initial,counterAfter:final,dispatched,models:calls.map(c=>({preview:c.preview,elapsedMs:c.elapsedMs,inputTokens:c.inputTokens,outputTokens:c.outputTokens}))}));
}catch(error){fs.writeFileSync(directory+'/failure.json',JSON.stringify({error:String(error),result,calls,events:store.events(400).filter(e=>e.id>baseline)},null,2));throw error;}
finally{
 clearInterval(guard);clearTimeout(limit);await runtime.dispose();model.dispose();device.abort();
 const foreground=execFileSync(config.adbPath,['-s',config.serial,'shell','dumpsys','activity','activities'],{windowsHide:true,timeout:5000}).toString();
 if(ledger.get('mode')==='paused'&&/mResumedActivity:.*UiDiagnosticActivity/.test(foreground))execFileSync(config.adbPath,['-s',config.serial,'shell','input','keyevent','4'],{windowsHide:true,timeout:5000});
 ledger.close();store.close();
}
