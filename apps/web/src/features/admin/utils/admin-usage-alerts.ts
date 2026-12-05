import {
  USAGE_ALERT_KINDS,
  MODEL_ATTEMPT_STATUSES,
  adminUsageQuerySchema,
  type AdminUsageQuery,
  parseDecimalToMicrocredits,
  type UsageAlertSettings,
  type UsageAnalyticsSummary,
} from "@lcsp/contracts/billing";
/**
 * Business purpose: Determine dashboard warnings from shared thresholds and current UTC-day usage.
 * Business rules:
 * - Disabled or zero budgets do not warn. Credits use actual debit only; error warnings require minimum traffic.
 * - Warnings never change runtime behavior and do not use official-price estimates.
 * Execution flow: 1. Check enabled policy. 2. Compare exact token/credit ratios. 3. Check error ratio with minimum sample size.
 * Failure cases:
 * - Missing financial aggregates cannot trigger a credit warning; invalid settings reject before evaluation.
 * Side effects:
 * - Pure warning classification without API calls or financial mutations.
 */
export function usageWarnings(
  settings: UsageAlertSettings,
  today: UsageAnalyticsSummary,
) {
  if (!settings.enabled) return [];
  const warnings: string[] = [];
  const tokenLimit = BigInt(settings.dailyTokenLimit),
    creditLimit = parseDecimalToMicrocredits(settings.dailyCreditLimit);
  if (
    tokenLimit > BigInt(0) &&
    BigInt(today.tokens.totalTokens.known) * BigInt(100) >=
      tokenLimit * BigInt(settings.warningPercent)
  )
    warnings.push(USAGE_ALERT_KINDS.tokens);
  if (
    creditLimit > BigInt(0) &&
    today.debitedMicrocredits !== undefined &&
    BigInt(today.debitedMicrocredits) * BigInt(100) >=
      creditLimit * BigInt(settings.warningPercent)
  )
    warnings.push(USAGE_ALERT_KINDS.credits);
  if (
    settings.errorRateLimit > 0 &&
    today.calls >= settings.minimumRequests &&
    (today.failedAttempts * 100) / today.calls >= settings.errorRateLimit
  )
    warnings.push(USAGE_ALERT_KINDS.errors);
  return warnings;
}

/**
 * Business purpose: Open the failed physical calls that explain the selected report or a system-wide daily warning.
 * Business rules:
 * - Daily warning investigation uses the exact server interval and clears account, model and latency scopes.
 * - Ordinary report investigation retains existing scopes; both reset pagination and select canonical FAILED attempts.
 * Execution flow: 1. Choose the appropriate scope. 2. Apply failure status and page one. 3. Validate the resulting query.
 * Failure cases:
 * - Invalid dates or query values reject through the shared query schema; never guess the current UTC day.
 * Side effects:
 * - Pure query projection with no network requests, provider calls or billing mutations.
 */
export function failedUsageQuery(
  query: AdminUsageQuery,
  dailyWindow?: Pick<AdminUsageQuery, "from" | "to">,
): AdminUsageQuery {
  // A global warning must not silently retain a narrower model/user/latency filter.
  return adminUsageQuerySchema.parse({
    ...(dailyWindow ? { ...dailyWindow, pageSize: query.pageSize } : query),
    attemptStatus: MODEL_ATTEMPT_STATUSES.FAILED,
    page: 1,
  });
}
