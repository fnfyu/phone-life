import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Store} from '../src/store.js';
import {defaultConfig,type Observation} from '../src/types.js';
import type {Runtime as RuntimeType} from '../src/runtime.js';

// The same isolated fixture can also check an installed release without a real phone/model.
const runtimeUrl=process.env.PHONE_LIFE_TEST_PACKAGE
 ?pathToFileURL(join(process.env.PHONE_LIFE_TEST_PACKAGE,'src/runtime.ts')).href
 :new URL('../src/runtime.js',import.meta.url).href;
const {Runtime}=await import(runtimeUrl) as {Runtime:typeof RuntimeType};
const browser='com.quark.browser';
const screen=(n:number):Observation=>({serial:'FIXTURE',connected:true,package:browser,battery:90,temperature:25,width:1080,height:2408,observedAt:new Date().toISOString(),fingerprint:'capture-'+n,uiFingerprint:'capture-'+n,ui:[{id:'address',text:'放妻书',description:'地址栏',resourceId:'browser:address',className:'Button',package:browser,bounds:[30,2100,1000,2250],clickable:true,editable:false,password:false}]});

async function run(change:'pixels'|'controls'|'package',kind:'open_url'|'tap'='open_url'){
 const directory=mkdtempSync(join(tmpdir(),'phone-url-freshness-')),store=new Store(directory);let observations=0,writes=0;
 store.saveConfig({...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,models:{planning:{provider:'fixture',model:'text'},vision:null,summary:null}});
 store.set('lastBackup',new Date().toISOString());store.set('maintenanceDay',new Date().toISOString().slice(0,10));
 const runtime=new Runtime(store,{status:async()=>screen(0),observe:async()=>{const o=screen(++observations);if(observations===2&&change==='controls')o.ui.push({...o.ui[0],id:'banner',text:'新的推荐',resourceId:'browser:banner'});if(observations===2&&change==='package')o.package='com.example.other';return o;},execute:async action=>{assert.equal(action.kind,kind);writes++;return {acknowledged:true};},abort(){}},{catalog:()=>[],resolve:()=>null,visionReady:()=>false,generate:async()=>({text:JSON.stringify({reason:'换入口搜索敦煌放良书原文',outcome:'continue',action:kind==='open_url'?{kind:'open_url',url:'https://www.bing.com/search?q=敦煌放良书原文'}:{kind:'tap',nodeId:'address'}}),inputTokens:1,outputTokens:1,usageKnown:true})});
 try{runtime.control('running');await runtime.tick();return {writes,reason:runtime.reason,nextAction:runtime.nextAction,events:store.events(30)};}
 finally{await runtime.dispose();store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));rmSync(directory,{recursive:true,force:true});}
}

test('open_url executes once when only the capture fingerprint changes instead of looping on 画面已经变化',async()=>{
 const result=await run('pixels');assert.equal(result.writes,1,result.reason);assert.ok(result.events.some(e=>e.kind==='command-acknowledged'));
});

test('open_url is independent of changed page controls in the same foreground app',async()=>{
 const result=await run('controls');assert.equal(result.writes,1,result.reason);
});

test('a node tap uses the selected control without another validation observation',async()=>{
 const result=await run('controls','tap');assert.equal(result.writes,1);assert.ok(result.events.some(e=>e.kind==='command-acknowledged'));assert.equal(result.events.some(e=>e.kind==='action-precheck-discarded'),false);
});

test('foreground change does not discard the proposed URL action',async()=>{
 const result=await run('package');assert.equal(result.writes,1);assert.equal(result.events.some(e=>e.kind==='action-precheck-discarded'),false);
});
