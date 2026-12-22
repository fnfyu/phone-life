import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {AssetLibrary} from '../src/assets.js';
import {Store} from '../src/store.js';
import {HuggingFaceVoiceStudio} from '../src/huggingface-voice.js';

const audio=Buffer.from('RIFFfixtureWAVE'),referenceAudio=Buffer.from('RIFFreferenceWAVE');

test('Hugging Face Seed-VC uploads both owned files, calls V1 singing endpoint, and persists private WAV output',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-voice-'));const store=new Store(directory);const assets=new AssetLibrary(store);
 try{
  const source=assets.add({title:'source',filename:'source.wav',data:audio,kind:'audio',origin:'fixture',shareable:false});
  const reference=assets.add({title:'reference',filename:'reference.wav',data:referenceAudio,kind:'audio',origin:'fixture',shareable:false});
  const calls:{url:string;init:RequestInit}[]=[];let uploads=0;
  const output=Buffer.from('RIFFconvertedWAVE');
  const fetcher=async(input:RequestInfo|URL,init:RequestInit={})=>{
   const url=String(input);calls.push({url,init});
   if(url.endsWith('/gradio_api/upload'))return new Response(JSON.stringify([`/tmp/upload-${++uploads}.wav`]),{status:200,headers:{'content-type':'application/json'}});
   if(url.endsWith('/gradio_api/call/predict_1')){const body=JSON.parse(String(init.body));assert.equal(body.data.length,8);assert.equal(body.data[2],30);assert.equal(body.data[5],true);return new Response(JSON.stringify({event_id:'event-fixture'}),{status:200,headers:{'content-type':'application/json'}});}
   if(url.endsWith('/gradio_api/call/predict_1/event-fixture')){const stream=new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('event: complete\ndata: '+JSON.stringify([{path:'/tmp/stream.mp3',mime_type:'audio/mpeg'},{url:'https://files.example/full.wav',mime_type:'audio/wav'}])+'\n\n'));controller.close();}});return new Response(stream,{status:200,headers:{'content-type':'text/event-stream'}});}
   if(url==='https://files.example/full.wav')return new Response(output,{status:200,headers:{'content-type':'audio/wav'}});
   throw new Error('unexpected URL '+url);
  };
  const result=await new HuggingFaceVoiceStudio({assets,token:'hf-test',fetch:fetcher,pollIntervalMs:0}).convert(source.id,reference.id,'singing');
  assert.equal(result.status,'converted',JSON.stringify(result));if(result.status!=='converted')return;
  assert.equal(result.metadata.provider,'huggingface');assert.equal(result.metadata.localOnly,false);assert.equal(result.metadata.remoteInput,true);assert.equal(result.metadata.diffusionSteps,30);assert.equal(uploads,2);
  const predictionHeaders=calls.find(call=>call.url.endsWith('/gradio_api/call/predict_1'))!.init.headers as Record<string,string>;assert.equal(predictionHeaders.Authorization,'Bearer hf-test');
  const saved=assets.path(result.assetId).asset;assert.equal(saved.kind,'audio');assert.equal(saved.shareable,false);assert.deepEqual(assets.path(result.assetId).path.endsWith('.wav'),true);
 }finally{store.db.close();rmSync(directory,{recursive:true,force:true});}
});

test('Hugging Face provider does not upload speech mode to singing endpoint',async()=>{
 let called=false;const result=await new HuggingFaceVoiceStudio({assets:{path(){throw new Error('must not read');},add(){throw new Error('must not add');}},fetch:async()=>{called=true;throw new Error('must not call');}}).convert('source','reference','speech');
 assert.equal(result.status,'unavailable');assert.equal(called,false);
});
