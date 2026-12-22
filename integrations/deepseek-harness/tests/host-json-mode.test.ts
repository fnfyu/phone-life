import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import type { Context } from '@deepseek-ai/cordis';
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm';
import { HostModel, ModelCallError, type GenerationInput } from '../src/host-model.js';

const selection={provider:'deepseek-account',model:'deepseek-flash'};
const json='{"reason":"fixture","outcome":"rest","restSeconds":30}';
const usage:StreamChunk={type:'usage',usage:{inputTokens:8,outputTokens:7,cacheReadTokens:3,cacheWriteTokens:2}};
const complete=(text=json):StreamChunk[]=>[{type:'text-delta',index:0,text},usage,{type:'finish',reason:{kind:'stop'}}];
const input=(extra:Partial<GenerationInput>={}):GenerationInput=>({selection,prompt:'Return the requested decision JSON.',maxOutputTokens:80,signal:new AbortController().signal,...extra});
function fixture(chunks:StreamChunk[]=complete(),images=false){
 const requests:GenerateOptions[]=[];const saves:unknown[]=[];
 const llm={listProviders:()=>[{id:selection.provider}],listModels:async()=>[{id:selection.model,name:'Offline fixture',inputModalities:images?['text','image']:['text']}],resolveModelInfo:async()=>({id:selection.model,inputModalities:images?['text','image']:['text']}),stream:async function*(request:GenerateOptions){requests.push(request);yield*chunks;}};
 const attachments={saveImage:async(value:unknown)=>{saves.push(value);return {attachmentId:'sha256:'+'a'.repeat(64),mediaType:'image/png',bytes:8,width:1,height:1};}};
 const ctx={get:(key:string)=>key==='llm'?llm:key==='attachments'?attachments:undefined};return {model:new HostModel(ctx as unknown as Context),requests,saves};
}

test('JSON decisions use only supported SDK system/empty-tools controls without changing route',async()=>{
 const f=fixture();const request=input({jsonOnly:true});const result=await f.model.generate(request);
 assert.equal(result.text,json);assert.equal(f.requests.length,1);const sent=f.requests[0];
 assert.deepEqual(sent.tools,[]);assert.match(sent.system??'',/JSON/);assert.match(sent.system??'',/DSML/);assert.match(sent.system??'',/普通.*assistant|assistant.*普通/i);
 assert.ok((sent.system?.length??0)<1500,'bounded one-shot format guidance');
 assert.deepEqual(sent.messages,[{role:'user',content:[{type:'text',text:request.prompt}]}]);
 assert.equal(sent.provider,selection.provider);assert.equal(sent.model,selection.model);assert.equal(sent.maxTokens,80);assert.equal(sent.signal,request.signal);
 for(const unsupported of ['toolChoice','tool_choice','responseFormat','response_format','jsonSchema','jsonOnly'])assert.equal(Object.hasOwn(sent,unsupported),false,unsupported);
 assert.deepEqual({input:result.inputTokens,output:result.outputTokens,known:result.usageKnown},{input:13,output:7,known:true});
});

test('summary/probe prose requests are not forced into JSON and still advertise no native tools',async()=>{
 for(const jsonOnly of [undefined,false]){const f=fixture(complete('A short natural-language summary.'));const result=await f.model.generate(input({jsonOnly}));assert.equal(result.text,'A short natural-language summary.');assert.deepEqual(f.requests[0].tools,[]);assert.equal(f.requests[0].system,undefined);assert.equal(f.requests[0].messages.length,1);}
});

const toolPatterns:[string,StreamChunk[]][]=[
 ['tool delta',[{type:'tool-call-delta',index:1,id:'fixture-tool' as never,name:'never_execute',argumentsDelta:'{"secret":"SECRET_TOOL_ARGUMENT"}'}]],
 ['tool block start',[{type:'block-start',index:1,blockType:'tool-call'}]],
 ['assembled tool block',[{type:'block-end',index:1,block:{type:'tool-call',id:'fixture-tool' as never,name:'never_execute',arguments:'{"secret":"SECRET_TOOL_ARGUMENT"}'}}]],
];
for(const [name,toolChunks]of toolPatterns)test(`JSON mode rejects ${name} even alongside valid assistant JSON and retains metering`,async()=>{
 const f=fixture([{type:'text-delta',index:0,text:json},...toolChunks,usage,{type:'finish',reason:{kind:'stop'}}]);
 await assert.rejects(f.model.generate(input({jsonOnly:true})),(error:unknown)=>{assert.ok(error instanceof ModelCallError);assert.equal(error.code,'MODEL_RESPONSE_FORMAT');assert.equal(error.usage?.inputTokens,13);assert.equal(error.usage?.outputTokens,7);assert.equal(error.usage?.usageKnown,true);assert.equal(error.usage?.text,'','format failures do not expose raw protocol/tool text');assert.doesNotMatch(error.message,/SECRET_TOOL_ARGUMENT|never_execute|<｜/);return true;});assert.equal(f.requests.length,1,'no repair request or model fallback');
});

test('JSON mode rejects a tool-calls finish and a nonterminal tool stream as protocol errors',async()=>{
 for(const chunks of [[{type:'text-delta',index:0,text:json},usage,{type:'finish',reason:{kind:'tool-calls'}}],[{type:'text-delta',index:0,text:json},...toolPatterns[0][1],usage]]as StreamChunk[][]){const f=fixture(chunks);await assert.rejects(f.model.generate(input({jsonOnly:true})),{code:'MODEL_RESPONSE_FORMAT'});}
});

test('DSML mentioned inside a complete JSON string is ordinary quoted data, not a native call',async()=>{
 const text=JSON.stringify({reason:'帖子中提到 <｜｜DSML｜｜invoke> 这几个字',outcome:'rest'});const f=fixture(complete(text));assert.equal((await f.model.generate(input({jsonOnly:true}))).text,text);
});

test('model DSML text-delta is distinguishable from tool-call events and is left to the decision parser',async()=>{
 const text='<｜｜DSML｜｜function_calls><｜｜DSML｜｜invoke name="fixture">';const f=fixture(complete(text));assert.equal((await f.model.generate(input({jsonOnly:true}))).text,text,'HostModel never interprets text as a phone command; full-response admission is Runtime responsibility');
});

test('JSON-only mode retains image/time projection and abort/finish accounting behavior',async()=>{
 const f=fixture(complete(),true);const screenshot=Buffer.from([137,80,78,71,13,10,26,10]).toString('base64');await f.model.generate(input({jsonOnly:true,screenshot,frames:[{at:'fixture timestamp',screenshot}]}));
 assert.equal(f.saves.length,2);assert.equal(f.requests[0].messages[0].content.filter(part=>part.type==='image').length,2);assert.ok(f.requests[0].messages[0].content.some(part=>part.type==='text'&&part.text.includes('fixture timestamp')));assert.deepEqual(f.requests[0].tools,[]);
 const aborted=new AbortController();aborted.abort(new Error('cancel fixture'));const g=fixture();await assert.rejects(g.model.generate(input({jsonOnly:true,signal:aborted.signal})),/cancel fixture/);assert.equal(g.requests.length,0);
 const h=fixture([{type:'text-delta',index:0,text:json},usage,{type:'finish',reason:{kind:'aborted',failure:{code:'ABORTED',message:'cancelled by fixture'}}}]);await assert.rejects(h.model.generate(input({jsonOnly:true})),(error:unknown)=>{assert.ok(error instanceof ModelCallError);assert.equal(error.code,'ABORTED');assert.equal(error.usage?.inputTokens,13);return true;});
});

test('installed DeepSeek Messages adapter really projects empty tools/system, without invented JSON/tool-choice fields',async t=>{
 const require=createRequire(import.meta.url);const host=createRequire(require.resolve('@deepseek-ai/dsh/package.json'));const account=createRequire(host.resolve('@deepseek-ai/dsh-llm-deepseek-account/package.json'));
 const {DeepSeekAdapter,resolveAdapterOptions}=await import(pathToFileURL(account.resolve('@deepseek-ai/dsh-llm-deepseek')).href);
 const bodies:any[]=[];let authCalls=0;
 const events=[{type:'message_start',message:{id:'offline-fixture',type:'message',role:'assistant',model:selection.model,content:[],usage:{input_tokens:8,output_tokens:0}}},{type:'content_block_start',index:0,content_block:{type:'text',text:''}},{type:'content_block_delta',index:0,delta:{type:'text_delta',text:json}},{type:'content_block_stop',index:0},{type:'message_delta',delta:{stop_reason:'end_turn'},usage:{output_tokens:7}},{type:'message_stop'}];
 t.mock.method(globalThis,'fetch',async(url:unknown,options?:RequestInit)=>{assert.equal(String(url),'https://offline.invalid/anthropic/v1/messages');bodies.push(JSON.parse(String(options?.body)));return new Response(events.map(event=>`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),{headers:{'content-type':'text/event-stream'}});});
 const connection=resolveAdapterOptions({baseURL:'https://offline.invalid/anthropic',thinking:'disabled',models:[{id:selection.model,name:'Offline fixture',inputModalities:['text']}],streamIdleTimeoutMs:2000},undefined);
 const adapter=new DeepSeekAdapter({options:()=>connection,resolveAuth:async()=>{authCalls++;return {headers:{}};},resolveUserId:()=> 'offline-fixture-anonymous',prepareExtensions:async()=>({fields:{},accept:async()=>{}})});
 const requests:GenerateOptions[]=[];const llm={listProviders:()=>[{id:selection.provider}],listModels:async()=>[{id:selection.model,name:'Offline fixture',inputModalities:['text']}],resolveModelInfo:async()=>({id:selection.model,inputModalities:['text']}),stream:(request:GenerateOptions)=>{requests.push(request);return adapter.stream(request);}};
 const model=new HostModel({get:(key:string)=>key==='llm'?llm:undefined}as unknown as Context);
 assert.equal((await model.generate(input({jsonOnly:true}))).text,json);assert.equal(authCalls,1,'only the offline fixture resolver ran');assert.equal(bodies.length,1);assert.deepEqual(bodies[0].tools,[]);assert.equal(bodies[0].system,requests[0].system);assert.ok(bodies[0].system);assert.equal(bodies[0].model,selection.model);
 for(const field of ['response_format','tool_choice','responseFormat','toolChoice'])assert.equal(Object.hasOwn(bodies[0],field),false,field);
 await model.generate(input({jsonOnly:false}));assert.equal(bodies.length,2);assert.deepEqual(bodies[1].tools,[]);assert.equal(Object.hasOwn(bodies[1],'system'),false,'prose path has no JSON-system instruction');
});
