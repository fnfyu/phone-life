import type { Runtime } from './runtime.js';
import type { CognitiveKind } from './cognitive-types.js';
const string = (v: unknown, max: number, name: string, empty = false): string => {
  if (typeof v !== 'string' || v.length > max || (!empty && !v.trim()))
    throw Error(name + '格式无效');
  return v;
};
/** Owner-facing memory operations only. None start/wake the phone or execute a suggestion. */
export async function cognitiveRpc(
  runtime: Runtime,
  method: string,
  payload: any,
  signal: AbortSignal,
): Promise<unknown> {
  switch (method) {
    case 'cognition-status':
      runtime.cognition.synchronize();
      return runtime.cognition.status();
    case 'cognition-graph': {
      const query = string(payload?.query ?? '', 500, '图谱检索文字', true),
        focus = string(payload?.focus ?? '', 300, '图谱中心', true),
        kind = payload?.kind;
      if (
        kind !== undefined &&
        !['episode', 'belief', 'procedure', 'person', 'interest', 'goal', 'note', 'topic'].includes(
          kind,
        )
      )
        throw Error('记忆类型无效');
      if (payload?.includeHistory !== undefined && typeof payload.includeHistory !== 'boolean')
        throw Error('历史视图参数无效');
      for (const key of ['from', 'to'])
        if (
          payload?.[key] !== undefined &&
          (typeof payload[key] !== 'string' || !Number.isFinite(Date.parse(payload[key])))
        )
          throw Error('时间范围无效');
      return runtime.cognition.graph({
        query,
        focus,
        from: payload?.from,
        to: payload?.to,
        kind: kind as CognitiveKind | undefined,
        includeHistory: payload?.includeHistory === true,
      });
    }
    case 'cognition-search':
      return runtime.cognitionSearch(string(payload?.query ?? '', 1000, '检索文字', true), signal);
    case 'cognition-explain':
      return runtime.cognition.explain(string(payload?.id, 300, '记忆id'));
    case 'cognition-revise': {
      const id = string(payload?.id, 300, '认知id'),
        content = string(payload?.content, 2400, '认知内容'),
        reason = string(payload?.reason, 500, '更正原因');
      if (!Number.isSafeInteger(payload?.expectedRevision) || payload.expectedRevision < 1)
        throw Error('认知版本无效');
      const result = runtime.cognition.revise(id, content, reason, payload.expectedRevision);
      runtime.invalidateMemoryDecision();
      return result;
    }
    case 'cognition-forget': {
      const result = runtime.cognition.forget(string(payload?.id, 300, '记忆id'));
      runtime.invalidateMemoryDecision();
      return result;
    }
    case 'cognition-index':
      return runtime.cognitionIndex(signal);
    case 'cognition-reflect':
      return runtime.cognitionReflect(signal);
    case 'memory-agent-status':
      return runtime.memoryAgent.status();
    case 'memory-agent-recall':
      return runtime.memoryAgentRecall(string(payload?.query, 300, '回忆检索词'), signal, {
        package:
          typeof payload?.package === 'string' ? payload.package.slice(0, 120) : undefined,
        conversationTitle:
          typeof payload?.conversationTitle === 'string'
            ? payload.conversationTitle.slice(0, 120)
            : undefined,
      });
    case 'evolution-status':
      return runtime.selfEvolution.status(runtime.store.config().serial);
    case 'evolution-reflect':
      return runtime.selfEvolutionReflect(signal);
    case 'evolution-rollback': {
      const targetRevision = Number(payload?.revision);
      if (!Number.isInteger(targetRevision) || targetRevision < 1)
        throw Error('回滚版本号无效');
      const restored = runtime.selfEvolution.rollback(targetRevision);
      runtime.invalidateMemoryDecision();
      return restored;
    }
    case 'evolution-rule-update': {
      const id = string(payload?.id, 120, '策略id');
      const status = payload?.status;
      if (status !== 'active' && status !== 'retired') throw Error('策略状态无效');
      const reason = string(payload?.reason ?? '', 200, '变更原因', true);
      const updated = runtime.selfEvolution.updateRuleStatus(id, status, reason);
      runtime.invalidateMemoryDecision();
      return updated;
    }
    case 'self-iteration-status':
      return runtime.selfIteration.status();
    case 'self-iteration-analyze':
      return runtime.selfIterationAnalyze(signal, {
        windowHours:
          Number.isInteger(payload?.windowHours) && payload.windowHours > 0
            ? payload.windowHours
            : undefined,
        minCount:
          Number.isInteger(payload?.minCount) && payload.minCount > 0
            ? payload.minCount
            : undefined,
      });
    case 'self-iteration-verify':
      return runtime.selfIteration.verifyProposal(string(payload?.id, 120, '提案id'));
    case 'self-iteration-apply':
      return runtime.selfIteration.applyProposal(string(payload?.id, 120, '提案id'), {
        confirm: payload?.confirm === true,
        runTests: payload?.runTests !== false,
      });
    case 'self-iteration-rollback':
      return runtime.selfIteration.rollbackProposal(string(payload?.id, 120, '提案id'));
    case 'self-iteration-reject':
      return runtime.selfIteration.rejectProposal(
        string(payload?.id, 120, '提案id'),
        string(payload?.reason ?? '', 200, '驳回原因', true),
      );
    default:
      throw Error('未知认知记忆方法');
  }
}
