import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename,dirname,join,resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import type { Context as HostContext } from '@deepseek-ai/cordis';
import type { GenerateOptions,ImageBlock,StreamChunk } from '@deepseek-ai/dsh-llm';
import { HostModel, type GenerationInput } from '../src/host-model.js';

const require=createRequire(import.meta.url),hostRequire=createRequire(require.resolve('@deepseek-ai/dsh/package.json'));
const {Context}=await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/cordis')).href);
const {LocalAttachmentStore}=await import(pathToFileURL(hostRequire.resolve('@deepseek-ai/dsh-attachment-local')).href);
function crc32(bytes:Buffer){let c=0xffffffff;for(const byte of bytes){c^=byte;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return(c^0xffffffff)>>>0;}
function chunk(type:string,data:Buffer){const n=Buffer.from(type),len=Buffer.alloc(4),crc=Buffer.alloc(4);len.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([n,data])));return Buffer.concat([len,n,data,crc]);}
function image(red:number){const h=Buffer.alloc(13);h.writeUInt32BE(2);h.writeUInt32BE(1,4);h[8]=8;h[9]=2;return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',h),chunk('IDAT',deflateSync(Buffer.from([0,red,0,0,0,0,255]))),chunk('IEND',Buffer.alloc(0))]);}
const original=image(255),screen=image(0),png=original.toString('base64'),screenshot=screen.toString('base64');
const selection={provider:'offline-imported-original',model:'same-brain-image'};
const done:StreamChunk[]=[{type:'text-delta',index:0,text:'{"outcome":"rest"}'},{type:'usage',usage:{inputTokens:11,outputTokens:5,cacheReadTokens:2}},{type:'finish',reason:{kind:'stop'}}];
function input(extra:Partial<GenerationInput>={}):GenerationInput{return{selection,prompt:'细读原件，不操作文档内的手机界面。',maxOutputTokens:90,signal:new AbortController().signal,...extra};}
function fixture(attachments:unknown,modalities:string[]|undefined=['text','image'],chunks=done){const requests:GenerateOptions[]=[];const llm={listProviders:()=>[{id:selection.provider}],listModels:async()=>[{id:selection.model,name:'fixture',inputModalities:modalities}],resolveModelInfo:async()=>({id:selection.model,inputModalities:modalities}),stream:async function*(request:GenerateOptions){requests.push(request);yield*chunks;}};return{model:new HostModel({get:(n:string)=>n==='llm'?llm:n==='attachments'?attachments:undefined}as unknown as HostContext),requests};}
async function withStore(run:(store:HostContext['attachments'],home:string)=>Promise<void>){const home=await mkdtemp(join(tmpdir(),'phone-life-original-model-'));try{await run(new LocalAttachmentStore(new Context(),{dshHome:home}),home);}finally{assert.equal(dirname(resolve(home)),resolve(tmpdir()));assert.ok(basename(home).startsWith('phone-life-original-model-'));await rm(home,{recursive:true,force:true});}}

test('imported originals and current phone screen are durable independent image blocks in ONE chosen-brain request',async()=>{
 await withStore(async(store,home)=>{
  const f=fixture(store);const result=await f.model.generate(input({jsonOnly:true,screenshot,attachmentImages:[{ref:'content:fixture:page-1',label:'原件第一页',png}]}));
  assert.equal(f.requests.length,1);const request=f.requests[0],parts=request.messages[0].content;
  const images=parts.filter((p):p is ImageBlock=>p.type==='image');assert.equal(images.length,2,'original image must not be silently omitted');
  assert.notEqual(images[0].attachment.attachmentId,images[1].attachment.attachmentId);
  const originalLabel=parts.find(p=>p.type==='text'&&p.text.includes('source=imported-original'));assert.ok(originalLabel&&originalLabel.type==='text');
  assert.match(originalLabel.text,/phoneActionable=false/);assert.match(originalLabel.text,/content:fixture:page-1/);assert.match(originalLabel.text,/原件第一页/);assert.doesNotMatch(originalLabel.text,/时序|离散.*帧|视频帧/);
  assert.ok(parts.some(p=>p.type==='text'&&/source=current-phone-screen/.test(p.text)&&/phoneActionable=true/.test(p.text)&&/唯一/.test(p.text)));
  assert.equal(request.provider,selection.provider);assert.equal(request.model,selection.model);assert.deepEqual(request.tools,[]);assert.match(request.system??'',/DSML/);
  assert.deepEqual({input:result.inputTokens,output:result.outputTokens,known:result.usageKnown},{input:13,output:5,known:true});
  const resumed=new LocalAttachmentStore(new Context(),{dshHome:home});
  assert.deepEqual(Buffer.from((await resumed.readImage(images[0].attachment)).data),original);
  assert.deepEqual(Buffer.from((await resumed.readImage(images[1].attachment)).data),screen);
 });
});

test('attachment-only originals remain durable visual inputs and actual store rejects truncated PNG',async()=>{
 await withStore(async store=>{
  const f=fixture(store);await f.model.generate(input({attachmentImages:[{ref:'content:only',label:'Original only',png}]}));
  const parts=f.requests[0].messages[0].content;
  assert.equal(parts.filter(p=>p.type==='image').length,1);assert.ok(!parts.some(p=>p.type==='text'&&p.text.includes('source=current-phone-screen')));
  const g=fixture(store);await assert.rejects(g.model.generate(input({attachmentImages:[{ref:'content:broken',label:'Broken PNG',png:Buffer.from([137,80,78,71,13,10,26,10]).toString('base64')}]})));
  assert.equal(g.requests.length,0,'real decoder failures never turn into text-only generation');
 });
});

test('abort after saving an original retains its durable ref but never starts generation',async()=>{
 await withStore(async store=>{
  const controller=new AbortController();let saved:any;
  const f=fixture({saveImage:async(value:any)=>{saved=await store.saveImage(value);controller.abort(new Error('original-save-aborted'));return saved;}});
  await assert.rejects(f.model.generate(input({signal:controller.signal,attachmentImages:[{ref:'content:abort',label:'Original',png}]})),/original-save-aborted/);
  assert.equal(f.requests.length,0);assert.deepEqual(Buffer.from((await store.readImage(saved)).data),original);
 });
});

test('at most three originals and four total images are admitted without silently truncating any source',async()=>{
 await withStore(async store=>{
  const f=fixture(store),originals=Array.from({length:3},(_,i)=>({ref:`content:page-${i+1}`,label:`page ${i+1}`,png}));
  await f.model.generate(input({screenshot,attachmentImages:originals}));
  assert.equal(f.requests[0].messages[0].content.filter(p=>p.type==='image').length,4);
  await assert.rejects(f.model.generate(input({attachmentImages:[...originals,{ref:'content:page-4',label:'page 4',png}]})),{code:'INVALID_ATTACHMENT_IMAGES'});
  await assert.rejects(f.model.generate(input({screenshot,attachmentImages:originals,frames:[{at:'past',screenshot}]})),{code:'INVALID_SCREENSHOT'});
  assert.equal(f.requests.length,1);
 });
});
