import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {ExecutionProgress,type BlockedMethod} from '../src/execution-progress.js';
import {Store} from '../src/store.js';
import type {Action,Observation} from '../src/types.js';
const screen=(pkg='com.example.reader',text='阅读'):Observation=>({serial:'FIXTURE',connected:true,package:pkg,battery:90,temperature:25,width:1080,height:1920,ui:[{id:'open',text,description:'',resourceId:'reader:open',className:'Button',package:pkg,bounds:[100,100,300,300],clickable:true,editable:false,password:false}],observedAt:new Date().toISOString(),fingerprint:'page-'+text});
const tap={kind:'tap',nodeId:'open'} as Action;
function fixture(){const directory=mkdtempSync(join(tmpdir(),'phone-shelving-'));const store=new Store(directory);return {store,ep:new ExecutionProgress(store),directory,close(){store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));assert.ok(directory.includes('phone-shelving-'));rmSync(directory,{recursive:true,force:true});}};}
// Attempts are seeded through the real describe() so package/page/target/strategy keys match
// exactly what assess() will recompute from the same observation.
const seed=(f:{store:Store;ep:ExecutionProgress},count:number,reasonPrefix='原地再点')=>{const o=screen();const method=f.ep.describe(tap,o,'legacy');
 f.store.set('executionAttempts',Array.from({length:count},(_,i)=>({id:'attempt-'+reasonPrefix+i,event:i+1,at:new Date(Date.now()+i).toISOString(),updatedAt:'',goalId:null,goalTitle:'测试',reason:reasonPrefix+i,actionKind:'tap',method,stage:'ACKNOWLEDGED_OUTCOME_UNKNOWN',commandAcknowledged:true,dispatched:true,goalAchieved:false as const,progress:'unknown',sensitiveRepeat:false,payloadHash:'h'})));};

test('two fresh failures shelf a method with cumulative count, future retryAt and non-permanent wording',()=>{
 const f=fixture();try{seed(f,2);const v=f.ep.assess(tap,screen(),'legacy');
  assert.equal(v.allowed,false);assert.ok(!v.halt,'shelving must never trigger the old self-pause halt');
  const block=f.ep.blockedMethods()[0] as BlockedMethod;
  assert.ok(Date.parse(block.retryAt!)>Date.now()+29*60000&&Date.parse(block.retryAt!)<=Date.now()+31*60000,'first shelf ≈30 minutes: '+block.retryAt);
  assert.equal(block.failCount,2);assert.match(block.reason,/搁/);assert.match(block.reason,/不是永久封死/);assert.match(block.reason,/累计2次/);
  assert.equal(f.ep.assess(tap,screen(),'legacy').allowed,false,'within the shelf window the method stays refused');
  const other={...screen(),ui:[{...screen().ui[0],text:'另一页',id:'x'}],fingerprint:'other'};
  assert.equal(f.ep.assess({kind:'tap',nodeId:'x'} as Action,other,'legacy').allowed,true,'a genuinely different method is not collateral damage');
 }finally{f.close();}
});

test('an expired shelf reopens one trial round; a second shelf is longer and the count accumulates',()=>{
 const f=fixture();try{seed(f,2);assert.equal(f.ep.assess(tap,screen(),'legacy').allowed,false);
  const shelf=f.store.get<BlockedMethod[]>('executionBlockedMethods')!;f.store.set('executionBlockedMethods',[{...shelf[0],retryAt:new Date(Date.now()-1000).toISOString()}]);
  assert.equal(f.ep.assess(tap,screen(),'legacy').allowed,true,'expired shelf must allow a fresh trial round');
  // Post-reopen attempts: two new no-progress rounds past the reopen stamp.
  const o=screen();const method=f.ep.describe(tap,o,'legacy');const now=()=>new Date().toISOString();
  const first={...method,id:'reopen-1'};const mk=(id:string,at:string)=>({id,event:99,at,updatedAt:'',goalId:null,goalTitle:'测试',reason:'重开后还是不行'+id,actionKind:'tap',method,stage:'ACKNOWLEDGED_OUTCOME_UNKNOWN',commandAcknowledged:true,dispatched:true,goalAchieved:false as const,progress:'unknown',sensitiveRepeat:false,payloadHash:'h'});
  f.store.set('executionAttempts',[mk('r1',now()),...(f.store.get<any[]>('executionAttempts')??[])]);
  assert.equal(f.ep.assess(tap,o,'legacy').allowed,true,'a single post-reopen failure is not yet a shelved round');
  f.store.set('executionAttempts',[mk('r2',now()),...f.store.get<any[]>('executionAttempts')!.slice(0,199)]);
  const second=f.ep.assess(tap,o,'legacy');assert.equal(second.allowed,false);
  const next=f.ep.blockedMethods()[0] as BlockedMethod;assert.equal(next.failCount,4,'cumulative across reopen rounds');
  assert.ok(Date.parse(next.retryAt!)-Date.now()>2*3600000-60000&&Date.parse(next.retryAt!)-Date.now()<=2*3600000+60000,'second shelf ≈2 hours: '+next.retryAt);
  assert.match(next.reason,/累计4次/);assert.ok(first.id);
  // Legacy hard blocks (no retryAt at all) are also reopened once, never silently kept.
  const legacy=f.store.get<BlockedMethod[]>('executionBlockedMethods')!.map(b=>({...b,retryAt:undefined}));f.store.set('executionBlockedMethods',legacy);
  assert.equal(f.ep.assess(tap,o,'legacy').allowed,true,'pre-expiry-format hard blocks migrate to one fresh round');
 }finally{f.close();}
});
