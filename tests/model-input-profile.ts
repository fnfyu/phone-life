import {writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/store.js';
import {SubscriptionModel} from '../src/subscription-model.js';
import {screenContext} from '../src/screen-perception.js';
import {traced,executionTrace} from '../src/execution-trace.js';
const store=new Store(process.env.PHONE_LIFE_HOME||join(homedir(),'.phone-life')),model=new SubscriptionModel(store);
try{
 const response=await fetch('http://127.0.0.1:19878/api/screen-observe',{method:'POST',headers:{'X-Phone-Life':'1','Content-Type':'application/json'},body:'{}'});
 const result=await response.json();if(!result.ok)throw Error(JSON.stringify(result.error));
 const observation=result.value.observation;if(observation.package!=='com.dsh.phonelife.voice'||!observation.screen.activity.endsWith('/.UiDiagnosticActivity'))throw Error('Diagnostic page required');
 const context=screenContext(observation),prompt='这是已授权的一次性手机诊断决策。只根据下面的真实观察，选择让诊断计数器增加一次的点击动作。不切换页面，不发送消息，不执行其它动作。返回 JSON {"outcome":"continue","reason":"依据","action":{"kind":"tap","nodeId":"观察中的真实节点ID"}}；也可选择实际设备像素 x,y，无法判断则 outcome=rest 且不提供 action。\n'+JSON.stringify(context);
 let traceId='';const c=store.config();
 const reply=await traced(store,'model-input-profile',async()=>{traceId=executionTrace.getStore()!.id;const reservation=store.reserve(Buffer.byteLength(prompt)+1024,8000,c);try{const r=await model.generate({selection:c.models.planning!,prompt,maxOutputTokens:8000,signal:AbortSignal.timeout(120000),jsonOnly:true});store.settle(reservation,r.inputTokens,r.outputTokens,r.usageKnown,c);return r;}catch(e){store.settle(reservation,0,0,false,c);throw e;}});
 const report={traceId,readOnly:true,promptChars:prompt.length,promptBytes:Buffer.byteLength(prompt),sections:Object.fromEntries(Object.entries(context).filter(([,v])=>v!==undefined).map(([k,v])=>[k,{chars:JSON.stringify(v).length,bytes:Buffer.byteLength(JSON.stringify(v))}])),reply,events:store.events(100).filter(e=>e.data.traceId===traceId)};
 writeFileSync(process.argv[2],JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}finally{model.dispose();store.close();}
