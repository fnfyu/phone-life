import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ScreenPanel} from '../src/screen-panel.js';
import {perceptionDefaults} from '../src/screen-types.js';
import {deviceRegionToImage, imageRegionToDevice} from '../src/screen-geometry.js';

const require=createRequire(import.meta.url);
const source=readFileSync('src/screen-panel.tsx','utf8');
const code=ts.transpileModule(source,{fileName:'screen-panel.tsx',compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React,esModuleInterop:true}}).outputText;
const now=Date.now(),iso=(offset=0)=>new Date(now+offset).toISOString();
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6tXcAAAAASUVORK5CYII=';
const frame=(extra:any={})=>({serial:'device-selected',connected:true,package:'com.example.safe',width:400,height:800,ui:[],screenshot:png,observedAt:iso(),observationElapsedMs:21,captureLatencyMs:7,uiScreenshotSkewMs:12,screen:{protocolVersion:1,observationId:'frame-1',windowId:'window-1',windowFingerprint:'window-fp',structureFingerprint:'tree-fp',activity:'com.example.safe.MainActivity',geometry:{width:400,height:800,rotation:0,displayId:0,insets:{left:0,top:0,right:0,bottom:0,known:true},safeBounds:[0,0,400,800]},windows:[],tree:{source:'accessibility',status:'complete',capturedAt:iso(),elapsedMs:8,passwordEvidence:'negative'},image:{id:'image-1',observationId:'frame-1',capturedAt:iso(),source:'adb-screencap',width:200,height:400,sha256:'image-hash',phoneActionable:true,transform:{crop:[0,0,400,800],rotation:0,scaleX:2,scaleY:2}},protection:{secureWindow:false,secureEvidence:'unknown',passwordEvidence:'negative'},diagnostics:[{source:'portal',status:'failed',code:'PORTAL_UNAVAILABLE',elapsedMs:3,reason:'connection absent'},{source:'uiautomator',status:'empty',elapsedMs:5,reason:'empty tree'}],expiresAt:iso(60000),current:true},...extra});
const candidate=(extra:any={})=>({id:'candidate-1',description:'安全按钮',boundsPx:[40,80,160,160],anchorBoundsPx:[40,80,160,160],pointPx:{x:100,y:120},windowId:'window-1',role:'button',labels:['按钮文字'],sources:['accessibility','ocr'],confidenceInfo:[{source:'ocr',value:92,calibrated:false}],visible:true,enabled:true,clickable:true,diagnostics:['OCR_POSITION_NOT_PERMISSION'],...extra});
const resolution=(extra:any={})=>({id:'resolution-1',status:'resolved',observationId:'frame-1',deviceId:'device-selected',appId:'com.example.safe',windowId:'window-1',windowFingerprint:'window-fp',screenshotId:'image-1',description:'安全按钮',intent:{description:'安全按钮'},candidate:candidate(),candidates:[candidate()],diagnostics:[],resolvedAt:iso(),expiresAt:iso(60000),elapsedMs:14,...extra});
const status=(extra:any={})=>({mode:'takeover',version:'0.6.0-loaded',config:{...perceptionDefaults},dataConsent:false,capabilities:{serial:'device-selected',uiProtocolVersion:1,accessibility:{status:'available',installed:true,enabled:true,connected:false,package:'com.dsh.phonelife.voice',versionName:'actual-phone-3',versionCode:3,sdk:36,build:'actual-build',uiProtocolVersion:1,capabilities:{retrieveWindowContent:true,interactiveWindows:true,gestures:true,screenshot:true},available:{retrieveWindowContent:false,interactiveWindows:false,gestures:false,screenshot:false},screenshotStatus:'not-connected'},ocr:{engine:'Tesseract',ready:false,languages:{chi_sim:false,eng:true},reason:'chi_sim absent'},imageComparison:{engine:'Pillow',ready:true},elapsedMs:10},metrics:{observations:3,resolutions:2,visionCalls:1,ocrCalls:2,ocrHits:1},...extra});
const deferred=()=>{let resolve!:(v:any)=>void,reject!:(e:Error)=>void;const promise=new Promise<any>((done,fail)=>{resolve=done;reject=fail;});return{promise,resolve,reject};};

// Same offline TS/React hook convention as cognition-panel: no DOM, device or model.
// Only RPC is a service mock; the geometry module used in the component is real.
function harness(overrides:Record<string,any>={},initialProps:Record<string,any>={}){
  let cursor=0,tree:any,disposed=false,clock=now,nextTimer=0;
  const timers=new Map<number,{at:number;callback:()=>void}>();
  let pending:Array<{slot:any;callback:()=>any}>=[];
  const slots:any[]=[],calls:Array<{method:string;payload:any}>=[],lateUpdates:number[]=[],notices:string[]=[];
  const values:Record<string,any>={'screen-status':status(),'screen-observe':{observation:frame()},'screen-resolve':{observation:frame(),resolution:resolution(),mode:'takeover'},'screen-click':{result:{status:'ACKNOWLEDGED_OUTCOME_UNKNOWN'},execution:{stage:'ACKNOWLEDGED_OUTCOME_UNKNOWN',verification:{verified:false}}},'save-perception-config':(partial:any)=>({config:partial,mode:'paused'}),...overrides};
  const rpc=async(method:string,payload?:any)=>{calls.push({method,payload});const v=values[method];if(v instanceof Error)throw v;return typeof v==='function'?await v(payload):v;};
  const props:any={rpc,onNotice:(message:string)=>notices.push(message),...initialProps};
  const hooks={...React,
    useState(initial:any){const i=cursor++;if(!slots[i])slots[i]={kind:'state',value:typeof initial==='function'?initial():initial};const slot=slots[i];return[slot.value,(value:any)=>{if(disposed)lateUpdates.push(i);slot.value=typeof value==='function'?value(slot.value):value;}];},
    useRef(initial:any){return slots[cursor++]??={kind:'ref',current:initial};},
    useEffect(callback:()=>any,deps?:any[]){const i=cursor++,slot=slots[i]??={kind:'effect'};if(!slot.deps||!deps||deps.some((v,index)=>!Object.is(v,slot.deps[index]))){slot.deps=deps;pending.push({slot,callback});}},
  };
  class Clock extends Date {static now(){return clock;}}
  const exports:any={};
  runInNewContext(code,{exports,require:(name:string)=>name==='react'?hooks:name==='./screen-geometry.js'?require('../src/screen-geometry.ts'):name==='./screen-types.js'?require('../src/screen-types.ts'):require(name),console,Date:Clock,setTimeout:(callback:()=>void,ms:number)=>{const key=++nextTimer;timers.set(key,{callback,at:clock+ms});return key;},clearTimeout:(key:number)=>timers.delete(key)});
  const render=()=>{cursor=0;pending=[];tree=exports.ScreenPanel(props);for(const item of pending){item.slot.cleanup?.();item.slot.cleanup=item.callback();}return tree;};
  const entries=(root:any=tree,ancestors:any[]=[]):any[]=>root==null||typeof root!=='object'?[]:Array.isArray(root)?root.flatMap(child=>entries(child??null,ancestors)):[{element:root,ancestors},...entries(root.props?.children??null,[...ancestors,root])];
  const text=(root:any=tree):string=>root==null||typeof root==='boolean'?'':Array.isArray(root)?root.map(child=>text(child??null)).join(''):typeof root!=='object'?String(root):text(root.props?.children??null);
  const find=(type:string,label:string)=>{const result=entries().find(row=>row.element.type===type&&text(row.element).includes(label))?.element;assert.ok(result,`missing ${type}: ${label}`);return result;};
  const field=(label:string)=>{const result=entries(find('label',label)).find(row=>['input','textarea','select'].includes(row.element.type))?.element;assert.ok(result,'missing field '+label);return result;};
  const settle=async()=>{await new Promise<void>(done=>setImmediate(done));render();await new Promise<void>(done=>setImmediate(done));render();};
  const submit=(button:any)=>{if(button.props.onClick)button.props.onClick();else{const row=entries().find(r=>r.element===button);const form=[...row.ancestors].reverse().find(n=>n.type==='form');assert.ok(form);form.props.onSubmit({preventDefault(){}});}};
  const click=async(label:string)=>{const button=find('button',label);assert.equal(!!button.props.disabled,false,'disabled: '+label);submit(button);await settle();};
  const force=async(label:string)=>{submit(find('button',label));await settle();};
  const change=async(label:string,value:any)=>{const input=field(label);input.props.onChange({target:input.props.type==='checkbox'?{checked:value}:{value}});await settle();};
  const unmount=()=>{disposed=true;for(const slot of slots)if(slot?.kind==='effect')slot.cleanup?.();};
  const setProps=(patch:any)=>{Object.assign(props,patch);render();};
  const advance=async(ms:number)=>{clock+=ms;for(const [key,timer] of [...timers])if(timer.at<=clock){timers.delete(key);timer.callback();}await settle();};
  render();return{values,calls,notices,lateUpdates,render,settle,entries,text,find,field,click,force,change,unmount,setProps,advance,get tree(){return tree;}};
}
const locate=async(h:ReturnType<typeof harness>)=>{await h.settle();await h.change('目标描述','安全按钮');await h.click('仅定位目标');};
const authorize=async(h:ReturnType<typeof harness>)=>{await locate(h);await h.click('选择候选 1');await h.change('我明确确认仅点击',true);};
const clicks=(h:ReturnType<typeof harness>)=>h.calls.filter(c=>c.method==='screen-click');
const normalized=(v:any)=>JSON.parse(JSON.stringify(v));

test('mount reads status once only; actual install/enable/connect/version, degradation and budget unknown are distinct',async()=>{
  const h=harness();await h.settle();assert.deepEqual(h.calls.map(c=>c.method),['screen-status']);
  assert.match(h.text(),/installed：true · enabled：true · connected：false/);assert.match(h.text(),/actual-phone-3 \/ 3/);assert.match(h.text(),/actual-build/);assert.match(h.text(),/已编译不等于设备已安装/);assert.match(h.text(),/chi_sim absent/);assert.match(h.text(),/数据上传授权：false/);assert.match(h.text(),/实际选中设备：device-selected/);assert.match(h.text(),/剩余预算：未知/);assert.match(h.text(),/未知不代表免费/);
  await h.advance(2000);assert.equal(h.calls.length,1);assert.equal(h.entries().some(r=>r.element.type==='img'),false);h.unmount();
});

test('unknown/empty capability fields are not false and failed status does not imply readiness',async()=>{
  const h=harness({'screen-status':{mode:'paused',capabilities:{accessibility:{status:'failed',installed:false,enabled:'',connected:null},ocr:{ready:null}},metrics:{}}});await h.settle();
  assert.match(h.text(),/状态：failed · installed：false · enabled：未知 · connected：未知/);assert.match(h.text(),/ready 未知/);assert.match(h.text(),/视觉调用未知/);
  h.values['screen-status']=new Error('status offline');await h.click('刷新感知状态');assert.match(h.text(),/status offline/);assert.match(h.text(),/状态：failed/);h.unmount();
});

test('observation and resolution are explicit, current IDs only, and default never clicks even with direct handlers',async()=>{
  const h=harness({'screen-status':status({lastObservation:frame(),lastResolution:resolution()})});await h.settle();
  await h.change('目标描述','按按钮');assert.equal(h.calls.length,1);await h.force('执行一次测试点击');assert.equal(clicks(h).length,0);
  await h.click('人工观察当前屏幕');assert.deepEqual(normalized(h.calls.at(-1)),{method:'screen-observe',payload:{}});assert.match(h.text(),/portal：failed/);assert.match(h.text(),/uiautomator：empty/);assert.match(h.text(),/来源时差：12/);assert.match(h.text(),/树耗时 8/);
  await h.click('仅定位目标');assert.deepEqual(normalized(h.calls.at(-1)!.payload),{intent:{description:'按按钮'},observationId:'frame-1'});
  assert.equal(h.find('button','执行一次测试点击').props.disabled,true);await h.force('执行一次测试点击');assert.equal(clicks(h).length,0);assert.equal(h.field('我明确确认仅点击').props.checked,false);h.unmount();
  const fresh=harness();await locate(fresh);assert.deepEqual(normalized(fresh.calls.at(-1)!.payload),{intent:{description:'安全按钮'}});fresh.unmount();
});

test('semantic inputs validate in UI, within is bounded device pixels, expected node-state false stays false',async()=>{
  const h=harness();await h.settle();await h.change('目标描述','安全按钮');
  for(const input of ['not JSON','[0,0,401,100]','[0,0,10.5,100]','{"left":0}']){await h.change('within JSON',input);await h.click('仅定位目标');assert.equal(h.calls.filter(c=>c.method==='screen-resolve').length,0);}
  await h.click('人工观察当前屏幕');await h.change('within JSON','[0,0,400,800]');await h.change('精确文字','发送');await h.change('上下文','当前对话');await h.change('resourceId（可选）','app:id/button');await h.change('role（可选）','button');
  await h.change('预期条件类型','node-state');await h.click('仅定位目标');assert.match(h.text(),/预期核验值/);assert.equal(h.calls.filter(c=>c.method==='screen-resolve').length,0);
  await h.change('预期核验值','已选中');await h.click('仅定位目标');assert.match(h.text(),/节点状态核验需要/);
  await h.change('预期节点 resourceId','app:id/state');await h.change('预期节点属性','checked');await h.click('仅定位目标');
  assert.deepEqual(normalized(h.calls.at(-1)!.payload),{observationId:'frame-1',intent:{description:'安全按钮',text:'发送',context:'当前对话',resourceId:'app:id/button',role:'button',within:[0,0,400,800],expected:{kind:'node-state',value:'已选中',resourceId:'app:id/state',property:'checked',state:false}}});h.unmount();
});

test('visible-text/package/activity expectations and markup are text, no user images/paths/links become resources',async()=>{
  for(const kind of ['visible-text','package','activity']){
    const h=harness();await h.settle();await h.change('目标描述','<img src="file:///private.png">');await h.change('预期条件类型',kind);await h.change('预期核验值','<script>not HTML</script>');await h.click('仅定位目标');assert.equal(h.calls.at(-1)!.payload.intent.expected.kind,kind);
    assert.equal(h.entries().some(r=>['a','script','iframe','foreignObject'].includes(r.element.type)),false);assert.equal(source.includes('dangerouslySetInnerHTML'),false);h.unmount();
  }
});

test('only explicit selected-current confirmation dispatches once; duplicate submit locked and receipt is not success',async()=>{
  const pending=deferred(),h=harness({'screen-click':()=>pending.promise});await authorize(h);
  const button=h.find('button','执行一次测试点击');button.props.onClick();button.props.onClick();await h.settle();assert.equal(clicks(h).length,1);
  assert.deepEqual(normalized(clicks(h)[0].payload),{resolutionId:'resolution-1',observationId:'frame-1',confirmation:true});assert.equal(h.field('我明确确认仅点击').props.checked,false);
  pending.resolve({result:{status:'ACKNOWLEDGED_OUTCOME_UNKNOWN'},execution:{stage:'acknowledged',verification:{verified:false}}});await h.settle();assert.match(h.text(),/ACKNOWLEDGED_OUTCOME_UNKNOWN/);assert.match(h.text(),/不是业务成功声明/);await h.force('执行一次测试点击');assert.equal(clicks(h).length,1);h.unmount();
});

test('click error consumes confirmation and resolution; no automatic retry or no-dispatch assertion',async()=>{
  const h=harness({'screen-click':new Error('bridge timeout')});await authorize(h);await h.click('执行一次测试点击');assert.match(h.text(),/派发结果可能未知/);assert.equal(h.field('我明确确认仅点击').props.checked,false);await h.force('执行一次测试点击');await h.change('我明确确认仅点击',true);assert.equal(h.field('我明确确认仅点击').props.checked,false);assert.equal(clicks(h).length,1);h.unmount();
});

test('edits/new frames/new resolutions/device status refresh/expiry invalidate confirmation',async()=>{
  for(const action of ['edit','observe','resolve','refresh','expiry']){
    const h=harness();await authorize(h);
    if(action==='edit')await h.change('上下文','新约束');else if(action==='observe')await h.click('人工观察当前屏幕');else if(action==='resolve')await h.click('仅定位目标');else if(action==='refresh')await h.click('刷新感知状态');else await h.advance(60002);
    assert.equal(h.field('我明确确认仅点击').props.checked,false,action);await h.force('执行一次测试点击');assert.equal(clicks(h).length,0,action);h.unmount();
  }
});

test('mode restrictions are read-only; paused exception only the owned harmless diagnostic activity',async()=>{
  for(const mode of ['running','stopped','emergency','paused','unknown']){
    const h=harness({'screen-status':status({mode}),'screen-resolve':{observation:frame(),resolution:resolution(),mode}});await locate(h);await h.click('选择候选 1');await h.change('我明确确认仅点击',true);await h.force('执行一次测试点击');assert.equal(clicks(h).length,0,mode);assert.match(h.text(),/需要人工接管/);assert.equal(h.calls.some(c=>/control|wake|resume|start/.test(c.method)),false);h.unmount();
  }
  for(const owned of [false,true]){
    const o=frame({package:owned?'com.dsh.phonelife.voice':'com.other.app'});o.screen.activity='com.dsh.phonelife.voice.UiDiagnosticActivity';
    const h=harness({'screen-status':status({mode:'paused'}),'screen-resolve':{observation:o,resolution:resolution({appId:o.package}),mode:'paused'}});await locate(h);await h.click('选择候选 1');await h.change('我明确确认仅点击',true);await h.force('执行一次测试点击');assert.equal(clicks(h).length,owned?1:0);h.unmount();
  }
});

test('ambiguous/unresolved/stale never auto-select or dispatch; resolved must have exactly one matching candidate',async()=>{
  for(const r of [resolution({status:'ambiguous',candidate:undefined,candidates:[candidate(),candidate({id:'candidate-2'})]}),resolution({status:'unresolved'}),resolution({status:'stale'}),resolution({candidates:[candidate(),candidate({id:'candidate-2'})]}),resolution({candidate:candidate({id:'wrong'})}),resolution({candidate:undefined})]){
    const h=harness({'screen-resolve':{observation:frame(),resolution:r,mode:'takeover'}});await locate(h);assert.equal(h.field('我明确确认仅点击').props.checked,false);await h.click('选择候选 1');await h.change('我明确确认仅点击',true);await h.force('执行一次测试点击');assert.equal(clicks(h).length,0);if(r.status==='ambiguous')assert.match(h.text(),/选择候选 2/);h.unmount();
  }
});

test('invalid candidate IDs, windows, coordinates, disabled/hidden targets cannot authorize even direct events',async()=>{
  for(const patch of [{id:''},{id:null},{windowId:'other'},{boundsPx:[-1,0,100,100]},{pointPx:{x:400,y:120}},{enabled:false},{visible:false},{clickable:false}]){
    const c=candidate(patch),h=harness({'screen-resolve':{observation:frame(),resolution:resolution({candidate:c,candidates:[c]}),mode:'takeover'}});await locate(h);await h.force('选择候选 1');await h.change('我明确确认仅点击',true);await h.force('执行一次测试点击');assert.equal(clicks(h).length,0,JSON.stringify(patch));h.unmount();
  }
  const duplicate=harness({'screen-resolve':{observation:frame(),resolution:resolution({candidates:[candidate(),candidate()]}),mode:'takeover'}});await locate(duplicate);assert.equal(duplicate.find('button','选择候选 1').props.disabled,true);assert.match(duplicate.text(),/候选 ID 无效或重复/);duplicate.unmount();
});

test('frame/device/image/window binding and protected/historical evidence block clicks',async()=>{
  const fixtures:Array<[any,any]>=[
    [frame(),resolution({observationId:'other'})],[frame(),resolution({screenshotId:'old-image'})],[frame(),resolution({deviceId:'other'})],[frame(),resolution({windowFingerprint:'old-window'})],[frame(),resolution({appId:'other.app'})],
    [frame({connected:false}),resolution()],[frame({sensitive:true}),resolution()],
  ];
  for(const mutate of [(o:any)=>{o.screen.current=false;},(o:any)=>{o.screen.image.phoneActionable=false;},(o:any)=>{o.screen.image.observationId='old';},(o:any)=>{o.screen.protection.secureWindow=true;},(o:any)=>{o.screen.expiresAt=iso(-1);}]){const o=frame();mutate(o);fixtures.push([o,resolution()]);}
  for(const [o,r] of fixtures){const h=harness({'screen-resolve':{observation:o,resolution:r,mode:'takeover'}});await locate(h);await h.force('选择候选 1');await h.change('我明确确认仅点击',true);await h.force('执行一次测试点击');assert.equal(clicks(h).length,0);h.unmount();}
});

test('real geometry import drives crop/rotation/scale SVG boxes and points without HTML markup',async()=>{
  for(const rotation of [0,90,180,270] as const){
    const o=frame(),image=o.screen.image;image.width=200;image.height=100;image.transform={crop:[20,40,420-20,240],rotation,scaleX:rotation===90||rotation===270?3.8:1.9,scaleY:rotation===90||rotation===270?1:2};
    // Keep a consistent cropped viewport for each rotation (device-space 380 x 200).
    const native=imageRegionToDevice(image as any,o.screen.geometry as any,[20,20,60,60],{x:40,y:40});const c=candidate({...native});
    const h=harness({'screen-resolve':{observation:o,resolution:resolution({candidate:c,candidates:[c]}),mode:'takeover'}});await locate(h);
    const expected=deviceRegionToImage(c.boundsPx,image as any,o.screen.geometry as any),box=h.entries().find(r=>r.element.type==='rect')?.element;assert.ok(box,'overlay missing rotation '+rotation+' '+h.text());
    assert.deepEqual([box.props.x,box.props.y,box.props.width,box.props.height],[expected[0],expected[1],expected[2]-expected[0],expected[3]-expected[1]]);
    const point=h.entries().find(r=>r.element.type==='circle')!.element;assert.ok(Math.abs(point.props.cx-40)<1);assert.ok(Math.abs(point.props.cy-40)<1);
    const imageTag=h.entries().find(r=>r.element.type==='img')!.element;assert.equal(imageTag.props.src,'data:image/png;base64,'+png);assert.match(h.text(),/未校准，非真实概率/);assert.match(h.text(),/按钮文字/);assert.match(h.text(),/accessibility \/ ocr/);assert.equal(h.entries().some(r=>r.element.type==='foreignObject'),false);h.unmount();
  }
});

test('overlay skips absent/invalid transforms and protected, mismatched, arbitrary URLs or historical images with reason',async()=>{
  for(const mutate of [(o:any)=>{delete o.screen.image;},(o:any)=>{o.screen.image.transform.scaleX=0;},(o:any)=>{o.screen.image.transform.crop=[0,0,999,999];},(o:any)=>{o.screen.image.id='different';},(o:any)=>{o.screenshot='https://example.test/private.png';},(o:any)=>{o.screenshot='file:///host/screenshot.png';},(o:any)=>{o.screen.protection.secureWindow=true;},(o:any)=>{o.screen.image.phoneActionable=false;}]){
    const o=frame();mutate(o);const h=harness({'screen-resolve':{observation:o,resolution:resolution(),mode:'takeover'}});await locate(h);assert.equal(h.entries().some(r=>r.element.type==='rect'),false);assert.match(h.text(),/叠加说明/);assert.equal(h.entries().some(r=>r.element.type==='a'),false);h.unmount();
  }
});

test('config validates exact shared bounds; saving explicitly pauses and never grants data or wakes phone',async()=>{
  const h=harness();await h.settle();
  for(const [label,value] of [['观察有效期',''],['观察有效期','999'],['观察有效期','60001'],['来源最大时差','249'],['视觉定位超时','120001'],['UIAutomator 超时','10001'],['UIAutomator 冷却','1.5']]){
    await h.change(label,value);await h.click('保存感知设置');assert.equal(h.calls.filter(c=>c.method==='save-perception-config').length,0);assert.match(h.text(),/必须为/);
    const defaults:Record<string,number>={'观察有效期':15000,'来源最大时差':5000,'视觉定位超时':30000,'UIAutomator 超时':5000,'UIAutomator 冷却':15000};await h.change(label,String(defaults[label]));
  }
  await h.change('启用本地 OCR',false);await h.change('启用视觉辅助',false);await h.change('观察有效期','1000');await h.change('来源最大时差','15000');await h.change('视觉定位超时','120000');await h.change('UIAutomator 超时','10000');await h.change('UIAutomator 冷却','120000');await h.click('保存感知设置');
  assert.deepEqual(normalized(h.calls.at(-1)!.payload),{ocrEnabled:false,visionEnabled:false,maxObservationAgeMs:1000,maxSkewMs:15000,groundingTimeoutMs:120000,uiautomatorTimeoutMs:10000,uiautomatorCooldownMs:120000});assert.match(h.text(),/模式：paused/);assert.match(h.text(),/未授权截图上传/);assert.match(h.text(),/数据上传授权：false/);assert.deepEqual(h.calls.map(c=>c.method),['screen-status','save-perception-config']);h.unmount();
});

test('save errors/malformed receipts preserve draft without claiming saved or resumed',async()=>{
  const h=harness({'save-perception-config':new Error('save offline')});await h.settle();await h.change('观察有效期','1234');await h.click('保存感知设置');assert.equal(h.field('观察有效期').props.value,'1234');assert.match(h.text(),/save offline/);
  h.values['save-perception-config']={config:{...perceptionDefaults},mode:'running'};await h.click('保存感知设置');assert.match(h.text(),/未确认 paused/);assert.equal(h.field('观察有效期').props.value,'1234');assert.equal(h.notices.length,0);h.unmount();
});

test('pending resolve ignores late results after edits; all async submits lock and connection replacements invalidate frames',async()=>{
  const pending=deferred(),h=harness({'screen-resolve':()=>pending.promise});await h.settle();await h.change('目标描述','第一目标');
  const button=h.find('button','仅定位目标');const form=[...h.entries().find(r=>r.element===button)!.ancestors].reverse().find(n=>n.type==='form');form.props.onSubmit({preventDefault(){}});form.props.onSubmit({preventDefault(){}});await h.settle();assert.equal(h.calls.filter(c=>c.method==='screen-resolve').length,1);
  await h.change('目标描述','第二目标');pending.resolve({observation:frame(),resolution:resolution(),mode:'takeover'});await h.settle();assert.equal(h.field('目标描述').props.value,'第二目标');assert.equal(h.entries().some(r=>r.element.type==='button'&&h.text(r.element).includes('选择候选')),false);h.unmount();
  const old=deferred(),s=harness({'screen-status':()=>old.promise});await s.settle();s.setProps({rpc:async()=>status({version:'new-connection',mode:'emergency'})});await s.settle();old.resolve(status());await s.settle();assert.match(s.text(),/new-connection/);assert.match(s.text(),/模式：emergency/);s.unmount();
  const a=harness();await authorize(a);a.setProps({rpc:async()=>status()});await a.settle();assert.equal(a.field('我明确确认仅点击').props.checked,false);await a.force('执行一次测试点击');assert.equal(clicks(a).length,0);a.unmount();
});

test('disabled/unmount suppress all calls and late state writes/notices on every RPC seam',async()=>{
  const cold=harness({}, {disabled:true});await cold.settle();await cold.force('人工观察当前屏幕');await cold.force('刷新感知状态');await cold.force('执行一次测试点击');assert.equal(cold.calls.length,0);cold.unmount();
  for(const method of ['screen-status','screen-observe','screen-resolve','screen-click','save-perception-config']){
    const h=harness(),pending=deferred();await h.settle();if(method==='screen-click')await authorize(h);else if(method==='screen-resolve')await h.change('目标描述','按钮');h.values[method]=()=>pending.promise;
    await h.click({'screen-status':'刷新感知状态','screen-observe':'人工观察当前屏幕','screen-resolve':'仅定位目标','screen-click':'执行一次测试点击','save-perception-config':'保存感知设置'}[method]!);
    h.unmount();pending.resolve(method==='screen-status'?status():method==='screen-observe'?{observation:frame()}:method==='screen-resolve'?{observation:frame(),resolution:resolution(),mode:'takeover'}:method==='screen-click'?{result:{status:'VERIFIED'}}:{config:{...perceptionDefaults},mode:'paused'});await new Promise<void>(done=>setImmediate(done));assert.deepEqual(h.lateUpdates,[],method);if(method!=='screen-click')assert.deepEqual(h.notices,[],method);
  }
  const h=harness();await authorize(h);h.setProps({disabled:true});await h.settle();assert.equal(h.entries().filter(r=>r.element.type==='button').every(r=>r.element.props.disabled),true);await h.force('执行一次测试点击');assert.equal(clicks(h).length,0);h.unmount();
});

test('malformed resolution/observation replies stay read-only; server-renderable accessible initial panel uses existing classes',async()=>{
  const h=harness({'screen-resolve':{observation:frame(),resolution:{status:'resolved'},mode:'takeover'},'screen-observe':{observation:{serial:'device-selected'}}});await locate(h);assert.match(h.text(),/定位回执无效/);await h.click('人工观察当前屏幕');assert.match(h.text(),/观察回执缺失或无效/);assert.equal(clicks(h).length,0);h.unmount();
  const html=renderToStaticMarkup(React.createElement(ScreenPanel,{rpc:async()=>undefined}));assert.match(html,/屏幕感知诊断面板/);assert.match(html,/默认只读/);assert.match(html,/class="formgrid"/);assert.doesNotMatch(html,/<script|<iframe|<style/);
});

test('configured device replacement discards pending observations and confirmation state',async()=>{
 let finish!:(value:any)=>void;const h=harness({'screen-observe':()=>new Promise(resolve=>{finish=resolve;})},{deviceSerial:'device-selected'});try{
  await h.settle();await h.click('人工观察当前屏幕');h.values['screen-status']=status({capabilities:{serial:'new-device'}});h.setProps({deviceSerial:'new-device'});await h.settle();finish({observation:frame()});await h.settle();assert.equal(h.entries().some(r=>r.element.type==='img'),false);assert.equal(clicks(h).length,0);
 }finally{h.unmount();}
});
