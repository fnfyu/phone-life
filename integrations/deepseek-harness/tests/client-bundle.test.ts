import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);

test('built DSH lazy browser bundle registers native slots and real RPC controls',async()=>{
 let row:any;runInNewContext(readFileSync('lib/client.js','utf8'),{window:{__ModuleLoader__:{load(value:any){row=value;}}}});
 assert.equal(row.id,'dsh-phone-life');const exports=row.factory(require);assert.equal(typeof exports.apply,'function');
 const registered:any[]=[];const calls:any[]=[];
 const ctx={slots:{inject(_name:string,fn:()=>void){fn();},register(descriptor:any,component:any){registered.push({descriptor,component});return ()=>{};}},connection:{rpc:{async call(channel:string,method:string,payload:any){calls.push({channel,method,payload});return {ok:true,value:{mode:'paused'}};}}}};
 exports.apply(ctx);const main=registered.find(x=>x.descriptor.name==='main');const nav=registered.find(x=>x.descriptor.name==='sidebar.panellist');assert.equal(main.descriptor.key,'phone-life');assert.equal(nav.descriptor.id,'phone-life');assert.equal(nav.descriptor.label(),'Phone Life');
 const props=main.descriptor.inject();assert.deepEqual(await props.rpc('control',{mode:'emergency'}),{mode:'paused'});assert.deepEqual(calls,[{channel:'/phone-life',method:'control',payload:{mode:'emergency'}}]);
 ctx.connection.rpc.call=async()=>({ok:false,error:{message:'actual backend failure'}}) as any;await assert.rejects(()=>props.rpc('state'),/actual backend failure/);
});
