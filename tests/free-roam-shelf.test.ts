import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {ExecutionProgress,type BlockedMethod} from '../src/execution-progress.js';
import {Store} from '../src/store.js';
import {defaultConfig,type Action,Observation} from '../src/types.js';
const screen=(text='阅读'):Observation=>({serial:'FIXTURE',connected:true,package:'com.tencent.mm',battery:90,temperature:25,width:1080,height:2408,ui:[{id:'open',text,description:'',resourceId:'reader:open',className:'Button',package:'com.tencent.mm',bounds:[100,100,300,300],clickable:true,editable:false,password:false}],observedAt:new Date().toISOString(),fingerprint:'page-'+text});
const tap={kind:'tap',nodeId:'open'} as Action;
function fixture(freeRoam:boolean){
 const directory=mkdtempSync(join(tmpdir(),'phone-free-shelf-'));const store=new Store(directory);
 store.saveConfig({...defaultConfig,serial:'FIXTURE',freeRoam});
 return {store,ep:new ExecutionProgress(store),directory,close(){store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));rmSync(directory,{recursive:true,force:true});}};
}
const seed=(f:{store:Store;ep:ExecutionProgress},count:number)=>{const o=screen();const method=f.ep.describe(tap,o,'legacy');
 f.store.set('executionAttempts',Array.from({length:count},(_,i)=>({id:'attempt-'+i,event:i+1,at:new Date(Date.now()+i).toISOString(),updatedAt:'',goalId:null,goalTitle:'测试',reason:'原地再点'+i,actionKind:'tap',method,stage:'ACKNOWLEDGED_OUTCOME_UNKNOWN',commandAcknowledged:true,dispatched:true,goalAchieved:false as const,progress:'unknown',sensitiveRepeat:false,payloadHash:'h'})));};

test('free life skips the shelf entirely: same dead method stays dispatchable forever',()=>{
 const f=fixture(true);try{seed(f,6);
  for(let round=0;round<4;round++)assert.equal(f.ep.assess(tap,screen(),'legacy').allowed,true,'round '+round);
  assert.equal(f.ep.blockedMethods().length,0,'nothing is ever shelved in free life');
  assert.equal(f.store.events(20).some(e=>e.kind==='execution-capability-gap'),false,'no capability-gap events');
  assert.deepEqual(f.ep.freeContext().blockedMethods,[]);assert.match(f.ep.freeContext().interpretation,/自由生活模式/);
 }finally{f.close();}
});

test('normal life keeps the shelf exactly as before',()=>{
 const f=fixture(false);try{seed(f,2);const v=f.ep.assess(tap,screen(),'legacy');
  assert.equal(v.allowed,false,'two no-progress attempts still shelf outside free life');
  assert.ok((f.ep.blockedMethods()[0] as BlockedMethod).retryAt);
 }finally{f.close();}
});
