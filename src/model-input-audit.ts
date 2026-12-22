import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Store } from './store.js';
import type { GenerationInput } from './model.js';
import { executionTrace, traceStage } from './execution-trace.js';

/** Full local packets are opt-in for an owner-authorized diagnostic run. */
export function auditModelInput(store: Store, input: GenerationInput, request: unknown) {
  if (store.get('modelInputAuditEnabled') !== true) return;
  const directory = join(store.directory, 'model-input-audit');
  mkdirSync(directory, { recursive: true });
  const id = executionTrace.getStore()?.id ?? randomUUID(),
    path = join(directory, id + '-' + randomUUID() + '.json');
  const c = store.config(),
    packet = {
      traceId: id,
      selection: input.selection,
      prompt: input.prompt,
      request,
      persona: {
        companionName: c.companionName,
        companionRole: c.companionRole,
        roleCard: c.roleCard,
        personality: c.personality,
      },
      scope:
        'exact application-to-adapter request; provider-added instructions and native tool schemas are not exposed by this protocol',
    };
  const raw = JSON.stringify(packet, null, 2);
  writeFileSync(path, raw, { encoding: 'utf8', flag: 'wx' });
  traceStage('model-input-audit', {
    path,
    sha256: createHash('sha256').update(raw).digest('hex'),
    bytes: Buffer.byteLength(raw),
  });
}
