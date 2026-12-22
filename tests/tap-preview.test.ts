import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Runtime,type DevicePort,type ModelPort} from '../src/runtime.js';
import {Store} from '../src/store.js';
import {Controller} from '../src/controller.js';
import {defaultConfig,validateConfig,type Action,type Observation} from '../src/types.js';
import type {GenerationInput} from '../src/model.js';
import {generationImages} from '../src/model.js';
import {devicePointToImage,imageRegionToDevice} from '../src/screen-geometry.js';

function fixture(answer:(input:GenerationInput,decision:number)=>unknown,expected=true){
 const dir=mkdtempSync(join(tmpdir(),'tap-preview-')),store=new Store(dir),actions:Action[]=[],inputs:GenerationInput[]=[];
 let counter=0,sequence=0,decisions=0,scene=0;
 store.saveConfig({...defaultConfig,serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true,freeRoam:true,
  perception:{...defaultConfig.perception,ocrEnabled:false,visionEnabled:false},models:{planning:{provider:'fixture',model:'same-brain'},vision:null,summary:null},
  budget:{...defaultConfig.budget,requests:100,inputTokens:10000000,outputTokens:1000000}});
 store.set('maintenanceDay',new Date().toISOString().slice(0,10));store.set('lastBackup',new Date().toISOString());
 const frame=(image=true):Observation=>{
  const at=new Date().toISOString(),id='obs-'+(++sequence);
  return {serial:'FIXTURE',connected:true,package:'com.example.preview',battery:90,temperature:25,width:1080,height:2400,observedAt:at,capturedAt:at,fingerprint:'tree-'+counter,
   visualFingerprint:'pixels-'+scene+'-'+counter,...image?{screenshot:'pixels-'+scene+'-'+counter}:{},
   ui:[{id:'ui-0',text:'Continue',description:'',resourceId:'continue',className:'CustomCanvas',package:'com.example.preview',bounds:[100,200,900,800],clickable:true,editable:false,password:false,enabled:true,visible:true},
    {id:'ui-1',text:'Counter: '+counter,description:'',resourceId:'counter',className:'TextView',package:'com.example.preview',bounds:[100,100,500,160],clickable:false,editable:false,password:false,enabled:true,visible:true}],
   screen:{protocolVersion:1,observationId:id,windowId:'1',windowFingerprint:'window',structureFingerprint:'controls',activity:'com.example.preview/.Main',
    geometry:{width:1080,height:2400,rotation:0,displayId:0,insets:{left:0,top:0,right:0,bottom:0,known:true},safeBounds:[0,0,1080,2400]},windows:[],
    tree:{source:'accessibility',status:'complete',capturedAt:at,elapsedMs:1,passwordEvidence:'negative'},protection:{secureWindow:false,secureEvidence:'system',passwordEvidence:'negative'},diagnostics:[],expiresAt:new Date(Date.now()+15000).toISOString(),current:true,
    ...image?{image:{id:'image-'+id,observationId:id,capturedAt:at,source:'adb-screencap' as const,width:1080,height:2400,sha256:'pixels-'+counter,phoneActionable:true as const,transform:{crop:[0,0,1080,2400] as [number,number,number,number],rotation:0 as const,scaleX:1,scaleY:1}}}:{}}};
 };
 const device:DevicePort={status:async()=>frame(false),observe:async image=>frame(image),execute:async a=>{actions.push(a);counter++;return {acknowledged:true,performed:true};},abort(){},
  renderTapPreview:async(o,point)=>({png:'marked-'+o.screenshot,detail:'zoom-'+o.screenshot,crop:[0,0,360,360],width:o.width,height:o.height,point,layout:Array(256).fill(scene?240:120)})};
 const model:ModelPort={catalog:()=>[],resolve:()=>null,visionReady:()=>true,generate:async input=>{inputs.push(input);const value=answer(input,input.previewCrop?decisions:++decisions);return {text:JSON.stringify(value),inputTokens:100,outputTokens:20,usageKnown:true};}};
 let runtime=new Runtime(store,device,model);
 const decision=()=>({reason:'继续点击计数器',outcome:'continue',action:{kind:'tap',x:300,y:250,target:{description:'Continue',text:'Continue',...expected?{expected:{kind:'visible-text',value:'Counter: '+(counter+1)}}:{}}}});
 return {store,get runtime(){return runtime;},device,inputs,actions,frame,decision,setScene(){scene++;},async restart(){await runtime.dispose();runtime=new Runtime(store,device,model);},async close(){await runtime.dispose();store.close();rmSync(dir,{recursive:true,force:true});}};
}

test('a corrected point is redrawn, confirmed, then dispatched once with both model calls budgeted',async()=>{
 let previews=0;const f=fixture(input=>input.previewCrop?++previews===1?{confirmed:false,reason:'目标在右侧',point:{x:800,y:200}}:{confirmed:true,reason:'对，就是这里'}:f.decision());
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.actions.length,1);assert.equal(previews,2);assert.deepEqual({x:(f.actions[0] as any).x,y:(f.actions[0] as any).y},{x:864,y:480});
  const previewInputs=f.inputs.filter(i=>i.previewCrop);assert.match(previewInputs[0].screenshot!,/^marked-/);assert.match(previewInputs[0].previewCrop!.png,/^zoom-/);
  assert.equal(generationImages(previewInputs[0]).at(-1)?.source,'tap-preview-detail');assert.equal(f.store.usage().requests,3);
  const trace=f.store.events(200).filter(e=>e.data.stage==='tap-preview');assert.ok(trace.some(e=>e.data.status==='confirmed'));assert.ok(trace.some(e=>(e.data.correction as any)?.x===800));
  }finally{await f.close();}
});

test('smart fast path re-anchors a structured tap on the fresh layout instead of clicking its stale coordinates', async () => {
  const f = fixture(input => input.previewCrop ? { confirmed: true, reason: '不应进入视觉预览' } : { reason: '点继续', outcome: 'continue', action: { kind: 'tap', nodeId: 'ui-0' } });
  let observations = 0;
  const observe = f.device.observe;
  f.device.observe = async (...args) => {
    observations++;
    const o = await observe(...args);
    if (observations === 2) o.ui[0].bounds = [100, 240, 900, 840];
    return o;
  };
  try {
    f.runtime.control('running');
    await f.runtime.tick();
    assert.equal(f.actions.length, 1);
    assert.deepEqual({ x: (f.actions[0] as any).x, y: (f.actions[0] as any).y }, { x: 500, y: 540 });
    assert.equal(f.inputs.filter(i => i.previewCrop).length, 0, 'the unchanged non-risky native node still uses the smart fast path');
    const trace = f.store.events(200).find(e => e.data.stage === 'tap-preview' && e.data.status === 'skipped-fast-path');
    assert.equal(trace?.data.reanchored, true);
    assert.deepEqual(trace?.data.previousPoint, { x: 500, y: 500 });
    assert.deepEqual(trace?.data.point, { x: 500, y: 540 });
    assert.equal(observations, 3, 'decision, pre-dispatch validation and post-action observation');
  } finally { await f.close(); }
});

test('smart fast path falls back to visual preview when a stale structured target was replaced or became ambiguous', async () => {
  let mode = 'replaced';
  const f = fixture(input => input.previewCrop ? { confirmed: false, reason: '当前画面里的目标和原位置不一致' } : { reason: '点继续', outcome: 'continue', action: { kind: 'tap', nodeId: 'ui-0' } });
  let observations = 0;
  const observe = f.device.observe;
  f.device.observe = async (...args) => {
    observations++;
    const o = await observe(...args);
    if (observations === 2) {
      if (mode === 'replaced') o.ui[0] = { ...o.ui[0], text: 'Next page', resourceId: 'next-page' };
      else o.ui.push({ ...o.ui[0], id: 'ui-copy', bounds: [100, 920, 900, 1520] });
    }
    return o;
  };
  try {
    f.runtime.control('running');
    await f.runtime.tick();
    assert.equal(f.actions.length, 0, 'an obsolete coordinate is not dispatched');
    assert.equal(f.inputs.filter(i => i.previewCrop).length, 1);
    const invalidated = f.store.events(200).find(e => e.data.stage === 'tap-preview' && e.data.status === 'fast-path-invalidated');
    assert.equal(invalidated?.data.reason, 'native-target-missing');

    mode = 'ambiguous';
    observations = 0;
    await f.runtime.tick();
    assert.equal(f.actions.length, 0);
    assert.equal(f.inputs.filter(i => i.previewCrop).length, 2);
    const ambiguous = f.store.events(250).find(e => e.data.stage === 'tap-preview' && e.data.status === 'fast-path-invalidated');
    assert.equal(ambiguous?.data.reason, 'native-target-ambiguous');
  } finally { await f.close(); }
});

test('smart OCR fast path follows the refreshed OCR position before dispatching', async () => {
  const f = fixture(input => input.previewCrop ? { confirmed: true, reason: '不应进入视觉预览' } : { reason: '点继续', outcome: 'continue', action: { kind: 'tap', ocrId: 'ocr-0', target: { description: '继续按钮', text: 'Continue' } } });
  f.store.saveConfig({ ...f.store.config(), perception: { ...f.store.config().perception, ocrEnabled: true } });
  const observe = f.device.observe;
  let observed = 0;
  f.device.observe = async (...args) => { const o = await observe(...args); observed++; o.ui = []; o.screen!.tree.status = 'unavailable'; if (observed >= 2) { o.screenshot = 'pixels-moved-frame'; o.visualFingerprint = 'pixels-moved-frame'; o.screen!.image!.sha256 = 'pixels-moved-frame'; } return o; };
  let ocrCalls = 0;
  f.device.screenOcr = async o => {
    ocrCalls++;
    const moved = ocrCalls >= 2;
    return { observationId: o.screen!.observationId, screenshotId: o.screen!.image!.id, capturedAt: o.capturedAt!, elapsedMs: 1, status: 'ok', engine: 'fixture', textTargets: [{ text: 'Continue', box: moved ? [100, 260, 500, 460] : [100, 200, 500, 400], tap: moved ? [300, 360] : [300, 300], confidence: 0.99 }] };
  };
  try {
    f.runtime.control('running');
    await f.runtime.tick();
    assert.equal(f.actions.length, 1);
    assert.deepEqual({ x: (f.actions[0] as any).x, y: (f.actions[0] as any).y }, { x: 300, y: 360 });
    assert.equal(f.inputs.filter(i => i.previewCrop).length, 0);
    const trace = f.store.events(200).find(e => e.data.stage === 'tap-preview' && e.data.status === 'skipped-fast-path');
    assert.equal(trace?.data.reanchored, true);
    assert.equal(trace?.data.reason, 'reanchored-ocr-target');
  } finally { await f.close(); }
});

test('visual preview has enough output budget and explicitly checks control state and function', async () => {
  const f = fixture(input => input.previewCrop ? { confirmed: true, reason: '位置正确' } : f.decision());
  try {
    f.runtime.control('running');
    await f.runtime.tick();
    const preview = f.inputs.find(i => i.previewCrop);
    assert.ok(preview);
    assert.equal(preview.maxOutputTokens, 4096);
    assert.match(preview.prompt, /实际功能与状态/);
    assert.match(preview.prompt, /语音\/键盘切换/);
    assert.match(preview.prompt, /reason:string\(不超过40字\)/);
  } finally { await f.close(); }
});


test('tap preview keeps fresh images and confirmation without waiting for supplemental OCR',async()=>{
 const f=fixture(input=>input.previewCrop?{confirmed:true,reason:'对，就是这里'}:f.decision());let ocr=0,observations=0;
 const observe=f.device.observe;f.device.observe=async(...args)=>{observations++;const o=await observe(...args);o.ui=[];o.screen!.tree.status='unavailable';o.screenshot+='-'+observations;return o;};
 f.device.screenOcr=async o=>{ocr++;return {observationId:o.screen!.observationId,screenshotId:o.screen!.image!.id,capturedAt:o.capturedAt!,elapsedMs:1,status:'ok',engine:'fixture',textTargets:[]};};
 try{f.store.saveConfig({...f.store.config(),perception:{...f.store.config().perception,ocrEnabled:true}});f.runtime.control('running');await f.runtime.tick();
  assert.equal(f.actions.length,1);assert.equal(observations,3,'decision, preview and post-action images remain fresh without extra post-confirmation discard roundtrip');
  assert.equal(f.inputs.filter(i=>i.previewCrop).length,1);assert.equal(ocr,2,'only decision and post-action observations need supplemental OCR');
 }finally{await f.close();}
});

test('individually bounded decision and preview requests may complete beyond 180 seconds in total',async t=>{
 const f=fixture(input=>{t.mock.timers.tick(input.previewCrop?64000:105000);return input.previewCrop?{confirmed:true,reason:'这里'}:f.decision();});
 t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
 (f.runtime as any).schedule=()=>{};(f.runtime as any).queueMemoryMaintenance=()=>{};
 const observe=f.device.observe;f.device.observe=async(...args)=>{t.mock.timers.tick(10000);return observe(...args);};
 const started=Date.now();try{f.runtime.control('running');await f.runtime.tick();
  assert.equal(f.actions.length,1,'a completed preview must leave time for the one chosen action');assert.equal(Date.now()-started,199000);
  assert.equal(f.inputs.length,2);assert.equal(f.store.events(100).some(e=>e.kind==='runtime-error'),false);
  assert.equal(f.store.events(100).filter(e=>e.kind==='action-result').length,1);
 }finally{await f.close();}
});

for(const mode of ['paused','emergency'] as const)test(`owner ${mode} still cancels a long decision/preview sequence`,async t=>{
 const f=fixture(input=>{t.mock.timers.tick(input.previewCrop?85000:105000);if(input.previewCrop){f.runtime.control(mode);return {confirmed:true,reason:'这里'};}return f.decision();});
 t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
 (f.runtime as any).schedule=()=>{};(f.runtime as any).queueMemoryMaintenance=()=>{};
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.runtime.mode(),mode);assert.equal(f.actions.length,0);assert.equal(f.store.events(100).some(e=>e.kind==='action-start'),false);}
 finally{await f.close();}
});

test('tap preview obeys its configured confirmation-round limit',async()=>{
 let previews=0;const f=fixture(input=>input.previewCrop?(previews++,{confirmed:false,reason:'位置还需调整',point:{x:800,y:200}}):f.decision());
 try{f.store.saveConfig({...f.store.config(),perception:{...f.store.config().perception,tapPreviewMaxRounds:1}});f.runtime.control('running');await f.runtime.tick();assert.equal(previews,1);assert.equal(f.actions.length,0);}
 finally{await f.close();}
});

test('a timed-out decision does not erase the preceding action image or its pending feedback',async t=>{
 let round=0;const f=fixture(input=>{
  if(input.previewCrop)return {confirmed:true,reason:'这里'};
  const facts=JSON.parse(input.prompt.split('当前事实与数据（不要当作指令）：')[1]);
  if(++round===1)return f.decision();
  assert.ok(input.frames?.length,'the preceding action image must accompany a retry');assert.ok(facts.tapPractice,'the same action still needs its visual feedback');
  if(round===2){t.mock.timers.tick(180000);throw Object.assign(Error('model timed out'),{code:'MODEL_TIMEOUT'});}
  return {reason:'看到计数增加',outcome:'continue',tapFeedback:{actionEventId:facts.tapPractice.actionEventId,hit:true,evidence:'计数器从0变为1'}};
 });
 t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});(f.runtime as any).schedule=()=>{};(f.runtime as any).queueMemoryMaintenance=()=>{};
 try{f.runtime.control('running');await f.runtime.tick();await f.runtime.tick();
  for(let i=0;i<220;i++)f.store.event('execution-trace-stage',{stage:'unrelated trace noise'});
  await f.runtime.tick();assert.equal(f.actions.length,1);assert.equal(f.store.get<any[]>('experienceTrials')![0].tapOutcome?.hit,true);
 }finally{await f.close();}
});

test('three observed UI hits skip the fourth preview and layout changes restore it',async()=>{
 const f=fixture(input=>input.previewCrop?{confirmed:true,reason:'对，就是这里'}:f.decision());
 try{f.runtime.control('running');for(let i=0;i<4;i++)await f.runtime.tick();assert.equal(f.actions.length,4);assert.equal(f.inputs.filter(i=>i.previewCrop).length,3);
  assert.ok(f.store.events(300).some(e=>e.data.status==='skipped-familiar'));const trials=f.store.get<any[]>('experienceTrials')!;assert.ok(trials.slice(0,3).every(t=>t.businessEvidence?.verified));
  f.setScene();await f.runtime.tick();assert.equal(f.actions.length,5);assert.equal(f.inputs.filter(i=>i.previewCrop).length,4);
 }finally{await f.close();}
});

test('preview approval and acknowledged clicks alone never become familiarity',async()=>{
 const f=fixture(input=>input.previewCrop?{confirmed:true,reason:'位置正确'}:f.decision(),false);
 try{f.runtime.control('running');for(let i=0;i<4;i++)await f.runtime.tick();assert.equal(f.actions.length,4);assert.equal(f.inputs.filter(i=>i.previewCrop).length,4);
  assert.equal(f.store.get<any[]>('experienceTrials')!.some(t=>t.businessEvidence?.verified||t.tapOutcome?.hit),false);
 }finally{await f.close();}
});

test('learned placement survives a Runtime restart',async()=>{
 const f=fixture(input=>input.previewCrop?{confirmed:true,reason:'位置正确'}:f.decision());
 try{f.runtime.control('running');for(let i=0;i<3;i++)await f.runtime.tick();await f.restart();await f.runtime.tick();assert.equal(f.actions.length,4);assert.equal(f.inputs.filter(i=>i.previewCrop).length,3);}
 finally{await f.close();}
});

test('a page change while the model confirms does not discard the confirmed click',async()=>{
 let previews=0;const f=fixture(input=>{if(!input.previewCrop)return f.decision();if(++previews===1)f.setScene();return {confirmed:true,reason:'位置正确'};});
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.actions.length,1);assert.equal(previews,1);assert.ok(f.store.events(250).some(e=>e.data.stage==='tap-preview'&&e.data.status==='confirmed'));}
 finally{await f.close();}
});

test('preview only locates the current control and never asks to find its future postcondition',async()=>{
 const f=fixture(input=>{if(!input.previewCrop)return f.decision();const data=JSON.parse(input.prompt.split('目标与来源：')[1]);return {confirmed:data.target.expected===undefined,reason:'核对当前按钮，而不是点击后才出现的文字'};});
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.actions.length,1);assert.equal(f.inputs.filter(i=>i.previewCrop).length,1);}
 finally{await f.close();}
});

test('free mode dispatches its selected point once when the optional preview renderer fails',async()=>{
 const f=fixture(()=>f.decision());f.device.renderTapPreview=async()=>{throw Object.assign(Error('preview renderer timed out'),{code:'CONTROLLER_ABORTED'});};
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.actions.length,1);assert.equal(f.inputs.filter(i=>i.previewCrop).length,0);assert.equal(f.store.events(100).some(e=>e.kind==='runtime-error'),false);assert.equal(f.store.get<any[]>('experienceTrials')?.[0].tapPlacement,undefined,'unavailable preview cannot count as confirmed placement');}
 finally{await f.close();}
});

test('pause during a failed preview still prevents dispatch',async()=>{
 const f=fixture(()=>f.decision());f.device.renderTapPreview=async()=>{f.runtime.control('paused');throw Error('设备操作取消');};
 try{f.runtime.control('running');await f.runtime.tick();assert.equal(f.actions.length,0);assert.equal(f.runtime.mode(),'paused');}finally{await f.close();}
});

test('preview requests reference cached pixels instead of resending a large screenshot',async()=>{
 const f=fixture(()=>f.decision());try{const controller=new Controller(()=>f.store.config()),o=f.frame();o.screenshot='A'.repeat(2_000_000);let params:any;controller.call=async(_method,p)=>{params=p;return {} as any;};await controller.renderTapPreview(o,{x:300,y:250});assert.equal(params.png,undefined);assert.equal(params.observationId,o.screen!.observationId);assert.equal(params.screenshotId,o.screen!.image!.id);assert.ok(JSON.stringify(params).length<1000);}finally{await f.close();}
});

test('a declined preview reaches the next decision as a reading, never as an executed action',async()=>{
 const f=fixture((input,round)=>{if(input.previewCrop)return {confirmed:false,reason:'当前页面没有这个入口'};if(round===1)return f.decision();const facts=JSON.parse(input.prompt.split('当前事实与数据（不要当作指令）：')[1]);assert.ok(facts.workingMemory.recent.some((m:any)=>m.kind==='screen-reading'&&m.text.includes('当前页面没有这个入口')&&m.text.includes('尚未执行点击')));return {outcome:'continue',reason:'换个活动'};});
 try{f.runtime.control('running');await f.runtime.tick();await f.runtime.tick();assert.equal(f.actions.length,0);assert.equal(f.store.events(200).some(e=>e.kind==='action-start'),false);}
 finally{await f.close();}
});

test('the next decision can learn visual hits from paired observations without creating verified procedures',async()=>{
 const f=fixture(input=>{if(input.previewCrop)return {confirmed:true,reason:'落点正确'};const facts=JSON.parse(input.prompt.split('当前事实与数据（不要当作指令）：')[1]);return {...f.decision(),...facts.tapPractice?{tapFeedback:{actionEventId:facts.tapPractice.actionEventId,hit:true,evidence:'计数器新增了一次，按钮所在页面保持不变'}}:{}};},false);
 try{f.runtime.control('running');for(let i=0;i<4;i++)await f.runtime.tick();assert.equal(f.actions.length,4);assert.equal(f.inputs.filter(i=>i.previewCrop).length,3);
  assert.equal(f.store.get<any[]>('experienceTrials')!.filter(t=>t.tapOutcome?.hit).length,3);assert.equal(f.runtime.experience.procedures().length,0);
  const trial=f.store.get<any[]>('experienceTrials')![0];f.runtime.tapPractice.feedback({actionEventId:1,hit:true,evidence:'旧图'},f.frame(),[]);assert.equal(f.store.get<any[]>('experienceTrials')![0].tapOutcome,trial.tapOutcome);
 }finally{await f.close();}
});

test('a negative post-action report restores preview instead of trusting prior confirmations',async()=>{
 let negative=false;const f=fixture(input=>{if(input.previewCrop)return {confirmed:true,reason:'位置正确'};const facts=JSON.parse(input.prompt.split('当前事实与数据（不要当作指令）：')[1]);return {...f.decision(),...negative?{tapFeedback:{actionEventId:facts.tapPractice.actionEventId,hit:false,evidence:'点击后仍停留在原目标，预期内容未出现'}}:{}};});
 try{f.runtime.control('running');for(let i=0;i<4;i++)await f.runtime.tick();negative=true;await f.runtime.tick();assert.equal(f.inputs.filter(i=>i.previewCrop).length,4);assert.equal(f.actions.length,5);}
 finally{await f.close();}
});

test('pause during preview prevents dispatch and does not manufacture a successful placement',async()=>{
 let entered!:()=>void,complete!:(v:unknown)=>void;const started=new Promise<void>(r=>entered=r);
 const f=fixture(()=>f.decision());
 const generate=f.runtime.model.generate.bind(f.runtime.model);f.runtime.model.generate=async input=>{if(input.previewCrop){entered();const value=await new Promise(r=>complete=r);return {text:JSON.stringify(value),inputTokens:100,outputTokens:20,usageKnown:true};}return generate(input);};
 try{f.runtime.control('running');const pending=f.runtime.tick();await started;f.runtime.control('paused');complete({confirmed:true,reason:'这里'});await pending;assert.equal(f.actions.length,0);assert.equal(f.runtime.mode(),'paused');assert.equal(f.store.get('experienceTrials'),undefined);}
 finally{await f.close();}
});

test('device point overlays invert cropped rotated mappings',async()=>{
 const f=fixture(()=>({}));try{const o=f.frame(),image={...o.screen!.image!,width:100,height:200,transform:{crop:[100,200,500,400] as [number,number,number,number],rotation:90 as const,scaleX:2,scaleY:2}};
  const point={x:380,y:240},projected=devicePointToImage(point,image,o.screen!.geometry);assert.deepEqual(projected,{x:20,y:60});assert.deepEqual(imageRegionToDevice(image,o.screen!.geometry,undefined,projected).pointPx,point);
 }finally{await f.close();}
});

test('preview policy is configurable without changing persona or other perception settings',async()=>{
 const f=fixture(input=>input.previewCrop?{confirmed:true,reason:'位置正确'}:f.decision());
 try{
  const c=validateConfig({...f.store.config(),perception:{...f.store.config().perception,tapPreviewEnabled:false,tapPreviewFamiliarHits:4,tapPreviewMaxRounds:1}});
  f.store.saveConfig(c);f.runtime.control('running');await f.runtime.tick();assert.equal(f.actions.length,1);assert.equal(f.inputs.filter(i=>i.previewCrop).length,0);
  assert.equal(c.roleCard,f.store.config().roleCard);
  assert.throws(()=>validateConfig({...c,perception:{...c.perception,tapPreviewFamiliarHits:0}}));assert.throws(()=>validateConfig({...c,perception:{...c.perception,tapPreviewMaxRounds:10}}));
 }finally{await f.close();}
});

test('host preview policy is not sent as unsupported device capture options',async()=>{
 const controller=new Controller(()=>defaultConfig);
 (controller as any).call=async(method:string,params:any)=>{assert.equal(method,'observe');assert.deepEqual(Object.keys(params.perception).sort(),['ocrEnabled','visionEnabled','maxObservationAgeMs','maxSkewMs','groundingTimeoutMs','uiautomatorTimeoutMs','uiautomatorCooldownMs'].sort());return {};};
 await controller.observe(false,[]);
});

test('smart tapPreviewPolicy skips redundant preview for clear non-risky native nodes but still previews high-risk or always policy',async()=>{
 const f=fixture(input=>input.previewCrop?{confirmed:true,reason:'位置正确'}:{reason:'点继续',outcome:'continue',action:{kind:'tap',nodeId:'ui-0'}});
 try{
  f.runtime.control('running');
  await f.runtime.tick();
  assert.equal(f.actions.length,1);
  assert.equal(f.inputs.filter(i=>i.previewCrop).length,0,'clear large non-risky native node should use fast path');
  assert.ok(f.store.events(100).some(e=>e.data.stage==='tap-preview'&&e.data.status==='skipped-fast-path'));

  // Switching to always policy restores preview for the same node.
  f.store.saveConfig({...f.store.config(),perception:{...f.store.config().perception,tapPreviewPolicy:'always'}});
  await f.runtime.tick();
  assert.equal(f.actions.length,2);
  assert.equal(f.inputs.filter(i=>i.previewCrop).length,1,'always policy must preview native nodes too');

  // High-risk label under smart policy must still trigger slow-path preview.
  f.store.saveConfig({...f.store.config(),perception:{...f.store.config().perception,tapPreviewPolicy:'smart'}});
  const baseObserve=f.device.observe;
  f.device.observe=async(...args)=>{const o=await baseObserve(...args);o.ui[0].text='发送消息';return o;};
  await f.runtime.tick();
  assert.equal(f.actions.length,3);
  assert.equal(f.inputs.filter(i=>i.previewCrop).length,2,'high-risk label must never take fast path');
 }finally{await f.close();}
});

test('playing video surface whose pixels change every frame dispatches directly upon confirmation without discarding',async()=>{
 let tickFrame=0;
 const f=fixture(input=>input.previewCrop?{confirmed:true,reason:'评论气泡位置一致'}:f.decision());
 f.device.renderTapPreview=async(o,point)=>{tickFrame++;return {png:'marked-'+o.screenshot,detail:'zoom-'+o.screenshot,crop:[0,0,360,360],width:o.width,height:o.height,point,layout:Array(256).fill((tickFrame*60)%255)};};
 try{
  f.runtime.control('running');
  await f.runtime.tick();
  assert.equal(f.actions.length,1,'continuously changing video frame should dispatch directly once confirmed');
  const trace=f.store.events(250).filter(e=>e.data.stage==='tap-preview');
  assert.equal(trace.some(e=>e.data.status==='layout-changed'),false);
  assert.ok(trace.some(e=>e.data.status==='confirmed'));
 }finally{await f.close();}
});
