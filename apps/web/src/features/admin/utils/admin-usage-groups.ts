import type { UsageChartRow } from "../types/admin-usage.types";
import { AI_AGENT_ROLES } from "@lcsp/contracts/shared";
import { USAGE_ANALYTICS_DIMENSIONS, USAGE_OPERATION_TYPES, USAGE_INFERRED_FEATURES, USAGE_TOKEN_FIELDS, type UsageAnalyticsSummary } from "@lcsp/contracts/billing";

/**
 * Business purpose: Show the complete supported role/feature inventory alongside measured consumption.
 * Business rules:
 * - Observed aggregates are preserved verbatim, including missing settlement; only absent catalog entries get zero-call summaries.
 * - Default model selection is not an execution role; UNKNOWN appears only when actually observed.
 * Execution flow: 1. Select observations. 2. Resolve the declared catalog. 3. Add missing zero-call entries.
 * Failure cases:
 * - An empty filtered interval retains the catalog at zero; missing evidence on observed calls is never zero-filled.
 * Side effects:
 * - Pure filtering; does not modify source totals or persisted usage.
 */
export function usageGroupsWithInventory(rows: UsageChartRow[], dimension: string): UsageChartRow[] {
  const observed = rows.filter((row) => row.dimension === dimension);
  const keys = dimension === USAGE_ANALYTICS_DIMENSIONS.AGENT_ROLE
    ? AI_AGENT_ROLES.filter((role) => role !== "default")
    : dimension === USAGE_ANALYTICS_DIMENSIONS.FEATURE
      ? [...Object.values(USAGE_OPERATION_TYPES).filter((feature) => feature !== USAGE_OPERATION_TYPES.unknown), ...Object.values(USAGE_INFERRED_FEATURES)]
      : [];
  const seen = new Set(observed.map((row) => row.key));
  // Zero-call inventory rows describe an empty interval; they create no invocation, charge or colored donut slice.
  const empty: UsageAnalyticsSummary = {
    calls: 0, successfulResponses: 0, failedAttempts: 0, unresolvedAttempts: 0,
    usageUnknownInvocations: 0, unpricedInvocations: 0, incompleteCostInvocations: 0,
    knownEstimatedCostUsd: "0", estimatedCostUsd: "0", debitedMicrocredits: "0", missingSettlementInvocations: 0,
    averageDurationMs: null, p95DurationMs: null,
    tokens: Object.fromEntries(USAGE_TOKEN_FIELDS.map((key) => [key, { known: "0", unknownInvocations: 0 }])) as UsageAnalyticsSummary["tokens"],
  };
  return [...observed, ...keys.filter((key) => !seen.has(key)).map((key) => ({ dimension: dimension as UsageChartRow["dimension"], key, summary: empty }))];
}
