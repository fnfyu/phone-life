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

const directory=resolve('test-results/tap-preview-live');fs.mkdirSync(directory,{recursive:true});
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
const rounds=[];
try{
 assert.ok(config.serial);
 execFileSync(config.adbPath,['-s',config.serial,'shell','am','start','-W','-n','com.dsh.phonelife.voice/.UiDiagnosticActivity'],{windowsHide:true,timeout:15000});
 const before=await device.observe(true,[],AbortSignal.timeout(30000));assert.match(before.screen?.activity??'',/UiDiagnosticActivity$/);
 const button=before.ui.find(n=>n.text.toUpperCase()==='INCREMENT COUNTER');assert.ok(button);
 const preview=await device.renderTapPreview(before,{x:Math.floor((button.bounds[0]+button.bounds[2])/2),y:Math.floor((button.bounds[1]+button.bounds[3])/2)},AbortSignal.timeout(15000));
 for(const [name,data]of [['before.png',before.screenshot],['marked.png',preview.png],['detail.png',preview.detail]])fs.writeFileSync(resolve(directory,name),Buffer.from(data,'base64'));
 for(let i=1;i<=4;i++){
  assert.equal(ledger.get('mode'),'paused');const baseline=store.events(1)[0]?.id??0,started=performance.now(),result=await runtime.diagnosticStepForUi(true,AbortSignal.timeout(120000));
  const events=store.events(400).filter(e=>e.id>baseline),action=events.find(e=>e.kind==='action-start');
  const trial=action?store.get('experienceTrials')?.find(t=>events.some(e=>e.id===t.resultEventId&&e.kind==='action-result'&&e.data.event===action.id)):undefined;
  rounds.push({round:i,elapsedMs:performance.now()-started,mode:runtime.mode(),counter:result.observation?.ui.find(n=>/^Counter: \d+$/.test(n.text))?.text,executed:!!action,verifiedUi:trial?.businessEvidence?.verified===true,trialEventId:trial?.eventId,resultEventId:trial?.resultEventId,events});
  fs.writeFileSync(resolve(directory,'results.json'),JSON.stringify({scope:'Four bounded production-source diagnostic steps on the owned counter screen. Primary remains paused; real phone clicks only on INCREMENT COUNTER. Isolated experience store; actual model usage charged to primary ledger.',sourceHashes,perception:config.perception,calls,rounds},null,2));
  console.log(JSON.stringify({round:i,elapsedMs:rounds.at(-1).elapsedMs,counter:rounds.at(-1).counter,executed:!!action,verifiedUi:rounds.at(-1).verifiedUi,preview:events.filter(e=>e.data.stage==='tap-preview').map(e=>e.data.status)}));
  assert.ok(action,'diagnostic tap must actually dispatch');assert.equal(rounds.at(-1).verifiedUi,true,'actual counter increment must be independently read back');
 }
 assert.equal(rounds[3].events.some(e=>e.data.status==='skipped-familiar'),true,'fourth real successful repetition should use familiarity');
 console.log('Real model + physical counter + familiarity verification passed.');
}catch(error){
 fs.writeFileSync(resolve(directory,'failure-'+Date.now()+'.json'),JSON.stringify({error:String(error),calls,rounds,events:store.events(300),phoneActions:store.events(300).filter(e=>e.kind==='action-start')},null,2));throw error;
}finally{
 await runtime.dispose();model.dispose();device.abort('Bounded preview diagnostic completed');ledgerDb.close();db.close();
}
