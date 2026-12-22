import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {Runtime} from '../src/runtime.js';
import {Store} from '../src/store.js';
import {defaultConfig,type Observation} from '../src/types.js';
const editor=(focused:boolean):Observation=>({serial:'FIXTURE',connected:true,package:'com.example.reader',battery:90,temperature:25,width:1080,height:1920,ui:[{id:'composer',text:'',description:'输入框',resourceId:'chat:input',className:'EditText',package:'com.example.reader',bounds:[100,1500,900,1700],clickable:true,editable:true,password:false,focused}],observedAt:new Date().toISOString(),fingerprint:'same-editor'});
function fixture(){
 const directory=mkdtempSync(join(tmpdir(),'phone-input-hint-')),store=new Store(directory);const prompts:string[]=[];let writes=0,focused=false;
 store.saveConfig({...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,models:{planning:{provider:'fixture',model:'text'},vision:null,summary:null}});
 store.set('maintenanceDay',new Date().toISOString().slice(0,10));store.set('lastBackup',new Date().toISOString());
 const runtime=new Runtime(store,{status:async()=>editor(focused),observe:async()=>editor(focused),execute:async()=>{if(!focused)throw Object.assign(new Error('Requested node is not currently focused, editable and non-password'),{code:'INPUT_NOT_FOCUSED'});writes++;return {acknowledged:true};},abort(){}},{catalog:()=>[],resolve:()=>null,visionReady:()=>false,generate:async input=>{prompts.push(input.prompt);return {text:JSON.stringify({reason:'先把话说进输入框',outcome:'continue',action:{kind:'text',nodeId:'composer',text:'你好'}}),inputTokens:1,outputTokens:1,usageKnown:true};}});
 return {store,runtime,prompts,get writes(){return writes;},focus(){focused=true;},async close(){await runtime.dispose();store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));rmSync(directory,{recursive:true,force:true});}};
}

test('a refused unfocused input teaches the next round a plain-language focus hint',async()=>{
 const f=fixture();try{
  f.runtime.control('running');await f.runtime.tick();
  assert.equal(f.writes,0);assert.equal(f.runtime.snapshot().executionProgress.attempts[0].stage,'NOT_DISPATCHED');
  await f.runtime.tick();
  assert.match(f.prompts[1],/"inputHint":\{/);assert.match(f.prompts[1],/先照着当前画面点一下输入栏/);assert.match(f.prompts[1],/不是失败/);
 }finally{await f.close();}
});

test('once the text is actually dispatched the hint disappears from the following decision',async()=>{
 const f=fixture();try{
  f.runtime.control('running');await f.runtime.tick();            // refused, hint set
  f.focus();await f.runtime.tick();                                // hint present, then the text dispatch succeeds
  assert.equal(f.writes,1,'the guidance does not replay the text by itself');
  await f.runtime.tick();
  assert.equal(f.prompts[2].includes('"inputHint":null'),true);
  assert.equal(f.store.get('lastInputHint'),null);
 }finally{await f.close();}
});
