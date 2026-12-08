import {
  formatMicrocreditsToDecimal,
  MODEL_PRICING_SCOPES,
  PRICING_ASSIGNMENT_STATUSES,
  type AdminModelPricingOverviewResponse,
  type ModelPricingCoverageRow,
} from "@lcsp/contracts/billing";
import type { AdminModelPriceFormData } from "../schemas/admin-model-price-form.schema";

/**
 * Business purpose: Offer only valid replacement intervals for the model being priced.
 * Business rules:
 * - Exact scope must match; cancelled and expired intervals cannot be replaced; a future successor does not terminate the current interval early.
 * Execution flow: 1. Read the server UTC timestamp. 2. Filter scope and lifecycle. 3. Sort by effective start.
 * Failure cases:
 * - No eligible assignment returns an empty list; fallback policies are never selected as an exact-model replacement.
 * Side effects:
 * - Pure projection of the pricing overview.
 */
export function replaceableModelAssignments(
  overview: AdminModelPricingOverviewResponse,
  scopeKey: string,
) {
  return overview.assignments
    .filter(
      (item) =>
        item.scope === MODEL_PRICING_SCOPES.exactModel &&
        item.normalizedScopeKey === scopeKey &&
        !item.cancelledAt &&
        (!item.effectiveTo ||
          Date.parse(item.effectiveTo) > Date.parse(overview.dbUtcNow)) &&
        (item.status === PRICING_ASSIGNMENT_STATUSES.active ||
          item.status === PRICING_ASSIGNMENT_STATUSES.scheduled),
    )
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
}

/**
 * Business purpose: Initialize a price form from the selected model's current rates.
 * Business rules:
 * - Decimal credits derive from exact microcredits without floating-point conversion; a new reason and retry identity are always required.
 * Execution flow: 1. Convert known rates. 2. Leave missing buckets blank. 3. Initialize immediate scheduling and a fresh request identity.
 * Failure cases:
 * - Missing coverage produces an empty new-price form rather than fabricated prices.
 * Side effects:
 * - Creates a local UUID only; does not persist or publish prices.
 */
export function modelPriceFormDefaults(
  modelId: string,
  row?: ModelPricingCoverageRow | null,
): AdminModelPriceFormData {
  const rates = row?.rates;
  return {
    modelId,
    applyImmediately: true,
    input: rates
      ? formatMicrocreditsToDecimal(BigInt(rates.inputMicrocreditsPerMillion))
      : "",
    output: rates
      ? formatMicrocreditsToDecimal(BigInt(rates.outputMicrocreditsPerMillion))
      : "",
    cache:
      rates?.cachedInputMicrocreditsPerMillion != null
        ? formatMicrocreditsToDecimal(
            BigInt(rates.cachedInputMicrocreditsPerMillion),
          )
        : "",
    cacheWrite:
      rates?.cacheWriteMicrocreditsPerMillion != null
        ? formatMicrocreditsToDecimal(
            BigInt(rates.cacheWriteMicrocreditsPerMillion),
          )
        : "",
    // Distinct existing TTL rates remain explicit; equal/absent rates use the simpler common-price mode.
    cacheWriteTtlOverrides:
      !!rates &&
      ((rates.cacheWrite5mMicrocreditsPerMillion !== null &&
        rates.cacheWrite5mMicrocreditsPerMillion !==
          rates.cacheWriteMicrocreditsPerMillion) ||
        (rates.cacheWrite1hMicrocreditsPerMillion !== null &&
          rates.cacheWrite1hMicrocreditsPerMillion !==
            rates.cacheWriteMicrocreditsPerMillion)),
    cacheWrite5m:
      rates?.cacheWrite5mMicrocreditsPerMillion != null
        ? formatMicrocreditsToDecimal(
            BigInt(rates.cacheWrite5mMicrocreditsPerMillion),
          )
        : "",
    cacheWrite1h:
      rates?.cacheWrite1hMicrocreditsPerMillion != null
        ? formatMicrocreditsToDecimal(
            BigInt(rates.cacheWrite1hMicrocreditsPerMillion),
          )
        : "",
    reasoning:
      rates?.reasoningMicrocreditsPerMillion != null
        ? formatMicrocreditsToDecimal(
            BigInt(rates.reasoningMicrocreditsPerMillion),
          )
        : "",
    effectiveFrom: "",
    replacesAssignmentId: "",
    auditReason: "",
    idempotencyKey: crypto.randomUUID(),
  };
}
