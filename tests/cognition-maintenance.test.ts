import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';import {join,resolve,basename,dirname} from 'node:path';import {tmpdir} from 'node:os';import {pathToFileURL} from 'node:url';import {spawnSync} from 'node:child_process';import {createRequire} from 'node:module';
import {Store} from '../src/store.js';import {LivedMemory} from '../src/lived-memory.js';
const require=createRequire(import.meta.url);

test('maintenance tolerates only notification heartbeat changes and warms an already complete index',()=>{
 const root=mkdtempSync(join(tmpdir(),'cognition-cli-fixture-')),data=join(root,'data');mkdirSync(join(root,'scripts'));mkdirSync(join(root,'lib'));writeFileSync(join(root,'package.json'),'{"type":"module"}');
 writeFileSync(join(root,'scripts','cognition-maintenance.mjs'),readFileSync('scripts/cognition-maintenance.mjs','utf8'));
 const moduleUrl=(name:string)=>pathToFileURL(resolve('src',name)).href;
 // Real Store, source archive and cognitive module; only local inference is a
 // deterministic fixture. It simulates the live host's concurrent heartbeat.
 writeFileSync(join(root,'lib','cognition.js'),`export {Store} from ${JSON.stringify(moduleUrl('store.ts'))};
 export {LivedMemory} from ${JSON.stringify(moduleUrl('lived-memory.ts'))};
 export {CognitiveMemory} from ${JSON.stringify(moduleUrl('cognitive-memory.ts'))};
 export {cognitionDefaults} from ${JSON.stringify(moduleUrl('cognitive-types.ts'))};
 import {DatabaseSync} from 'node:sqlite';import {join} from 'node:path';
 export class LocalMemoryEmbeddings {modelKey='fixture-local@1';dimensions=1;state='cold';
 async embed(texts){const dir=process.argv[process.argv.indexOf('--data')+1];const db=new DatabaseSync(join(dir,'phone-life.sqlite'));const key=process.env.COGNITION_TEST_MUTATE_DURABLE==='1'?'durableFixture':'lastNotificationPoll';db.prepare('INSERT OR REPLACE INTO kv VALUES(?,?)').run(key,JSON.stringify({at:Date.now()}));db.close();this.state='ready';return texts.map(()=>[1]);}
 status(){return {state:this.state,modelKey:this.modelKey,dimensions:1,localOnly:true};}close(){} }
 `);
 try{
  const store=new Store(data);new LivedMemory(store);store.set('mode','paused');store.set('lastNotificationPoll',{at:0});store.set('durableFixture','unchanged');store.remember('semantic','Synthetic source only',.5,.5,'fixture');store.close();
  const invoke=(durable=false)=>spawnSync(process.execPath,['--import',pathToFileURL(require.resolve('tsx')).href,join(root,'scripts','cognition-maintenance.mjs'),'--enable','--data',data,'--python',join(root,'fixture-python'),'--model',join(root,'fixture-model')],{encoding:'utf8',cwd:process.cwd(),env:{...process.env,...durable?{COGNITION_TEST_MUTATE_DURABLE:'1'}:{}}});
  const first=invoke();assert.equal(first.status,0,first.stderr);assert.equal(JSON.parse(first.stdout).sourceRecordsUnchanged,true);
  const repeated=invoke();assert.equal(repeated.status,0,repeated.stderr);const report=JSON.parse(repeated.stdout);assert.equal(report.embedding.state,'ready');assert.equal(report.counts.pending,0);
  const corrupted=invoke(true);assert.notEqual(corrupted.status,0);assert.match(corrupted.stderr,/durableFixture/,'durable state must still be protected');
 }finally{assert.equal(dirname(resolve(root)),resolve(tmpdir()));assert.ok(basename(root).startsWith('cognition-cli-fixture-'));rmSync(root,{recursive:true,force:true});}
});
