import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {Runtime} from '../src/runtime.js';
import {Store} from '../src/store.js';
import {defaultConfig,type Observation} from '../src/types.js';
// A canvas WeChat page: empty UI tree, so she reaches for inspect to find words.
const canvas=():Observation=>({serial:'FIXTURE',connected:true,package:'com.tencent.mm',battery:90,temperature:25,width:1080,height:2408,ui:[],observedAt:new Date().toISOString(),fingerprint:'canvas'});
function fixture(){
 const directory=mkdtempSync(join(tmpdir(),'phone-inspect-')),store=new Store(directory);const prompts:string[]=[];let round=0;
 store.saveConfig({...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,everydayActions:true,freeRoam:true,models:{planning:{provider:'fixture',model:'text'},vision:null,summary:null}});
 store.set('maintenanceDay',new Date().toISOString().slice(0,10));store.set('lastBackup',new Date().toISOString());
 const runtime=new Runtime(store,{status:async()=>canvas(),observe:async()=>canvas(),execute:async action=>{
  if(action.kind!=='inspect')throw new Error('fixture only inspects');
  return {performed:true,kind:'inspect',engine:'tesseract-chi_sim+eng',textTargets:[{text:'alice',box:[91,120,322,190],tap:[206,155],confidence:96.6},{text:'发送',box:[900,2180,1010,2250],tap:[955,2215],confidence:91.2}]};
 },abort(){}},{catalog:()=>[],resolve:()=>null,visionReady:()=>false,generate:async input=>{prompts.push(input.prompt);round++;
  // Round 1: she chooses inspect. Round 2: after seeing textTargets she taps the send box.
  const action=round===1?{kind:'inspect'}:{kind:'tap',x:955,y:2215};
  return {text:JSON.stringify({reason:round===1?'看不清发送键在哪，凑近识别一下':'OCR 告诉我发送键在右下角，点它',outcome:'continue',action}),inputTokens:1,outputTokens:1,usageKnown:true};}});
 return {store,runtime,prompts,async close(){await runtime.dispose();store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));rmSync(directory,{recursive:true,force:true});}};
}

test('inspect reads the screen locally and hands word boxes with device coordinates to the next decision',async()=>{
 const f=fixture();try{
  f.runtime.control('running');await f.runtime.tick();          // inspect dispatched, results staged
  const inspectEvent=f.store.events(40).find(e=>e.kind==='action-result'&&e.data.action?.kind==='inspect');assert.ok(inspectEvent,'inspect reaches the device');
  await f.runtime.tick();                                         // next round sees textTargets
  assert.match(f.prompts[1],/"textTargets":\{/);assert.match(f.prompts[1],/alice/);
   // next.md: stale OCR boxes are one-round word hints only, never reusable tap coordinates.
   assert.doesNotMatch(f.prompts[1],/"tap":\[206,155\]/);assert.match(f.prompts[1],/不是当前坐标/);
  assert.match(f.prompts[0],/\{kind:'inspect'\}/,'the action vocabulary teaches her inspect exists');
  // textTargets is consume-once: a third round no longer carries it.
  await f.runtime.tick();
  assert.equal(f.prompts[2].includes('"textTargets":null'),true,'a screen read is a hint for one round, not a standing overlay');
 }finally{f.close();}
});

test('inspect is refused on a protected screen unless free life is on',async()=>{
 const f=fixture();try{f.store.saveConfig({...f.store.config(),freeRoam:false,everydayActions:true});
  // A password field on screen makes the observation sensitive; inspect must not run.
  f.runtime.control('running');
  const verdict=f.runtime.safety.check({kind:'inspect' as any},{...canvas(),ui:[{id:'pw',text:'',description:'密码',resourceId:'pw',className:'EditText',package:'com.tencent.mm',bounds:[0,100,100,200],clickable:false,editable:true,password:true,focused:false}],sensitive:true},f.store.config(),null);
  assert.equal(verdict.allowed,false,'no screen-text reading over a credential surface');
 }finally{f.close();}
});
