import {join} from 'node:path';
import {homedir} from 'node:os';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
async function rpc(method,payload={}){
 const response=await fetch('http://127.0.0.1:19878/api/'+method,{method:'POST',headers:{'X-Phone-Life':'1','Content-Type':'application/json'},body:JSON.stringify(payload)});
 return response.json();
}
assert.equal((await rpc('state')).value.mode,'paused');
const started=new Date().toISOString(),start=performance.now();
const response=await rpc('diagnostic-step',{confirmation:true});
const elapsedMs=performance.now()-start;
const state=await rpc('state');
const db=new DatabaseSync(join(process.env.PHONE_LIFE_HOME||join(homedir(),'.phone-life'),'phone-life.sqlite'),{readOnly:true});
const rows=db.prepare('SELECT id,at,kind,data FROM events WHERE at>=? ORDER BY id').all(started).map(r=>({...r,data:JSON.parse(r.data)}));
db.close();
const decision=rows.find(e=>e.data.stage==='diagnostic-model-decision');
const traceId=decision?.data.traceId??rows.find(e=>e.data.stage==='Runtime.screenOperation')?.data.traceId;
const events=rows.filter(e=>e.data.traceId===traceId),usage=events.filter(e=>e.data.stage==='model-usage');
const report={started,finished:new Date().toISOString(),elapsedMs,traceId,bundleSha256:createHash('sha256').update(readFileSync('lib/cli.js')).digest('hex'),
 modeAfter:state.value.mode,response:{...response,...response.value?{value:{...response.value,observation:undefined}}:{}},events,
 modelCalls:usage.length,modelCostCny:usage.some(e=>e.data.costCny==null)?null:usage.reduce((sum,e)=>sum+e.data.costCny,0)};
writeFileSync('test-results/execution-model-diagnostic.json',JSON.stringify(report,null,2));
console.log(JSON.stringify({elapsedMs,traceId,mode:state.value.mode,response:report.response,usage:usage.map(e=>e.data)},null,2));
assert.equal(response.ok,true);assert.equal(state.value.mode,'paused');assert.equal(usage.length,1);
assert.equal(response.value.execution.stage,'VERIFIED');assert.equal(response.value.execution.transport,'adb');
assert.equal(events.filter(e=>e.kind==='action-start').length,1);
