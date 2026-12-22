import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { captureRecipient, verifyRecipient } from '../companion/dist/strict-recipient.js';
import { WeChatDSHBridge } from '../companion/dist/bridge/bridge.js';
import { StateStore } from '../companion/dist/state.js';
import { sendTextMessage } from '../companion/dist/weixin/send.js';
const proto=WeChatDSHBridge.prototype;
const fixture=()=>{
 const users=[{userId:'alice',sessionId:'session-A'}];
 const b=Object.create(proto);
 Object.assign(b,{state:{all:()=>users},peerUserId:'alice',token:{token:'synthetic',baseUrl:'https://offline.invalid'},config:{textChunkLimit:4000},wechatMsgCount:0,outboundCache:[],persistOutboundState(){},log(){},serializeOutbound: fn=>Promise.resolve().then(fn)});
 return {b,users};
};
const args={text:'reminder',expected_recipient_id:'alice',strict_bound:true};
let calls=[];
globalThis.fetch=async(url,opts)=>{calls.push({url,body:JSON.parse(opts.body)});return {ok:true,text:async()=>'{"ret":0}'};};
test('abort before tool call refuses with zero HTTP',async()=>{
 const {b}=fixture();calls=[];const abort=new AbortController();abort.abort();
 assert.equal((await b.handleSendWeChat('session-A',args,abort.signal)).ok,false);assert.equal(calls.length,0);
});
test('abort during file read refuses upload and send',async()=>{
 const {b}=fixture();calls=[];const abort=new AbortController();const original=fs.promises.readFile;
 fs.promises.readFile=async()=>{abort.abort();return Buffer.from('offline');};
 try {assert.equal((await b.handleSendWeChat('session-A',{...args,file_path:'synthetic.txt'},abort.signal)).ok,false);}
 finally {fs.promises.readFile=original;}
 assert.equal(calls.length,0);
});
test('abort after durable queued ack does not revoke accepted bridge ownership',async()=>{
 const {b}=fixture();calls=[];b.wechatMsgCount=10;const abort=new AbortController();
 assert.equal((await b.handleSendWeChat('session-A',args,abort.signal)).ok,true);abort.abort();
 assert.equal(b.outboundCache.length,1);b.wechatMsgCount=0;
 await b.flushPendingLocked('alice',{silent:true});assert.equal(calls.length,1);
});
test('strict rejects missing/false params, unbound, mismatch and ambiguous mapping without HTTP',async()=>{
 const {b,users}=fixture(); calls=[];
 for(const [id,a] of [['session-A',{text:'x'}],['session-A',{...args,strict_bound:false}],['GUI',args],['session-A',{...args,expected_recipient_id:'bob'}]]) assert.equal((await b.handleSendWeChat(id,a)).ok,false);
 users.push({userId:'bob',sessionId:'session-A'});
 assert.equal((await b.handleSendWeChat('session-A',args)).ok,false);
 assert.equal(calls.length,0);
});
test('real bridge tool sends via serialized upstream HTTP pipeline with exact target',async()=>{
 const {b}=fixture();calls=[];
 assert.equal((await b.handleSendWeChat('session-A',args)).ok,true);
 assert.equal(calls.length,1);assert.equal(calls[0].body.msg.to_user_id,'alice');
});
test('binding changed before serialized dispatch fails closed',async()=>{
 const {b,users}=fixture();calls=[];
 b.serializeOutbound=fn=>Promise.resolve().then(()=>{users[0].sessionId='elsewhere';return fn();});
 assert.equal((await b.handleSendWeChat('session-A',args)).ok,false);assert.equal(calls.length,0);
});
test('guard survives queue normalization and queued flush drops stale binding',async()=>{
 const {b,users}=fixture();calls=[];b.wechatMsgCount=10;
 assert.equal((await b.handleSendWeChat('session-A',args)).ok,true);
 assert.equal(b.outboundCache[0].recipientGuard.sessionId,'session-A');
 // Exercise production normalizer without constructor or user-state access.
 const state=Object.create(StateStore.prototype);state.state={};state.save=()=>{};
 state.setOutbound({version:1,peerUserId:'alice',messageCount:10,queue:b.outboundCache});
 b.outboundCache=state.outbound().queue;
 users[0].sessionId='elsewhere';b.wechatMsgCount=0;
 await b.flushPendingLocked('alice',{silent:true});
 assert.equal(b.outboundCache.length,0);assert.equal(calls.length,0);
});
test('malformed persisted guard is not downgraded to fallback',()=>{
 const {b}=fixture();assert.throws(()=>verifyRecipient(b,'alice',null));
 assert.throws(()=>captureRecipient(b,'session-A',{...args,expected_recipient_id:' alice '}));
});
test('every retry revalidates live binding before fetch',async()=>{
 const {b,users}=fixture();const guard=captureRecipient(b,'session-A',args);let attempts=0;
 const original=globalThis.fetch;
 globalThis.fetch=async()=>{attempts++;users[0].sessionId='elsewhere';const e=new TypeError('fetch failed');e.cause={code:'ECONNRESET'};throw e;};
 try {
  await assert.rejects(sendTextMessage('alice','x',{baseUrl:'https://offline.invalid',token:'synthetic',retries:1,beforeFetch:()=>verifyRecipient(b,'alice',guard)}),e=>e.code==='STRICT_RECIPIENT_REJECTED');
  assert.equal(attempts,1);
 } finally {globalThis.fetch=original;}
});
test('file read async gap: no upload/send after binding changes',async()=>{
 const {b,users}=fixture();calls=[];
 const original=fs.promises.readFile;
 fs.promises.readFile=async()=>{users[0].sessionId='elsewhere';return Buffer.from('offline');};
 try { assert.equal((await b.handleSendWeChat('session-A',{...args,text:undefined,file_path:path.resolve('synthetic-file.txt')})).ok,false); }
 finally {fs.promises.readFile=original;}
 assert.equal(calls.length,0);
});
