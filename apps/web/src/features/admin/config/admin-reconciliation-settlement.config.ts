// Token fields describe the provider's non-overlapping billing buckets, not editable prices or model settings.
export const RECONCILIATION_SETTLEMENT_PRIMARY_FIELDS=["inputTokens","outputTokens","totalTokens"] as const;
export const RECONCILIATION_SETTLEMENT_EXTRA_FIELDS=["cachedInputTokens","cacheWriteTokens","cacheWrite5mTokens","cacheWrite1hTokens","reasoningTokens"] as const;
