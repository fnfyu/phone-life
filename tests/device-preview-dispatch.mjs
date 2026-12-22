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

const directory=resolve('test-results/preview-dispatch-live');fs.mkdirSync(directory,{recursive:true});
const sourceHashes=Object.fromEntries(['src/runtime.ts','src/tap-practice.ts','src/model.ts','src/controller.ts','src/screen-geometry.ts','src/experience.ts','src/screen-types.ts','src/types.ts','controller/tap_preview.py','controller/android_controller.py'].map(p=>[p,createHash('sha256').update(fs.readFileSync(p)).digest('hex')]));
if(fs.existsSync('.env'))process.loadEnvFile('.env');
const mainDirectory=(process.env.PHONE_LIFE_HOME||join(homedir(),'.phone-life')),source=new DatabaseSync(mainDirectory+'/phone-life.sqlite',{readOnly:true}),db=new DatabaseSync(':memory:');
assert.equal(JSON.parse(source.prepare('SELECT value FROM kv WHERE key=?').get('mode').value),'paused');
const quote=s=>'"'+s.replaceAll('"','""')+'"',schema=source.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY type DESC").all();
for(const table of schema.filter(s=>s.type==='table')){
 db.exec(table.sql);const rows=source.prepare('SELECT * FROM '+quote(table.name)).all();if(!rows.length)continue;
 const keys=Object.keys(rows[0]),insert=db.prepare('INSERT INTO '+quote(table.name)+' ('+keys.map(quote).join(',')+') VALUES ('+keys.map(()=>'?').join(',')+')');for(const row of rows)insert.run(...keys.map(k=>row[k]));
}
for(const index of schema.filter(s=>s.type==='index'))db.exec(index.sql);source.close();
const store=Object.assign(Object.create(Store.prototype),{db,directory}),config=store.config();
store.set('modelInputAuditEnabled',true);store.set('experienceTrials',[]);store.set('maintenanceDay',new Date().toISOString().slice(0,10));store.set('lastBackup',new Date().toISOString());
const device=new Controller(()=>store.config(),resolve('assets/phone-life-voice-bridge.apk'),mainDirectory+'/assets'),model=new SubscriptionModel(store),runtime=new Runtime(store,device,model);
const ledgerDb=new DatabaseSync(mainDirectory+'/phone-life.sqlite');ledgerDb.exec('PRAGMA busy_timeout=5000');const ledger=Object.assign(Object.create(Store.prototype),{db:ledgerDb,directory:mainDirectory});
const original=model.generate.bind(model),calls=[];
model.generate=async input=>{
 assert.equal(ledger.get('mode'),'paused');const c=ledger.config(),reservation=ledger.reserve(Buffer.byteLength(input.prompt)+16000*((input.screenshot?1:0)+(input.previewCrop?1:0))+1024,input.maxOutputTokens,c);
 const started=performance.now();try{
  const reply=await original(input);ledger.settle(reservation,reply.inputTokens,reply.outputTokens,reply.usageKnown,c);
  calls.push({preview:!!input.previewCrop,inputTokens:reply.inputTokens,outputTokens:reply.outputTokens,cachedInputTokens:reply.cachedInputTokens,elapsedMs:performance.now()-started,reply:reply.text});return reply;
 }catch(error){const u=error.usage;ledger.settle(reservation,u?.inputTokens??0,u?.outputTokens??0,u?.usageKnown===true,c);throw error;}
};

const abort=new AbortController(),signal=AbortSignal.any([abort.signal,AbortSignal.timeout(120000)]);
const guard=setInterval(()=>{if(ledger.get('mode')!=='paused')abort.abort();},200);
try{
 assert.ok(config.serial);
 const baseline=store.events(1)[0]?.id??0;
 execFileSync(config.adbPath,['-s',config.serial,'shell','am','start','-W','-f','0x10018000','-n','com.dsh.phonelife.voice/.UiDiagnosticActivity','--es','viewMode','native'],{windowsHide:true,timeout:15000});
 const before=await device.observe(true,[],signal),initial=Number(before.ui.find(n=>/^Counter: \d+$/.test(n.text)).text.split(': ')[1]);
 device.renderTapPreview=async()=>{throw Object.assign(Error('Injected optional preview renderer failure'),{code:'CONTROLLER_ABORTED'});};
 const result=await runtime.diagnosticStepForUi(true,signal),after=Number(result.observation.ui.find(n=>/^Counter: \d+$/.test(n.text)).text.split(': ')[1]),events=store.events(300).filter(e=>e.id>baseline);
 assert.equal(after,initial+1);assert.equal(events.filter(e=>e.kind==='action-start').length,1);assert.ok(events.some(e=>e.data.stage==='tap-preview'&&e.data.status==='unavailable-use-selected-point'));assert.equal(store.get('experienceTrials')[0].tapPlacement,undefined);
 fs.writeFileSync(resolve(directory,'results.json'),JSON.stringify({scope:'One real configured-model decision and one physical counter click on owned UiDiagnosticActivity with an explicitly injected preview-renderer failure. Primary paused; no external messages, consent click or autonomous life. No confirmed placement is learned from the failure.',sourceHashes,calls,counterBefore:initial,counterAfter:after,phoneActions:1,execution:result.execution,events},null,2));
 console.log(JSON.stringify({passed:true,counterBefore:initial,counterAfter:after,phoneActions:1,calls:calls.map(c=>({ms:c.elapsedMs,input:c.inputTokens,output:c.outputTokens}))}));
}finally{
 clearInterval(guard);await runtime.dispose();model.dispose();device.abort();
 const foreground=execFileSync(config.adbPath,['-s',config.serial,'shell','dumpsys','activity','activities'],{windowsHide:true,timeout:5000}).toString();
 if(ledger.get('mode')==='paused'&&/mResumedActivity:.*UiDiagnosticActivity/.test(foreground))execFileSync(config.adbPath,['-s',config.serial,'shell','input','keyevent','4'],{windowsHide:true,timeout:5000});
 ledgerDb.close();db.close();
}
