interface ActivityEvent {
  kind: string;
  data?: Record<string, any>;
}
export const activityNames: Record<string, string> = {
  decision: '做了一个决定',
  'action-start': '尝试行动',
  'action-result': '收到行动回执',
  'action-error': '行动遇到问题',
  'action-verification-deferred': '动作后观察中断',
  'action-interrupted': '行动已中断',
  'goal-created': '有了新的打算',
  'life-plan-updated': '更新了生活计划',
  'goal-budget-paused': '暂时搁下一个目标',
  'runtime-control': '调整生活状态',
  'manual-wake': '醒来继续生活',
  rest: '休息一会儿',
  'diary-entry': '写下日记',
  'experience-reviewed': '回顾最近的经历',
};
const legacyObservationIssue = (event: ActivityEvent) =>
  event.kind === 'action-error' &&
  event.data?.commandAcknowledged === true &&
  event.data.commandFailed === false &&
  event.data.phase === undefined;
export function activityTitle(event: ActivityEvent) {
  if (legacyObservationIssue(event)) return '动作后观察中断';
  if (event.kind === 'action-error' && event.data?.phase === 'recording') return '行动记录遇到问题';
  return activityNames[event.kind] ?? event.kind;
}
export function activityDescription(event: ActivityEvent) {
  const data = event.data ?? {};
  if (
    legacyObservationIssue(event) ||
    ['action-error', 'action-verification-deferred', 'action-interrupted'].includes(event.kind)
  )
    return (
      (data.commandAcknowledged === true ? '设备命令已返回。' : '') +
      (typeof data.error === 'string' ? data.error : activityTitle(event))
    );
  return typeof data.reason === 'string'
    ? data.reason
    : typeof data.life?.thought === 'string'
      ? data.life.thought
      : typeof data.plan?.title === 'string'
        ? data.plan.title
        : typeof data.title === 'string'
          ? data.title
          : activityTitle(event);
}
export function activityEvents<T extends ActivityEvent>(events: T[]): T[] {
  // Older runtimes wrote both records for one interrupted observation. Keep the
  // record with its original error detail; the source events remain unchanged.
  const paired = new Set(events.filter(legacyObservationIssue).map((e) => e.data?.event));
  return events.filter(
    (e) =>
      Object.hasOwn(activityNames, e.kind) &&
      !(e.kind === 'action-verification-deferred' && paired.has(e.data?.event)),
  );
}
