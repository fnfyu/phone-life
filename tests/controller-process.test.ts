import test from 'node:test';import assert from 'node:assert/strict';import {Controller} from '../src/controller.js';import {defaultConfig} from '../src/types.js';

function delayedController(milliseconds:number){
 const config={...structuredClone(defaultConfig),actionTimeoutSeconds:5},controller=new Controller(()=>config);
 // Replace only the subprocess transport; exercise the real request timer and cancellation.
 (controller as any).start=()=>{(controller as any).child={stdin:{write(line:string){const {id}=JSON.parse(line);setTimeout(()=>{const pending=(controller as any).pending.get(id);(controller as any).pending.delete(id);pending?.resolve({connected:true});},milliseconds);}}};};
 return controller;
}

test('observation can finish after the configured five-second action deadline',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const controller=delayedController(10000);
 try{const pending=controller.observe(true,[]);t.mock.timers.tick(10000);assert.equal((await pending).connected,true);}finally{controller.abort();}
});

test('observation remains bounded and reports timeout separately from cancellation',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const controller=delayedController(120000);
 try{const pending=assert.rejects(controller.observe(true,[]),{code:'CONTROLLER_TIMEOUT',method:'observe',timeoutMs:30000});t.mock.timers.tick(30000);await pending;}finally{controller.abort();}
});

test('a short action timeout still applies to actions',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const controller=delayedController(10000);
 try{const pending=assert.rejects(controller.execute({kind:'key',key:'back'}),{code:'CONTROLLER_TIMEOUT',method:'execute',timeoutMs:5000});t.mock.timers.tick(5000);await pending;}finally{controller.abort();}
});

test('semantic-input allows at least 15 seconds even when actionTimeoutSeconds is 5',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const controller=delayedController(8000);
 try{const pending=controller.semanticInput({text:'你好'});t.mock.timers.tick(8000);assert.equal((await pending).sent,false);}finally{controller.abort();}
});

test('human cancellation interrupts observation before its independent deadline',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});const controller=delayedController(10000),signal=new AbortController();
 try{const pending=assert.rejects(controller.observe(true,[],signal.signal),/设备操作取消/);t.mock.timers.tick(1000);signal.abort();await pending;}finally{controller.abort();}
});
test('failed controller startup settles and remains retryable',async()=>{const c=structuredClone(defaultConfig);c.pythonPath='phone-life-nonexistent-fixture-executable';const controller=new Controller(()=>c);try{await assert.rejects(()=>controller.call('fixture',{}),/控制服务无法启动/);await assert.rejects(()=>controller.call('fixture',{}),/控制服务无法启动/);}finally{controller.abort();}});

for(const attempted of [false,true])test(`one input failure preserves its receipt without replay or immediate recovery (attempted=${attempted})`,async()=>{
 const config={...structuredClone(defaultConfig),serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true};const controller=new Controller(()=>config),calls:string[]=[];
 controller.call=async<T>(method:string,params:Record<string,unknown>):Promise<T>=>{calls.push(method);if(method==='restore-accessibility'){assert.equal(params.authorized,true);return {status:'restored',ready:true} as T;}return {status:attempted?'input-outcome-unverified':'portal-ime-unavailable',automaticRetryAllowed:false,execution:{textAttempted:attempted,inputAcknowledged:false,verified:false}} as T;};
 const result=await controller.semanticInput({text:'fixture text'});
 assert.deepEqual(calls,['semantic-input']);assert.equal(result.dispatched,attempted);assert.equal(result.acknowledged,false);assert.equal(result.verified,false);assert.equal(result.automaticRetryAllowed,false);assert.equal(result.accessibilityRecovery,undefined);
});

test('successful input does not touch accessibility permissions',async()=>{
 const config={...structuredClone(defaultConfig),serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true};const controller=new Controller(()=>config),calls:string[]=[];
 controller.call=async<T>(method:string):Promise<T>=>{calls.push(method);return {execution:{textAttempted:true,inputAcknowledged:true,verified:false}} as T;};
 assert.equal((await controller.semanticInput({text:'fixture'})).acknowledged,true);assert.deepEqual(calls,['semantic-input']);
});

test('accessibility recovery requires current dedicated-device and data authorization',async()=>{
 const config={...structuredClone(defaultConfig),serial:'FIXTURE'};const controller=new Controller(()=>config),calls:string[]=[];
 controller.call=async<T>(method:string):Promise<T>=>{calls.push(method);return {status:'portal-ime-unavailable',execution:{textAttempted:false,inputAcknowledged:false}} as T;};
 const result=await controller.restoreAccessibility();assert.deepEqual(calls,[]);assert.equal(result.status,'not-authorized');
});

test('one legacy text error does not trigger recovery or replay',async()=>{
 const config={...structuredClone(defaultConfig),serial:'FIXTURE',dataConsent:true,dedicatedDeviceConfirmed:true};const controller=new Controller(()=>config),calls:string[]=[];const error=Object.assign(new Error('fixture input failed'),{code:'INPUT_ACCESSIBILITY_DISABLED',dispatched:false});
 controller.call=async<T>(method:string):Promise<T>=>{calls.push(method);if(method==='execute')throw error;return {status:'restored',ready:true} as T;};
 await assert.rejects(controller.execute({kind:'text',nodeId:'ui-0',text:'fixture'}),e=>e===error);assert.deepEqual(calls,['execute']);assert.equal(error.dispatched,false);
});
const python=process.env.PHONE_LIFE_TEST_PYTHON;
test('oversized stdio requests return their protocol error without waiting for the action timeout',{skip:!python},async()=>{
 const c={...structuredClone(defaultConfig),pythonPath:python!,adbPath:process.execPath,actionTimeoutSeconds:10},controller=new Controller(()=>c);
 try{await assert.rejects(controller.call('fixture-oversized',{payload:'A'.repeat(1024*1024)}),{code:'REQUEST_TOO_LARGE'});await assert.rejects(controller.call('fixture-unknown',{}),{code:'UNKNOWN_METHOD'});}finally{controller.abort();}
});
test('real Python stdio process rejects unknown methods without any ADB execution',{skip:!python},async()=>{const c=structuredClone(defaultConfig);c.pythonPath=python!;
 // Explicit existing executable satisfies discovery but cannot be invoked:
 // unknown method rejects before any ADB run. This is not phone evidence.
 c.adbPath=process.execPath;const controller=new Controller(()=>c);
 try{await assert.rejects(()=>controller.call('fixture-unknown-method',{}),{code:'UNKNOWN_METHOD'});await assert.rejects(()=>controller.call('another-unknown-method',{}),{code:'UNKNOWN_METHOD'});const abort=new AbortController();abort.abort();await assert.rejects(()=>controller.devices(abort.signal),{name:'AbortError'});}finally{controller.abort('fixture finished');}
});

test('trace context follows each stdio request rather than the child creation context',{skip:!python},async()=>{const {Store}=await import('../src/store.js'),{traced}=await import('../src/execution-trace.js'),{mkdtempSync,rmSync}=await import('node:fs'),{tmpdir}=await import('node:os'),{join}=await import('node:path');const dir=mkdtempSync(join(tmpdir(),'trace-controller-')),store=new Store(dir),c={...structuredClone(defaultConfig),pythonPath:python!,adbPath:process.execPath},controller=new Controller(()=>c);try{for(const id of ['first','second'])await traced(store,'request',()=>assert.rejects(controller.call('unknown-'+id,{})),id);const stages=store.events(20).filter(e=>e.data.stage==='controller');assert.equal(stages.length,2);for(const e of stages)assert.equal(e.data.method,'unknown-'+e.data.traceId);}finally{controller.abort();store.close();rmSync(dir,{recursive:true,force:true});}});
