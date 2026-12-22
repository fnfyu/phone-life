import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startServer} from '../src/server.js';

test('people RPC persists edits and removes deleted people',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'phone-life-people-'));
 const server=await startServer({port:0,dataDirectory:directory});
 const rpc=async(method:string,payload:unknown={})=>{
  const response=await fetch(server.url+'/api/'+method,{method:'POST',headers:{'content-type':'application/json','x-phone-life':'1'},body:JSON.stringify(payload)});
  const result=await response.json();assert.equal(result.ok,true,JSON.stringify(result));return result.value;
 };
 try{
  await rpc('save-person',{id:'person-1',name:'小明',pending:'一起读书'});
  const people=await rpc('people');assert.equal(people.length,1);assert.equal(people[0].name,'小明');
  await rpc('save-person',{id:'person-1',name:'小明同学',fact:'喜欢读书'});
  assert.equal((await rpc('people'))[0].name,'小明同学');
  await rpc('delete-person',{id:'person-1'});assert.deepEqual(await rpc('people'),[]);
 }finally{await server.close();rmSync(directory,{recursive:true,force:true});}
});
