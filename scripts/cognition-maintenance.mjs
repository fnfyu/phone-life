import {DatabaseSync,backup} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {mkdirSync,existsSync,cpSync,writeFileSync,realpathSync} from 'node:fs';
import {resolve,join,dirname} from 'node:path';
import assert from 'node:assert/strict';
import {Store,LivedMemory,CognitiveMemory,LocalMemoryEmbeddings,cognitionDefaults} from '../lib/cognition.js';

const args=process.argv.slice(2),options={};
for(let i=0;i<args.length;i++){const k=args[i];if(k==='--preview'||k==='--enable'){if(options.mode)throw Error('Choose exactly one of --preview or --enable');options.mode=k.slice(2);}else if(['--data','--python','--model','--report'].includes(k)&&args[i+1]&&!args[i+1].startsWith('--'))options[k.slice(2)]=args[++i];else throw Error('Usage: --preview|--enable --data <directory> --python <absolute-python> --model <model-directory> [--report <json>]');}
if(!options.mode||!options.data||!options.python||!options.model)throw Error('Explicit mode, data, Python and model paths are required; nothing was changed');
const root=realpathSync(resolve(options.data)),dbFile=join(root,'phone-life.sqlite'),stamp=new Date().toISOString().replace(/[:.]/g,'-');
const canonical=v=>JSON.stringify(v,(_k,value)=>value&&typeof value==='object'&&!Array.isArray(value)?Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]])):value);
const digest=v=>createHash('sha256').update(canonical(v)).digest('hex');
const value=(db,k)=>{const r=db.prepare('SELECT value FROM kv WHERE key=?').get(k);return r?JSON.parse(r.value):undefined;};
const sourceTables=['memories','journal','goals','lived_moments','lived_days','notebook_documents','usage'];
const snapshot=db=>Object.fromEntries(sourceTables.filter(t=>db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t)).map(t=>{const rows=db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all();return [t,{count:rows.length,sha256:digest(rows)}];}));
const readOnly=new DatabaseSync(dbFile,{readOnly:true});let original,before,baseKv;
try{
 if(value(readOnly,'mode')!=='paused'||value(readOnly,'inFlight')||readOnly.prepare('SELECT count(*) n FROM reservations').get().n)throw Error('Companion must be paused with no in-flight action or reservations; no device actions were requested');
 original=value(readOnly,'config');before=snapshot(readOnly);baseKv=readOnly.prepare('SELECT key,value FROM kv').all().filter(r=>r.key!=='config'&&!/^cognitive/.test(r.key)&&!['livedMemoryInitializedV1','livedArchiveMigratedV1','lastNotificationPoll'].includes(r.key));
 mkdirSync(join(root,'backups'),{recursive:true});
 const backupPath=join(root,'backups','pre-cognition-'+options.mode+'-'+stamp+'.sqlite');await backup(readOnly,backupPath);options.backupPath=backupPath;
 const notes=join(root,'notebook');if(existsSync(notes))cpSync(notes,backupPath+'.notebook',{recursive:true,dereference:false});
 if(options.mode==='preview'){const copy=join(root,'backups','cognition-validation-'+stamp);mkdirSync(copy);await backup(readOnly,join(copy,'phone-life.sqlite'));if(existsSync(notes))cpSync(notes,join(copy,'notebook'),{recursive:true,dereference:false});options.target=copy;}else options.target=root;
}finally{readOnly.close();}

let store,memory,candidate;
try{
 store=new Store(options.target);candidate={...cognitionDefaults,...original.cognition,enabled:true,pythonPath:resolve(options.python),modelPath:resolve(options.model)};
 store.saveConfig({...original,cognition:candidate});new LivedMemory(store);
 const embedding=new LocalMemoryEmbeddings({pythonPath:candidate.pythonPath,modelPath:candidate.modelPath});
 memory=new CognitiveMemory(store,embedding,()=>store.config().cognition);
 let status;let batches=0;
 do{status=await memory.index();batches++;if(status.lastError)throw Error(status.lastError);if(batches>=256&&status.counts.pending)throw Error('Local index batch limit reached; no phone was started');}while(status.counts.pending);
 // A complete cached index does not start its lazy worker. Verify a real
 // local query even on idempotent activation; no user text is used here.
 await embedding.embed(['local cognition health check'],undefined,'query');status=memory.status();
 assert.equal(status.embedding.state,'ready','real model handshake must succeed');assert.equal(status.embedding.localOnly,true);
 const after=snapshot(store.db);assert.deepEqual(after,before,'original source records must be byte-for-byte logically unchanged');
 for(const r of baseKv)assert.equal(digest(store.get(r.key)),digest(JSON.parse(r.value)),'existing state must not change: '+r.key);
 const saved=store.get('config');for(const k of Object.keys(original).filter(k=>k!=='cognition'))assert.equal(digest(saved[k]),digest(original[k]),'unrelated setting must not change: '+k);
 assert.equal(store.get('mode'),'paused');assert.equal(store.get('inFlight')??null,null);
 assert.equal(Object.values(store.db.prepare('PRAGMA quick_check').get())[0],'ok');assert.equal(store.db.prepare('PRAGMA foreign_key_check').all().length,0);
 const report={ok:true,mode:options.mode,at:new Date().toISOString(),backupPath:options.backupPath,target:options.target,sourceRecordsUnchanged:true,unrelatedSettingsUnchanged:true,phoneActions:0,hostedModelCalls:0,companionMode:'paused',batches,embedding:status.embedding,counts:status.counts,sourceTables:after};
 if(options.report){const reportPath=resolve(options.report);mkdirSync(dirname(reportPath),{recursive:true});writeFileSync(reportPath,JSON.stringify(report,null,2),'utf8');}
 console.log(JSON.stringify(report,null,2));
}catch(error){
 if(store&&options.mode==='enable'){const current=store.get('config');if(candidate&&canonical(current.cognition)===canonical(candidate)){if(original.cognition===undefined)delete current.cognition;else current.cognition=original.cognition;store.set('config',current);}}
 throw error;
}finally{memory?.close();store?.close();}
