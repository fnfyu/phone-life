import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {Runtime,type DevicePort,type ModelPort} from '../src/runtime.js';
import {Store} from '../src/store.js';
import {AssetLibrary} from '../src/assets.js';
import {CompanionContent} from '../src/content.js';
import {defaultConfig,type Action,type Decision,type Observation} from '../src/types.js';

const screen=(n=0):Observation=>({serial:'FIXTURE',connected:true,package:'com.example.reader',battery:90,temperature:25,width:1080,height:1920,ui:[{id:'open',text:'阅读',description:'',resourceId:'reader:open',className:'Button',package:'com.example.reader',bounds:[100,100,300,300],clickable:true,editable:false,password:false}],observedAt:new Date().toISOString(),fingerprint:'reader-'+n,visualFingerprint:'pixels-'+n});
const failure=(code:string)=>Object.assign(new Error(code),{code});
type Input=Parameters<ModelPort['generate']>[0];
function fixture(options:{observe?:(call:number,image:boolean)=>Promise<Observation>;execute?:DevicePort['execute'];prepareDevice?:DevicePort['prepareDevice'];decide?:(input:Input,call:number)=>Decision|Promise<Decision>}={}){
 const directory=mkdtempSync(join(tmpdir(),'phone-execution-progress-'));const store=new Store(directory);const counts={models:0,observations:0,requests:0,writes:0};
 store.saveConfig({...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,models:{planning:{provider:'fixture',model:'image'},vision:null,summary:null},budget:{...defaultConfig.budget,inputTokens:10000000,outputTokens:1000000,requests:100}});store.set('lastBackup',new Date().toISOString());store.set('maintenanceDay',new Date().toISOString().slice(0,10));
 let last=screen();const runtime=new Runtime(store,{status:async()=>last,observe:async image=>{counts.observations++;last=options.observe?await options.observe(counts.observations,image):screen();return last;},execute:async(a,s)=>{counts.requests++;const result:any=options.execute?await options.execute(a,s):{acknowledged:true};if(result?.dispatched!==false)counts.writes++;return result;},prepareDevice:options.prepareDevice,abort(){}},{catalog:()=>[],resolve:()=>null,visionReady:()=>false,generate:async input=>{counts.models++;return {text:JSON.stringify(await(options.decide?.(input,counts.models)??{reason:'休息',outcome:'rest',restSeconds:60})),inputTokens:1,outputTokens:1,usageKnown:true};}});
 return {store,runtime,counts,async close(){await runtime.dispose();store.close();assert.equal(dirname(resolve(directory)),resolve(tmpdir()));assert.ok(directory.includes('phone-execution-progress-'));rmSync(directory,{recursive:true,force:true});}};
}
const click:Decision={reason:'打开阅读页',outcome:'continue',action:{kind:'tap',nodeId:'open'}};

const editor=(text='',focused=false):Observation=>({...screen(),ui:[{id:'composer',text,description:'消息输入框',resourceId:'chat:composer',className:'EditText',package:'com.example.reader',bounds:[100,1500,900,1700],clickable:true,editable:true,password:false,focused}],fingerprint:'same-editor'});

test('unfocused ordinary input is NOT_DISPATCHED needs-focus, not a generic runtime failure',async()=>{
 const f=fixture({observe:async()=>editor(),execute:async()=>{throw failure('INPUT_NOT_FOCUSED');},decide:(_input,call)=>call===1?{reason:'填写消息',outcome:'continue',action:{kind:'text',nodeId:'composer',text:'你好'}}:{reason:'先选对输入框，不重复输入',outcome:'rest',restSeconds:60}});try{
  f.runtime.control('running');await f.runtime.tick();assert.equal(f.runtime.phase,'running',f.runtime.reason);assert.equal(f.runtime.nextAction,null);assert.match(f.runtime.reason,/焦点|聚焦|输入框/);assert.equal(f.runtime.snapshot().executionProgress.attempts[0].stage,'NOT_DISPATCHED');assert.equal(f.counts.writes,0);assert.equal(f.store.events(40).some(e=>e.kind==='runtime-error'),false);
  await f.runtime.tick();assert.equal(f.counts.requests,1);assert.equal(f.counts.writes,0);assert.equal(f.runtime.phase,'sleeping');
 }finally{await f.close();}
});

test('existing text action prefers the semantic input port and verifies an actual editor echo without sending',async()=>{
 let inserted=false,semanticCalls=0;const f=fixture({observe:async()=>{const o=editor(inserted?'你好':'',inserted);o.package='com.tencent.mm';o.ui[0].package=o.package;return o;},decide:()=>({reason:'输入到实际编辑框',outcome:'continue',action:{kind:'text',nodeId:'composer',text:'你好'}})});try{
  f.runtime.device.semanticInput=async(request)=>{semanticCalls++;assert.equal(request.nodeId,'composer');assert.equal(request.expectedPackage,'com.tencent.mm');assert.equal(request.expectedFingerprint,'same-editor');inserted=true;return {dispatched:true,acknowledged:true,verified:true,sent:false,status:'input-verified'};};
  f.runtime.control('running');await f.runtime.tick();assert.equal(semanticCalls,1);assert.equal(f.counts.requests,0,'legacy execute must not also type the text');assert.equal(f.runtime.snapshot().executionProgress.attempts[0].stage,'VERIFIED');assert.equal(f.runtime.snapshot().executionProgress.attempts[0].goalAchieved,false);
 }finally{await f.close();}
});

test('explicit unverified delivery is not overridden by a generic controller verified flag',async()=>{
 const f=fixture({execute:async()=>({acknowledged:true,verified:true,sent:true,deliveryVerified:false}),decide:()=>click});try{
  f.runtime.control('running');await f.runtime.tick();const result=f.store.events(40).find(e=>e.kind==='action-result');assert.equal(result?.data.result.deliveryVerified,false);assert.equal(result?.data.commandStage,'ACKNOWLEDGED_OUTCOME_UNKNOWN');assert.equal(result?.data.businessVerified,false);
 }finally{await f.close();}
});

test('Runtime shares injected content and assets while preserving the legacy notification callback argument',async()=>{
 const f=fixture();const assets=new AssetLibrary(f.store),content=new CompanionContent(f.store,assets);const runtime=new Runtime(f.store,f.runtime.device,f.runtime.model,{assets,content});const notify=async()=>{};const legacy=new Runtime(f.store,f.runtime.device,f.runtime.model,notify);try{
  assert.equal(runtime.assets,assets);assert.equal(runtime.content,content);assert.equal(legacy.notify,notify);assert.ok(legacy.content instanceof CompanionContent);assert.equal(f.counts.models,0);assert.equal(f.counts.requests,0);
 }finally{await runtime.dispose();await legacy.dispose();await f.close();}
});

test('acknowledged clicks with unavailable post-action evidence are observation issues, not command failures',async()=>{
 const f=fixture({observe:async n=>{if(n===2)throw failure('UI_EVIDENCE_STALE');return screen();},decide:()=>click});try{
  f.runtime.control('running');await f.runtime.tick();
  assert.equal(f.counts.writes,1);assert.equal(f.store.events(50).some(e=>e.kind==='action-error'),false);
  const deferred=f.store.events(50).find(e=>e.kind==='action-verification-deferred');assert.ok(deferred);assert.equal(deferred.data.errorCode,'UI_EVIDENCE_STALE');assert.equal(deferred.data.phase,'post-observation');
  assert.equal(f.store.activityHistory(screen().package).some(e=>e.id===deferred.id),true,'the original Runtime history must retain the observation issue');
  assert.equal(f.store.get<any>('accessibilityFailuresV1')?.operations??0,0,'an observation error must not count as a failed click');
  assert.equal(f.runtime.snapshot().executionProgress.attempts[0].errorCode,undefined,'command receipt must not inherit a later observation error');
 }finally{await f.close();}
});

test('human pause during the post-action observation records interruption while retaining the command receipt',async()=>{
 let f:ReturnType<typeof fixture>;f=fixture({observe:async n=>{if(n===2){f.runtime.control('paused');throw Error('设备操作取消');}return screen();},decide:()=>click});try{
  f.runtime.control('running');await f.runtime.tick();assert.equal(f.counts.writes,1);assert.equal(f.runtime.mode(),'paused');
  assert.equal(f.store.events(50).some(e=>e.kind==='action-error'),false);const interrupted=f.store.events(50).find(e=>e.kind==='action-interrupted');assert.ok(interrupted);assert.equal(interrupted.data.commandAcknowledged,true);assert.equal(interrupted.data.phase,'post-observation');
 }finally{await f.close();}
});

test('a real dispatch error remains an action error without manufacturing an acknowledgement',async()=>{
 const f=fixture({execute:async()=>{throw failure('ADB_FAILED');},decide:()=>click});try{
  f.runtime.control('running');await f.runtime.tick();const error=f.store.events(50).find(e=>e.kind==='action-error');assert.ok(error);assert.equal(error.data.commandAcknowledged,false);assert.equal(error.data.phase,'dispatch');assert.equal(f.store.events(50).some(e=>e.kind==='action-verification-deferred'),false);
 }finally{await f.close();}
});

test('alternating already-blocked methods never self-pause; each refusal keeps the life loop running',async()=>{
 let cycle=0;const f=fixture({observe:async()=>screen(cycle),decide:(_input,call)=>({reason:'两种旧方法轮流再试',outcome:'continue',action:{kind:'key',key:call%2?'back':'home'}})});try{
  f.runtime.control('running');for(cycle=1;cycle<=6;cycle++)await f.runtime.tick();assert.equal(f.counts.writes,4);assert.equal(f.runtime.snapshot().executionProgress.blockedMethods.length,2);
  assert.equal(f.runtime.mode(),'running','owner directive: stuck methods must not halt the life loop');assert.ok(f.store.get('stuckNotice'),'stuck notice tells the next round to switch activity or ask the owner via QQ');
 }finally{await f.close();}
});

test('text in other apps keeps the legacy input port even when chat semantic input is available',async()=>{
 let semanticCalls=0;const f=fixture({observe:async()=>editor(),decide:()=>({reason:'在普通应用中输入',outcome:'continue',action:{kind:'text',nodeId:'composer',text:'普通文本'}})});try{
  f.runtime.device.semanticInput=async()=>{semanticCalls++;throw new Error('chat-only port must not handle other apps');};f.runtime.control('running');await f.runtime.tick();assert.equal(semanticCalls,0);assert.equal(f.counts.requests,1);assert.equal(f.runtime.phase,'running');assert.equal(f.runtime.snapshot().executionProgress.attempts[0].method.strategy,'legacy');
 }finally{await f.close();}
});

test('nearby visual coordinates without a UI node share a method despite raw image changes',async()=>{
 let cycle=0;const f=fixture({observe:async(_n,image)=>({...screen(cycle),ui:[],screenshot:image?'VISUAL_FRAME_'+cycle:undefined}),decide:(_input,call)=>({reason:'试图打开同一区域',outcome:'continue',action:{kind:'tap',x:700+call*9,y:900}})});try{
  f.runtime.model.visionReady=()=>true;f.runtime.control('running');for(cycle=1;cycle<=3;cycle++)await f.runtime.tick();assert.equal(f.counts.writes,2);assert.equal(f.runtime.snapshot().executionProgress.attempts[0].method.strategy,'coordinate');assert.equal(f.runtime.experience.recentTrials()[0].strategy,'coordinate');assert.equal(f.runtime.snapshot().executionProgress.blockedMethods.length,1);
 }finally{await f.close();}
});

test('acknowledged send with unknown post-observation outcome cannot be sent a second time',async()=>{
 const chat=():Observation=>{const o=editor('你好',true);o.package='com.tencent.mm';o.ui[0].package=o.package;o.ui.push({...screen().ui[0],id:'header',text:'Alice',resourceId:'toolbar:title',package:o.package,bounds:[200,20,500,90]},{...screen().ui[0],id:'peer',text:'wxid_test123',resourceId:'peer_account_id',package:o.package,bounds:[700,40,1000,90]},{...screen().ui[0],id:'send',text:'发送',resourceId:'chat:send',package:o.package,bounds:[910,1500,1070,1700]});return o;};
 let f:any;f=fixture({observe:async n=>{if(n===3)throw failure('SCREEN_CHANGED');return chat();},decide:()=>({reason:'发送当前已核对的内容',outcome:'continue',action:{kind:'send_chat',conversationId:String(f.store.get('wechatCurrentConversationId')??''),expectedText:'你好'}})});try{
  f.store.saveConfig({...f.store.config(),allowAutoMessages:true});f.runtime.device.semanticSend=async()=>{f.counts.requests++;f.counts.writes++;return {dispatched:true,acknowledged:true,verified:false,sent:false,deliveryVerified:false,status:'sent-unverified'};};f.runtime.control('running');await f.runtime.tick();await f.runtime.tick();assert.equal(f.counts.writes,1);assert.equal(f.runtime.snapshot().executionProgress.attempts[0].stage,'ACKNOWLEDGED_OUTCOME_UNKNOWN');assert.ok(f.store.events(60).some((e:any)=>e.kind==='execution-repeat-prevented'));
 }finally{await f.close();}
});

test('transient overlay text and passive pixels do not discard a valid action before dispatch',async()=>{
  let call=0;const f=fixture({observe:async()=>{call++;const o=screen();o.fingerprint='page-'+call;o.visualFingerprint='pixels-'+call;o.ui.push({id:'toast',text:'WebSocket server started on port 8081',description:'',resourceId:'',className:'android.widget.Toast',package:o.package,bounds:[120,1700,960,1820],clickable:false,editable:false,password:false});return o;},decide:()=>click});try{
   f.runtime.control('running');await f.runtime.tick();assert.equal(f.counts.writes,1,'a transient Portal toast must not cancel the action');assert.equal(f.runtime.snapshot().executionProgress.attempts[0].stage,'ACKNOWLEDGED_OUTCOME_UNKNOWN');assert.equal(f.counts.observations,2,'tap uses model observation then post-action observation');
  }finally{await f.close();}
 });

test('successful device preparation is reused across adjacent rounds',async()=>{
  let preparations=0;const f=fixture({prepareDevice:async()=>{preparations++;return {ready:true,woke:false,dismissed:false,reason:'ready'};},decide:(_input,call)=>call===1?click:{reason:'先休息',outcome:'rest',restSeconds:60}});try{
   f.store.saveConfig({...f.store.config(),allowAutoWake:true});f.runtime.control('running');await f.runtime.tick();await f.runtime.tick();assert.equal(preparations,1,'a recent successful preparation should cover the next round');
  }finally{await f.close();}
 });

test('node-selected coordinates capture post-action evidence without an extra pre-action observation',async()=>{
  const captures:boolean[]=[];const f=fixture({observe:async(_call,image)=>{captures.push(image);return screen();},decide:()=>click});try{
   f.runtime.model.visionReady=()=>true;f.runtime.control('running');await f.runtime.tick();assert.deepEqual(captures,[true,true],'model-selected coordinates require post-action evidence');
  }finally{await f.close();}
 });

test('semantic stagnation catches nearby taps despite changing raw hashes, pixels and subtitles, then blocks the method persistently',async()=>{
 let cycle=0;const f=fixture({observe:async()=>({...screen(cycle),ui:[{...screen().ui[0],text:'播放',resourceId:'player:toggle'},{...screen().ui[0],id:'caption',text:'第'+cycle+'句变化的字幕',resourceId:'player:subtitle',clickable:false,bounds:[100,700,1000,900]}]}),decide:(_input,call)=>({reason:'还没确认进展，试同一播放控件',outcome:'continue',goal:{title:'尝试播放当前片段',reason:'想观看'},action:{kind:'tap',x:160+call*4,y:180}})});try{
  f.runtime.control('running');for(cycle=1;cycle<=3;cycle++)await f.runtime.tick();assert.equal(f.counts.writes,2,'the third same semantic attempt must not be dispatched');assert.equal(f.runtime.mode(),'running','first block gives the same brain a chance to choose an alternative');assert.equal(f.store.get('sleepUntil'),null,'not another120-second sleep loop');
  const progress=f.runtime.snapshot().executionProgress;assert.equal(progress.blockedMethods.length,1);assert.ok(progress.blockedMethods[0].alternatives.length>0);assert.ok(progress.attempts.every((a:any)=>a.goalAchieved===false));
  cycle=4;await f.runtime.tick();assert.equal(f.counts.writes,2);assert.equal(f.runtime.mode(),'running','repeatedly ignoring a blocked method keeps the loop alive (owner directive) while dispatch stays refused');assert.match(f.runtime.reason,/保持运行|换别的活动/);assert.match((f.store.get<{reason:string}>('stuckNotice'))!.reason,/能力缺口.*已尝试/);
 }finally{await f.close();}
});

test('after a blocked method the same brain can choose a genuinely different strategy without owner intervention',async()=>{
 let cycle=0,sawBlocked=false;const f=fixture({observe:async()=>screen(cycle),decide:(input,call)=>{if(call===4){sawBlocked=input.prompt.includes('blockedMethods');return {reason:'放下原方法，返回换入口',outcome:'continue',action:{kind:'key',key:'back'}};}return click;}});try{
  f.runtime.control('running');for(cycle=1;cycle<=4;cycle++)await f.runtime.tick();assert.equal(f.counts.writes,3,'two original attempts plus one different back strategy');assert.equal(f.runtime.mode(),'running');assert.equal(sawBlocked,true);assert.equal(f.store.events(60).filter(e=>e.kind==='execution-capability-gap').length,1);
 }finally{await f.close();}
});

test('scrolling through genuinely new article text is progress, not falsely verified goal completion or stagnation',async()=>{
 let page=0;const paragraphs=['起初介绍河流与城市的关系。','随后解释桥梁如何连接两岸居民。','这一节记录港口贸易形成的过程。','接着讨论交通线路改变人的生活。','最后说明生态保护需要长期协作。','附录给出进一步阅读的资料来源。'];
 const f=fixture({observe:async()=>({...screen(page),ui:[screen().ui[0],{...screen().ui[0],id:'article',text:paragraphs[page],resourceId:'reader:article_body',clickable:false,bounds:[30,400,1050,1500]}]}),execute:async()=>{page++;return {acknowledged:true};},decide:()=>({reason:'继续阅读下一段真实文章',outcome:'continue',action:{kind:'swipe',x1:500,y1:1400,x2:500,y2:500,duration:600}})});try{
  f.runtime.control('running');for(let i=0;i<5;i++)await f.runtime.tick();assert.equal(f.counts.writes,5);assert.equal(f.runtime.mode(),'running');assert.equal(f.runtime.snapshot().executionProgress.blockedMethods.length,0);assert.ok(f.runtime.snapshot().executionProgress.attempts.every((a:any)=>a.progress==='navigation-changed'&&a.stage!=='VERIFIED'&&a.goalAchieved===false));
 }finally{await f.close();}
});

test('unresolved acknowledged input is not dispatched again merely because its post-observation failed',async()=>{
 const f=fixture({observe:async n=>{if(n===3)throw failure('SCREEN_CHANGED');return editor();},decide:()=>({reason:'准备填写同一段文字',outcome:'continue',action:{kind:'text',nodeId:'composer',text:'你好'}})});try{
  f.runtime.control('running');await f.runtime.tick();await f.runtime.tick();assert.equal(f.counts.writes,1,'unknown input outcome must not become a second insertion');assert.equal(f.runtime.nextAction,null);assert.match(f.runtime.reason,/核对|重复|已确认/);assert.ok(f.store.events(60).some((e:any)=>e.kind==='execution-repeat-prevented'));
  await f.runtime.tick();assert.equal(f.counts.writes,1);assert.equal(f.runtime.mode(),'running','uncertainty loops must not self-pause; dispatch stays refused and the brain is told to switch or ask');assert.match(f.runtime.reason,/保持运行|换别的活动/);assert.match((f.store.get<{reason:string}>('stuckNotice'))!.reason,/禁止重复|核对/);
 }finally{await f.close();}
});

test('subtitle words that happen to say saved or collected are not business verification evidence',async()=>{
 const f=fixture({observe:async n=>({...screen(),ui:[{...screen().ui[0],text:'收藏',resourceId:'reader:collect'},{...screen().ui[0],id:'subtitle',text:n>=3?'收藏成功':'正在播放',resourceId:'player:subtitle',clickable:false,bounds:[100,700,1000,900]}]}),decide:()=>({reason:'收藏这个条目',outcome:'continue',action:{kind:'tap',nodeId:'open'}})});try{
  f.runtime.control('running');await f.runtime.tick();assert.equal(f.runtime.snapshot().executionProgress.attempts[0].stage,'ACKNOWLEDGED_OUTCOME_UNKNOWN');assert.notEqual(f.runtime.experience.recentTrials()[0].status,'verified');assert.equal(f.runtime.snapshot().executionProgress.attempts[0].goalAchieved,false);
 }finally{await f.close();}
});

test('an uncertain send does not block a different non-send control used to verify the outcome',async()=>{
 const chat=():Observation=>{const o=editor('你好',true);o.package='com.tencent.mm';o.ui[0].package=o.package;o.ui.push({...screen().ui[0],id:'header',text:'Alice',resourceId:'toolbar:title',package:o.package,bounds:[200,20,500,90]},{...screen().ui[0],id:'peer',text:'wxid_test123',resourceId:'peer_account_id',package:o.package,bounds:[700,40,1000,90]},{...screen().ui[0],id:'send',text:'发送',resourceId:'chat:send',package:o.package,bounds:[910,1500,1070,1700]},{...screen().ui[0],id:'history',text:'查看聊天记录',resourceId:'chat:history',package:o.package,bounds:[600,100,900,300]});return o;};
 let f:any;f=fixture({observe:async n=>{if(n===3)throw failure('SCREEN_CHANGED');return chat();},decide:(_input,call)=>call===1?{reason:'发出一次',outcome:'continue',action:{kind:'send_chat',conversationId:String(f.store.get('wechatCurrentConversationId')??''),expectedText:'你好'}}:{reason:'点聊天记录核实上次发送',outcome:'continue',action:{kind:'tap',nodeId:'history'}}});try{
  f.store.saveConfig({...f.store.config(),allowAutoMessages:true});f.runtime.device.semanticSend=async()=>{f.counts.requests++;f.counts.writes++;return {dispatched:true,acknowledged:true,verified:false,sent:false,deliveryVerified:false,status:'sent-unverified'};};f.runtime.control('running');await f.runtime.tick();await f.runtime.tick();assert.equal(f.counts.writes,2,'verification navigation is not a repeat of the send target');
 }finally{await f.close();}
});

test('keyboard appearing after uncertain input does not erase the pending duplicate-input guard',async()=>{
 const f=fixture({observe:async n=>{if(n===3)throw failure('SCREEN_CHANGED');const o=editor('',n>3);if(n>3)o.ui.push({...screen().ui[0],id:'keyboard',text:'符号',resourceId:'ime:symbols',bounds:[100,1750,300,1850]});return o;},decide:()=>({reason:'输入同一内容',outcome:'continue',action:{kind:'text',nodeId:'composer',text:'你好'}})});try{
  f.runtime.control('running');await f.runtime.tick();await f.runtime.tick();assert.equal(f.counts.writes,1,'keyboard controls changed, but same editor and pending payload did not');
 }finally{await f.close();}
});

test('a canvas WeChat tap with identical empty trees but changed pixels counts as navigation progress',async()=>{
 // The Vivo WeChat list/chat exposes only one full-screen zero-bounds node; the tap
 // really opened the conversation (pixels changed) but the old semantic hash saw no change.
 const canvas=(n:number):Observation=>({serial:'FIXTURE',connected:true,package:'com.tencent.mm',battery:90,temperature:25,width:1080,height:2408,ui:[{id:'ui-0',text:'',description:'',resourceId:'',className:'android.widget.FrameLayout',package:'com.tencent.mm',bounds:[0,0,1080,2408],clickable:false,editable:false,password:false}],screenshot:'canvas-frame-'+n,visualFingerprint:'pixels-'+n,observedAt:new Date().toISOString(),fingerprint:'canvas'});
 let cycle=0;const f=fixture({observe:async()=>canvas(++cycle),decide:()=>({reason:'点开alice会话',outcome:'continue',action:{kind:'tap',x:400,y:320}})});try{
  f.runtime.control('running');await f.runtime.tick();await f.runtime.tick();
  const attempts=f.runtime.snapshot().executionProgress.attempts;
  assert.equal(attempts[1].progress,'navigation-changed','pixel-only canvas navigation must still count as progress');
  assert.equal(f.runtime.snapshot().executionProgress.blockedMethods.length,0);assert.equal(f.counts.writes,2,'the second attempt is still allowed, not blocked');
 }finally{await f.close();}
});

test('a tap whose controls and pixels are byte-identical afterward reports no observable effect',async()=>{
 const f=fixture({observe:async()=>({...screen(),screenshot:'fixture-still-image'}),decide:()=>click});try{
  f.runtime.model.visionReady=()=>true;f.runtime.control('running');await f.runtime.tick();
  const attempt=f.runtime.snapshot().executionProgress.attempts[0];
  assert.equal(attempt.stage,'ACKNOWLEDGED_OUTCOME_UNKNOWN');assert.equal(attempt.progress,'unknown','no-effect must not become business verification or navigation progress');
  assert.match(attempt.verification??'',/没有可观察效果/);
  const observed=f.store.events(20).find(e=>e.kind==='execution-observed')!;assert.equal(observed.data.noEffect,true);
 }finally{await f.close();}
});

test('command acknowledgement survives a failed post-observation and the next brain sees uncertainty, not not-executed',async()=>{
 let readAcknowledged=false;const f=fixture({observe:async n=>{if(n===2)throw failure('SCREEN_CHANGED');return screen();},decide:(input,call)=>{if(call===1)return click;readAcknowledged=input.prompt.includes('ACKNOWLEDGED_OUTCOME_UNKNOWN');return {reason:'先核实已确认派发的上一步，不再点击',outcome:'rest',restSeconds:60};}});try{
  f.runtime.control('running');await f.runtime.tick();assert.equal(f.counts.writes,1);assert.equal(f.runtime.phase,'running');
  const ack=f.store.events(40).find(e=>e.kind==='command-acknowledged');assert.ok(ack,'ack must persist before attempting the post-action observation');assert.equal(ack.data.stage,'ACKNOWLEDGED_OUTCOME_UNKNOWN');
  const deferred=f.store.events(40).find(e=>e.kind==='action-verification-deferred');assert.ok(deferred);assert.equal(deferred.data.commandAcknowledged,true);assert.equal(deferred.data.commandFailed,false);
  assert.equal(f.runtime.snapshot().executionProgress.attempts[0].stage,'ACKNOWLEDGED_OUTCOME_UNKNOWN');
  await f.runtime.tick();assert.equal(readAcknowledged,true);assert.equal(f.counts.writes,1);assert.equal(f.runtime.phase,'sleeping');
 }finally{await f.close();}
});
