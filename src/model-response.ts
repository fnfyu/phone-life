const formatDetails={
 'invalid-json':'回复不是完整合法的 JSON 对象，或包含不允许的工具协议',
 'invalid-decision':'决策的 reason 必须是文字，outcome 必须是 continue、completed、failed、abandoned 或 rest',
 'invalid-action':'动作类型或参数不符合动作约定，请核对所选动作的必填字段、类型和范围',
 'invalid-tap-preview':'落点复看只返回 confirmed:boolean、reason:string 和可选的整图0到1000坐标 point，不输出手机动作',
 'invalid-goal':'goal 的 title 和 reason 必须都是文字',
} as const;
/** A format failure retains only a fixed diagnostic, never the model body or a raw preview. */
export class ModelResponseFormatError extends Error {
 readonly code='MODEL_RESPONSE_FORMAT';
 constructor(readonly issue:keyof typeof formatDetails='invalid-json', readonly actionKind?:string){
  const safeKind=typeof actionKind==='string'&&/^[a-z0-9_]{1,32}$/i.test(actionKind)?actionKind:undefined;
  super(safeKind?`${formatDetails[issue]}（kind=${safeKind}）`:formatDetails[issue]);
  this.name='ModelResponseFormatError';
 }
}

/** Normal mode accepts a whole JSON object or one standard fence; free mode also
 * accepts prose around a single complete object. Neither unwraps tool protocols.
 * Protocol-looking strings INSIDE valid JSON remain ordinary data. */
export function parseDecisionJson(value:unknown,relaxed=false):Record<string,unknown> {
 if(typeof value!=='string'||value.length>256000)throw new ModelResponseFormatError();
 let body=value.trim();
 if(relaxed){
  if(UNTRUSTED_PROTOCOL_OR_UPSTREAM_WARNING.test(body.normalize('NFKC')))throw new ModelResponseFormatError();
  body=stripLeadingThinkBlocks(body).trim();
 }
 if(body.startsWith('```')){
  const fence=/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(body);
  if(!fence&&!relaxed)throw new ModelResponseFormatError();
  if(fence)body=fence[1].trim();
 }else if(relaxed&&body.includes('```')){
  const fences=[...body.matchAll(/```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```/gi)];
  if(fences.length===1&&fences[0][1]){
   body=fences[0][1].trim();
  }
 }
 try{
  const result:unknown=JSON.parse(relaxed?singleDecisionBody(body):body);
  if(!result||typeof result!=='object'||Array.isArray(result))throw new ModelResponseFormatError();
  if(['tool_calls','function_call','function_calls'].some(key=>Object.prototype.hasOwnProperty.call(result,key)))throw new ModelResponseFormatError();
  return result as Record<string,unknown>;
 }catch{throw new ModelResponseFormatError();}
}

/** Free mode tolerates prose/fences around ONE complete object, never repairs a
 * truncated payload, chooses among alternatives, or unwraps executable protocols. */
const UNTRUSTED_PROTOCOL_OR_UPSTREAM_WARNING=/<\/?\|{1,2}\s*DSML\b|<\/?(?:tool_calls?|function_calls?|invoke)(?:\s|>)|<\|[^>]*(?:tool_call|function_call)|Individual quota reached|Please upgrade your subscription to increase your limits|User location is not supported for the API use|⚠\s*(?:FAILED_PRECONDITION|PERMISSION_DENIED|UNAUTHENTICATED|RESOURCE_EXHAUSTED|UNAVAILABLE|INTERNAL|INVALID_ARGUMENT|DEADLINE_EXCEEDED|NOT_FOUND|ABORTED|UNKNOWN)\s*(?:\(code\s*\d+\))?\s*:/i;

function singleDecisionBody(body:string):string {
 try{JSON.parse(body);return body;}catch{}
 const normalized=body.normalize('NFKC');
 if(UNTRUSTED_PROTOCOL_OR_UPSTREAM_WARNING.test(normalized))throw new ModelResponseFormatError();
 let depth=0,start=-1,end=-1,quoted=false,escaped=false;
 for(let i=0;i<body.length;i++){
  const ch=body[i];
  if(depth===0){
   if(ch==='['||ch===']')throw new ModelResponseFormatError();
   if(ch==='{'){if(start!==-1)throw new ModelResponseFormatError();start=i;depth=1;}
   continue;
  }
  if(quoted){if(escaped)escaped=false;else if(ch==='\\')escaped=true;else if(ch==='"')quoted=false;continue;}
  if(ch==='"')quoted=true;else if(ch==='{')depth++;else if(ch==='}'&&--depth===0)end=i+1;
 }
 if(start<0||end<0||depth!==0||quoted)throw new ModelResponseFormatError();
 return body.slice(start,end);
}

/** Maintenance is plain prose, not a decision JSON channel. Known tool protocol
 * envelopes are not memories; reject before any source episodes are merged. */
export function validateMemorySummary(value:unknown):string {
 if(typeof value!=='string'||!value.trim()||value.length>256000)throw new ModelResponseFormatError();
 const normalized=value.normalize('NFKC');
 if(UNTRUSTED_PROTOCOL_OR_UPSTREAM_WARNING.test(normalized))throw new ModelResponseFormatError();
 return value.trim();
}

/** 剥离部分 OpenAI 兼容网关混入正文开头、成对闭合的 <think>...</think> 思考块（含缺失开头标签仅留闭合 </think> 的情形）。 */
export function stripLeadingThinkBlocks(value: string): string {
  let rest = value;
  let stripped = false;
  while (true) {
    const trimmed = rest.trimStart();
    if (!/^<think>/i.test(trimmed)) break;
    const close = trimmed.search(/<\/think>/i);
    if (close < 0) break;
    rest = trimmed.slice(close + '</think>'.length);
    stripped = true;
  }
  if (!stripped) {
    const trimmed = rest.trimStart();
    if (!/<think>/i.test(trimmed)) {
      const strayClose = trimmed.search(/<\/think>/i);
      if (strayClose >= 0) {
        const after = trimmed.slice(strayClose + '</think>'.length).trimStart();
        if (after) return after;
      }
    }
  }
  return stripped ? rest.trimStart() : value;
}
