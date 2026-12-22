// Owner-approved one-field configuration update. Does not start a runtime or model.
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const directory=process.env.DSH_PHONE_LIFE_DIR||join(homedir(),'.dsh/phone-life');
const readonly=new DatabaseSync(directory+'/phone-life.sqlite',{readOnly:true});
const value=(key:string)=>JSON.parse((readonly.prepare('SELECT value FROM kv WHERE key=?').get(key) as any)?.value??'null');
const mode=value('mode'),reserved=(readonly.prepare('SELECT count(*) n FROM reservations').get() as any).n,inFlight=value('inFlight');readonly.close();
if(mode!=='paused'||reserved!==0||inFlight)throw new Error('Pause Phone Life and finish its current operation before applying a rolecard');
const roleCard=readFileSync('person.md','utf8');if(!roleCard.trim()||roleCard.length>16000)throw new Error('Rolecard must be nonempty and at most 16000 characters');
const installed=process.env.DSH_PHONE_LIFE_PKG||join(homedir(),'.dsh/profiles/desktop/node_modules/dsh-phone-life/src/');
const {Store}=await import(pathToFileURL(installed+'store.ts').href);
const {validateConfig}=await import(pathToFileURL(installed+'types.ts').href);
const store=new Store(directory);
try{
 const before=store.config();const {roleCard:previous,...otherBefore}=before;
 const next=validateConfig({...before,roleCard});const {roleCard:_,...otherNext}=next;
 if(JSON.stringify(otherBefore)!==JSON.stringify(otherNext))throw new Error('Refusing update that changes other configuration');
 const counts=()=>Object.fromEntries(['memories','journal','goals'].map(name=>[name,(store.db.prepare(`SELECT count(*) n FROM ${name}`).get() as any).n]));const countsBefore=counts();
 store.saveConfig(next);const after=store.config();const {roleCard:saved,...otherAfter}=after;
 const report={mode:store.get('mode'),roleCardLength:saved.length,matchesSource:saved===roleCard,otherConfigUnchanged:JSON.stringify(otherBefore)===JSON.stringify(otherAfter),persistentRecordCountsUnchanged:JSON.stringify(countsBefore)===JSON.stringify(counts()),previousRoleCardLength:previous.length,sha256:createHash('sha256').update(saved).digest('hex')};
 if(!report.matchesSource||!report.otherConfigUnchanged||!report.persistentRecordCountsUnchanged)throw new Error('Post-save verification failed');
 store.event('owner-rolecard-updated',{characters:saved.length,sha256:report.sha256,source:'owner-approved ADB adaptation; person.md',otherConfigUnchanged:true});
 writeFileSync('artifacts/adb-rolecard-applied.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}finally{store.close();}
