// Read-only live-config / offline transport diagnostic; never calls a real model or phone.
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {homedir,tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
const root=process.env.DSH_PHONE_LIFE_PKG||join(homedir(),'.dsh/profiles/desktop/node_modules/dsh-phone-life');
const {Runtime}=await import(pathToFileURL(join(root,'src/runtime.ts')).href);
const {Store}=await import(pathToFileURL(join(root,'src/store.ts')).href);
const {HostModel}=await import(pathToFileURL(join(root,'src/host-model.ts')).href);
const db=new DatabaseSync(join(process.env.DSH_PHONE_LIFE_DIR||join(homedir(),'.dsh/phone-life'),'phone-life.sqlite'),{readOnly:true});
const c=JSON.parse((db.prepare('SELECT value FROM kv WHERE key=?').get('config') as any).value);db.close();
const directory=mkdtempSync(join(tmpdir(),'phone-rolecard-check-'));const store=new Store(directory);store.config=()=>c;
const denied=async()=>{throw Error('No phone or real model access permitted');};
const runtime=new Runtime(store,{status:denied,observe:denied,execute:denied,abort(){}},{catalog:()=>[],resolve:()=>null,generate:denied});
try{
 const observation={serial:c.serial,connected:true,package:'com.example.reader',battery:90,temperature:25,width:1080,height:1920,ui:[],observedAt:new Date().toISOString(),fingerprint:'offline-rolecard-check'};
 const prompt=runtime.prompt(c,observation,null);let request:any;
 const llm={listProviders:()=>[{id:'fixture'}],listModels:async()=>[{id:'text',inputModalities:['text']}],resolveModelInfo:async()=>({id:'text',inputModalities:['text']}),stream:async function*(value:any){request=value;yield {type:'text-delta',index:0,text:'{"reason":"offline check","outcome":"rest"}'};yield {type:'usage',usage:{inputTokens:1,outputTokens:1}};yield {type:'finish',reason:{kind:'stop'}};}};
 await new HostModel({get:(key:string)=>key==='llm'?llm:undefined}).generate({selection:{provider:'fixture',model:'text'},prompt,maxOutputTokens:100,signal:new AbortController().signal,jsonOnly:true});
 const text=request.messages[0].content[0].text;
 const report={roleCardLength:c.roleCard.length,below16000:c.roleCard.length<=16000,completeCardInRuntimePrompt:prompt.includes('用户角色卡：'+c.roleCard),hostRequestTextUnchanged:text===prompt,completeCardInHostRequest:text.includes(c.roleCard),hasFinalSection:text.includes(c.roleCard.slice(-120)),personalityAlsoIncluded:text.includes('风格补充：'+c.personality),nativeToolsAvailable:request.tools.length,networkOrPhoneAccess:false};
 console.log(JSON.stringify(report,null,2));if(!report.completeCardInRuntimePrompt||!report.hostRequestTextUnchanged||!report.completeCardInHostRequest)throw Error('Rolecard projection mismatch');
}finally{
 await runtime.dispose();store.close();
 if(dirname(resolve(directory))!==resolve(tmpdir())||!directory.includes('phone-rolecard-check-'))throw Error('Unexpected temporary directory');
 rmSync(directory,{recursive:true,force:true});
}
