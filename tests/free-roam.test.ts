import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Safety} from '../src/safety.js';
import {Runtime} from '../src/runtime.js';
import {Store} from '../src/store.js';
import {defaultConfig,type Config,type Observation} from '../src/types.js';
import {socialBlockReason,socialPolicyStatus} from '../src/social-policy.js';

const dir=mkdtempSync(join(tmpdir(),'phone-free-roam-'));const store=new Store(dir);const safety=new Safety(store);
const screen=(over:Partial<Observation>={}):Observation=>({serial:'FIXTURE',connected:true,package:'com.android.settings',battery:90,temperature:25,width:1080,height:2408,ui:[{id:'n1',text:'',description:'支付密码',resourceId:'pw',className:'EditText',package:'com.android.settings',bounds:[0,2000,1000,2080],clickable:false,editable:true,password:true,focused:false}],observedAt:new Date().toISOString(),fingerprint:'f',...over});
const base:Config={...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,allowApps:[],denyApps:['com.bank.app'],sensitiveApps:['com.bank.app']};

test.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});

test('without freeRoam the classic gates deny what they always denied',()=>{
 const o=screen();
 assert.equal(safety.check({kind:'launch',package:'com.bank.app'},o,base,null).allowed,false,'deny app blocked');
 assert.equal(safety.check({kind:'tap',nodeId:'n1'},o,base,null).allowed,false,'credential field blocked');
 assert.equal(safety.check({kind:'tap',x:500,y:500},o,base,null).allowed,false,'coordinate tap refused outside allowed scope');
});

test('freeRoam lets every application gate step aside but keeps coordinates and device identity',()=>{
 const c={...base,freeRoam:true};const o=screen();
 assert.equal(safety.check({kind:'launch',package:'com.bank.app'},o,c,null).allowed,true,'deny list no longer gates the owner-chosen device');
 assert.equal(safety.check({kind:'tap',nodeId:'n1'},o,c,null).allowed,true,'even a credential field is allowed to attempt');
 assert.equal(safety.check({kind:'text',nodeId:'n1',text:'123456'},o,c,null).allowed,true,'typing into password allowed under owner responsibility');
 assert.equal(safety.check({kind:'tap',x:500,y:500},o,c,null).allowed,true,'coordinate tap allowed without allowVisualActions');
 assert.equal(safety.check({kind:'key',key:'power'},o,c,null).allowed,true,'any key allowed');
 const clipped=safety.check({kind:'tap',x:2000,y:300},o,c,null);assert.equal(clipped.allowed,true);if(clipped.allowed)assert.deepEqual(clipped.action,{kind:'tap',x:1079,y:300},'free coordinates use the nearest phone point');
 assert.equal(safety.check({kind:'launch',package:'com.any'},screen({serial:'OTHER'}),c,null).allowed,false,'serial mismatch still refused');
});

test('freeRoam lifts quiet hours, cooldown and hourly limits for sends',()=>{
 const c={...base,freeRoam:true,socialQuietHours:{enabled:true,start:'00:00',end:'23:59'},socialCooldownSeconds:3600,socialHourlyLimit:1};
 assert.equal(socialPolicyStatus(c,new Date().toISOString(),99).canSend,true,'quiet+cooldown+hourly all lifted in status');
 assert.equal(socialBlockReason(c,{kind:'send_chat',conversationId:'x',expectedText:'hi'},'com.tencent.mm',new Date().toISOString(),99),undefined,'send command has no policy block');
 assert.ok(socialBlockReason({...base,socialHourlyLimit:1},{kind:'send_chat',conversationId:'x',expectedText:'hi'},'com.tencent.mm',null,5),'without freeRoam the hourly limit still bites');
});

test('free-roam observation masks keep screenshots flowing over sensitive surfaces',()=>{
 assert.deepEqual(safety.observedSensitivePackages({...base,freeRoam:true}),[],'no surface hides the screen in free-roam');
 assert.ok(safety.observedSensitivePackages(base).includes('com.bank.app'),'normal mode still masks');
});

test('freeRoam keeps credential screens visible and does not stop for budget, low battery, or high temperature',async()=>{
 const d=mkdtempSync(join(tmpdir(),'phone-free-roam-rt-'));
 const s=new Store(d);
 const cfg:Config={...base,freeRoam:true,minimumBattery:20,maximumTemperature:42,models:{planning:{provider:'fixture',model:'text'},vision:null,summary:null},budget:{...base.budget,requests:0,inputTokens:0,outputTokens:0,cny:0}};
 s.saveConfig(cfg);
 const loginScreen=screen({
  package:'com.example.login',
  battery:5,
  temperature:48,
  screenshot:'ZmFrZS1wbmc=',
  ui:[
   {id:'u0',text:'登录',description:'',resourceId:'login-title',className:'TextView',package:'com.example.login',bounds:[0,0,500,100],clickable:false,editable:false,password:false,focused:false},
   {id:'u1',text:'',description:'输入密码',resourceId:'pw',className:'EditText',package:'com.example.login',bounds:[0,200,1000,300],clickable:true,editable:true,password:true,focused:true},
   {id:'u2',text:'验证码',description:'输入验证码',resourceId:'otp',className:'EditText',package:'com.example.login',bounds:[0,320,1000,420],clickable:true,editable:true,password:false,focused:false},
  ],
 });
 let seenPrompt='';
 let seenScreenshot:string|undefined;
 let actions=0;
 let rt:Runtime|undefined;
 try{
  assert.equal(s.budgetExhausted(cfg),false,'budget exhaustion does not block freeRoam');
  rt=new Runtime(s,{
   async status(){return {...structuredClone(loginScreen),observedAt:new Date().toISOString()};},
   async observe(){return {...structuredClone(loginScreen),observedAt:new Date().toISOString()};},
   async execute(){actions++;return {acknowledged:true};},
   abort(){},
  },{
   catalog(){return [];},
   resolve(){return {};},
   visionReady(){return true;},
   async generate(input){
    seenPrompt=input.prompt;
    seenScreenshot=input.screenshot;
    return {text:JSON.stringify({reason:'看清登录页继续操作',outcome:'continue',action:{kind:'tap',nodeId:'u1'}}),inputTokens:120,outputTokens:40,usageKnown:true};
   },
  });
  rt.control('running');
  await rt.tick();
  assert.equal(rt.phase,'running');
  assert.equal(actions,1);
  assert.ok(seenPrompt.includes('登录'),'login page text reaches model in freeRoam');
  assert.ok(seenPrompt.includes('输入密码'),'password node stays visible in freeRoam');
  assert.ok(seenPrompt.includes('验证码'),'otp node stays visible in freeRoam');
  assert.equal(seenScreenshot,'ZmFrZS1wbmc=','screenshot of login page reaches vision model in freeRoam');
  assert.ok(rt.lastObservation);
  assert.equal(rt.lastObservation?.sensitive,undefined);
  assert.equal(rt.lastObservation?.screenshot,'ZmFrZS1wbmc=');
  assert.equal(s.usage().requests,1,'usage is still recorded honestly');
  assert.equal(seenPrompt.includes('"monotonyScore"'),true,'freeRoam preserves monotonyScore as a non-binding cue');
  assert.equal(seenPrompt.includes('"curiosityDrive"'),true,'freeRoam preserves curiosityDrive in lifeRhythm');
 }finally{
  await rt?.dispose();s.close();rmSync(d,{recursive:true,force:true});
 }
});

test('freeRoam surfaces freshApps and focusDrift when monotonous browsing occurs',async()=>{
 const d=mkdtempSync(join(tmpdir(),'phone-free-roam-explore-'));
 const s=new Store(d);
 const cfg:Config={...base,freeRoam:true,models:{planning:{provider:'fixture',model:'text'},vision:null,summary:null}};
 s.saveConfig(cfg);
 s.set('installedApps',[
  {package:'com.max.xiaoheihe',label:'小黑盒'},
  {package:'cn.toside.music.mobile',label:'LX Music'},
 ]);
 const obs=screen({package:'com.max.xiaoheihe',fingerprint:'mono-1',ui:[{id:'u1',text:'推荐帖子',description:'',resourceId:'t',className:'TextView',package:'com.max.xiaoheihe',bounds:[0,0,500,100],clickable:false,editable:false,password:false,focused:false}]});
 let seenPrompt='';
 let seenTemp:number|undefined;
 let rt:Runtime|undefined;
 try{
  rt=new Runtime(s,{
   async status(){return {...structuredClone(obs),observedAt:new Date().toISOString()};},
   async observe(){return {...structuredClone(obs),observedAt:new Date().toISOString()};},
   async execute(){return {acknowledged:true};},
   abort(){},
  },{
   catalog(){return [];},
   resolve(){return {};},
   visionReady(){return false;},
   async generate(input){
    seenPrompt=input.prompt;
    seenTemp=input.temperature;
    return {text:JSON.stringify({reason:'去逛逛没打开过的应用',outcome:'continue',action:{kind:'launch',package:'cn.toside.music.mobile'}}),inputTokens:80,outputTokens:20,usageKnown:true};
   },
  });
  for(let i=0;i<8;i++){
   const stepObs={...obs,fingerprint:'mono-'+i};
   rt.attentionDynamics.recordObservation(stepObs,undefined);
   rt.attentionDynamics.recordAction({kind:'scroll',direction:'down',distance:'medium',area:'full'},stepObs);
  }
  rt.control('running');
  await rt.tick();
  assert.ok(seenPrompt.includes('"freshApps"'),'freeRoam surfaces freshApps for exploration');
  assert.ok(seenPrompt.includes('"focusDrift"'),'freeRoam surfaces focusDrift when scroll streak builds');
  assert.equal(seenTemp,0.95,'monotonous freeRoam turn uses elevated exploration temperature');
 }finally{
  await rt?.dispose();s.close();rmSync(d,{recursive:true,force:true});
 }
});
