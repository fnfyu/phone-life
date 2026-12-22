import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {startServer} from '../src/server.js';
import {writeMemoryRecord} from '../src/memory-records.js';

test('real stdio MCP shares the running database with independently enforced read, write, delete and revocation scopes',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'memory-mcp-')),service=await startServer({port:0,dataDirectory:dir});
 const clients:Client[]=[];
 const connect=async(token:string)=>{
  const client=new Client({name:'phone-life-memory-acceptance',version:'1.0.0'});clients.push(client);
  const env=Object.fromEntries(Object.entries(process.env).filter((entry):entry is [string,string]=>entry[1]!==undefined));
  await client.connect(new StdioClientTransport({command:process.execPath,args:['--import','tsx','src/memory-mcp.ts'],cwd:resolve('.'),stderr:'pipe',env:{...env,PHONE_LIFE_MEMORY_URL:service.url,PHONE_LIFE_MEMORY_TOKEN:token}}));return client;
 };
 const call=async(client:Client,name:string,args:Record<string,unknown>={})=>{
  const result=await client.callTool({name,arguments:args});assert.ok(!result.isError,JSON.stringify(result));return JSON.parse((result.content as {text:string}[])[0].text);
 };
 const http=async(token:string,method:string,payload:unknown={})=>fetch(service.url+'/memory-api/'+method,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(payload)});
 try{
  const {store,memoryAccess,runtime}=service.app;store.set('mode','paused');
  const seed=writeMemoryRecord(store,{action:'ADD',type:'semantic',content:'主人明确说喜欢茶',operationId:'seed',evidence:[{sourceId:'owner:seed',kind:'owner',text:'主人明确说喜欢茶'}]},'owner').record;
  runtime.cognition.synchronize(true);runtime.notebook.sync();
  const read=memoryAccess.create('只读审计',['read']),client=await connect(read.token),tools=await client.listTools();
  assert.deepEqual(tools.tools.map(t=>t.name).sort(),['memory_list','memory_read','memory_relations','memory_search','memory_status','memory_topics']);
  const detail=await call(client,'memory_read',{id:seed.id});assert.equal(detail.record.content,seed.content);assert.equal(detail.history.length,1);
  const search=await call(client,'memory_search',{query:'喜欢茶'});assert.ok(search.hits.some((hit:any)=>(hit.id??'')===seed.id||(hit.id??'')==='memory:'+seed.id));
  await call(client,'memory_relations',{id:'memory:'+seed.id});
  assert.equal((await http(read.token,'memory-write',{action:'ADD'})).status,403);assert.equal((await http(read.token,'memory-delete',{})).status,403);assert.equal((await http(read.token,'control',{mode:'running'})).status,403);
  const write=memoryAccess.create('维护但不删除',['read','write']),writer=await connect(write.token);assert.ok((await writer.listTools()).tools.some(t=>t.name==='memory_write'));assert.ok(!(await writer.listTools()).tools.some(t=>t.name==='memory_delete'));
  const input={action:'ADD',type:'semantic',content:'Agent推测鲸鱼可能会迁徙',reason:'尚未观察，仅推测',operationId:'external-add',confidence:1};
  const added=await call(writer,'memory_write',input),repeated=await call(writer,'memory_write',input);assert.equal(added.record.id,repeated.record.id);assert.equal(added.record.sourceKind,'inference');assert.equal(added.record.confidence,.65);
  const updated=await call(writer,'memory_write',{...input,action:'CORRECT',id:added.record.id,content:'Agent推测鲸鱼迁徙与海温有关',operationId:'external-correct',expectedRevision:1});assert.equal(updated.record.revision,2);assert.equal(updated.history.length,2);
  const stale=await writer.callTool({name:'memory_write',arguments:{...input,action:'UPDATE',id:added.record.id,operationId:'stale',expectedRevision:1}});assert.equal(stale.isError,true);
  const topic=await call(writer,'memory_link_topic',{title:'鲸鱼',sources:['memory:'+added.record.id]});assert.equal(topic.topic.kind,'topic');
  const topics=await call(client,'memory_topics');assert.equal(topics.length,1);assert.equal(topics[0].count,1);
  assert.equal((await http(write.token,'memory-delete',{id:added.record.id,expectedRevision:2,confirmed:true})).status,403);
  const deletion=memoryAccess.create('单独删除授权',['read','delete']),eraser=await connect(deletion.token);assert.ok(!(await eraser.listTools()).tools.some(t=>t.name==='memory_write'));
  const erased=await call(eraser,'memory_delete',{id:added.record.id,expectedRevision:2,confirmed:true});assert.equal(erased.sourceDeleted,true);assert.equal((store.db.prepare('SELECT count(*) n FROM memories').get() as any).n,1);
  memoryAccess.revoke(read.id);const revoked=await client.callTool({name:'memory_read',arguments:{id:seed.id}});assert.equal(revoked.isError,true);
  assert.ok(!JSON.stringify(memoryAccess.list()).includes(read.token));assert.ok(!JSON.stringify(store.db.prepare('SELECT * FROM memory_access_grants').all()).includes(read.token));
  assert.ok((store.db.prepare('SELECT count(*) n FROM memory_access_audit WHERE ok=1').get() as any).n>=12);assert.equal(runtime.mode(),'paused');assert.equal(store.events(100).some(e=>e.kind==='action-dispatched'),false);
 }finally{await Promise.all(clients.map(client=>client.close()));await service.close();rmSync(dir,{recursive:true,force:true});}
});
