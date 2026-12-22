/** Signals that an upstream account or plan has no usable model quota left. */
const QUOTA_EXHAUSTED =
  /individual\s+quota\s+reached|quota\s+(?:(?:has|have)\s+been\s+)?(?:reached|exceeded|exhausted)|exceeded\s+(?:your|the)\s+(?:current\s+)?quota|(?:usage|credit|credits|balance|billing|spend)\s*(?:limit|quota)?\s*(?:(?:has|have)\s+been\s+)?(?:reached|exceeded|exhausted|depleted)|hit\s+(?:your\s+)?(?:usage|credit|credits|balance|spending)\s+limit|insufficient[\s_-]*(?:quota|credits?|balance|funds)|out\s+of\s+(?:credits?|funds)|resource[\s_-]*exhausted|payment\s+required|credit\s+balance\s+is\s+too\s+low|额度(?:已|已经)?(?:达(?:到|上限)?|用尽|耗尽|不足|不够)|配额(?:已|已经)?(?:达(?:到|上限)?|用尽|耗尽|不足|不够)|余额不足|积分不足|欠费/iu;

export function isQuotaExhaustedText(value: unknown): boolean {
  return typeof value === 'string' && QUOTA_EXHAUSTED.test(value);
}

export function isQuotaErrorCode(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    /^(?:QUOTA_EXHAUSTED|QUOTA_EXCEEDED|INSUFFICIENT_QUOTA|USAGE_LIMIT_EXCEEDED|USAGE_LIMIT_REACHED|RESOURCE_EXHAUSTED|BILLING_HARD_LIMIT_REACHED)$/i.test(
      value.trim(),
    )
  );
}
