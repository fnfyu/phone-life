import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import type { ToolExecutionInput, ToolRuntime } from '@deepseek-ai/dsh-tools';
import { ToolCallId } from '@deepseek-ai/dsh-llm';
export interface NotificationResult { ok:boolean;message:string;queued?:boolean }
export interface NotificationOptions { agent?:()=>ToolExecutionInput['agent'];recipient?:()=>string|undefined }
export interface StrictRecipients {version:1;toolName:'send_wechat';bindings(agentId:string):{recipientId:string;sessionId:string}[]}
/** Explicit recipient checks supplement, never bypass, the host tool policy pipeline. */
export class Notifications {
 constructor(private readonly ctx:Context,private readonly options:NotificationOptions={}){}
 status(){const agent=this.options.agent?.();const recipient=this.options.recipient?.();const strict=this.ctx.get('wechatStrictRecipients') as StrictRecipients|undefined;
  if(!strict||strict.version!==1)return {available:false,reason:'微信插件缺少原子显式收件人绑定；未发送',bindings:[]};
  const bindings=agent?strict.bindings(agent.id):[];const available=!!agent&&!!recipient&&bindings.some(b=>b.recipientId===recipient&&b.sessionId===agent.id);
  return {available,reason:available?'严格收件人绑定可用；发送仍经过宿主工具权限检查':'请配置收件人并在微信中显式绑定通知会话',bindings,sessionId:agent?.id??null};
 }
 async send(text:string,signal:AbortSignal):Promise<NotificationResult>{signal.throwIfAborted();if(!text.trim())return {ok:false,message:'通知正文为空'};
  const state=this.status();if(!state.available)return {ok:false,message:state.reason};const agent=this.options.agent!()!;const tools=this.ctx.get('tools') as ToolRuntime|undefined;
  if(!tools?.get('send_wechat',agent))return {ok:false,message:'当前会话未挂载或不可见微信工具'};
  const result=await tools.execute({callId:ToolCallId('phone-life:'+randomUUID()),name:'send_wechat',arguments:{text,strict_bound:true,expected_recipient_id:this.options.recipient!()!},agent,signal});
  if(result.isError)return {ok:false,message:'微信工具权限拒绝或执行失败'};const value=result.value as any;
  if(!value||typeof value.ok!=='boolean'||typeof value.message!=='string')return {ok:false,message:'微信返回无法确认的结果'};
  return {ok:value.ok,message:value.message,queued:/queued/i.test(value.message)};
 }
}
