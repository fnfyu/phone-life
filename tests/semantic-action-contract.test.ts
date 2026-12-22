import test from 'node:test';
import assert from 'node:assert/strict';
import {parseAction} from '../src/safety.js';
import {defaultConfig,validateConfig} from '../src/types.js';

// Public interfaces agreed in the unified implementation: parseAction and
// validateConfig. Synthetic IDs only; no device, provider or user files.
test('semantic compose retains a bounded explicit focus point without implying send',()=>{
 assert.deepEqual(parseAction({kind:'compose_text',text:'你好\n第二行',focus:{x:120,y:700}}),{kind:'compose_text',text:'你好\n第二行',focus:{x:120,y:700}});
 assert.throws(()=>parseAction({kind:'compose_text',text:'hi',focus:{x:-1,y:0}}));
 assert.throws(()=>parseAction({kind:'compose_text',text:'hi',nodeId:'ui-1',focus:{x:1,y:2}}));
});

test('semantic tap retains an explicit screenshot fallback point',()=>{
 const action={kind:'tap',target:{description:'点 alice',text:'alice'},fallback:{x:300,y:250}};
 assert.deepEqual(parseAction(action),action);
 for(const fallback of [null,{x:-1,y:250},{x:300.5,y:250},{x:300},{x:300,y:Infinity}])assert.throws(()=>parseAction({...action,fallback}));
 assert.deepEqual(parseAction({...action,x:300,y:250}),{...action,x:300,y:250});
 assert.throws(()=>parseAction({...action,nodeId:'ui-0'}));
});

test('accessibility recovery action has no arbitrary target service or shell parameters',()=>{
 assert.deepEqual(parseAction({kind:'restore_accessibility',services:['arbitrary'],command:'arbitrary'}),{kind:'restore_accessibility'});
});

test('OCR selection and image coordinate spaces stay explicit in tap actions',()=>{
 assert.deepEqual(parseAction({kind:'tap',ocrId:'ocr-2'}),{kind:'tap',ocrId:'ocr-2'});
 assert.deepEqual(parseAction({kind:'tap',x:500,y:250,coordinateSpace:'normalized-1000'}),{kind:'tap',x:500,y:250,coordinateSpace:'normalized-1000'});
 assert.throws(()=>parseAction({kind:'tap',ocrId:'unknown'}));assert.throws(()=>parseAction({kind:'tap',x:10,y:20,coordinateSpace:'thumbnail'}));
});
test('semantic send pins the exact conversation and draft rather than an unqualified tap',()=>{
 const x={kind:'send_chat',conversationId:'wechat:fixture',expectedText:'hello'};
 assert.deepEqual(parseAction(x),x);assert.throws(()=>parseAction({kind:'send_chat',expectedText:'hello'}));
});
test('attachment and voice actions expose asset identifiers, not arbitrary host paths',()=>{
 const id='12345678-1234-1234-1234-123456789abc';
 assert.deepEqual(parseAction({kind:'read_attachment',id,limit:2}),{kind:'read_attachment',id,limit:2});
 assert.throws(()=>parseAction({kind:'read_attachment',id:'C:\\private.txt',limit:1}));
 assert.deepEqual(parseAction({kind:'voice_convert',sourceId:id,mode:'singing'}),{kind:'voice_convert',sourceId:id,mode:'singing'});
});
test('new perception settings are explicit, bounded and preserve old authorized settings',()=>{
 const old={...defaultConfig};delete (old as any).allowContinuousHearing;delete (old as any).allowAttachmentReading;delete (old as any).notificationPackages;
 const normalized=validateConfig(old);assert.equal((normalized as any).allowContinuousHearing,false);assert.equal((normalized as any).allowAttachmentReading,false);
 assert.deepEqual((normalized as any).notificationPackages,['com.tencent.mobileqq','com.tencent.mm']);
 assert.equal((validateConfig({...defaultConfig,notificationPackages:'all',allowContinuousHearing:true,allowAttachmentReading:true}) as any).notificationPackages,'all');
 assert.throws(()=>validateConfig({...defaultConfig,notificationPackages:['bad package']}));
 assert.throws(()=>validateConfig({...defaultConfig,allowContinuousHearing:'yes'}));
});
