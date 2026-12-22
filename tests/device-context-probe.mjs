import {homedir} from 'node:os';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';

const directory=resolve(process.argv[2]),output=resolve(process.argv[3]);mkdirSync(directory,{recursive:true});
const source=new DatabaseSync(join(process.env.PHONE_LIFE_HOME||join(homedir(),'.phone-life'),'phone-life.sqlite'),{readOnly:true});
const read=key=>JSON.parse(source.prepare('SELECT value FROM kv WHERE key=?').get(key)?.value??'null');
assert.equal(read('mode'),'paused');const config=read('config'),subscription=read('subscriptionConfig');source.close();
const wire=[],usage=[],spawn=childProcess.spawn;
childProcess.spawn=function(file,...args){
 const child=spawn.call(this,file,...args);
 if(String(file).toLowerCase()===subscription.executablePath.toLowerCase()){
  const write=child.stdin.write.bind(child.stdin);let pending='';
  child.stdin.write=function(chunk,...rest){pending+=String(chunk);let end;while((end=pending.indexOf('\n'))>=0){const line=pending.slice(0,end);pending=pending.slice(end+1);try{const m=JSON.parse(line);if(['thread/start','turn/start'].includes(m.method))wire.push(m);}catch{}}return write(chunk,...rest);};
  let received='';child.stdout.on('data',data=>{received+=data.toString();let end;while((end=received.indexOf('\n'))>=0){const line=received.slice(0,end);received=received.slice(end+1);try{const m=JSON.parse(line);if(m.method==='thread/tokenUsage/updated')usage.push(m);}catch{}}});
 }
 return child;
};syncBuiltinESMExports();
const {createApplication}=await import('../lib/index.js');
const app=createApplication({dataDirectory:directory}),{runtime,store}=app,ledger=new store.constructor((process.env.PHONE_LIFE_HOME||join(homedir(),'.phone-life')));
try{
 store.saveConfig({...config,allowNotificationAwareness:false,allowInternalAudio:false,allowContinuousHearing:false});store.set('subscriptionConfig',subscription);store.set('modelInputAuditEnabled',true);runtime.control('paused');
 const observedFile=resolve('test-results/context-growth-audit/probe-observation.json');
 const observation=existsSync(observedFile)?JSON.parse(readFileSync(observedFile,'utf8')):await runtime.device.observe(true,[],undefined,[]);
 assert.equal(observation.package,'com.dsh.phonelife.voice');if(!existsSync(observedFile))writeFileSync(observedFile,JSON.stringify(observation));
 runtime.addHumanGoal('只根据自有诊断页的当前观察提出一个安全操作计划，本次不执行任何手机动作。');
 const prompt=runtime.prompt(store.config(),observation,null,runtime.experience.context({package:observation.package}));
 const reserve=ledger.reserve(Buffer.byteLength(prompt)+1024,8000,config);let text;
 try{text=await runtime.ask(prompt,store.config(),AbortSignal.timeout(120000));const u=store.usage();ledger.settle(reserve,u.input,u.output,u.unknown===0,config);}catch(e){ledger.settle(reserve,0,0,false,config);throw e;}
 const report={readOnly:true,prompt,wire,usage,reply:text,persona:{companionName:config.companionName,companionRole:config.companionRole,roleCard:config.roleCard,personality:config.personality},
  bundleSha256:createHash('sha256').update(readFileSync('lib/index.js')).digest('hex')};writeFileSync(output,JSON.stringify(report,null,2));console.log(JSON.stringify({promptChars:prompt.length,wireRequests:wire.length,inputTokens:usage.at(-1)?.params.tokenUsage.last.inputTokens}));
 assert.ok(wire.some(m=>m.method==='turn/start'));assert.equal(runtime.mode(),'paused');
}finally{await app.dispose();ledger.close();childProcess.spawn=spawn;syncBuiltinESMExports();}
