import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {Runtime} from '../src/runtime.js';
import {Store} from '../src/store.js';
import {defaultConfig,type Observation} from '../src/types.js';
// WeChat canvas chat: empty UI tree; pixels change when the keyboard rises/falls while the semantic page stays identical.
// The send button sits in the bottom 30% so the coordinate tap counts as a sensitive send-area action.
let look=0;
const canvas=():Observation=>({serial:'FIXTURE',connected:true,package:'com.tencent.mm',battery:90,temperature:25,width:1080,height:2408,ui:[],observedAt:new Date().toISOString(),fingerprint:'canvas-page',screenshot:'IMG'+(look%2),visualFingerprint:'VIS'+(look%2)});
function fixture(){
 const directory=mkdtempSync(join(tmpdir(),'phone-send-tap-retry-')),store=new Store(directory);const dispatched:{x:number;y:number}[]=[];
 store.saveConfig({...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,allowAutoMessages:true,allowVisualActions:true,models:{planning:{provider:'fixture',model:'text'},vision:null,summary:null}});
 store.set('maintenanceDay',new Date().toISOString().slice(0,10));store.set('lastBackup',new Date().toISOString());
 const runtime=new Runtime(store,{
  status:async()=>canvas(),
  observe:async()=>{look++;return canvas();},
  execute:async action=>{if(action.kind!=='tap')throw new Error('fixture only taps');dispatched.push({x:action.x!,y:action.y!});return {acknowledged:true};},
  abort(){},
 },{catalog:()=>[],resolve:()=>null,visionReady:()=>false,generate:async()=>({text:JSON.stringify({reason:'草稿还在输入框，刚才那下点在键盘上了；按当前画面再点一次发送，下轮回读确认',outcome:'continue',action:{kind:'tap',x:968,y:2214}}),inputTokens:1,outputTokens:1,usageKnown:true})});
 return {store,runtime,dispatched,async close(){await runtime.dispose();store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));rmSync(directory,{recursive:true,force:true});}};
}

test('a human re-tap of the canvas send button after an unverified first tap is allowed to dispatch',async()=>{
 const f=fixture();try{
  f.runtime.control('running');await f.runtime.tick();
  assert.equal(f.dispatched.length,1);
  const first=f.runtime.snapshot().executionProgress.attempts.find((a:{actionKind:string})=>a.actionKind==='tap')!;
  assert.equal(first.sensitiveRepeat,true,'send-area tap counts as a sensitive action');
  assert.ok(['DISPATCH_OUTCOME_UNKNOWN','ACKNOWLEDGED_OUTCOME_UNKNOWN'].includes(first.stage),'first tap outcome still unverified');
  await f.runtime.tick();
  assert.equal(f.dispatched.length,2,'after re-reading the screen she may tap send again like a person');
  assert.equal(f.store.events(40).some(e=>e.kind==='execution-repeat-prevented'),false,'the uncertain-repeat guard must not veto human visual retries');
 }finally{f.close();}
});
