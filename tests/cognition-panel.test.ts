import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {CognitionPanel} from '../src/cognition-panel.js';

const require = createRequire(import.meta.url);
const source = readFileSync('src/cognition-panel.tsx', 'utf8');
const code = ts.transpileModule(source, {fileName: 'cognition-panel.tsx', compilerOptions: {module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true}}).outputText;
const memory = (id = 'belief-1', extra: Record<string, any> = {}) => ({id, kind: 'belief', text: '或许喜欢山间散步', confidence: 0.61, importance: 0.7, status: 'tentative', revision: 3, score: 0.82, reasons: ['主题接近', '跨天线索'], sourceIds: ['source-1'], ...extra});
const status = (extra: Record<string, any> = {}) => ({enabled: true, embedding: {state: 'ready', modelKey: 'local-model@revision-7', dimensions: 384, localOnly: true}, counts: {nodes: 9, vectors: 7, pending: 2, links: 5}, interests: [{topic: '步行', score: 0.6, days: 3, state: 'emerging', sourceIds: ['source-1']}], suggestions: [{title: '留意步行线索', reason: '尚在萌芽期', sourceIds: ['source-1']}], usage: {requests: 4, limit: 20}, ...extra});
const deferred = () => {let resolve!: (value: any) => void; let reject!: (error: Error) => void; const promise = new Promise<any>((done, fail) => {resolve = done; reject = fail;}); return {promise, resolve, reject};};

// Same screenshot-free hook/TS transpilation convention as the host's client-living-media tests.
function harness(overrides: Record<string, any> = {}, initialProps: Record<string, any> = {}) {
  let cursor = 0, tree: any, disposed = false;
  let pending: {slot: any; callback: () => any}[] = [];
  const slots: any[] = [], calls: {method: string; payload: any}[] = [], lateUpdates: number[] = [], notices: string[] = [];
  const values: Record<string, any> = {
    'cognition-status': status(),
    'cognition-search': {hits: [memory(), memory('belief-2', {text: '也许喜欢阅读'})], mode: 'hybrid-semantic'},
    'cognition-explain': ({id}: any) => ({node: memory(id), sources: [{id: 'source-1', text: '日记中的局部线索'}], relations: [{kind: 'contradicts', target: 'belief-old'}], revisions: [{revision: 2, reason: '证据不足'}]}),
    'cognition-revise': ({id, content}: any) => ({node: memory(id, {text: content, revision: 4})}),
    'cognition-forget': ({id}: any) => ({deletedIds: [id], sourceDeleted: false, scope: 'derived cognition only'}),
    'cognition-index': status({counts: {nodes: 9, vectors: 9, pending: 0, links: 5}}),
    'cognition-reflect': {status: 'completed', examined: 2},
    ...overrides,
  };
  const rpc = async (method: string, payload?: any) => {calls.push({method, payload}); const response = values[method]; if (response instanceof Error) throw response; return typeof response === 'function' ? await response(payload) : response;};
  const props: any = {rpc, onNotice: (message: string) => notices.push(message), ...initialProps};
  const hooks = {...React,
    useState(initial: any) {const i = cursor++; if (!slots[i]) slots[i] = {kind: 'state', value: typeof initial === 'function' ? initial() : initial}; const slot = slots[i]; return [slot.value, (value: any) => {if (disposed) lateUpdates.push(i); slot.value = typeof value === 'function' ? value(slot.value) : value;}];},
    useRef(initial: any) {return slots[cursor++] ??= {kind: 'ref', current: initial};},
    useEffect(callback: () => any, deps?: any[]) {const i = cursor++; const slot = slots[i] ??= {kind: 'effect'}; if (!slot.deps || !deps || deps.some((value, index) => !Object.is(value, slot.deps[index]))) {slot.deps = deps; pending.push({slot, callback});}},
  };
  const exports: any = {};
  runInNewContext(code, {exports, require: (name: string) => name === 'react' ? hooks : name === './memory-graph.js' ? {MemoryGraph:()=>null} : name === './memory-maintenance.js' ? {MemoryRecordEditor:()=>null,MemoryMaintenance:()=>null} : name === './confirm-dialog.js' ? {ConfirmDialogHost:()=>null,requestConfirm:async()=>true} : require(name), console});
  const render = () => {cursor = 0; pending = []; tree = exports.CognitionPanel(props); for (const item of pending) {item.slot.cleanup?.(); item.slot.cleanup = item.callback();} return tree;};
  const entries = (root = tree, ancestors: any[] = []): any[] => root == null || typeof root !== 'object' ? [] : Array.isArray(root) ? root.flatMap(child => entries(child ?? null, ancestors)) : [{element: root, ancestors}, ...entries(root.props?.children ?? null, [...ancestors, root])];
  const text = (root: any = tree): string => root == null || typeof root === 'boolean' ? '' : Array.isArray(root) ? root.map(child => text(child ?? null)).join('') : typeof root !== 'object' ? String(root) : text(root.props?.children ?? null);
  const find = (type: string, label: string) => {const match = entries().find(row => row.element.type === type && text(row.element).includes(label)); assert.ok(match, `missing ${type}: ${label}`); return match.element;};
  const field = (label: string) => {const result = entries(find('label', label)).find(row => ['input', 'textarea'].includes(row.element.type))?.element; assert.ok(result, 'missing field: ' + label); return result;};
  const settle = async () => {await new Promise<void>(done => setImmediate(done)); render(); await new Promise<void>(done => setImmediate(done)); render();};
  const click = async (label: string) => {const button = find('button', label); assert.equal(!!button.props.disabled, false, 'disabled: ' + label); if (button.props.onClick) button.props.onClick(); else {const entry = entries().find(row => row.element === button)!; const form = [...entry.ancestors].reverse().find((node: any) => node.type === 'form'); assert.ok(form); form.props.onSubmit({preventDefault() {}});} await settle();};
  const change = async (label: string, value: any) => {const input = field(label); input.props.onChange({target: input.props.type === 'checkbox' ? {checked: value} : {value}}); await settle();};
  const unmount = () => {disposed = true; for (const slot of slots) if (slot?.kind === 'effect') slot.cleanup?.();};
  const setProps = (patch: any) => {Object.assign(props, patch); render();};
  render();
  return {values, calls, notices, lateUpdates, render, settle, entries, text, find, field, click, change, unmount, setProps, get tree() {return tree;}};
}
const open = async (h: ReturnType<typeof harness>, id = 'belief-1') => {await h.settle(); await h.change('搜索认知记忆', '散步'); await h.click('搜索记忆'); await h.click('检查 ' + id);};

test('status distinguishes enabled from real readiness, shows local model/revision, queue, budget and evidence days', async () => {
  const h = harness({'cognition-status': status({embedding: {state: 'degraded', error: 'local weights absent', localOnly: true}})});
  await h.settle(); assert.match(h.text(), /语义未就绪/); assert.doesNotMatch(h.text(), /后端报告语义就绪/); assert.match(h.text(), /local weights absent/); assert.match(h.text(), /证据天数 3/); assert.match(h.text(), /未提供冲突线索.*不代表/);
  assert.deepEqual(h.calls.map(call => call.method), ['cognition-status']);
  h.values['cognition-status'] = status(); await h.click('刷新认知状态'); assert.match(h.text(), /后端报告语义就绪/); assert.match(h.text(), /local-model@revision-7/); assert.match(h.text(), /待索引2/); assert.match(h.text(), /4 \/ 20/); assert.match(h.text(), /localOnly：true/); h.unmount();
});

test('older/missing payload fields are unknown, not claims of readiness or zero pending work', async () => {
  const h = harness({'cognition-status': {enabled: true}}); await h.settle(); assert.match(h.text(), /语义未就绪/); assert.match(h.text(), /待索引未知/); assert.match(h.text(), /localOnly：未确认/);
  h.values['cognition-search'] = [memory()]; await h.change('搜索认知记忆', '旧接口'); await h.click('搜索记忆'); assert.match(h.text(), /旧版回执/);
  h.values['cognition-status'] = undefined; await h.click('刷新认知状态'); assert.match(h.text(), /状态回执缺失/); assert.match(h.text(), /语义未就绪/); h.unmount();
});

test('search is explicit and exposes why/score/source/truth uncertainty; inspection displays sources, links, revisions and conflicts', async () => {
  const h = harness(); await h.settle(); await h.change('搜索认知记忆', '散'); await h.change('搜索认知记忆', '散步'); assert.equal(h.calls.filter(call => call.method === 'cognition-search').length, 0);
  await h.click('搜索记忆'); assert.equal(h.calls.at(-1)!.payload.query, '散步'); assert.match(h.text(), /hybrid-semantic/); assert.match(h.text(), /匹配分数：0.820/); assert.match(h.text(), /为何命中：主题接近；跨天线索/); assert.match(h.text(), /真实性仍需核验/);
  await h.click('检查 belief-1'); assert.match(h.text(), /日记中的局部线索/); assert.match(h.text(), /contradicts/); assert.match(h.text(), /证据不足/); assert.match(h.text(), /修订历史（1）/);
  const save = h.find('button', '保存人工纠错'); assert.ok(h.entries().find(row => row.element === save)!.ancestors.some((node: any) => node.type === 'details' && !node.props.open)); h.unmount();
});

test('failed search/detail/status and malformed replies preserve successful results and drafts', async () => {
  const h = harness(); await open(h); await h.change('认知纠错草稿', '未保存的个人纠错'); await h.change('纠错理由', '需要核对');
  h.values['cognition-search'] = new Error('offline search'); await h.click('搜索记忆'); assert.match(h.text(), /offline search/); assert.match(h.text(), /最近成功查询：散步/); assert.match(h.text(), /检查 belief-2/);
  h.values['cognition-explain'] = {node: {id: 'wrong'}}; await h.click('检查 belief-2'); assert.match(h.text(), /ID 不匹配/); assert.equal(h.field('认知纠错草稿').props.value, '未保存的个人纠错');
  h.values['cognition-status'] = new Error('offline status'); await h.click('刷新认知状态'); assert.match(h.text(), /local-model@revision-7/);
  h.values['cognition-search'] = {}; await h.click('搜索记忆'); assert.match(h.text(), /没有命中列表/); assert.equal(h.field('纠错理由').props.value, '需要核对'); h.unmount();
});

test('revision requires a reason and expectedRevision; async conflict preserves draft, success updates version without automatic model calls', async () => {
  const pending = deferred(); const h = harness({'cognition-revise': () => pending.promise}); await open(h); await h.change('认知纠错草稿', '只在两天提过散步，偏好待定');
  assert.equal(h.find('button', '保存人工纠错').props.disabled, true); await h.change('纠错理由', '  证据尚不足  ');
  const button = h.find('button', '保存人工纠错'); const form = [...h.entries().find(row => row.element === button)!.ancestors].reverse().find((node: any) => node.type === 'form');
  form.props.onSubmit({preventDefault() {}}); form.props.onSubmit({preventDefault() {}}); await h.settle(); assert.equal(h.calls.filter(call => call.method === 'cognition-revise').length, 1); assert.equal(h.find('button', '保存人工纠错').props.disabled, true);
  const payload = h.calls.at(-1)!.payload; assert.equal(payload.expectedRevision, 3); assert.equal(payload.reason, '证据尚不足'); assert.equal(payload.id, 'belief-1');
  pending.reject(new Error('revision conflict')); await h.settle(); assert.match(h.text(), /revision conflict/); assert.equal(h.field('纠错理由').props.value, '  证据尚不足  '); assert.equal(h.field('认知纠错草稿').props.value, payload.content);
  h.values['cognition-revise'] = ({id, content}: any) => ({node: memory(id, {text: content, revision: 4})}); await h.click('保存人工纠错'); assert.match(h.text(), /草稿基于修订 4/); assert.equal(h.field('纠错理由').props.value, ''); assert.equal(h.find('button', '保存人工纠错').props.disabled, true); assert.equal(h.notices.length, 1); assert.equal(h.calls.filter(call => call.method === 'cognition-reflect').length, 0); h.unmount();
});

test('switching selections preserves per-node drafts and their original expected revision', async () => {
  const h = harness(); await open(h); await h.change('认知纠错草稿', '保留这个草稿'); await h.change('纠错理由', '待核验'); await h.click('检查 belief-2'); assert.equal(h.field('认知纠错草稿').props.value, '或许喜欢山间散步');
  h.values['cognition-explain'] = ({id}: any) => ({node: memory(id, {revision: 9, text: '外部更新'})}); await h.click('检查 belief-1'); assert.equal(h.field('认知纠错草稿').props.value, '保留这个草稿'); assert.match(h.text(), /草稿基于修订 3/); assert.match(h.text(), /外部更新/); h.unmount();
});

test('withdrawn knowledge is inspectable and an older draft can be explicitly rebased without silent overwrite',async()=>{
 const h=harness({'cognition-status':status({reviewNeeded:[memory('belief-1',{status:'archived'})],lastInfluence:{at:'fixture',ids:['belief-1']}})});await h.settle();assert.match(h.text(),/来源变化，需重新理解/);await h.click('检查待重看认知 belief-1');await h.change('认知纠错草稿','保留我写的更正');await h.change('纠错理由','核对新来源');h.values['cognition-explain']=({id}:any)=>({node:memory(id,{revision:8,text:'来源变化后的当前内容'})});await h.click('检查引用 belief-1');assert.equal(h.field('认知纠错草稿').props.value,'保留我写的更正');assert.equal(h.find('button','保存人工纠错').props.disabled,true);assert.equal(h.calls.filter(c=>c.method==='cognition-revise').length,0);await h.click('保留草稿，按当前修订重新确认');h.values['cognition-revise']=({id,content}:any)=>({node:memory(id,{revision:9,text:content})});await h.click('保存人工纠错');assert.equal(h.calls.filter(c=>c.method==='cognition-revise').at(-1)!.payload.expectedRevision,8);assert.match(h.text(),/草稿基于修订 9/);h.unmount();
});

test('erasure from another view clears cached results and ignores late responses',async()=>{
 const h=harness();await open(h);await h.change('认知纠错草稿','应清除的已删记录草稿');await h.change('纠错理由','删除');const pending=deferred();h.values['cognition-search']=()=>pending.promise;await h.click('搜索记忆');h.setProps({erasedIds:['belief-1']});await h.settle();assert.doesNotMatch(h.text(),/日记中的局部线索/);assert.match(h.text(),/已清除旧检索与来源缓存/);pending.resolve({hits:[memory()],mode:'hybrid'});await h.settle();assert.doesNotMatch(h.text(),/检查 belief-1/);h.unmount();
});

test('protected and unknown source/revision records are read-only even through direct handlers', async () => {
  for (const extra of [{protected: true}, {kind: 'notebook-source', protected: false}, {sourceType: 'memory', protected: false}, {kind: 'note'}, {kind: 'unknown'}, {revision: undefined}]) {
    const h = harness({'cognition-explain': ({id}: any) => ({node: memory(id, extra)})}); await open(h); assert.equal(h.find('button', '确认遗忘所选认知').props.disabled, true);
    const save = h.entries().find(row => row.element.type === 'button' && h.text(row.element).includes('保存人工纠错')); if (save) assert.equal(save.element.props.disabled, true);
    h.find('button', '确认遗忘所选认知').props.onClick(); await h.settle(); assert.equal(h.calls.some(call => ['cognition-forget', 'cognition-revise'].includes(call.method)), false);
    if (extra.protected || extra.kind === 'notebook-source') assert.match(h.text(), /现有「长期记忆」笔记编辑器/); h.unmount();
  }
});

test('erase needs explicit selection-bound confirmation, preserves state on error and labels actual deletion scope', async () => {
  const h = harness({'cognition-forget': new Error('cannot erase')}); await open(h); const erase = h.find('button', '确认遗忘所选认知'); assert.equal(erase.props.disabled, true); erase.props.onClick(); await h.settle(); assert.equal(h.calls.some(call => call.method === 'cognition-forget'), false);
  await h.change('我确认遗忘所选记录', true); await h.click('检查 belief-2'); assert.equal(h.field('我确认遗忘所选记录').props.checked, false); await h.change('我确认遗忘所选记录', true); await h.click('确认遗忘所选认知'); assert.match(h.text(), /cannot erase/); assert.match(h.text(), /belief-2/);
  h.values['cognition-forget'] = ({id}: any) => ({deletedIds: [id], sourceDeleted: false, scope: 'derived-only'}); await h.click('确认遗忘所选认知'); assert.match(h.text(), /范围：derived-only/); assert.match(h.text(), /来源原件未删除/); assert.equal(h.entries().some(row => row.element.type === 'button' && h.text(row.element) === '检查 belief-2'), false); assert.match(h.text(), /检查 belief-1/); h.unmount();
});

test('advanced index/review actions are explicit, budget-labelled and never call phone/config RPCs', async () => {
  const h = harness(); await h.settle(); assert.equal(h.calls.length, 1); assert.equal(h.find('button', '请求一次人工反思').props.disabled, true); h.find('button', '请求一次人工反思').props.onClick(); await h.settle(); assert.equal(h.calls.length, 1);
  await h.click('重建本地索引'); assert.match(h.text(), /待索引0/); assert.equal(h.calls.at(-1)!.method, 'cognition-index');
  await h.change('我明确请求一次人工反思', true); await h.click('请求一次人工反思'); assert.match(h.text(), /completed/); assert.equal(h.field('我明确请求一次人工反思').props.checked, false);
  assert.deepEqual(h.calls.map(call => call.method), ['cognition-status', 'cognition-index', 'cognition-reflect']);
  h.values['cognition-reflect'] = new Error('budget exhausted'); await h.change('我明确请求一次人工反思', true); await h.click('请求一次人工反思'); assert.match(h.text(), /budget exhausted/); assert.match(h.text(), /completed/); h.unmount();
});

test('disabled panel does not auto-read or mutate and preserves existing drafts while disabling all controls', async () => {
  const cold = harness({}, {disabled: true}); await cold.settle(); assert.equal(cold.calls.length, 0); cold.find('button', '刷新认知状态').props.onClick(); await cold.settle(); assert.equal(cold.calls.length, 0); cold.unmount();
  const h = harness(); await open(h); await h.change('认知纠错草稿', '本地草稿'); h.setProps({disabled: true}); await h.settle(); assert.equal(h.field('认知纠错草稿').props.value, '本地草稿'); assert.equal(h.entries().filter(row => row.element.type === 'button').every(row => row.element.props.disabled === true), true); h.unmount();
});

test('stale RPC-connection responses cannot overwrite newer status and pending searches preserve newer draft query', async () => {
  const stale = deferred(); const h = harness({'cognition-status': () => stale.promise}); await h.settle(); h.setProps({rpc: async () => status({embedding: {state: 'failed', error: 'new-connection', localOnly: true}})}); await h.settle(); stale.resolve(status()); await h.settle(); assert.match(h.text(), /new-connection/); assert.doesNotMatch(h.text(), /后端报告语义就绪/); h.unmount();
  const search = deferred(); const s = harness({'cognition-search': () => search.promise}); await s.settle(); await s.change('搜索认知记忆', 'first'); await s.click('搜索记忆'); await s.change('搜索认知记忆', 'next draft'); search.resolve({hits: [memory()], mode: 'keyword-degraded'}); await s.settle(); assert.equal(s.field('搜索认知记忆').props.value, 'next draft'); assert.match(s.text(), /最近成功查询：first/); assert.match(s.text(), /keyword-degraded/); s.unmount();
});

test('unmount guards every read and mutation channel, with no late state writes or notices', async () => {
  for (const method of ['cognition-status', 'cognition-search', 'cognition-explain', 'cognition-revise', 'cognition-forget', 'cognition-index', 'cognition-reflect']) {
    const pending = deferred(); const h = harness();
    if (method === 'cognition-status') {h.values[method] = () => pending.promise; await h.settle(); await h.click('刷新认知状态');}
    else if (method === 'cognition-search') {await h.settle(); h.values[method] = () => pending.promise; await h.change('搜索认知记忆', 'test'); await h.click('搜索记忆');}
    else if (method === 'cognition-explain') {await h.settle(); await h.change('搜索认知记忆', 'test'); await h.click('搜索记忆'); h.values[method] = () => pending.promise; await h.click('检查 belief-1');}
    else {await open(h); h.values[method] = () => pending.promise; if (method === 'cognition-revise') {await h.change('认知纠错草稿', 'draft'); await h.change('纠错理由', 'reason'); await h.click('保存人工纠错');} else if (method === 'cognition-forget') {await h.change('我确认遗忘所选记录', true); await h.click('确认遗忘所选认知');} else if (method === 'cognition-index') await h.click('重建本地索引'); else {await h.change('我明确请求一次人工反思', true); await h.click('请求一次人工反思');}}
    h.unmount(); pending.resolve(method === 'cognition-status' || method === 'cognition-index' ? status() : method === 'cognition-search' ? {hits: [memory()], mode: 'semantic'} : method === 'cognition-explain' ? {node: memory()} : method === 'cognition-revise' ? {node: memory('belief-1', {revision: 4, text: 'draft'})} : method === 'cognition-forget' ? {deletedIds: ['belief-1'], scope: 'derived', sourceDeleted: false} : {status: 'done'});
    await new Promise<void>(done => setImmediate(done)); assert.deepEqual(h.lateUpdates, [], method); assert.deepEqual(h.notices, [], method);
  }
});

test('memory markup is rendered only as React text, never dynamic HTML, images, scripts or actionable links', async () => {
  const payload = '<img src=x onerror=alert(1)><script>bad()</script>';
  const h = harness({'cognition-search': {hits: [memory('belief-1', {text: payload})], mode: 'semantic'}, 'cognition-explain': {node: memory('belief-1', {text: payload}), sources: [{text: payload, url: 'javascript:bad()'}], revisions: [payload], relations: [payload]}}); await open(h);
  assert.match(h.text(), /<img src=x/); assert.equal(h.entries().some(row => ['img', 'script', 'iframe', 'a'].includes(row.element.type)), false); assert.equal(source.includes('dangerouslySetInnerHTML'), false);
  const html = renderToStaticMarkup(h.tree); assert.match(html, /&lt;img src=x/); assert.equal(html.includes('<script>bad()'), false);
  const initial = renderToStaticMarkup(React.createElement(CognitionPanel, {rpc: async () => undefined})); assert.match(initial, /认知检查/); h.unmount();
});

test('malformed mutation receipts never reset drafts or claim confirmed changes', async () => {
  const h = harness(); await open(h); await h.change('认知纠错草稿', '需要保留'); await h.change('纠错理由', '有新证据');
  for (const result of [{node: {id: 'belief-1', revision: 4}}, {node: memory('belief-1', {revision: '3'})}, {node: memory('wrong-id', {revision: 4})}]) {
    h.values['cognition-revise'] = result; await h.click('保存人工纠错'); assert.equal(h.field('认知纠错草稿').props.value, '需要保留'); assert.equal(h.field('纠错理由').props.value, '有新证据'); assert.equal(h.notices.length, 0); assert.match(h.text(), /不能视为保存成功/);
  }
  h.values['cognition-forget'] = {deletedIds: [], sourceDeleted: false, scope: 'none'}; await h.change('我确认遗忘所选记录', true); await h.click('确认遗忘所选认知'); assert.equal(h.field('认知纠错草稿').props.value, '需要保留'); assert.match(h.text(), /未确认所选记忆已删除/); h.unmount();
});

test('replaced RPC connections require reinspection before mutating previously selected records', async () => {
  const h = harness(); await open(h); await h.change('认知纠错草稿', '保留连接前草稿'); await h.change('纠错理由', '待核对连接');
  h.setProps({rpc: async () => status()}); await h.settle(); assert.equal(h.field('认知纠错草稿').props.value, '保留连接前草稿'); assert.equal(h.find('button', '保存人工纠错').props.disabled, true); assert.equal(h.find('button', '确认遗忘所选认知').props.disabled, true); h.unmount();
});
