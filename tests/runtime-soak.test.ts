import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { Runtime } from '../src/runtime.js';
import { defaultConfig, type Observation } from '../src/types.js';

test('accelerated endurance fixture: multiple goals, sleep, disconnect, restart and emergency', async () => {
 const directory=mkdtempSync(join(tmpdir(),'phone-life-endurance-'));let store=new Store(directory);
 const c=structuredClone(defaultConfig);Object.assign(c,{serial:'fixture-device',allowApps:['org.fixture.reader'],dataConsent:true,dedicatedDeviceConfirmed:true});c.models.planning={provider:'fixture',model:'fixture'};c.budget.requests=1000;c.budget.inputTokens=5000000;c.budget.outputTokens=1000000;store.saveConfig(c);
 let connected=true,step=0,actions=0,calls=0;const observation=():Observation=>({serial:c.serial,connected,package:'org.fixture.reader',battery:80,temperature:30,width:1080,height:1920,ui:[{id:'next',text:'下一页 '+step,description:'',resourceId:'next',className:'Button',package:'org.fixture.reader',bounds:[0,0,80,80],clickable:true,editable:false,password:false}],observedAt:new Date().toISOString(),fingerprint:'screen-'+step});
 const device={async status(){return observation();},async observe(){return observation();},async execute(){actions++;step++;},abort(){}};
 const model={catalog(){return [];},resolve(){return {};},async generate(){calls++;const pos=calls%8;const d=pos===0?{reason:'fixture rest transition',outcome:'rest',restSeconds:30}:pos===7?{reason:'fixture bounded goal result',outcome:'completed'}:{goal:{title:'Fixture topic '+Math.floor(calls/8),reason:'explicit test model fixture'},reason:'fixture navigation',outcome:'continue',action:{kind:'tap',nodeId:'next'}};return {text:JSON.stringify(d),inputTokens:150,outputTokens:60,usageKnown:true};}};
 let runtime=new Runtime(store,device,model,async()=>{});
 try{
  runtime.control('running');
  for(let i=0;i<160;i++){
   if(i!==40&&runtime.snapshot().phase==='sleeping'){store.set('sleepUntil',null);store.set('wakeAt',new Date(Date.now()-1000).toISOString());runtime.wake();}
    if(i===40){store.set('sleepUntil',null);store.set('wakeAt',new Date(Date.now()-1000).toISOString());connected=false;const before=calls;await runtime.tick();assert.equal(runtime.phase,'waiting-device');assert.equal(calls,before);connected=true;}
   
   if(i===80){await runtime.dispose();const prior=store.goals().length;store.close();store=new Store(directory);runtime=new Runtime(store,device,model,async()=>{});assert.equal(store.get('mode'),'running');assert.equal(store.goals().length,prior);}
   await runtime.tick();
  }
  assert.ok(actions>30,JSON.stringify({actions,calls,phase:runtime.phase,reason:runtime.reason,progress:runtime.snapshot().executionProgress,mode:runtime.mode()}));assert.ok(store.goals().length>5);assert.ok(store.events(500).some((e:any)=>e.kind==='rest'));assert.ok(store.memories().length>0);
  runtime.control('emergency');const before=actions;await runtime.tick();assert.equal(actions,before);assert.equal(store.get('mode'),'emergency');
 }finally{await runtime.dispose();store.close();rmSync(directory,{recursive:true,force:true});}
});
