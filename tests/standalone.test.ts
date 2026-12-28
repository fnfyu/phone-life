import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server.js';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';

async function launchCli(port:string,data:string){
  const cli=spawn(process.execPath,['lib/cli.js','--port',port,'--data',data],{windowsHide:true,timeout:8000});
  let output='';cli.stdout.on('data',chunk=>output+=chunk);cli.stderr.on('data',chunk=>output+=chunk);
  const code=await new Promise<number|null>((resolve,reject)=>{cli.once('error',reject);cli.once('exit',resolve);});
  return {code,output};
}

test('repeated CLI launch reuses the same data without changing the running instance',async()=>{
  const data=mkdtempSync(join(tmpdir(),'phone-life-repeat-'));
  const service=await startServer({port:0,dataDirectory:data});
  try{
    service.app.store.set('notificationAuthorized',true);
    const {code,output}=await launchCli(new URL(service.url).port,data);
    assert.equal(code,0,output);
    assert.match(output,/已在运行/);
    assert.equal(service.app.store.get('notificationAuthorized'),true,'the duplicate must not open or modify the active database');
    assert.equal((await fetch(service.url)).status,200);
  }finally{await service.close();rmSync(data,{recursive:true,force:true});}
});

test('occupied Phone Life port refuses a different data directory without creating it',async()=>{
  const data=mkdtempSync(join(tmpdir(),'phone-life-port-data-'));
  const service=await startServer({port:0,dataDirectory:data});
  try{
    const different=join(data,'different');
    const {code,output}=await launchCli(new URL(service.url).port,different);
    assert.equal(code,1,output);assert.match(output,/其他数据目录/);
    assert.equal(existsSync(different),false);
    assert.equal((await fetch(service.url)).status,200);
  }finally{await service.close();rmSync(data,{recursive:true,force:true});}
});

test('a foreign service on the port is not reused as Phone Life',async()=>{
  const data=mkdtempSync(join(tmpdir(),'phone-life-port-foreign-'));
  const server=createServer((_request,response)=>{response.setHeader('Content-Type','application/json');response.end('{"ok":true}');});
  try{
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const address=server.address();assert.ok(address&&typeof address!=='string');
    const unused=join(data,'unused');
    const {code,output}=await launchCli(String(address.port),unused);
    assert.equal(code,1,output);assert.match(output,/已被其他程序占用/);
    assert.equal(existsSync(unused),false);
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));rmSync(data,{recursive:true,force:true});}
});

test('subscription status retains editable configuration when the saved executable disappears',async()=>{
 const data=mkdtempSync(join(tmpdir(),'phone-life-stale-codex-'));
 const service=await startServer({port:0,dataDirectory:data});
 const config={enabled:true,executablePath:join(data,'old-version','codex.exe')};
 try{
  service.app.store.set('subscriptionConfig',config);
  const post=async(method:string,payload:unknown={})=>(await fetch(service.url+'/api/'+method,{method:'POST',headers:{'content-type':'application/json','x-phone-life':'1'},body:JSON.stringify(payload)})).json();
  const status=await post('subscription-status');
  assert.equal(status.ok,true);
  assert.deepEqual(status.value.config,config);
  assert.equal(status.value.signedIn,false);
  assert.match(status.value.error,/Codex 程序路径已失效/);
  assert.equal((await post('models')).ok,false,'model discovery must still expose the connection failure');
  assert.equal((await post('state')).ok,true);
  assert.equal((await post('config')).ok,true);
  assert.equal((await post('save-subscription-config',{...config,enabled:false})).ok,true,'a broken connection can be disabled without a replacement executable');
  const disabled=await post('subscription-status');
  assert.equal(disabled.value.config.enabled,false);
  assert.equal(disabled.value.error,undefined);
  assert.deepEqual((await post('models')).value,[]);
 }finally{await service.close();rmSync(data,{recursive:true,force:true});}
});

test('standalone GUI and persistent RPCs work without a harness, device or model service',async()=>{
  const data=mkdtempSync(join(tmpdir(),'phone-life-standalone-'));
  let service=await startServer({port:0,dataDirectory:data});
  const post=async(method:string,payload:unknown={})=>{
    const r=await fetch(service.url+'/api/'+method,{method:'POST',headers:{'content-type':'application/json','x-phone-life':'1'},body:JSON.stringify(payload)});
    assert.equal(r.status,200);return r.json();
  };
  try{
    const healthRes = await fetch(service.url + '/health');
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), { ok: true, ready: true });
    assert.equal(
      (await fetch(service.url + '/health', { headers: { origin: 'https://example.com' } })).status,
      403,
    );
    assert.match(await (await fetch(service.url)).text(),/Phone Life/);
    const bundle=await (await fetch(service.url+'/app.js')).text();
    assert.ok(bundle.length>10000);assert.doesNotMatch(bundle,/__ModuleLoader__|@deepseek-ai/);
    assert.equal((await post('state')).value.mode,'stopped');
    const doc=await post('doctor');
    assert.equal(doc.ok,true);
    assert.equal(doc.value.ready,false);
    assert.ok(doc.value.items.some((i:any)=>i.id==='model'&&i.status==='missing'));
    assert.deepEqual((await post('models')).value,[]);
    for(const method of ['people','journal','assets-list','life-plans','memories'])assert.equal((await post(method)).ok,true,method);
    const c=(await post('config')).value;
    c.companionName='独立伙伴';assert.equal((await post('save-config',c)).ok,true);
    const saved=await post('save-provider-config',[{id:'local',name:'本机模型',endpoint:'http://127.0.0.1:12345/v1',model:'fixture',supportsImages:true,apiKeyEnv:'',timeoutMs:1000,apiKey:'test-secret-not-real'}]);
    assert.equal(saved.ok,true);assert.equal(saved.value[0].hasApiKey,true);assert.doesNotMatch(JSON.stringify(saved),/test-secret-not-real/);
    assert.equal((await post('models')).value[0].provider,'local');
    assert.deepEqual((await post('config')).value.models.planning,{provider:'local',model:'fixture'});
    assert.equal((await post('save-provider-config',[{id:'broken'}])).ok,false);
    assert.equal((await post('provider-config')).value.length,1,'invalid save leaves saved connections intact');
    const raw=await fetch(service.url+'/api/state',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});assert.equal(raw.status,403);
    const cross=await fetch(service.url+'/api/state',{method:'POST',headers:{'content-type':'application/json','x-phone-life':'1',origin:'https://example.com'},body:'{}'});assert.equal(cross.status,403);
    assert.equal((await fetch(service.url+'/api/state')).status,404);
    await service.close();
    service=await startServer({port:0,dataDirectory:data});
    assert.equal((await post('config')).value.companionName,'独立伙伴');
    assert.equal((await post('provider-config')).value[0].hasApiKey,true);
    assert.equal((await post('state')).value.mode,'paused');
    const pkg=JSON.parse(readFileSync('package.json','utf8'));
    assert.equal(pkg.peerDependencies,undefined);assert.equal(pkg.dsh,undefined);
    assert.doesNotMatch(JSON.stringify(pkg.dependencies),/@deepseek-ai/);
  }finally{await service.close();rmSync(data,{recursive:true,force:true});}
});


test('config RPC fills legacy defaults and preserves saved capability settings',async()=>{
 const data=mkdtempSync(join(tmpdir(),'phone-life-config-contract-'));
 const service=await startServer({port:0,dataDirectory:data});
 const post=async(method:string,payload:unknown={})=>{
  const response=await fetch(service.url+'/api/'+method,{method:'POST',headers:{'content-type':'application/json','x-phone-life':'1'},body:JSON.stringify(payload)});
  const result=await response.json();assert.equal(result.ok,true,JSON.stringify(result));return result.value;
 };
 try{
  const defaults=await post('config');
  const legacy={...defaults};
  for(const field of ['allowContinuousHearing','allowAttachmentReading','maxRestSeconds','socialQuietHours','socialCooldownSeconds','socialHourlyLimit','perception','cognition'])delete legacy[field];
  service.app.store.set('config',legacy);
  assert.deepEqual(await post('config'),defaults,'legacy settings are normalized by the server');
  const custom={...defaults,maxRestSeconds:300,socialCooldownSeconds:90,socialHourlyLimit:7,allowContinuousHearing:true};
  const saved=await post('save-config',custom);
  assert.deepEqual(saved,custom);assert.deepEqual(await post('config'),custom);
 }finally{await service.close();rmSync(data,{recursive:true,force:true});}
});

test('rejected configuration saves pause activity without replacing persisted settings',async()=>{
 const data=mkdtempSync(join(tmpdir(),'phone-life-rejected-settings-'));
 const service=await startServer({port:0,dataDirectory:data});
 const post=async(method:string,payload:unknown={})=>{
  const response=await fetch(service.url+'/api/'+method,{method:'POST',headers:{'content-type':'application/json','x-phone-life':'1'},body:JSON.stringify(payload)});
  return response.json();
 };
 try{
  const before=(await post('config')).value;
  assert.equal((await post('control',{mode:'takeover'})).ok,true);
  const rejected=await post('save-config',{...before,maxRestSeconds:-1});
  assert.equal(rejected.ok,false);
  assert.equal((await post('state')).value.mode,'paused');
  assert.deepEqual((await post('config')).value,before);
 }finally{await service.close();rmSync(data,{recursive:true,force:true});}
});

test('vision settings RPC preserves its response shape, pause behavior and input validation',async()=>{
 const data=mkdtempSync(join(tmpdir(),'phone-life-vision-settings-'));
 const service=await startServer({port:0,dataDirectory:data});
 const post=async(method:string,payload:unknown={})=>{
  const response=await fetch(service.url+'/api/'+method,{method:'POST',headers:{'content-type':'application/json','x-phone-life':'1'},body:JSON.stringify(payload)});
  return response.json();
 };
 try{
  const initial=await post('vision-config');
  assert.equal(initial.ok,true);assert.equal(initial.value.capability,'unknown');
  const config={...initial.value.config,enabled:false,model:'saved-model',timeoutMs:2000};
  assert.equal((await post('control',{mode:'takeover'})).ok,true);
  assert.deepEqual(await post('save-vision-config',config),{ok:true,value:{configured:false,capability:'unknown'}});
  assert.equal((await post('state')).value.mode,'paused');
  assert.deepEqual((await post('vision-config')).value,{config,capability:'unknown'});
  assert.equal((await post('control',{mode:'takeover'})).ok,true);
  const rejected=await post('save-vision-config',{...config,enabled:'true'});
  assert.equal(rejected.ok,false);assert.match(rejected.error.message,/视觉配置无效/);
  assert.equal((await post('state')).value.mode,'paused');
  assert.deepEqual((await post('vision-config')).value.config,config);
 }finally{await service.close();rmSync(data,{recursive:true,force:true});}
});

test('invalid provider and subscription saves pause without replacing their saved configurations',async()=>{
 const data=mkdtempSync(join(tmpdir(),'phone-life-model-save-failure-'));
 const service=await startServer({port:0,dataDirectory:data});
 const post=async(method:string,payload:unknown={})=>{
  const response=await fetch(service.url+'/api/'+method,{method:'POST',headers:{'content-type':'application/json','x-phone-life':'1'},body:JSON.stringify(payload)});
  return response.json();
 };
 try{
  const providers=(await post('provider-config')).value;
  const subscription=(await post('subscription-status')).value.config;
  for(const [method,payload] of [['save-provider-config',[{id:'invalid'}]],['save-subscription-config',{enabled:'invalid'}]] as const){
   assert.equal((await post('control',{mode:'takeover'})).ok,true);
   const result=await post(method,payload);assert.equal(result.ok,false);assert.equal(typeof result.error.message,'string');
   assert.equal((await post('state')).value.mode,'paused');
  }
  assert.deepEqual((await post('provider-config')).value,providers);
  assert.deepEqual((await post('subscription-status')).value.config,subscription);
 }finally{await service.close();rmSync(data,{recursive:true,force:true});}
});

test('bridge permission and installation failures return errors after pausing the runtime',async()=>{
 const data=mkdtempSync(join(tmpdir(),'phone-life-bridge-paused-'));
 const service=await startServer({port:0,dataDirectory:data});
 const post=async(method:string,payload:unknown={})=>{
  const response=await fetch(service.url+'/api/'+method,{method:'POST',headers:{'content-type':'application/json','x-phone-life':'1'},body:JSON.stringify(payload)});
  return response.json();
 };
 const device=service.app.runtime.device as import('../src/controller.js').Controller;
 device.bridgeSettings=async()=>{throw Error('fixture permission failure');};
 device.installPhoneBridge=async()=>{throw Error('fixture installation failure');};
 device.installVoiceBridge=async()=>{throw Error('fixture installation failure');};
 try{
  service.app.store.saveConfig({...service.app.store.config(),allowVoice:true});
  for(const [method,payload] of [['bridge-settings',{page:'notifications'}],['bridge-settings',{page:'capture'}],['install-phone-bridge',{}],['install-voice-bridge',{}]] as const){
   assert.equal((await post('control',{mode:'takeover'})).ok,true);
   const result=await post(method,payload);assert.equal(result.ok,false);assert.match(result.error.message,/fixture/);
   assert.equal((await post('state')).value.mode,'paused');
  }
 }finally{await service.close();rmSync(data,{recursive:true,force:true});}
});

test('saving a different device clears cached and persisted frames, including switching back',async()=>{
 const data=mkdtempSync(join(tmpdir(),'phone-life-device-cache-'));const service=await startServer({port:0,dataDirectory:data});
 const device=service.app.runtime.device as import('../src/controller.js').Controller;device.bridgeConfigure=async()=>({});
 const post=async(method:string,payload:unknown={})=>{const response=await fetch(service.url+'/api/'+method,{method:'POST',headers:{'content-type':'application/json','x-phone-life':'1'},body:JSON.stringify(payload)});return response.json();};
 try{
  const config=service.app.store.saveConfig({...service.app.store.config(),serial:'old-device'});
  const frame={serial:'old-device',connected:true,package:'com.example.reader',battery:90,temperature:25,width:400,height:800,observedAt:new Date().toISOString(),fingerprint:'same',ui:[],screenshot:'private'};
  service.app.runtime.lastObservation=frame;service.app.store.set('lastDeviceStatus',frame);
  assert.equal((await post('save-config',{...config,serial:'new-device'})).ok,true);assert.equal((await post('latest-observation')).value,null);assert.equal((await post('state')).value.observation,null);
  assert.equal((await post('save-config',config)).ok,true);assert.equal((await post('latest-observation')).value,null);assert.equal((await post('state')).value.observation,null);
  device.observe=async()=>{throw Error('manual validation must run before observation');};
  assert.equal((await post('control',{mode:'takeover'})).ok,true);
  for(const binding of [{},{serial:'new-device',observedAt:new Date().toISOString()},{serial:'old-device',observedAt:new Date(0).toISOString()}]){
   const rejected=await post('manual-action',{action:{kind:'key',key:'back'},fingerprint:'same',...binding});assert.equal(rejected.ok,false);assert.match(rejected.error.message,/当前设备或已过期/);
  }
 }finally{await service.close();rmSync(data,{recursive:true,force:true});}
});

test('RPC dispatch rejects unknown and inherited object method names',async()=>{
 const data=mkdtempSync(join(tmpdir(),'phone-life-rpc-dispatch-'));const service=await startServer({port:0,dataDirectory:data});
 try{
  for(const method of ['toString','constructor','__proto__','not-a-phone-life-method']){
   const result=await service.app.rpc(method,{},new AbortController().signal);
   assert.equal(result.ok,false,method);
  }
 }finally{await service.close();rmSync(data,{recursive:true,force:true});}
});

test('split domain handlers retain plan, notebook and private asset behavior through the application RPC',async()=>{
 const data=mkdtempSync(join(tmpdir(),'phone-life-domain-rpc-'));const service=await startServer({port:0,dataDirectory:data});
 const call=async(method:string,payload:unknown={})=>{const response=await service.app.rpc(method,payload,new AbortController().signal);assert.equal(response.ok,true,JSON.stringify(response));return response.value as any;};
 try{
  const plan=await call('save-life-plan',{title:'继续阅读',nextStep:'读下一节',why:'已有兴趣'});
  assert.ok((await call('life-plans')).some((item:any)=>item.id===plan.id));
  await call('cancel-life-plan',{id:plan.id});assert.equal((await call('life-plans')).find((item:any)=>item.id===plan.id).status,'cancelled');
  const note=await call('notebook-save',{path:'user/rpc.md',content:'# 人工笔记\n\n保持原文'});
  assert.equal((await call('notebook-read',{path:note.path})).content,'# 人工笔记\n\n保持原文');
  const conflict=await service.app.rpc('notebook-save',{path:note.path,content:'错误覆盖',expectedRevision:'stale'},new AbortController().signal);assert.equal(conflict.ok,false);
  assert.equal((await call('notebook-read',{path:note.path})).content,'# 人工笔记\n\n保持原文');
  const asset=service.app.runtime.assets.createText('私有原件','仅保存在本机',[]);
  assert.ok((await call('assets-list')).some((item:any)=>item.id===asset.id));
  await call('assets-note',{id:asset.id,note:'已核对来源'});assert.equal((await call('assets-list')).find((item:any)=>item.id===asset.id).note,'已核对来源');
  const denied=await service.app.rpc('assets-upload',{title:'未授权',filename:'note.txt',data:'dGVzdA==',kind:'file'},new AbortController().signal);assert.equal(denied.ok,false);
 }finally{await service.close();rmSync(data,{recursive:true,force:true});}
});

test('agy subscription status stays editable when saved executable disappears and invalid saves pause without overwriting',async()=>{
 const data=mkdtempSync(join(tmpdir(),'phone-life-agy-rpc-'));const service=await startServer({port:0,dataDirectory:data});
 try{
  const initial=await service.app.rpc('agy-status',undefined,new AbortController().signal);
  assert.equal(initial.ok,true);
  assert.equal((initial.value as any).config.enabled,false);
  service.app.store.set('agySubscriptionConfig',{enabled:true,executablePath:join(data,'missing','agy.exe')});
  const missing=await service.app.rpc('agy-status',undefined,new AbortController().signal);
  assert.equal(missing.ok,true);
  assert.equal((missing.value as any).config.enabled,true);
  assert.equal((missing.value as any).signedIn,false);
  assert.match((missing.value as any).error,/失效|重新选择/);
  const rejected=await service.app.rpc('save-agy-config',{enabled:true,executablePath:'relative/agy.exe'},new AbortController().signal);
  assert.equal(rejected.ok,false);
  assert.equal((service.app.store.get('agySubscriptionConfig') as any).executablePath,join(data,'missing','agy.exe'));
 }finally{await service.close();rmSync(data,{recursive:true,force:true});}
});

test('a broken subscription executable does not block catalog discovery for other healthy providers',async()=>{
 const data=mkdtempSync(join(tmpdir(),'phone-life-catalog-iso-'));const service=await startServer({port:0,dataDirectory:data});
 try{
  service.app.store.set('subscriptionConfig',{enabled:true,executablePath:join(data,'missing','codex.exe')});
  const saved=await service.app.rpc('save-provider-config',[{id:'p1',name:'Gemini API',endpoint:'https://generativelanguage.googleapis.com/v1beta/openai',model:'gemini-2.5-flash',apiKeyEnv:'GEMINI_API_KEY',supportsImages:true,timeoutMs:60000}],new AbortController().signal);
  assert.equal(saved.ok,true);
  const models=await service.app.rpc('models',undefined,new AbortController().signal);
  assert.equal(models.ok,true,JSON.stringify(models));
  assert.ok((models.value as any[]).some((m)=>m.provider==='p1'&&m.model==='gemini-2.5-flash'));
 }finally{await service.close();rmSync(data,{recursive:true,force:true});}
});
