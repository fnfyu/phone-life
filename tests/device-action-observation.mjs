import {homedir} from 'node:os';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {resolve,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {Store} from '../src/store.ts';
import {Controller} from '../src/controller.ts';
import {Runtime} from '../src/runtime.ts';
import {traced} from '../src/execution-trace.ts';

const directory=resolve('test-results/action-issue-live');fs.mkdirSync(directory,{recursive:true});
const primary=new DatabaseSync(join(process.env.PHONE_LIFE_HOME||join(homedir(),'.phone-life'),'phone-life.sqlite'),{readOnly:true});
const get=key=>JSON.parse(primary.prepare('SELECT value FROM kv WHERE key=?').get(key).value);
assert.equal(get('mode'),'paused');const controlId=primary.prepare("SELECT MAX(id) id FROM events WHERE kind='runtime-control'").get().id;
const db=new DatabaseSync(':memory:');for(const row of primary.prepare("SELECT sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY type DESC").all())db.exec(row.sql);
const store=Object.assign(Object.create(Store.prototype),{db,directory}),config=get('config');
assert.ok(config.serial);store.saveConfig({...config,allowInternalAudio:false});store.set('mode','paused');
const device=new Controller(()=>store.config()),runtime=new Runtime(store,device,{catalog:()=>[],resolve:()=>null,visionReady:()=>false,generate:async()=>{throw Error('No model invocation authorized in this dispatch/logging diagnostic');}});
const abort=new AbortController(),signal=AbortSignal.any([abort.signal,AbortSignal.timeout(60000)]);
const guard=setInterval(()=>{if(get('mode')!=='paused'||primary.prepare("SELECT MAX(id) id FROM events WHERE kind='runtime-control'").get().id!==controlId)abort.abort(Error('Primary control changed'));},200);
const hash=path=>createHash('sha256').update(fs.readFileSync(path)).digest('hex');
const sourceHashes=Object.fromEntries(['src/runtime.ts','src/store.ts','src/lived-memory.ts','src/controller.ts'].map(path=>[path,hash(path)]));
let result;
try{
 await traced(store,'action-observation-hardware-diagnostic',async()=>{
  execFileSync(config.adbPath,['-s',config.serial,'shell','am','start','-W','-f','0x10018000','-n','com.dsh.phonelife.voice/.UiDiagnosticActivity','--es','viewMode','native'],{windowsHide:true,timeout:15000});
  const observe=device.observe.bind(device),before=await observe(true,[],signal);
  assert.match(before.screen?.activity??'',/UiDiagnosticActivity$/);
  const button=before.ui.find(n=>n.text.toUpperCase()==='INCREMENT COUNTER');assert.ok(button);
  const counter=o=>Number(o.ui.find(n=>/^Counter: \d+$/.test(n.text))?.text.split(': ')[1]);
  const initial=counter(before);assert.ok(Number.isInteger(initial));runtime.lastObservation=before;
  let injected=false;device.observe=async(...args)=>{if(!injected){injected=true;throw Object.assign(Error('Diagnostic injection: foreground changed during post-action observation'),{code:'SCREEN_CHANGED'});}return observe(...args);};
  const action={kind:'tap',x:Math.floor((button.bounds[0]+button.bounds[2])/2),y:Math.floor((button.bounds[1]+button.bounds[3])/2)};
  await assert.rejects(runtime.execute(action,signal,runtime.epoch,null,undefined,undefined,'paused'),{code:'SCREEN_CHANGED'});
  const events=store.events(100),receipt=events.find(e=>e.kind==='command-acknowledged'),deferred=events.find(e=>e.kind==='action-verification-deferred');
  assert.ok(receipt);assert.ok(deferred);assert.equal(deferred.data.phase,'post-observation');assert.equal(events.some(e=>e.kind==='action-error'),false);assert.equal(events.filter(e=>e.kind==='action-start').length,1);
  const after=await runtime.screenObservation(true,store.config(),signal);assert.equal(counter(after),initial+1);
  const moment=runtime.livedMemory.sourceMoments(['action:'+receipt.data.event])[0];assert.equal(moment.commandAcknowledged,true);assert.ok(moment.after);
  for(const[name,o]of [['before',before],['after',after]])if(o.screenshot)fs.writeFileSync(resolve(directory,name+'.png'),Buffer.from(o.screenshot,'base64'));
  result={scope:'One real counter tap on owned UiDiagnosticActivity; one explicitly injected post-action SCREEN_CHANGED; fresh physical counter readback. No model calls, external messages or autonomous life. Diagnostic memory is isolated; primary remains paused.',sourceHashes,primaryMode:get('mode'),counterBefore:initial,counterAfter:counter(after),phoneActions:1,faultInjection:{code:'SCREEN_CHANGED',phase:'post-observation',synthetic:true},receipt,deferred,memory:{stage:moment.stage,commandAcknowledged:moment.commandAcknowledged,after:moment.after},events};
 });
 result.events=store.events(200);result.completed=true;fs.writeFileSync(resolve(directory,'results.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({completed:true,primaryMode:result.primaryMode,counterBefore:result.counterBefore,counterAfter:result.counterAfter,phoneActions:result.phoneActions,classification:result.deferred.kind,traceId:result.receipt.data.traceId}));
}finally{clearInterval(guard);await runtime.dispose();device.abort();db.close();primary.close();}
