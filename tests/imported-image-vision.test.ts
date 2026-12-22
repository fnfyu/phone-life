import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync,deflateSync } from 'node:zlib';
import { VisionModel,type VisionConfig,type VisionInput } from '../src/vision-model.js';
const ENV='PHONE_LIFE_IMPORTED_IMAGE_TEST_KEY';
function crc32(data:Buffer){let c=0xffffffff;for(const b of data){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;}
function part(name:string,data:Buffer){const type=Buffer.from(name),len=Buffer.alloc(4),crc=Buffer.alloc(4);len.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([type,data])));return Buffer.concat([len,type,data,crc]);}
const header=Buffer.alloc(13);header.writeUInt32BE(2);header.writeUInt32BE(1,4);header[8]=8;header[9]=2;
const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),part('IHDR',header),part('IDAT',deflateSync(Buffer.from([0,255,0,0,0,0,255]))),part('IEND',Buffer.alloc(0))]).toString('base64');
const config:VisionConfig={enabled:true,endpoint:'https://offline.invalid/v1',model:'explicit-owner-vision',apiKeyEnv:ENV,timeoutMs:1000};
function colors(body:any){const user=body.messages.find((m:any)=>m.role==='user');const image=user.content.find((p:any)=>p.type==='image_url');const data=Buffer.from(image.image_url.url.split(',')[1],'base64');const idat:Buffer[]=[];for(let offset=8;offset<data.length;){const n=data.readUInt32BE(offset);if(data.subarray(offset+4,offset+8).toString()==='IDAT')idat.push(data.subarray(offset+8,offset+8+n));offset+=n+12;}const raw=inflateSync(Buffer.concat(idat));const names:Record<string,string>={'255,0,0':'RED','0,255,0':'GREEN','0,0,255':'BLUE','255,255,0':'YELLOW','255,0,255':'MAGENTA','0,255,255':'CYAN'};return[0,128].flatMap(y=>[0,128,256].map(x=>{const p=y*(384*3+1)+1+x*3;return names[[raw[p],raw[p+1],raw[p+2]].join(',')];})).join(',');}
const completion=(text:string)=>({choices:[{message:{content:text},finish_reason:'stop'}],usage:{prompt_tokens:19,completion_tokens:7}});
function input(extra:Partial<VisionInput>={}):VisionInput{return{prompt:'Inspect the imported page',attachmentImages:[{ref:'content:fixture:page-1',label:'原件第一页',png}],maxOutputTokens:90,signal:new AbortController().signal,...extra};}

test('explicit standalone endpoint receives attachment-only PNG with original provenance, not a fake phone/video frame',async t=>{
 const prior=process.env[ENV];process.env[ENV]='synthetic-offline-only';const requests:any[]=[];
 t.mock.method(globalThis,'fetch',async(url:unknown,options?:RequestInit)=>{assert.equal(String(url),'https://offline.invalid/v1/chat/completions');const body=JSON.parse(String(options?.body));requests.push(body);return new Response(JSON.stringify(completion(requests.length===1?colors(body):'{"answer":"read original"}')),{headers:{'Content-Type':'application/json'}});});
 try{
  const model=new VisionModel(()=>config);assert.equal((await model.probe(new AbortController().signal)).ok,true);
  const result=await model.generate(input({jsonOnly:true}));assert.equal(requests.length,2);const body=requests[1],parts=body.messages.find((m:any)=>m.role==='user').content;
  const images=parts.filter((p:any)=>p.type==='image_url');assert.equal(images.length,1);assert.equal(images[0].image_url.url,'data:image/png;base64,'+png);
  const label=parts.find((p:any)=>p.type==='text'&&p.text.includes('source=imported-original'));assert.ok(label);assert.match(label.text,/phoneActionable=false/);assert.doesNotMatch(label.text,/时序|离散.*帧|视频帧/);assert.ok(!parts.some((p:any)=>p.type==='text'&&p.text.includes('source=current-phone-screen')));
  assert.equal(body.model,config.model);assert.deepEqual(body.tools,[]);assert.ok(body.messages.some((m:any)=>m.role==='system'&&/JSON/.test(m.content)));assert.equal(body.jsonOnly,undefined);assert.equal(body.response_format,undefined);
  assert.deepEqual({input:result.inputTokens,output:result.outputTokens,known:result.usageKnown},{input:19,output:7,known:true});
 }finally{if(prior===undefined)delete process.env[ENV];else process.env[ENV]=prior;}
});

test('standalone mixed originals and screen obey explicit counts and unique actionable-screen provenance',async t=>{
 const prior=process.env[ENV];process.env[ENV]='synthetic-offline-only';const requests:any[]=[];
 t.mock.method(globalThis,'fetch',async(_url:unknown,options?:RequestInit)=>{const body=JSON.parse(String(options?.body));requests.push(body);return new Response(JSON.stringify(completion(requests.length===1?colors(body):'inspected')));});
 try{
  const model=new VisionModel(()=>config);await model.probe(new AbortController().signal);
  const originals=Array.from({length:3},(_,i)=>({ref:`content:page-${i+1}`,label:`Page ${i+1}`,png}));
  await model.generate(input({attachmentImages:originals,screenshot:png}));
  const parts=requests[1].messages.find((m:any)=>m.role==='user').content;
  assert.equal(parts.filter((p:any)=>p.type==='image_url').length,4);
  assert.equal(parts.filter((p:any)=>p.type==='text'&&p.text.includes('phoneActionable=true')).length,1);
  assert.equal(parts.filter((p:any)=>p.type==='text'&&p.text.includes('source=imported-original')).length,3);
  await assert.rejects(model.generate(input({attachmentImages:[...originals,{ref:'content:four',label:'Four',png}]})),{code:'INVALID_ATTACHMENT_IMAGES'});
  await assert.rejects(model.generate(input({attachmentImages:originals,screenshot:png,frames:[{at:'old frame',screenshot:png}]})),{code:'INVALID_SCREENSHOT'});
  await assert.rejects(model.generate(input({attachmentImages:[]})),{code:'INVALID_SCREENSHOT'});
  assert.equal(requests.length,2);
 }finally{if(prior===undefined)delete process.env[ENV];else process.env[ENV]=prior;}
});

test('standalone probe gate, abort and native-tool rejection retain metering without repair calls',async t=>{
 const prior=process.env[ENV];process.env[ENV]='synthetic-offline-only';let calls=0;
 t.mock.method(globalThis,'fetch',async(_url:unknown,options?:RequestInit)=>{calls++;const body=JSON.parse(String(options?.body));const answer=completion(calls===1?colors(body):'{"outcome":"rest"}')as any;if(calls>1){answer.choices[0].finish_reason='tool_calls';answer.choices[0].message.tool_calls=[{id:'fixture',type:'function',function:{name:'never_execute',arguments:'SECRET_TOOL_ARGUMENT'}}];}return new Response(JSON.stringify(answer));});
 try{
  const model=new VisionModel(()=>config);await assert.rejects(model.generate(input()),{code:'VISION_PROBE_REQUIRED'});assert.equal(calls,0);
  await model.probe(new AbortController().signal);
  const aborted=new AbortController();aborted.abort(new Error('original-fixture-aborted'));
  await assert.rejects(model.generate(input({signal:aborted.signal})),/original-fixture-aborted/);assert.equal(calls,1);
  await assert.rejects(model.generate(input({jsonOnly:true})),(e:any)=>{assert.equal(e.code,'MODEL_RESPONSE_FORMAT');assert.equal(e.usage?.inputTokens,19);assert.equal(e.usage?.outputTokens,7);assert.equal(e.usage?.usageKnown,true);assert.equal(e.usage?.text,'');assert.doesNotMatch(e.message,/SECRET_TOOL_ARGUMENT/);return true;});
  assert.equal(calls,2,'no native tools, retry, repair generation or alternative route');
 }finally{if(prior===undefined)delete process.env[ENV];else process.env[ENV]=prior;}
});

test('standalone originals reject header-only or corrupted PNG before any generation fetch',async t=>{
 const prior=process.env[ENV];process.env[ENV]='synthetic-offline-only';let calls=0;
 t.mock.method(globalThis,'fetch',async(_url:unknown,options?:RequestInit)=>{calls++;const body=JSON.parse(String(options?.body));return new Response(JSON.stringify(completion(calls===1?colors(body):'unexpected generation')));});
 try{
  const model=new VisionModel(()=>config);assert.equal((await model.probe(new AbortController().signal)).ok,true);
  const broken=Buffer.from(png,'base64');broken[broken.length-1]^=1;
  for(const invalid of [Buffer.from([137,80,78,71,13,10,26,10]).toString('base64'),broken.toString('base64')])await assert.rejects(model.generate(input({attachmentImages:[{ref:'content:1',label:'Page',png:invalid}]})),{code:'INVALID_SCREENSHOT'});
  assert.equal(calls,1,'no malformed original may be billed as generation');
 }finally{if(prior===undefined)delete process.env[ENV];else process.env[ENV]=prior;}
});
