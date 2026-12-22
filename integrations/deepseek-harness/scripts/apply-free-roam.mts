// Owner-approved one-field capability update (freeRoam). Does not start a runtime or model.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const directory=process.env.DSH_PHONE_LIFE_DIR||join(homedir(),'.dsh/phone-life');
const readonly=new DatabaseSync(directory+'/phone-life.sqlite',{readOnly:true});
const value=(key:string)=>JSON.parse((readonly.prepare('SELECT value FROM kv WHERE key=?').get(key) as any)?.value??'null');
const mode=value('mode'),reserved=(readonly.prepare('SELECT count(*) n FROM reservations').get() as any).n,inFlight=value('inFlight');readonly.close();
if(mode!=='paused'||reserved!==0||inFlight)throw new Error('Pause Phone Life and finish its current operation before changing freeRoam');
const installed=process.env.DSH_PHONE_LIFE_PKG||join(homedir(),'.dsh/profiles/desktop/node_modules/dsh-phone-life/src/');
const {Store}=await import(pathToFileURL(installed+'store.ts').href);
const {validateConfig}=await import(pathToFileURL(installed+'types.ts').href);
const store=new Store(directory);
try{
 const before=store.config();
 const {freeRoam:previous,...otherBefore}=before;
 const next=validateConfig({...before,freeRoam:true});const {freeRoam:_,...otherNext}=next;
 if(JSON.stringify(otherBefore)!==JSON.stringify(otherNext))throw new Error('Refusing update that changes other configuration');
 const counts=()=>Object.fromEntries(['memories','journal','goals'].map(name=>[name,(store.db.prepare(`SELECT count(*) n FROM ${name}`).get() as any).n]));const countsBefore=counts();
 store.saveConfig(next);const after=store.config();
 const report={mode:store.get('mode'),freeRoam:after.freeRoam,previous,otherConfigUnchanged:JSON.stringify({...otherBefore})===JSON.stringify({...otherNext}),persistentRecordCountsUnchanged:JSON.stringify(countsBefore)===JSON.stringify(counts()),configSha256:createHash('sha256').update(JSON.stringify(after)).digest('hex')};
 if(report.freeRoam!==true||report.otherConfigUnchanged!==true||report.persistentRecordCountsUnchanged!==true)throw new Error('Post-save verification failed');
 store.event('owner-free-roam-enabled',{from:previous,to:true,source:'owner explicit command in session: 全部政策去掉，副作用由主人承担',otherConfigUnchanged:true});
 console.log(JSON.stringify(report,null,2));
}finally{store.close();}
