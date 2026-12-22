// Phone Life companion: live session binding, never recipient selection or fallback.
export class RecipientBindingError extends Error {
  code = 'STRICT_RECIPIENT_REJECTED';
  constructor(reason) { super(`strict recipient rejected: ${reason}`); }
}
export const isRecipientError = err => err?.code === 'STRICT_RECIPIENT_REJECTED';
export function captureRecipient(bridge, agentId, args) {
  if (args?.strict_bound !== true) throw new RecipientBindingError('strict_bound must be true');
  if (typeof agentId !== 'string' || !agentId) throw new RecipientBindingError('missing calling session');
  if (typeof args.expected_recipient_id !== 'string' || !args.expected_recipient_id.trim())
    throw new RecipientBindingError('expected_recipient_id is required');
  const guard = { version: 1, sessionId: agentId, recipientId: args.expected_recipient_id };
  verifyRecipient(bridge, guard.recipientId, guard);
  return Object.freeze(guard);
}
export function verifyRecipient(bridge, userId, guard) {
  // Unguarded native bridge output remains upstream behavior; all tool pushes carry a guard.
  if (guard === undefined) return;
  if (!guard || guard.version !== 1 || typeof guard.sessionId !== 'string' || !guard.sessionId ||
      typeof guard.recipientId !== 'string' || !guard.recipientId || guard.recipientId !== userId)
    throw new RecipientBindingError('invalid durable guard');
  const matches = bridge.state.all().filter(u => u.sessionId === guard.sessionId);
  if (matches.length !== 1 || matches[0].userId !== guard.recipientId)
    throw new RecipientBindingError('calling session is unbound, ambiguous, or bound to another recipient');
  if (bridge.peerUserId && bridge.peerUserId !== userId)
    throw new RecipientBindingError('active single-user peer differs');
}
