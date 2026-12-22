import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { Store } from './store.js';
export const executionTrace = new AsyncLocalStorage<{ id: string; store: Store }>();
export function traceStage(stage: string, data: Record<string, unknown>) {
  const context = executionTrace.getStore();
  context?.store.event('execution-trace-stage', { stage, ...data });
}
export async function traced<T>(
  store: Store,
  entry: string,
  task: () => Promise<T>,
  id?: string,
): Promise<T> {
  if (executionTrace.getStore()) return task();
  return executionTrace.run({ id: id ?? randomUUID(), store }, async () => {
    const started = performance.now();
    traceStage(entry, { phase: 'start' });
    try {
      const value = await task();
      traceStage(entry, {
        phase: 'end',
        status: 'completed',
        elapsedMs: performance.now() - started,
      });
      return value;
    } catch (error) {
      traceStage(entry, {
        phase: 'end',
        status: 'failed',
        elapsedMs: performance.now() - started,
        code: (error as { code?: string }).code ?? 'UNKNOWN',
      });
      throw error;
    }
  });
}
