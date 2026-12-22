import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {Store} from '../src/store.js';
import {Runtime} from '../src/runtime.js';
import {defaultConfig,type Observation} from '../src/types.js';

function fixture(){const directory=mkdtempSync(join(tmpdir(),'phone-life-observe-'));const store=new Store(directory);store.saveConfig({...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,models:{planning:{provider:'fixture',model:'image'},vision:null,summary:null}});return {store,close(){store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));assert.ok(directory.includes('phone-life-observe-'));rmSync(directory,{recursive:true,force:true});}};}
function observation(image:string,imageEnabled:boolean):Observation{return {serial:'FIXTURE',connected:true,package:'com.example.player',width:1080,height:1920,battery:80,temperature:30,ui:[{id:'ui-0',text:'播放器',description:'',resourceId:'player',className:'View',package:'com.example.player',bounds:[0,0,100,100],clickable:true,editable:false,password:false}],fingerprint:'static-player-controls',observedAt:new Date().toISOString(),...(imageEnabled?{screenshot:image}:{} )};}

test('post-action popup pixels reach the next same-brain decision even after the transient popup is gone',async()=>{
 const f=fixture();let runtime:Runtime|undefined;try{
  let actions=0,popup=false,calls=0;
  runtime=new Runtime(f.store,{status:async()=>observation('BASE',false),observe:async images=>{
   const image=popup?'TRANSIENT_POPUP':'BASE';popup=false;return observation(image,images);
  },execute:async()=>{actions++;popup=true;return {acknowledged:true};},abort(){}},{catalog:()=>[],resolve:()=>null,visionReady:()=>true,generate:async input=>{
   calls++;
   if(calls===1)return {text:JSON.stringify({reason:'点击播放',outcome:'continue',action:{kind:'tap',x:500,y:900}}),inputTokens:1,outputTokens:1,usageKnown:true};
   assert.equal(input.screenshot,'BASE','current screen is separate from action feedback');
   assert.ok(input.frames?.some(frame=>frame.screenshot==='TRANSIENT_POPUP'),'early effect evidence must not disappear with a transient popup');
   return {text:JSON.stringify({reason:'已看到动作后弹窗，不能认定没反应',outcome:'rest'}),inputTokens:1,outputTokens:1,usageKnown:true};
  }});
  runtime.control('running');await runtime.tick();
  const result=f.store.events(20).find(e=>e.kind==='action-result')!;
  assert.equal(result.data.effect?.visualChanged,true,'static UI does not imply unchanged video pixels');
  assert.notEqual(result.data.changed,false,'unchanged controls are not failure evidence');
  await runtime.tick();assert.equal(calls,2);assert.equal(actions,1,'never replay the click');
  assert.equal(runtime.cachedObservation()?.screenshot,'BASE');
  f.store.saveConfig({...f.store.config(),denyApps:['com.example.player']});
  assert.equal(runtime.cachedObservation()?.screenshot,undefined,'cached screenshots respect current revocation');assert.deepEqual(runtime.cachedObservation()?.ui,[]);
 }finally{await runtime?.dispose();f.close();}
});
