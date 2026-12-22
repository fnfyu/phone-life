/** Keep edits while accepting changes to untouched fields from the server. */
export function reconcileDraft<T>(draft: T, previous: T, saved: T): T {
  if (JSON.stringify(draft) === JSON.stringify(previous)) return saved;
  if (JSON.stringify(saved) === JSON.stringify(previous)) return draft;
  const object = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!object(draft) || !object(previous) || !object(saved)) return draft;
  const result: Record<string, unknown> = { ...saved };
  for (const key of new Set([
    ...Object.keys(draft),
    ...Object.keys(previous),
    ...Object.keys(saved),
  ])) {
    const value = reconcileDraft(draft[key], previous[key], saved[key]);
    if (value === undefined) delete result[key];
    else result[key] = value;
  }
  return result as T;
}
