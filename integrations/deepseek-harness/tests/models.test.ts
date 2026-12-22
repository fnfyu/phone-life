import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { inflateSync } from 'node:zlib';
import { VisionModel, type VisionConfig } from '../src/vision-model.js';
import { NotificationAnchor } from '../src/notification-anchor.js';

const ENV='PHONE_LIFE_TEST_FIXTURE_KEY';
function fixtureColors(url:string):string {
 const png=Buffer.from(url.split(',')[1],'base64'); let offset=8;const idat:Buffer[]=[];
 while(offset<png.length){const size=png.readUInt32BE(offset),name=png.subarray(offset+4,offset+8).toString();if(name==='IDAT')idat.push(png.subarray(offset+8,offset+8+size));offset+=size+12;}
 const raw=inflateSync(Buffer.concat(idat));const names:Record<string,string>={'255,0,0':'RED','0,255,0':'GREEN','0,0,255':'BLUE','255,255,0':'YELLOW','255,0,255':'MAGENTA','0,255,255':'CYAN'};
 return [0,128].flatMap(y=>[0,128,256].map(x=>{const p=y*(384*3+1)+1+x*3;return names[[raw[p],raw[p+1],raw[p+2]].join(',')];})).join(',');
}
async function fixture(handler:(body:any)=>any){
 const requests:any[]=[];
 const server=createServer(async(req,res)=>{
  const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(Buffer.from(chunk));
  const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString()):undefined;requests.push({url:req.url,body});
  res.setHeader('Content-Type','application/json');
  if(req.url==='/v1/models')res.end(JSON.stringify({data:[{id:'fixture-vision'}]}));
  else res.end(JSON.stringify(handler(body)));
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();assert.ok(address&&typeof address!=='string');
 const config:VisionConfig={enabled:true,endpoint:`http://127.0.0.1:${address.port}/v1`,model:'fixture-vision',apiKeyEnv:ENV,timeoutMs:2000};
 return {server,requests,config,close:()=>new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()))};
}
function completion(text:string){return {choices:[{message:{content:text},finish_reason:'stop'}],usage:{prompt_tokens:17,completion_tokens:8}};}
test('vision only permits HTTPS or exact loopback HTTP; never accepts embedded credentials',()=>{
 for(const endpoint of ['http://example.com/v1','http://localhost/v1','https://u:p@example.com/v1','https://example.com/v1?key=x','https://example.com/v1#x']){
  const model=new VisionModel(()=>({enabled:true,endpoint,model:'x',apiKeyEnv:ENV}));assert.equal(model.configured(),false);
 }
 assert.equal(new VisionModel(()=>({enabled:true,endpoint:'https://example.com/v1',model:'x',apiKeyEnv:ENV})).configured(),true);
 assert.equal(new VisionModel(()=>null).configured(),false);
});
test('unknown catalog does not imply vision: explicit protocol-fixture probe required',async()=>{
 // Local protocol fixtures are not claims that any external model passed vision.
 process.env[ENV]='synthetic-test-only';
 const f=await fixture(body=>completion(fixtureColors(body.messages[0].content[1].image_url.url)));
 try{
  let config=f.config;const model=new VisionModel(()=>config);
  const catalog=await model.catalog();assert.equal(catalog[0].vision,'unknown');assert.equal(model.capability(),'unknown');
  await assert.rejects(model.generate({prompt:'test',screenshot:'invalid',maxOutputTokens:50,signal:new AbortController().signal}),{code:'VISION_PROBE_REQUIRED'});
  assert.equal(f.requests.length,1,'generate must not implicitly send probe');
  const probe=await model.probe(new AbortController().signal);assert.equal(probe.ok,true);assert.equal(probe.inputTokens,17);assert.equal(probe.outputTokens,8);assert.equal(probe.usageKnown,true);assert.equal(model.capability(),'supported');
  const probeImage=f.requests[1].body.messages[0].content[1].image_url.url;
  const result=await model.generate({prompt:'describe',screenshot:probeImage,maxOutputTokens:50,signal:new AbortController().signal});assert.equal(result.usageKnown,true);
  config={...config,model:'changed'};assert.equal(model.capability(),'unknown');
  await assert.rejects(model.generate({prompt:'x',screenshot:probeImage,maxOutputTokens:50,signal:new AbortController().signal}),{code:'VISION_PROBE_REQUIRED'});
 }finally{await f.close();delete process.env[ENV];}
});
test('probe mismatch does not authorize screenshot generation and keeps known usage',async()=>{
 process.env[ENV]='synthetic-test-only';const f=await fixture(()=>completion('NOT A VISUAL ANSWER'));
 try{const model=new VisionModel(()=>f.config);const result=await model.probe(new AbortController().signal);assert.equal(result.ok,false);assert.equal(result.usageKnown,true);assert.equal(model.capability(),'unknown');}
 finally{await f.close();delete process.env[ENV];}
});
test('missing ENV reference and already-aborted requests never reach endpoint',async()=>{
 delete process.env[ENV];const f=await fixture(()=>completion('x'));
 try{const model=new VisionModel(()=>f.config);await assert.rejects(model.catalog(),{code:'MISSING_CREDENTIAL'});
  const controller=new AbortController();controller.abort(new Error('fixture cancellation'));await assert.rejects(model.probe(controller.signal),/fixture cancellation/);assert.equal(f.requests.length,0);
 }finally{await f.close();}
});
test('notification owner is inert until explicit enable; only scoped WeChat tool allowed',async()=>{
 let creates=0,disposed=0,wakes=0;const restrictions:any[]=[];let guard:((exec:any)=>string|undefined)|undefined;let preStep:any;let mode='';
 const agent:any={session:{header:{id:'fixture-session'}},followup:()=>wakes++,steer:()=>wakes++};
 const tools={presentAs:(value:string)=>{mode=value;},restrict:(value:any)=>restrictions.push(value),guard:(value:any)=>{guard=value;},get:(name:string)=>name==='send_wechat'?{}:undefined};
 const agentCtx:any={get:(name:string)=>name==='tools'?tools:undefined,on:(name:string,fn:any)=>{if(name==='agent/pre-step')preStep=fn;}};agent.ctx=agentCtx;
 const ctx:any={get:(name:string)=>name==='agents'?{create:async(options:any)=>{creates++;assert.equal(options.meta.cwd,'D:\\fixture');options.setup(agentCtx,agent);return {agent,dispose:async()=>{disposed++;}};}}:undefined};
 const owner=NotificationAnchor.create(ctx,'D:\\fixture');assert.equal(creates,0);assert.equal(owner.currentAgent(),undefined);
 await owner.enable();assert.equal(creates,1);assert.equal(owner.currentAgent(),agent);assert.equal(mode,'native');assert.deepEqual(restrictions,[{allow:['send_wechat']}]);assert.equal(guard?.({name:'send_wechat'}),undefined);assert.ok(guard?.({name:'pwsh'}));assert.deepEqual(await preStep(),{kind:'reject'});assert.equal(wakes,0);
 await owner.enable();assert.equal(creates,1);await owner.dispose();assert.equal(disposed,1);assert.equal(owner.currentAgent(),undefined);await assert.rejects(owner.enable(),/已释放/);assert.equal(wakes,0);
});
test('notification setup failure is surfaced rather than fake authorization',async()=>{
 let creates=0;const ctx:any={get:()=>({create:async(options:any)=>{creates++;options.setup({get:()=>undefined},{});}})};
 const owner=NotificationAnchor.create(ctx,'D:\\fixture');await assert.rejects(owner.enable(),/tools/);assert.equal(owner.currentAgent(),undefined);assert.equal(creates,1);await owner.dispose();
});
