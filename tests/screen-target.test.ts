import test from 'node:test';import assert from 'node:assert/strict';
import {parseAction} from '../src/safety.js';import {ScreenTargetResolver} from '../src/screen-target.js';import type {Observation,UiNode} from '../src/types.js';
import type {ScreenOcr} from '../src/screen-types.js';
const time=Date.parse('2026-10-22T08:00:00Z');
function screen(nodes:Partial<UiNode>[]):Observation {return {serial:'FIXTURE',connected:true,package:'com.example.fixture',battery:90,temperature:25,width:1080,height:2400,observedAt:new Date(time).toISOString(),fingerprint:'tree',ui:nodes.map((n,i)=>({id:'ui-'+i,text:'',description:'',resourceId:'',className:'android.widget.Button',package:'com.example.fixture',bounds:[100,200+i*150,500,300+i*150],clickable:true,editable:false,password:false,visible:true,enabled:true,windowId:'1',nodeRef:'ref-'+i,source:'accessibility',...n})),screen:{protocolVersion:1,observationId:'obs-1',windowId:'1',windowFingerprint:'window-1',structureFingerprint:'tree',activity:'com.example.fixture/.Test',geometry:{width:1080,height:2400,rotation:0,displayId:0,insets:{left:0,top:0,right:0,bottom:0,known:true},safeBounds:[0,0,1080,2400]},windows:[{id:'1',package:'com.example.fixture',type:'application',layer:0,bounds:[0,0,1080,2400],active:true,focused:true}],tree:{source:'accessibility',status:'complete',capturedAt:new Date(time).toISOString(),elapsedMs:1,passwordEvidence:'negative',snapshotId:'native-1',serviceSessionId:'service-1',generation:1},protection:{secureWindow:false,secureEvidence:'system',passwordEvidence:'negative'},diagnostics:[],expiresAt:new Date(time+15000).toISOString(),current:true}};}

test('semantic tap is admitted through the real action parser and resolves a current accessible node without OCR or vision',async()=>{
 const action=parseAction({kind:'tap',target:{description:'点设置按钮',text:'设置',role:'button'}});assert.equal(action.kind,'tap');assert.equal(action.kind==='tap'&&action.target?.text,'设置');let helpers=0;const resolver=new ScreenTargetResolver({now:()=>time,ocr:async()=>{helpers++;throw Error('unneeded OCR');},ground:async()=>{helpers++;throw Error('unneeded model');}});const r=await resolver.resolveTarget(screen([{text:'设置'}]),{description:'点设置按钮',text:'设置',role:'button'});assert.equal(r.status,'resolved');assert.equal(r.candidate?.nodeRef,'ref-0');assert.deepEqual(r.candidate?.pointPx,{x:300,y:250});assert.equal(r.observationId,'obs-1');assert.equal(helpers,0);assert.throws(()=>parseAction({kind:'tap',x:3,y:4,target:{description:'',text:'设置'}}));
});
test('icon grounding validates exact current image IDs and maps normalized regions without accepting model actions',async()=>{
 const o=screen([]);o.screen!.tree.status='empty';o.screenshot='fixture-image';o.screen!.image={id:'image-1',observationId:'obs-1',capturedAt:new Date(time).toISOString(),source:'adb-screencap',width:1080,height:2400,sha256:'pixels',phoneActionable:true,transform:{crop:[0,0,1080,2400],rotation:0,scaleX:1,scaleY:1}};
 let answer:any={observationId:'obs-1',screenshotId:'image-1',exists:true,uncertainty:'模型判断，非校准概率',candidates:[{description:'右上角齿轮图标',coordinateSpace:'normalized',bounds:[.7,.05,.9,.12],confidence:.99,role:'button',visibleText:''}]};let calls=0;
 const resolver=new ScreenTargetResolver({now:()=>time,ground:async()=>{calls++;return answer;}});const r=await resolver.resolveTarget(o,{description:'点齿轮图标'},{ocr:false});assert.equal(r.status,'resolved');assert.deepEqual(r.candidate?.boundsPx,[756,120,972,288]);assert.deepEqual(r.candidate?.pointPx,{x:864,y:204});assert.equal(r.candidate?.confidenceInfo[0].calibrated,false);assert.equal(calls,1);
 answer={...answer,screenshotId:'old-image'};const stale=await resolver.resolveTarget(o,{description:'点齿轮图标'},{ocr:false});assert.notEqual(stale.status,'resolved');answer={...answer,screenshotId:'image-1',action:{kind:'tap',x:2,y:2}};const invalid=await resolver.resolveTarget(o,{description:'点齿轮图标'},{ocr:false});assert.equal(invalid.status,'unresolved');
});

test('cropped rotated image coordinates and preview overlays share an invertible device mapping',async()=>{
 const {imageRegionToDevice,deviceRegionToImage}=await import('../src/screen-geometry.js');const o=screen([]);const image={id:'crop',observationId:'obs-1',capturedAt:new Date(time).toISOString(),source:'adb-screencap' as const,width:100,height:200,sha256:'crop',phoneActionable:true as const,transform:{crop:[100,200,500,400] as [number,number,number,number],rotation:90 as const,scaleX:2,scaleY:2}};const mapped=imageRegionToDevice(image,o.screen!.geometry,[10,40,30,80],undefined);assert.deepEqual(mapped.boundsPx,[340,220,420,260]);assert.deepEqual(mapped.pointPx,{x:380,y:240});assert.deepEqual(deviceRegionToImage(mapped.boundsPx,image,o.screen!.geometry),[10,40,30,80]);
});

test('root-only pages use OCR tied to the current image and duplicate labels stay ambiguous',async()=>{
 const o=screen([]);o.screen!.tree.status='root-only';o.screenshot='fixture-image';o.screen!.image={id:'image-1',observationId:'obs-1',capturedAt:new Date(time).toISOString(),source:'adb-screencap',width:1080,height:2400,sha256:'pixels',phoneActionable:true,transform:{crop:[0,0,1080,2400],rotation:0,scaleX:1,scaleY:1}};
 const rows=[{text:'继续',box:[300,500,600,580] as [number,number,number,number],tap:[450,540] as [number,number],confidence:91}];let calls=0;
 const resolver=new ScreenTargetResolver({now:()=>time,ocr:async snapshot=>{calls++;return {observationId:snapshot.screen!.observationId,screenshotId:'image-1',capturedAt:new Date(time).toISOString(),elapsedMs:2,status:'ok',engine:'fixture-ocr',textTargets:rows};}});
 const r=await resolver.resolveTarget(o,{description:'点继续',text:'继续'});assert.equal(r.status,'resolved');assert.deepEqual(r.candidate?.pointPx,{x:450,y:540});assert.deepEqual(r.candidate?.sources,['ocr']);assert.equal(r.candidate?.confidenceInfo[0].calibrated,false);assert.equal(calls,1);
 rows.push({text:'继续',box:[300,900,600,980],tap:[450,940],confidence:99});const duplicate=await resolver.resolveTarget(o,{description:'点继续',text:'继续'});assert.equal(duplicate.status,'ambiguous');assert.equal(duplicate.candidates.length,2);
});

test('self-describing failure diagnostics: OCR no-match, vision timeout and vision route failures are distinct named causes',async()=>{
 const o=screen([]);o.screen!.tree.status='root-only';o.screenshot='fixture-image';o.screen!.image={id:'image-1',observationId:'obs-1',capturedAt:new Date(time).toISOString(),source:'adb-screencap',width:1080,height:2400,sha256:'pixels',phoneActionable:true,transform:{crop:[0,0,1080,2400],rotation:0,scaleX:1,scaleY:1}};
 const noMatch=await new ScreenTargetResolver({now:()=>time,ocr:async()=>({observationId:'obs-1',screenshotId:'image-1',capturedAt:new Date(time).toISOString(),elapsedMs:2,status:'ok',engine:'fixture-ocr',textTargets:[{text:'别的文字',box:[300,500,600,580],tap:[450,540],confidence:91}]}),ground:async()=>{throw Error('should not be reached before OCR reports');}}).resolveTarget(o,{description:'点继续',text:'继续'});
 assert.equal(noMatch.status,'unresolved');assert.ok(noMatch.diagnostics.includes('OCR_NO_MATCHING_TEXT'),'OCR ran fine but matched nothing must say so by name');
 const timeout=await new ScreenTargetResolver({now:()=>time,ocr:async()=>({observationId:'obs-1',screenshotId:'image-1',capturedAt:new Date(time).toISOString(),elapsedMs:2,status:'ok',engine:'fixture-ocr',textTargets:[]}),ground:async()=>{const e=new Error('vision route timed out');(e as any).name='TimeoutError';throw e;}}).resolveTarget(o,{description:'点继续',text:'继续'});
 assert.equal(timeout.status,'unresolved');assert.ok(timeout.diagnostics.includes('GROUNDING_TIMEOUT'),'provider timeout is not a generic unavailable');
 const route=await new ScreenTargetResolver({now:()=>time,ocr:async()=>({observationId:'obs-1',screenshotId:'image-1',capturedAt:new Date(time).toISOString(),elapsedMs:2,status:'ok',engine:'fixture-ocr',textTargets:[]}),ground:async()=>{const e=new Error('当前模型路由尚未确认图片输入能力');throw e;}}).resolveTarget(o,{description:'点继续',text:'继续'});
 assert.equal(route.status,'unresolved');assert.ok(route.diagnostics.includes('GROUNDING_ROUTE_UNAVAILABLE'),'route/vision not confirmed is distinct from timeout and format');
});

test('OCR exact-text matching tolerates real-world inter-glyph spacing without loosening distinct-label safety',async()=>{
 const o=screen([]);o.screen!.tree.status='root-only';o.screenshot='fixture-image';o.screen!.image={id:'image-1',observationId:'obs-1',capturedAt:new Date(time).toISOString(),source:'adb-screencap',width:1080,height:2400,sha256:'pixels',phoneActionable:true,transform:{crop:[0,0,1080,2400],rotation:0,scaleX:1,scaleY:1}};
 // Real WeChat viewer OCR: the same glyph sequence comes back with inserted spaces,
 // while a genuinely different label sharing a prefix must never match.
 const rows=[
  {text:'保存 到 手机',box:[30,2100,220,2180] as [number,number,number,number],tap:[125,2140] as [number,number],confidence:92},
  {text:'发送给 朋友',box:[300,2100,480,2180] as [number,number,number,number],tap:[390,2140] as [number,number],confidence:93},
  {text:'收 藏',box:[560,2100,660,2180] as [number,number,number,number],tap:[610,2140] as [number,number],confidence:90}];
 const resolver=new ScreenTargetResolver({now:()=>time,ocr:async()=>({observationId:'obs-1',screenshotId:'image-1',capturedAt:new Date(time).toISOString(),elapsedMs:2,status:'ok',engine:'fixture-ocr',textTargets:rows})});
 const spaced=await resolver.resolveTarget(o,{description:'点保存到手机',text:'保存到手机',within:[0,2050,300,2220]});
 assert.equal(spaced.status,'resolved','space-insensitive exact glyph match must resolve');
 assert.deepEqual(spaced.candidate?.pointPx,{x:125,y:2140});assert.deepEqual(spaced.candidate?.labels,['保存 到 手机']);
 const distinct=await resolver.resolveTarget(o,{description:'点发送给朋友',text:'发送给朋友们'});
 assert.equal(distinct.status,'unresolved','a different label sharing a prefix must stay unmatched');
 const twoOfThree=await resolver.resolveTarget(o,{description:'点收藏',text:'收藏'});
 assert.equal(twoOfThree.status,'resolved');assert.deepEqual(twoOfThree.candidate?.labels,['收 藏']);
});

test('overlapping same-label containers where one contains the other resolve to the true parent',async()=>{
 // Real Bing row: two clickable cards share a label; the inner title's clickable
 // ancestor (result-card) fully contains the other candidate's text anchor, so the
 // containing card is the real row and the smaller overlapping card is a snippet echo.
 const o=screen([
  {id:'ui-0',text:'唐代契約中官有政法人從私契用語再析-黄正建-中文期刊...',clickable:false,bounds:[48,600,1032,660],resourceId:'row-title',parentId:'ui-1'},
  {id:'ui-1',text:'',clickable:true,bounds:[48,580,1032,780],resourceId:'result-card'},
  {id:'ui-2',text:'唐代契約中官有政法人從私契用語再析-黄正建-中文期刊...',clickable:false,bounds:[48,600,1032,660],resourceId:'',parentId:'ui-3'},
  {id:'ui-3',text:'',clickable:true,bounds:[48,820,1032,1020],resourceId:'snippet-card'}]);
 const resolver=new ScreenTargetResolver({now:()=>time});
 const r=await resolver.resolveTarget(o,{description:'点黄正建论文那条',text:'唐代契約中官有政法人從私契用語再析-黄正建-中文期刊...'});
 assert.equal(r.status,'resolved','one candidate contains the other anchor: the true parent wins');
 assert.equal(r.candidate?.nodeId,'ui-1');
 assert.deepEqual(r.candidate?.pointPx,{x:540,y:630});
});

test('parent-child same-label duplicates resolve to the clickable container, not an ambiguous dead heat',async()=>{
 // Real Bing result row: the clickable container and its inner title text node both
 // carry the same label, producing two identical candidates at different areas.
 const o=screen([
  {text:'唐代契約中官有政法人從私契用語再析-黄正建-中文期刊...',clickable:true,bounds:[48,600,1032,760],resourceId:'result-row'},
  {text:'唐代契約中官有政法人從私契用語再析-黄正建-中文期刊...',clickable:false,bounds:[48,600,1032,660],resourceId:'result-title',parentId:'ui-0'}]);
  const resolver=new ScreenTargetResolver({now:()=>time});
  const r=await resolver.resolveTarget(o,{description:'点黄正建论文那条结果',text:'唐代契約中官有政法人從私契用語再析-黄正建-中文期刊...'});
  assert.equal(r.status,'resolved','a clickable container plus its same-label child is one real target');
  assert.equal(r.candidate?.nodeId,'ui-0','the clickable container wins');
  assert.deepEqual(r.candidate?.pointPx,{x:540,y:680});
});

test('a stale resourceId falls back to named text instead of dead-stopping the whole attempt',async()=>{
 const o=screen([]);o.screen!.tree.status='root-only';o.screenshot='fixture-image';o.screen!.image={id:'image-1',observationId:'obs-1',capturedAt:new Date(time).toISOString(),source:'adb-screencap',width:1080,height:2400,sha256:'pixels',phoneActionable:true,transform:{crop:[0,0,1080,2400],rotation:0,scaleX:1,scaleY:1}};
 const resolver=new ScreenTargetResolver({now:()=>time,ocr:async()=>({observationId:'obs-1',screenshotId:'image-1',capturedAt:new Date(time).toISOString(),elapsedMs:2,status:'ok',engine:'fixture-ocr',textTargets:[{text:'保存 到 手机',box:[30,2100,220,2180],tap:[125,2140],confidence:92}]})});
 const relaxed=await resolver.resolveTarget(o,{description:'点保存到手机',text:'保存到手机',resourceId:'com.example:id/stale_save'});
 assert.equal(relaxed.status,'resolved','a stale id must not block a uniquely named label');
 assert.ok(relaxed.diagnostics.includes('RESOURCE_ID_NOT_FOUND_FELL_BACK_TO_TEXT'));
 assert.equal(relaxed.intent.resourceId,'com.example:id/stale_save','the resolution keeps the original intent for policy comparison');
 const idOnly=await resolver.resolveTarget(o,{description:'点这个控件',resourceId:'com.example:id/unknown'});
 assert.equal(idOnly.status,'unresolved','resourceId without any text cannot be guessed');
 assert.ok(idOnly.diagnostics.includes('RESOURCE_ID_REQUIRES_CURRENT_NODE'));
});

test('a wrapped OCR title matches its complete text and decorative trailing arrow without prefix guesses',async()=>{
 const o=screen([]);o.screen!.tree.status='unavailable';o.screenshot='fixture-image';o.screen!.image={id:'image-1',observationId:'obs-1',capturedAt:new Date(time).toISOString(),source:'adb-screencap',width:1080,height:2400,sha256:'pixels',phoneActionable:true,transform:{crop:[0,0,1080,2400],rotation:0,scaleX:1,scaleY:1}};
 const rows:ScreenOcr['textTargets']=[
  {text:'陕西部分高速收费站入口临时管控',box:[50,350,830,390],tap:[440,370],confidence:92},
  {text:'封闭、限行',box:[50,405,330,445],tap:[190,425],confidence:90},
 ];
 const resolver=new ScreenTargetResolver({now:()=>time,ocr:async()=>({observationId:'obs-1',screenshotId:'image-1',capturedAt:new Date(time).toISOString(),elapsedMs:2,status:'ok',engine:'fixture-ocr',textTargets:rows})});
 const intent={description:'点这条快讯',text:'陕西部分高速收费站入口临时管控，封闭、限行 →',role:'card'};
 const r=await resolver.resolveTarget(o,intent,{vision:false});assert.equal(r.status,'resolved');assert.deepEqual(r.candidate?.boundsPx,[50,350,830,445]);
 assert.equal((await resolver.resolveTarget(o,{...intent,text:intent.text.replace('限行','限速')},{vision:false})).status,'unresolved','similar titles are not equivalent');
 rows.push({...rows[0],box:[50,850,830,890],tap:[440,870]},{...rows[1],box:[50,905,330,945],tap:[190,925]});
 assert.equal((await resolver.resolveTarget(o,intent,{vision:false})).status,'ambiguous','two complete titles remain two targets');
 rows.splice(2);rows[1]={...rows[1],box:[50,800,330,840],tap:[190,820]};
 assert.equal((await resolver.resolveTarget(o,intent,{vision:false})).status,'unresolved','separate cards cannot form one title');
});

test('active system overlay window resolves its own clickable controls without falling back to OCR or vision',async()=>{
 const o=screen([{text:'取消',package:'com.bbk.appstore',bounds:[120,1600,480,1720],windowId:'overlay-1',nodeRef:undefined,source:'portal'}]);
 o.screen!.windowId='overlay-1';
 o.screen!.tree.source='portal';
 o.screen!.windows=[
  {id:'overlay-1',package:'com.bbk.appstore',type:'APPLICATION_OVERLAY',layer:0,bounds:[0,1250,1080,2324],active:true,focused:true},
  {id:'base-1',package:'com.example.fixture',type:'BASE_APPLICATION',layer:-1,bounds:[0,0,1080,2400],active:false,focused:false},
 ];
 let helpers=0;
 const resolver=new ScreenTargetResolver({now:()=>time,ocr:async()=>{helpers++;throw Error('unneeded OCR');},ground:async()=>{helpers++;throw Error('unneeded vision');}});
 const r=await resolver.resolveTarget(o,{description:'点取消关闭弹窗',text:'取消',role:'button'});
 assert.equal(r.status,'resolved');
 assert.equal(r.windowId,'overlay-1');
 assert.equal(r.candidate?.nodeId,'ui-0');
 assert.deepEqual(r.candidate?.pointPx,{x:300,y:1660});
 assert.equal(helpers,0);
});
