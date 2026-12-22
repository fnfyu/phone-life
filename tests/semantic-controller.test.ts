import test from 'node:test';import assert from 'node:assert/strict';
import {Controller} from '../src/controller.js';import {defaultConfig} from '../src/types.js';
// The public RPC transport method is the seam; no Python/ADB subprocess starts.
class Transport extends Controller {calls:{method:string;params:Record<string,unknown>}[]=[];reply:any;constructor(reply:any){super(()=>({...defaultConfig,serial:'fixture'}));this.reply=reply;}override async call<T>(method:string,params:Record<string,unknown>):Promise<T>{this.calls.push({method,params});return this.reply as T;}}
test('semantic input retains an acknowledged write even when post observation is unavailable',async()=>{
 const c=new Transport({status:'outcome-unverified',execution:{phase:'outcome-unverified',inputAcknowledged:true,textAttempted:true,postObservationAvailable:false,verified:false}});
 const r=await c.semanticInput({text:'你好',nodeId:'ui-1',expectedPackage:'com.tencent.mm',expectedFingerprint:'fixture'});
 assert.equal(c.calls[0].method,'semantic-input');assert.equal(c.calls[0].params.serial,'fixture');assert.equal(r.acknowledged,true);assert.equal(r.dispatched,true);assert.equal(r.verified,false);assert.equal(r.sent,false);
});
test('a focus attempt is not represented as acknowledged text input',async()=>{
 const c=new Transport({status:'needs-visual-proof',execution:{phase:'not-dispatched',inputAcknowledged:false,textAttempted:false,focusAttempted:true,postObservationAvailable:true,verified:false}});
 const r=await c.semanticInput({text:'hello',focus:{x:100,y:700},expectedPackage:'com.tencent.mm'});
 assert.equal(r.acknowledged,false);assert.equal(r.dispatched,false);assert.equal(r.execution.focusAttempted,true);
});
test('semantic send does not promote a command acknowledgement into network delivery',async()=>{
 const c=new Transport({status:'send-acknowledged',deliveryVerified:false,execution:{phase:'command-acknowledged',sendAcknowledged:true,postObservationAvailable:true,verified:false}});
 const r=await c.semanticSend({expectedPackage:'com.tencent.mobileqq',expectedConversationTitle:'我的电脑',expectedText:'fixture'});
 assert.equal(c.calls[0].method,'semantic-send');assert.equal(r.acknowledged,true);assert.equal(r.deliveryVerified,false);
});
