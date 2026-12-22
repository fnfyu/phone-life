import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve,basename} from 'node:path';
import {Store} from '../src/store.js';
import {Safety,parseAction} from '../src/safety.js';
import {defaultConfig,type Observation} from '../src/types.js';
const id='12345678-1234-1234-1234-123456789abc';
function fixture(run:(s:Safety,o:Observation,c:typeof defaultConfig)=>void){const root=mkdtempSync(join(tmpdir(),'phone-life-semantic-safety-'));const store=new Store(root);try{run(new Safety(store),{serial:'fixture',connected:true,package:'com.tencent.mm',battery:90,temperature:25,width:1080,height:2408,ui:[{id:'ui-1',text:'',description:'消息',resourceId:'chat_input',className:'android.widget.EditText',package:'com.tencent.mm',bounds:[100,1800,900,1900],editable:true,password:false,focused:false,clickable:true}],screenshot:'synthetic-only',observedAt:'2026-10-17T00:00:00Z',fingerprint:'fixture'}, {...defaultConfig,serial:'fixture',dataConsent:true,dedicatedDeviceConfirmed:true,allowAutoMessages:true,allowVoice:true,allowAttachmentReading:true});}finally{store.close();assert.equal(dirname(resolve(root)).toLowerCase(),resolve(tmpdir()).toLowerCase());assert.ok(basename(root).startsWith('phone-life-semantic-safety-'));rmSync(root,{recursive:true,force:true});}}
test('semantic composition can acquire a normal unfocused editor, but never a credential field',()=>fixture((s,o,c)=>{
 const a=parseAction({kind:'compose_text',nodeId:'ui-1',text:'你好'});assert.equal(s.check(a,o,c,null,false).allowed,true);
 o.ui[0].password=true;assert.equal(s.check(a,o,c,null,false).allowed,false);
}));
test('visual focus requires screen bounds and the existing visual capability',()=>fixture((s,o,c)=>{
 const a=parseAction({kind:'compose_text',text:'你好',focus:{x:500,y:1850}});assert.equal(s.check(a,o,c,null,false).allowed,true);
 assert.equal(s.check(a,o,{...c,allowVisualActions:false},null,false).allowed,false);
 assert.equal(s.check(parseAction({kind:'compose_text',text:'hi',focus:{x:1080,y:1850}}),o,c,null,false).allowed,false);
}));
test('semantic sending remains bound to messaging and the ordinary auto-message authorization',()=>fixture((s,o,c)=>{
 const a=parseAction({kind:'send_chat',conversationId:'wechat:fixture',expectedText:'你好'});assert.equal(s.check(a,o,c,null,false).allowed,true);
 assert.equal(s.check(a,o,{...c,allowAutoMessages:false},null,false).allowed,false);
 assert.equal(s.check(a,{...o,package:'com.example.reader'},c,null,false).allowed,false);
}));
test('original reading and local voice conversion require their own existing data and capability gates',()=>fixture((s,o,c)=>{
 assert.equal(s.check(parseAction({kind:'read_attachment',id}),o,c,null,false).allowed,true);
 assert.equal(s.check(parseAction({kind:'read_attachment',id}),o,{...c,allowAttachmentReading:false},null,false).allowed,false);
 assert.equal(s.check(parseAction({kind:'voice_convert',sourceId:id,mode:'speech'}),o,c,null,false).allowed,true);
 assert.equal(s.check(parseAction({kind:'voice_convert',sourceId:id,mode:'speech'}),o,{...c,allowVoice:false},null,false).allowed,false);
}));
