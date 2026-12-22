import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {Store} from '../src/store.js';
import {Continuity} from '../src/continuity.js';
function fixture(){const directory=mkdtempSync(join(tmpdir(),'phone-plan-proposal-'));const store=new Store(directory);return {store,plans:new Continuity(store),close(){store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));assert.ok(directory.includes('phone-plan-proposal-'));rmSync(directory,{recursive:true,force:true});}};}

test('context retains paused intentions as optional original records and excludes ended plans',()=>{
 const f=fixture();try{const paused=f.plans.save({title:'旧兴趣',nextStep:'以后再看',status:'paused'}),active=f.plans.save({title:'现在想做',nextStep:'看看',status:'active'});f.plans.save({title:'已放弃',nextStep:'不再做',status:'cancelled'});f.plans.save({title:'已完成',nextStep:'做过了',status:'completed'});
  assert.deepEqual(f.plans.context(),[active,paused]);assert.equal(f.plans.plans().find(p=>p.id===paused.id)?.status,'paused');
 }finally{f.close();}
});

test('autonomous complete unknown ID creates a fresh server identity; human save remains strict',()=>{
 const f=fixture();try{
  assert.throws(()=>f.plans.save({id:'made-up',title:'留待明天',nextStep:'继续看'}),/计划不存在/);
  const result=f.plans.applyProposal({id:'made-up',title:'留待明天',nextStep:'继续看'});
  assert.equal(result.status,'applied');if(result.status!=='applied')return;
  assert.notEqual(result.plan.id,'made-up');assert.equal(result.plan.source,'autonomous');assert.equal(result.created,true);assert.equal(f.plans.plans().length,1);
  assert.equal(f.store.journalEntries().length,0,'intentions are not diary experiences');
 }finally{f.close();}
});

test('partial invalid autonomous proposals are recorded and rejected without throwing or changing plans',()=>{
 const f=fixture();try{
  for(const proposal of [{id:'unknown',status:'active'},null,[],{title:'x',nextStep:'y',dueAt:'tomorrow-ish'},{title:'x'.repeat(241),nextStep:'y'}]){
   const result=f.plans.applyProposal(proposal);assert.equal(result.status,'rejected');
  }
  assert.equal(f.plans.plans().length,0);assert.equal(f.store.events(30).filter(e=>e.kind==='life-plan-proposal-rejected').length,5);
 }finally{f.close();}
});

test('pre-model revision snapshots preserve a human cancellation and terminal plans never reopen implicitly',()=>{
 const f=fixture();try{
  const plan=f.plans.save({title:'明天看看长文',nextStep:'继续阅读'});const expectedRevisions=new Map([[plan.id,JSON.stringify(plan)]]);
  f.plans.save({id:plan.id,status:'cancelled'});
  assert.equal(f.plans.applyProposal({id:plan.id,status:'active'},{expectedRevisions}).status,'stale');
  assert.equal(f.plans.applyProposal({id:plan.id,status:'active'}).status,'stale');
  assert.equal(f.plans.plans()[0].status,'cancelled');
  assert.ok(f.store.events(30).some(e=>e.kind==='stale-life-plan-skipped'));
 }finally{f.close();}
});
