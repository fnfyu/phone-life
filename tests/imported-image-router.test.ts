import test from 'node:test';
import assert from 'node:assert/strict';
import { createModelRouter } from '../src/model-router.js';
import type { GenerationInput } from '../src/model.js';
const selection={provider:'chosen-host',model:'chosen-model'};
const request:GenerationInput={selection,prompt:'read original',attachmentImages:[{ref:'content:one',label:'Page 1',png:'fixture-png'}],maxOutputTokens:70,signal:new AbortController().signal};
const result={text:'fixture',inputTokens:12,outputTokens:3,usageKnown:true};

test('attachment-only generation obeys the existing explicit independent route and never loses originals',async()=>{
 const host:unknown[]=[],independent:unknown[]=[];
 const router=createModelRouter({catalog:async()=>[],resolve:async()=>({}as any),visionReady:async()=>true,generate:async input=>{host.push(input);return result;}},{capability:()=> 'supported',generate:async input=>{independent.push(input);return result;}},()=>true);
 assert.deepEqual(await router.generate(request),result);assert.equal(host.length,0);assert.deepEqual(independent,[request]);
});

test('original-only independent failures never silently call a different model',async()=>{
 let hostCalls=0;
 const router=createModelRouter({catalog:async()=>[],resolve:async()=>({}as any),visionReady:async()=>true,generate:async()=>{hostCalls++;return result;}},{capability:()=> 'supported',generate:async()=>{throw new Error('explicit-route-fixture-failure');}},()=>true);
 await assert.rejects(router.generate(request),/explicit-route-fixture-failure/);assert.equal(hostCalls,0);
});

test('disabled override preserves selected host route and empty attachment arrays stay text-only',async()=>{
 let enabled=false;const host:unknown[]=[],independent:unknown[]=[];
 const router=createModelRouter({catalog:async()=>[],resolve:async()=>({}as any),visionReady:async()=>true,generate:async input=>{host.push(input);return result;}},{capability:()=> 'supported',generate:async input=>{independent.push(input);return result;}},()=>enabled);
 await router.generate(request);enabled=true;await router.generate({...request,attachmentImages:[]});assert.equal(host.length,2);assert.equal(independent.length,0);
});
