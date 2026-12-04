import {
  USAGE_ANALYTICS_DIMENSIONS, USAGE_TOKEN_FIELDS, USAGE_OPERATION_TYPES,
  USAGE_INFERRED_FEATURES, type UsageAnalyticsSummary,
} from "@lcsp/contracts/billing";
import { AI_AGENT_ROLES } from "@lcsp/contracts/shared";
import type { UsageChartRow } from "../types/admin-usage.types";

/**
 * Business purpose: List every declared agent and feature even before its first recorded call.
 * Business rules:
 * - The API supplies complete filtered aggregates; an absent declared group therefore has no recorded calls in that scope.
 * - Existing groups and custom observed identities remain untouched; default model selection is not an execution agent.
 * Execution flow: 1. Select declared keys. 2. Retain observed groups. 3. Add zero-call rows for missing keys.
 * Failure cases:
 * - Missing settlement values on observed rows remain missing; only genuinely absent groups receive zero usage.
 * Side effects:
 * - Pure display projection; does not persist receipts, infer agent execution or change report totals.
 */
export function completeUsageGroups(rows: UsageChartRow[], dimension: string): UsageChartRow[] {
  if (dimension !== USAGE_ANALYTICS_DIMENSIONS.AGENT_ROLE && dimension !== USAGE_ANALYTICS_DIMENSIONS.FEATURE) return rows;
  const groupDimension: UsageChartRow["dimension"] = dimension;
  const keys = dimension === USAGE_ANALYTICS_DIMENSIONS.AGENT_ROLE
    ? AI_AGENT_ROLES.filter((role) => role !== "default")
    : dimension === USAGE_ANALYTICS_DIMENSIONS.FEATURE
      ? [...Object.values(USAGE_OPERATION_TYPES), ...Object.values(USAGE_INFERRED_FEATURES)]
      : [];
  const seen = new Set(rows.filter((row) => row.dimension === dimension).map((row) => row.key));
  // These are empty inventory rows, not estimated consumption or synthetic billing receipts.
  const summary: UsageAnalyticsSummary = {
    calls:0, successfulResponses:0, failedAttempts:0, unresolvedAttempts:0,
    usageUnknownInvocations:0, unpricedInvocations:0, incompleteCostInvocations:0,
    knownEstimatedCostUsd:"0", estimatedCostUsd:"0", debitedMicrocredits:"0", missingSettlementInvocations:0,
    averageDurationMs:null, p95DurationMs:null,
    tokens: Object.fromEntries(USAGE_TOKEN_FIELDS.map((key) => [key, {known:"0", unknownInvocations:0}])) as UsageAnalyticsSummary["tokens"],
  };
  return [...rows, ...keys.filter((key) => !seen.has(key)).map((key) => ({dimension: groupDimension, key, summary}))];
}
