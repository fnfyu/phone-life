import { Service, type Context } from '@deepseek-ai/cordis';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { Store, redact } from './store.js';
import { Controller } from './controller.js';
import { Runtime } from './runtime.js';
import { AssetLibrary } from './assets.js';
import { CompanionContent } from './content.js';
import { LocalAsrProcess } from './hearing.js';
import { LocalMemoryEmbeddings } from './memory-embedding.js';
import { cognitiveRpc } from './cognitive-rpc.js';
import { HostModel } from './host-model.js';
import { createModelRouter } from './model-router.js';
import { VisionModel, type VisionConfig } from './vision-model.js';
import type { Mode } from './types.js';
export const name='phone-life';
export const inject=['llm','tools','connection'];
export interface PluginConfig { dataDirectory?:string }
const absoluteFile=(value:string|undefined)=>value&&isAbsolute(value)&&existsSync(value)?resolve(value):undefined;
const packageRoot=fileURLToPath(new URL('../',import.meta.url));
function bundledDshPython(){
 const configured=process.env.DSH_PYTHON;if(configured)return absoluteFile(configured);
 const dependenciesRoot=resolve(dirname(process.execPath),'..','..');
 const candidates=process.platform==='win32'?[join(dependenciesRoot,'python','python.exe')]:[join(dependenciesRoot,'python','bin','python3'),join(dependenciesRoot,'python','bin','python')];
 return candidates.find(path=>absoluteFile(path)!==undefined);
}
class PhoneLifeService extends Service {
 constructor(ctx:Context,readonly runtime:Runtime){super(ctx,'phoneLife');}
}
export async function apply(ctx:Context,config:PluginConfig={}) {
 const home=process.env.DSH_HOME??join(homedir(),'.dsh');const store=new Store(config.dataDirectory??join(home,'phone-life'));if(store.get<boolean>('notificationAuthorized')||store.get<string>('notificationRecipient')){store.set('notificationAuthorized',false);store.set('notificationRecipient',null);store.event('legacy-wechat-notifications-disabled',{channel:'phone-app-messaging'});}
 const assets=new AssetLibrary(store),defaultReaderPython=join(packageRoot,'.venv-reading',process.platform==='win32'?'Scripts/python.exe':'bin/python'),readerPython=process.env.PHONE_LIFE_READING_PYTHON?absoluteFile(process.env.PHONE_LIFE_READING_PYTHON):absoluteFile(defaultReaderPython)??bundledDshPython();const officeNode=absoluteFile(process.env.PHONE_LIFE_LIBREOFFICE_NODE),officeCli=absoluteFile(process.env.PHONE_LIFE_LIBREOFFICE_CLI);
 const content=new CompanionContent(store,assets,{...(readerPython?{bundledPython:readerPython}:{}),...(officeNode&&officeCli?{bundledLibreOffice:{node:officeNode,cli:officeCli}}:{})});
 const asrConfig=store.config(),defaultAsrPython=join(packageRoot,'.venv-asr',process.platform==='win32'?'Scripts/python.exe':'bin/python'),asrPython=absoluteFile(asrConfig.asrPythonPath||defaultAsrPython),asrModel=asrConfig.asrModelPath?absoluteFile(asrConfig.asrModelPath):undefined,defaultAsrModel=join(packageRoot,'.venv-asr','models','faster-whisper-small','536b0662742c02347bc0e980a01041f333bce120'),asrModelRoot=asrModel??defaultAsrModel,asrModelReady=['model.bin','config.json','tokenizer.json','vocabulary.txt'].every(file=>existsSync(join(asrModelRoot,file)));
 const asrAdapter=asrPython&&asrModelReady&&(!asrConfig.asrModelPath||asrModel)?new LocalAsrProcess({pythonPath:asrPython,...asrModel?{modelPath:asrModel}:{},language:'zh'}):undefined;
 const voiceBridgeApk=fileURLToPath(new URL('../assets/phone-life-voice-bridge.apk',import.meta.url));const device=new Controller(()=>store.config(),voiceBridgeApk,join(store.directory,'assets'));const model=new HostModel(ctx);
 const vision=new VisionModel(()=>store.get<VisionConfig>('visionConfig'));
 
 
 const brain=createModelRouter(model,vision,()=>store.get<VisionConfig>('visionConfig')?.enabled===true);
 const memoryEmbeddings=()=>{const c=store.config().cognition;return c.enabled?new LocalMemoryEmbeddings({pythonPath:c.pythonPath,modelPath:c.modelPath}):undefined;};
  const runtime=new Runtime(store,device,brain,{assets,content,asrAdapter,memoryEmbeddings});
 new PhoneLifeService(ctx,runtime);
 const handler=async(method:string,payload:any,signal:AbortSignal)=>{try{let value:unknown;
  switch(method){
   case 'state':value=runtime.snapshot();break;
    case 'cognition-status':case 'cognition-search':case 'cognition-explain':case 'cognition-revise':case 'cognition-forget':case 'cognition-index':case 'cognition-reflect':value=await cognitiveRpc(runtime,method,payload,signal);break;
   case 'assets-list':value=runtime.assets.list();break;
     case 'assets-note':{const {id,note,tags,sourceApp,sourceConversation,captureKind,sourceEventIds}=payload??{};if(typeof id!=='string'||!id.trim()||note!==undefined&&typeof note!=='string'||tags!==undefined&&(!Array.isArray(tags)||tags.some((tag:any)=>typeof tag!=='string'))||sourceApp!==undefined&&!['qq','wechat','gallery','host'].includes(sourceApp)||sourceConversation!==undefined&&typeof sourceConversation!=='string'||captureKind!==undefined&&!['original','animated-sticker','static-image','screenshot'].includes(captureKind)||sourceEventIds!==undefined&&(!Array.isArray(sourceEventIds)||sourceEventIds.some((event:any)=>!Number.isSafeInteger(event))))throw new Error('素材备注参数无效');value=runtime.assets.annotate(id,{note,tags,sourceApp,sourceConversation,captureKind,sourceEventIds});break;}
    case 'assets-upload':{if(!store.config().dataConsent)throw new Error('请先明确授权本机内容处理');const {title,filename,data,kind,asVoiceReference,referenceAuthorized}=payload??{};if(typeof title!=='string'||!title.trim()||title.length>240||typeof filename!=='string'||!filename.trim()||filename.length>240||/[\\/\u0000-\u001f]/.test(filename)||typeof data!=='string'||!data||data.length>Math.ceil(16*1024*1024/3)*4||data.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(data))throw new Error('素材上传格式无效或超过16 MiB');const bytes=Buffer.from(data,'base64');if(bytes.length<1||bytes.length>16*1024*1024||bytes.toString('base64')!==data)throw new Error('素材不是有界规范base64');if(kind!==undefined&&!['audio','image','file','sticker'].includes(kind))throw new Error('素材类型无效');if(asVoiceReference!==undefined&&typeof asVoiceReference!=='boolean'||referenceAuthorized!==undefined&&typeof referenceAuthorized!=='boolean')throw new Error('参考音色授权字段无效');value=runtime.content.ingest({title,filename,data:bytes,kind,asVoiceReference:asVoiceReference===true,referenceAuthorized:referenceAuthorized===true});break;}
    case 'asset-preview':{if(typeof payload?.id!=='string')throw new Error('素材ID无效');value=runtime.content.preview(payload.id);break;}
    case 'hearing-state':value=runtime.snapshot().hearing??null;break;
    case 'reading-status':value=runtime.content.readingStatus();break;
    case 'reading-read':{if(typeof payload?.id!=='string'||payload.id.length>128||payload.limit!==undefined&&(!Number.isInteger(payload.limit)||payload.limit<1||payload.limit>3)||payload.cursor!==undefined&&typeof payload.cursor!=='string')throw new Error('原件读取参数无效');value=await runtime.content.read(payload.id,{...(payload.cursor!==undefined?{cursor:payload.cursor}:{}),limit:payload.limit});break;}
    case 'voice-status':value=runtime.content.voiceStatus();break;
    case 'voice-convert':{if(typeof payload?.sourceId!=='string'||typeof payload?.mode!=='string'||!['speech','singing'].includes(payload.mode)||payload.referenceId!==undefined&&typeof payload.referenceId!=='string')throw new Error('音色转换参数无效');value=await runtime.content.convert(payload.sourceId,payload.referenceId,payload.mode,signal);break;}
   case 'bridge-status':value=await device.bridgeStatus(signal);break;
   case 'bridge-settings':{if(!['notifications','capture'].includes(payload?.page))throw new Error('授权页面无效');runtime.control('paused');value=await device.bridgeSettings(payload.page,signal);break;}
   case 'experience':value={procedures:runtime.experience.procedures(),trials:runtime.experience.recentTrials(undefined,40)};break;
   case 'life':value=runtime.snapshot().life;break;
   case 'prepare-device':value=await runtime.prepareForUi(signal);break;
   case 'life-plans':value=runtime.continuity.plans();break;
   case 'save-life-plan':value=runtime.continuity.save(payload,'human');runtime.notebook.sync();break;
   case 'cancel-life-plan':{if(typeof payload?.id!=='string')throw new Error('计划id无效');value=runtime.continuity.save({id:payload.id,status:'cancelled'},'human');runtime.notebook.sync();break;}
   case 'notebook-status':value=runtime.notebook.status();break;
   case 'notebook-sync':value=runtime.notebook.sync();runtime.cognition.synchronize(true);break;
   case 'notebook-list':runtime.notebook.sync();value=runtime.notebook.list();break;
   case 'notebook-read':value=runtime.notebook.read(payload?.path);break;
   case 'notebook-save':value=runtime.notebook.save(payload?.path,payload?.content,payload?.expectedRevision);runtime.cognition.synchronize(true);runtime.invalidateMemoryDecision();break;
   case 'notebook-search':{if(typeof payload?.query!=='string'||payload.query.length>500)throw new Error('检索文字最多500字');runtime.notebook.sync();value=runtime.notebook.search(payload.query,20);break;}
   case 'wake':value=runtime.wake();break;
   case 'journal':{const limit=payload?.limit??100;if(!Number.isInteger(limit)||limit<1||limit>500)throw new Error('日记数量须为 1–500 的整数');value=store.journalEntries(limit);break;}
   case 'write-diary':{if(typeof payload?.content!=='string'||!payload.content.trim()||payload.content.length>1800)throw new Error('日记须为 1–1800 字');if(payload.mood!==undefined&&(typeof payload.mood!=='string'||payload.mood.length>80))throw new Error('心情最多 80 字');value=store.writeDiary(payload.content,payload.mood??'');runtime.cognition.synchronize(true);runtime.invalidateMemoryDecision();break;}
   case 'delete-diary':{if(!Number.isInteger(payload?.id)||payload.id<1)throw new Error('日记 id 无效');const deleted=store.deleteDiary(payload.id);const deletedIds=deleted?runtime.cognition.sourceRemoved('journal:'+payload.id):[];value={deleted,deletedIds};runtime.invalidateMemoryDecision();break;}
   case 'conversations':value=store.conversations();break;
   case 'bind-conversation':{if(typeof payload?.id!=='string'||!payload.id.trim()||(payload.personId!==null&&(typeof payload.personId!=='string'||!payload.personId.trim())))throw new Error('会话 id 与人物 id 格式无效');value=store.bindConversation(payload.id,payload.personId);runtime.cognition.synchronize(true);runtime.invalidateMemoryDecision();break;}
   case 'config':value=store.config();break;
   case 'save-config':runtime.control('paused');value=store.saveConfig(payload);runtime.cognition.close();device.abort('配置已变化');try{await device.bridgeConfigure(store.config().allowNotificationAwareness,signal);}catch(e){store.event('bridge-config-sync-error',{error:redact(String(e)),configSaved:true});}break;
   case 'control':if(!['running','paused','takeover','emergency','stopped'].includes(payload?.mode))throw new Error('控制模式无效');value=runtime.control(payload.mode as Mode);break;
   case 'devices':value=await device.devices(signal);break;
   case 'apps':value=await device.apps(signal);break;
   case 'observe':value=await runtime.observeForUi(signal);break;
    case 'screen-status':value=await runtime.screenStatusForUi(signal);break;
    case 'screen-observe':value={observation:await runtime.observeForUi(signal)};break;
    case 'screen-resolve':value=await runtime.screenResolveForUi(payload?.intent,payload?.observationId,signal);break;
    case 'screen-click':value=await runtime.screenClickForUi(payload,signal);break;
    case 'save-perception-config':{const allowed=['ocrEnabled','visionEnabled','maxObservationAgeMs','maxSkewMs','groundingTimeoutMs','uiautomatorTimeoutMs','uiautomatorCooldownMs'];if(!payload||typeof payload!=='object'||Array.isArray(payload)||Object.keys(payload).some(k=>!allowed.includes(k)))throw new Error('屏幕感知设置格式无效');runtime.control('paused');const c=store.saveConfig({...store.config(),perception:{...store.config().perception,...payload}});value={config:c.perception,mode:runtime.mode()};break;}
   case 'latest-observation':value=runtime.cachedObservation();break;
   case 'manual-action':value=await runtime.manualAction(payload?.action,payload?.confirmed===true,String(payload?.fingerprint??''),signal);break;
   case 'install-phone-bridge':{runtime.control('paused');value=await device.installPhoneBridge(signal);const installedAt=new Date().toISOString();store.set('phoneBridgeInstalledAt',installedAt);store.event('phone-bridge-installed',value,null,'com.dsh.phonelife.voice');break;}
    case 'install-voice-bridge':{if(!store.config().allowVoice)throw new Error('请先在原生设置页开启手机语音能力');runtime.control('paused');value=await device.installVoiceBridge(signal);const installedAt=new Date().toISOString();store.set('voiceBridgeInstalledAt',installedAt);store.set('phoneBridgeInstalledAt',installedAt);store.event('voice-bridge-installed',value,null,'com.dsh.phonelife.voice');break;}
    case 'models':value=await model.catalog();break;
   case 'history':value=store.events(payload?.limit,payload?.before);break;
   case 'goals':value=store.goals();break;
   case 'human-goal':if(typeof payload?.title!=='string'||!payload.title.trim())throw new Error('目标不能为空');value=runtime.addHumanGoal(payload.title);break;
   case 'resume-goal':{const g=store.goals().find(g=>g.id===payload?.id);if(!g)throw new Error('目标不存在');const current=store.activeGoal();if(current)store.updateGoal(current.id,{status:'paused'});value=store.updateGoal(g.id,{status:'active'});break;}
   case 'memories':value=store.memories(payload?.query??'',100);break;
    case 'people':value=store.companionPeople(payload?.limit??100);break;
    case 'save-person':{if(typeof payload?.id!=='string'||typeof payload?.name!=='string'||!payload.id.trim()||!payload.name.trim())throw new Error('人物 id 与名字不能为空');for(const k of ['trait','fact','topic','pending'])if(payload[k]!==undefined&&(typeof payload[k]!=='string'||payload[k].length>240))throw new Error('人物记忆字段格式无效');value=store.rememberCompanion(payload.id.slice(0,100),{name:payload.name.slice(0,80),trait:payload.trait,fact:payload.fact,topic:payload.topic,pending:payload.pending});runtime.cognition.synchronize(true);runtime.invalidateMemoryDecision();break;}
    case 'delete-person':{if(typeof payload?.id!=='string')throw new Error('人物 id 无效');const deleted=store.deleteCompanionPerson(payload.id);const deletedIds=deleted?runtime.cognition.sourceRemoved('person:'+payload.id):[];value={deleted,deletedIds};runtime.invalidateMemoryDecision();break;}
   case 'delete-memory':{if(typeof payload?.id!=='string'||!payload.id)throw Error('记忆id无效');value={deleted:true,...runtime.cognition.forgetMemory(payload.id)};runtime.invalidateMemoryDecision();runtime.notebook.sync();break;}
   case 'approvals':value=store.approvals();break;
   case 'approve':value=runtime.safety.approve(String(payload?.id),payload?.approved===true);break;
   case 'sensitive-grant':{if(typeof payload?.package!=='string'||typeof payload?.goalId!=='string'||!store.goals().some(g=>g.id===payload.goalId))throw new Error('例外必须绑定已存在的活动');runtime.safety.grant(payload.package,payload.goalId);value={granted:true,scope:'activity-entry-only-no-model-export'};break;}
   case 'backup':value=await runtime.backup();break;
   case 'vision-config':value={config:store.get('visionConfig')??{enabled:false,endpoint:'',model:'',apiKeyEnv:'PHONE_LIFE_VISION_API_KEY',timeoutMs:30000},capability:vision.capability()};break;
   case 'save-vision-config':runtime.control('paused');if(typeof payload?.enabled!=='boolean'||typeof payload.endpoint!=='string'||typeof payload.model!=='string'||typeof payload.apiKeyEnv!=='string')throw new Error('视觉配置无效');store.set('visionConfig',payload);value={configured:vision.configured(),capability:vision.capability()};break;
   case 'probe-vision':{const c=store.config();const reservation=store.reserve(2000,80,c);try{const result=await vision.probe(signal);store.settle(reservation,result.inputTokens,result.outputTokens,result.usageKnown,c);value=result;}catch(e){store.settle(reservation,0,0,false,c);throw e;}break;}
   
   
   
   default:throw new Error('未知 Phone Life 方法');
  }return {ok:true,value:JSON.parse(JSON.stringify(value??null))};
 }catch(e){return {ok:false,error:{code:'phone-life/error',message:redact(String(e)),details:{}}};}};
 const connection=ctx.get('connection') as any;if(typeof connection?.rpc?.handle!=='function')throw new Error('宿主不支持已核验的 Connection RPC 接口');connection.rpc.handle('/phone-life',handler);
 ctx.tools.register(defineTool({name:'phone_life',description:'查询手机伙伴的真实状态、生活状态、日记、经历和记忆；安排临时目标、启动/恢复、唤醒、暂停或紧急停止。action: status, life, journal, history, memory, perception（真实屏幕能力/依赖诊断，不点击）, locate（text为目标描述，读取当前界面并定位，默认不点击且可能消耗视觉额度）, cognition（本地认知实况）, recall（text为语义联想查询）, cognition-review（明确请求整理，消耗记忆预算但不唤醒手机）, notebook（text检索本地Markdown）, plans, media（离散帧及有证据的可选内部音轨样本）, assets, experience, bridge-status, bridge-settings（text为notifications或capture，仅打开人工授权入口）, configure-capabilities（仅用户明确授权后，text为生活能力布尔开关JSON；含持续内部听觉与原件阅读；保存会暂停）, goal（text 为目标）, start/resume, wake, pause, stop。唤醒会恢复运行，仍受预算、设备授权与手机安全层约束。QQ/微信普通文字发送遵循用户的自动消息设置，支付相关操作始终逐次审批。',parameters:{action:{type:'string',required:true},text:{type:'string'}},output:{schema:{type:'json'},render:(_args,value)=>[{type:'text',text:JSON.stringify(value)}]},async execute(args){
   const value=await(async()=>{switch(args.action){
    case 'status':return runtime.snapshot();
     case 'bridge-status':return device.bridgeStatus();
     case 'assets':return runtime.assets.list();
     case 'experience':return {procedures:runtime.experience.procedures(),trials:runtime.experience.recentTrials(undefined,20)};
     case 'bridge-settings':if(!['notifications','capture'].includes(args.text??''))throw new Error('请指定notifications或capture');runtime.control('paused');return device.bridgeSettings(args.text as 'notifications'|'capture');
     case 'configure-capabilities':{const patch=JSON.parse(args.text??'{}');const keys=['allowAutoWake','allowMediaObservation','allowNotificationAwareness','allowInternalAudio','allowMediaSharing','allowContinuousHearing','allowAttachmentReading','freeRoam'];if(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.keys(patch).some(k=>!keys.includes(k)||typeof patch[k]!=='boolean'))throw new Error('能力配置格式无效，只接受明确授权的生活能力布尔开关');runtime.control('paused');const c=store.saveConfig({...store.config(),...patch});try{await device.bridgeConfigure(c.allowNotificationAwareness);}catch(e){store.event('bridge-config-sync-error',{error:redact(String(e)),configSaved:true});}return {capabilities:runtime.snapshot().capabilities,mode:runtime.mode()};}
    case 'life':return runtime.snapshot().life;
    case 'journal':return store.journalEntries(100);
    case 'start':case 'resume':return runtime.control('running');
    case 'wake':return runtime.wake();
    case 'history':return store.events(50);
    case 'memory':return store.memories(args.text??'',40);
     case 'perception':return runtime.screenStatusForUi(new AbortController().signal);
      case 'locate':if(!args.text?.trim())throw new Error('请给出要查找的当前界面目标');return runtime.screenResolveForUi(args.text,undefined,new AbortController().signal);
      case 'cognition':runtime.cognition.synchronize();return runtime.cognition.status();
     case 'recall':return runtime.cognitionSearch(args.text??'');
     case 'cognition-review':return runtime.cognitionReflect(new AbortController().signal);
     case 'notebook':runtime.notebook.sync();return args.text?runtime.notebook.search(args.text,12):runtime.notebook.status();
     case 'plans':return runtime.continuity.plans();
     case 'media':return runtime.media.sessions().slice(0,20);
    case 'goal':if(!args.text?.trim())throw new Error('请提供临时目标');return runtime.addHumanGoal(args.text);
    case 'pause':return runtime.control('paused');
    case 'stop':return runtime.control('emergency');
    default:throw new Error('不支持的操作');
   }})();
   return JSON.parse(JSON.stringify(value??null));
  }}));
 runtime.startScheduler();ctx.effect(()=>async()=>{await runtime.dispose();store.close();},'phone-life: stop scheduler and device on unload');
}