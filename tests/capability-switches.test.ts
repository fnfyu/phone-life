import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Safety } from '../src/safety.js';
import { Store } from '../src/store.js';
import { defaultConfig, type Observation } from '../src/types.js';

function setup(pkg='com.android.vending',label='Install') {
 const dir=mkdtempSync(join(tmpdir(),'phone-capability-'));const store=new Store(dir);const safety=new Safety(store);
 const c=structuredClone(defaultConfig);c.serial='fixture';c.allowApps=[pkg];
 const o:Observation={serial:'fixture',connected:true,package:pkg,battery:80,temperature:30,width:1080,height:1920,ui:[{id:'ui-0',text:label,description:'',resourceId:'',className:'Button',package:pkg,bounds:[10,20,300,80],clickable:true,editable:false,password:false}],observedAt:new Date().toISOString(),fingerprint:'capability'};
 return {dir,store,safety,c,o};
}

test('app installation is opt-in and confined to store/system installer buttons',()=>{
 const f=setup();try{
  assert.equal(f.safety.check({kind:'tap',nodeId:'ui-0'},f.o,f.c,null).allowed,false);
  f.c.allowAppInstalls=true;
   assert.equal(f.safety.check({kind:'tap',nodeId:'ui-0'},f.o,f.c,null).allowed,true);
  f.o.ui[0].text='Uninstall';
  assert.equal(f.safety.check({kind:'tap',nodeId:'ui-0'},f.o,f.c,null).allowed,false);
  f.o.ui[0].text='Install';
  const installer=setup('com.google.android.packageinstaller','Install');try{
   installer.c.allowAppInstalls=true;installer.c.allowApps=[];
   assert.equal(installer.safety.canObserve(installer.o.package,installer.c),true);
   assert.equal(installer.safety.check({kind:'tap',nodeId:'ui-0'},installer.o,installer.c,null).allowed,true);
  }finally{installer.store.close();rmSync(installer.dir,{recursive:true,force:true});}
  assert.equal(f.safety.check({kind:'tap',nodeId:'ui-0'},f.o,{...f.c,allowAppInstalls:false},null).allowed,false);
 }finally{f.store.close();rmSync(f.dir,{recursive:true,force:true});}
});

test('payment access never bypasses one-time approval or credential protection',()=>{
 const f=setup('org.example.shop','Buy now');try{
  assert.equal(f.safety.check({kind:'tap',nodeId:'ui-0'},f.o,f.c,null).allowed,false);
  assert.equal(f.safety.check({kind:'tap',x:50,y:40},f.o,f.c,null).allowed,false);
  f.c.allowPurchases=true;
  const payment=f.safety.check({kind:'tap',nodeId:'ui-0'},f.o,f.c,null);
  assert.equal(payment.allowed,false);assert.ok(payment.approval);
  const approved=f.safety.approve(payment.approval!.id,true);
  assert.equal(f.safety.consume(approved,f.o,f.c,null).kind,'tap');
  f.o.ui[0].text='CVV security code';
  assert.equal(f.safety.check({kind:'tap',nodeId:'ui-0'},f.o,f.c,null).allowed,false);
  assert.equal(f.safety.check({kind:'text',nodeId:'ui-0',text:'123'},f.o,f.c,null).allowed,false);
  f.o.sensitive=true;
  assert.equal(f.safety.check({kind:'tap',nodeId:'ui-0'},f.o,f.c,null).allowed,false);
 }finally{f.store.close();rmSync(f.dir,{recursive:true,force:true});}
});

test('semantic QQ sending requires opt-in; owner-relaxed chat taps follow the auto-message switch',()=>{
 const f=setup('com.tencent.mobileqq','发送');try{
  f.c.allowApps=['com.tencent.mobileqq'];f.c.dataConsent=true;
  f.o.ui[0].bounds=[800,1800,1040,1910];
  f.o.ui.unshift({id:'qq-title',text:'主人QQ',description:'',resourceId:'',className:'TextView',package:f.o.package,bounds:[350,20,700,130],clickable:false,editable:false,password:false});
  assert.equal(f.c.allowAutoMessages,false);const pending=f.safety.check({kind:'send_chat',conversationId:'fixture-conversation',expectedText:'你好'},f.o,f.c,null);assert.equal(pending.allowed,false);assert.ok(pending.approval);
  assert.equal(f.safety.check({kind:'tap',nodeId:'ui-0'},f.o,f.c,null).allowed,false);
  f.c.allowAutoMessages=true;const semantic={kind:'send_chat' as const,conversationId:'fixture-conversation',expectedText:'你好'};assert.equal(f.safety.check(semantic,f.o,f.c,null).allowed,true);
  assert.equal(f.safety.check({kind:'tap',nodeId:'ui-0'},f.o,f.c,null).allowed,true);
  f.o.ui[1].text='';f.o.ui[1].description='';f.o.ui[1].resourceId='';
  assert.equal(f.safety.check({kind:'tap',nodeId:'ui-0'},f.o,f.c,null).allowed,true);
  f.o.ui[1].text='发送';f.o.ui[0].text='工作群';
  assert.equal(f.safety.check({kind:'tap',nodeId:'ui-0'},f.o,f.c,null).allowed,true);
 }finally{f.store.close();rmSync(f.dir,{recursive:true,force:true});}
});

test('Alipay exception follows payment toggle and empty-or-populated app scope',()=>{
 const f=setup('com.eg.android.AlipayGphone','支付');try{
  f.c.sensitiveApps.push('com.eg.android.AlipayGphone');
  assert.equal(f.safety.canObserve(f.o.package,f.c),false);
  f.c.allowPurchases=true;
  assert.equal(f.safety.canObserve(f.o.package,f.c),true);
  assert.deepEqual(f.safety.allowedSensitivePackages(f.c),['com.eg.android.AlipayGphone']);
  assert.equal(f.safety.observedSensitivePackages(f.c).includes(f.o.package),false);
  f.c.allowApps=[];
  assert.equal(f.safety.canObserve(f.o.package,f.c),true);
  assert.deepEqual(f.safety.allowedSensitivePackages(f.c),['com.eg.android.AlipayGphone']);
  f.c.allowApps=['org.example.reader'];
  assert.equal(f.safety.canObserve(f.o.package,f.c),false);
  assert.deepEqual(f.safety.allowedSensitivePackages(f.c),[]);
  f.o.sensitive=true;
  assert.equal(f.safety.check({kind:'tap',nodeId:'ui-0'},f.o,f.c,null).allowed,false);
 }finally{f.store.close();rmSync(f.dir,{recursive:true,force:true});}
});
