import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import {
  filterKeyTimelineEvents,
  humanEventSummary,
  humanEventTitle,
  timelineCategory,
  visibleRuntimeReason,
} from '../src/client-format.js';
import { Store } from '../src/store.js';

const source = readFileSync('src/client.tsx', 'utf8');
const tree = ts.createSourceFile('client.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const nodes: ts.Node[] = [];
const visit = (node: ts.Node) => {
  nodes.push(node);
  ts.forEachChild(node, visit);
};
visit(tree);
for (const file of ['settings-panel.tsx', 'notebook-workspace.tsx', 'life-dashboard.tsx', 'memory-graph.tsx']) {
  visit(
    ts.createSourceFile(file, readFileSync('src/' + file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX),
  );
}
const ancestors = (node: ts.Node) => {
  const result: ts.Node[] = [];
  while (node.parent) {
    node = node.parent;
    result.push(node);
  }
  return result;
};
const rpcCalls = (name: string) =>
  nodes.filter(
    (node) =>
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'rpc' &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0]) &&
      node.arguments[0].text === name,
  ) as ts.CallExpression[];
const hasNavTuple = (id: string, label: string) =>
  nodes.some(
    (node) =>
      ts.isArrayLiteralExpression(node) &&
      node.elements.length === 2 &&
      node.elements.every(ts.isStringLiteral) &&
      node.elements[0].text === id &&
      node.elements[1].text === label,
  );

test('streamlined navigation exposes only the focused core destinations without raw HTML injection', () => {
  for (const [id, label] of [
    ['overview', '概览'],
    ['journal', '日记'],
    ['history', '时间线'],
    ['notebook', '长期记忆'],
    ['cognition', '记忆星图'],
  ]) {
    assert.ok(hasNavTuple(id, label), id);
  }
  for (const removed of ['conversations', 'people', 'assets', 'perception', 'goals', 'memories', 'life']) {
    assert.equal(
      nodes.some(
        (node) =>
          ts.isArrayLiteralExpression(node) &&
          node.elements.length === 2 &&
          node.elements.every(ts.isStringLiteral) &&
          node.elements[0].text === removed,
      ),
      false,
      `removed navigation tab ${removed} must stay hidden`,
    );
  }
  assert.equal(
    nodes.some((node) => ts.isJsxAttribute(node) && node.name.getText() === 'dangerouslySetInnerHTML'),
    false,
    'notes must remain safe React text rather than executable markup',
  );
});

test('native authorization is requested only by explicit click handlers', () => {
  assert.ok(rpcCalls('bridge-status').length > 0);
  const calls = rpcCalls('bridge-settings');
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.ok(ancestors(call).some((node) => ts.isJsxAttribute(node) && node.name.getText() === 'onClick'));
  }
  const pages = calls.flatMap((call) => {
    const payload = call.arguments[1];
    if (!payload || !ts.isObjectLiteralExpression(payload)) return [];
    return payload.properties.flatMap((property) =>
      ts.isPropertyAssignment(property) &&
      property.name.getText() === 'page' &&
      ts.isStringLiteral(property.initializer)
        ? [property.initializer.text]
        : [],
    );
  });
  assert.deepEqual(pages.sort(), ['capture', 'notifications']);
  assert.equal(rpcCalls('capture-audio').length, 0);
});

test('timeline filters out granular decision and tap steps while merging repeated launches', () => {
  const sample = [
    { id: 1, kind: 'decision', at: '2026-11-21T10:00:00Z', data: { reason: 'step 1' } },
    { id: 2, kind: 'action-start', at: '2026-11-21T10:00:05Z', data: { action: { kind: 'tap', target: { text: '搜索' } } } },
    { id: 3, kind: 'action-result', at: '2026-11-21T10:00:06Z', data: { action: { kind: 'tap' } } },
    { id: 4, kind: 'action-start', at: '2026-11-21T10:01:00Z', data: { action: { kind: 'launch', package: 'com.tencent.mm' } } },
    { id: 5, kind: 'action-start', at: '2026-11-21T10:01:10Z', data: { action: { kind: 'launch', package: 'com.tencent.mm' } } },
    { id: 6, kind: 'diary-entry', at: '2026-11-21T10:05:00Z', data: { content: '今天心情不错' } },
    { id: 7, kind: 'social-send-accepted', at: '2026-11-21T10:06:00Z', package: 'com.tencent.mm', data: { text: '早安' } },
  ];
  const filtered = filterKeyTimelineEvents(sample);
  assert.equal(filtered.length, 3);
  assert.equal(filtered[0].id, 4);
  assert.equal(filtered[0]._repeatCount, 2);
  assert.equal(filtered[1].kind, 'diary-entry');
  assert.equal(filtered[2].kind, 'social-send-accepted');
});

test('timeline hides preroll media samples and marks/merges not-dispatched send_chat attempts', () => {
  const sample = [
    { id: 10, kind: 'media-sampled', at: '2026-11-22T09:13:34Z', package: 'com.tencent.mm', data: { trigger: 'preroll', package: 'com.tencent.mm', observedSeconds: 10 } },
    { id: 11, kind: 'media-sampled', at: '2026-11-22T09:14:00Z', package: 'com.ss.android.ugc.aweme', data: { trigger: 'watch', package: 'com.ss.android.ugc.aweme', observedSeconds: 8 } },
    { id: 20, kind: 'action-start', at: '2026-11-22T09:18:57Z', package: 'com.tencent.mm', data: { action: { kind: 'send_chat', expectedText: '改好啦，现在叫小鲸鱼~' } } },
    { id: 21, kind: 'command-not-dispatched', at: '2026-11-22T09:19:01Z', package: 'com.tencent.mm', data: { event: 20, stage: 'NOT_DISPATCHED' } },
    { id: 22, kind: 'action-start', at: '2026-11-22T09:20:12Z', package: 'com.tencent.mm', data: { action: { kind: 'send_chat', expectedText: '改好啦，现在叫小鲸鱼~' } } },
    { id: 23, kind: 'action-result', at: '2026-11-22T09:20:21Z', package: 'com.tencent.mm', data: { event: 22, result: { execution: { phase: 'not-dispatched' } } } },
  ];
  const filtered = filterKeyTimelineEvents(sample);
  assert.equal(filtered.length, 2, 'preroll sample should be omitted and duplicate not-dispatched sends merged');
  assert.equal(filtered[0].id, 11);
  assert.equal(filtered[1].id, 20);
  assert.equal(filtered[1]._notDispatched, true);
  assert.equal(filtered[1]._repeatCount, 2);
  assert.match(humanEventTitle(filtered[1]), /尝试发送未派发/);
  assert.match(humanEventSummary(filtered[1]), /没有实际发出/);
});

test('Store.timelineEvents surfaces earlier key life events past high-volume trace noise and preserves not-dispatched marks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'phone-timeline-query-'));
  const store = new Store(dir);
  try {
    store.event('goal-created', { title: '逛逛微博', reason: '想看新鲜事' }, 'g1', 'com.sina.weibo');
    store.event('action-start', { action: { kind: 'launch', package: 'com.sina.weibo' } }, 'g1', 'com.sina.weibo');
    store.event('media-sampled', { trigger: 'watch', package: 'com.sina.weibo', observedSeconds: 10 }, 'g1', 'com.sina.weibo');
    store.event('media-sampled', { trigger: 'preroll', package: 'com.sina.weibo', observedSeconds: 10 }, 'g1', 'com.sina.weibo');
    const failedSendId = store.event('action-start', { action: { kind: 'send_chat', expectedText: '测试未发出' } }, null, 'com.tencent.mm');
    store.event('command-not-dispatched', { event: failedSendId, stage: 'NOT_DISPATCHED' }, null, 'com.tencent.mm');
    store.event('social-send-accepted', { text: '早安呀', package: 'com.tencent.mm' }, null, 'com.tencent.mm');
    for (let i = 0; i < 600; i++) {
      store.event('execution-trace-stage', { stage: 'observe', seq: i });
    }
    store.event('goal-budget-paused', { reason: '行动预算用完' }, 'g1', 'com.sina.weibo');

    // Raw 500-row query is drowned out by trace noise; timelineEvents queries key events directly.
    assert.equal(filterKeyTimelineEvents(store.events(500)).length, 1);

    const timeline = store.timelineEvents(500);
    assert.deepEqual(
      timeline.map((e) => e.kind),
      ['goal-budget-paused', 'social-send-accepted', 'action-start', 'media-sampled', 'action-start', 'goal-created'],
    );
    const failedSend = timeline.find((e) => e.id === failedSendId);
    assert.equal(failedSend?._notDispatched, true);

    const formatted = filterKeyTimelineEvents(timeline);
    assert.equal(formatted.length, 6);
    const formattedFailed = formatted.find((e) => e.id === failedSendId);
    assert.equal(formattedFailed?._notDispatched, true);
    assert.match(humanEventTitle(formattedFailed!), /尝试发送未派发/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Store.timelineEvents folds sustained single-app decision runs into activity digests without duplicating single-step key events', () => {
  const dir = mkdtempSync(join(tmpdir(), 'phone-timeline-digest-'));
  const store = new Store(dir);
  try {
    const insert = store.db.prepare(
      'INSERT INTO events(at,kind,goalId,package,data) VALUES(?,?,?,?,?)',
    );
    // Single decision right before a goal creation should not emit a redundant 1-step digest.
    insert.run('2026-11-22T09:04:50.000Z', 'decision', null, 'com.tencent.mm', JSON.stringify({ reason: '去改名字' }));
    insert.run('2026-11-22T09:04:52.000Z', 'goal-created', 'g1', 'com.tencent.mm', JSON.stringify({ title: '去微信改名字' }));

    // Sustained 20-minute single-app session in QQ should fold into two readable chapters.
    insert.run('2026-11-22T11:25:00.000Z', 'decision', null, 'com.tencent.mobileqq', JSON.stringify({ reason: '给大白菜浇水' }));
    insert.run('2026-11-22T11:32:00.000Z', 'decision', null, 'com.tencent.mobileqq', JSON.stringify({ reason: '一键收获大白菜！' }));
    insert.run('2026-11-22T11:42:00.000Z', 'decision', null, 'com.tencent.mobileqq', JSON.stringify({ reason: '打开仓库准备卖菜' }));
    insert.run('2026-11-22T11:46:00.000Z', 'decision', null, 'com.tencent.mobileqq', JSON.stringify({ reason: '大白菜卖完啦，领任务奖励！' }));

    const timeline = store.timelineEvents(50);
    const filtered = filterKeyTimelineEvents(timeline);
    const digests = filtered.filter((e) => e.kind === 'activity-digest');
    assert.equal(digests.length, 2, '20-minute run splits into two chapters while trivial pre-goal decision is omitted');
    assert.equal(digests[0].data.steps, 2);
    assert.equal(digests[1].data.steps, 2);
    assert.equal(timelineCategory(digests[0]), 'activity');
    assert.equal(humanEventTitle(digests[0]), '在 QQ 持续活动（2 步）');
    assert.match(humanEventSummary(digests[0]), /大白菜卖完啦，领任务奖励！/);
    assert.match(humanEventSummary(digests[1]), /一键收获大白菜！/);
    assert.equal(filtered.filter((e) => e.kind === 'goal-created').length, 1);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('visibleRuntimeReason suppresses expected internal auto-recovery notices while keeping companion thoughts and real alerts', () => {
  for (const internal of [
    '尚未取得可用的新画面，稍后重新查看；不重放上一动作',
    '决策格式无效：模型返回空文本；1秒后重新观察决策',
    '连续3次决策格式无效：模型输出被截断；30秒后重新观察决策',
    '聊天发送命令缺控件级证据（微信画布页常拿不到）；若截图明确看到当前聊天标题、草稿和发送按钮，就按人的办法坐标点一次发送，再回读聊天记录确认，不是重放命令',
    '文字未派发：输入框焦点或编辑条件尚未确认，重新观察并先聚焦正确输入框；不重复输入或发送',
    '未自动定位到发送按钮，本次未派发',
    '本次发送未派发',
    '设备状态变化，重新观察',
    '还没有选定点击位置，重新看一下',
    '重新看看目标的位置',
    '刚收到尚未查看的消息提醒，下一轮决定如何处理',
  ]) {
    assert.equal(visibleRuntimeReason(internal), '', `expected internal notice to be hidden: ${internal}`);
  }

  for (const visible of [
    '评论区已经关掉啦，往上滑刷下一个视频看看。',
    '等待这台手机重新连接',
    '今日模型预算不足',
    '模型连续3次未返回合法决策JSON，已暂停以避免继续消耗预算；请检查模型或配置后再恢复',
    '等待充电或降温',
    '手机停留在需主人处理的界面',
  ]) {
    assert.equal(visibleRuntimeReason(visible), visible);
  }
});
