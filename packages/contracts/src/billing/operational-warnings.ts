import { PROVIDER_COMPLETION_STATES } from "./usage-settlement.ts";

// These observations guide Admin configuration; none authorizes a hold, a retry, or a different price.
export const MODEL_USAGE_OPERATIONAL_WARNINGS = {
  costAboveEstimate: "COST_ABOVE_ESTIMATE",
  outputLimitReached: "OUTPUT_LIMIT_REACHED",
} as const;
export type ModelUsageOperationalWarning =
  (typeof MODEL_USAGE_OPERATIONAL_WARNINGS)[keyof typeof MODEL_USAGE_OPERATIONAL_WARNINGS];

// External finish reasons normalize at this boundary rather than becoming billing outcome states.
export const MODEL_OUTPUT_LIMIT_REASONS = {
  maxTokens: "MAX_TOKENS",
  length: "LENGTH",
  maxOutputTokens: "MAX_OUTPUT_TOKENS",
} as const;

/**
 * Business purpose: Explain model output limits and cost-estimate overruns without blocking valid financial settlement.
 * Business rules:
 * - Compare actual cost with the immutable original estimate, never the mutable exposure cleared at settlement.
 * - Unknown estimates or usage produce no guessed warnings; provider stop reasons and observed output limits are informational.
 * Execution flow:
 * 1. Compare recorded cost and estimate. 2. Classify explicit limit stops or output at the configured cap. 3. Return canonical warning codes.
 * Failure cases:
 * - Missing historical evidence is omitted; callers must still validate usage, price, ownership and callback identity separately.
 * Side effects:
 * - Pure classification without storage, provider calls, wallet writes or reconciliation decisions.
 */
export function modelUsageOperationalWarnings(input: {
  initialExposureMicrocredits?: bigint | null;
  calculatedMicrocredits?: bigint | null;
  appliedMaxOutputTokens?: number | null;
  outputTokens?: bigint | null;
  providerCompletionState?: string | null;
  finishReason?: string | null;
}): ModelUsageOperationalWarning[] {
  // The same recorded evidence drives settlement audit and Admin presentation; policy warnings never create a case.
  const warnings: ModelUsageOperationalWarning[] = [];
  if (input.initialExposureMicrocredits != null && input.initialExposureMicrocredits > 0n && input.calculatedMicrocredits != null && input.calculatedMicrocredits > input.initialExposureMicrocredits) {
    warnings.push(MODEL_USAGE_OPERATIONAL_WARNINGS.costAboveEstimate);
  }
  const reason = input.finishReason?.trim().toUpperCase();
  if (input.providerCompletionState === PROVIDER_COMPLETION_STATES.MAX_TOKENS || Object.values(MODEL_OUTPUT_LIMIT_REASONS).some(value => value === reason) || (input.appliedMaxOutputTokens != null && input.appliedMaxOutputTokens > 0 && input.outputTokens != null && input.outputTokens >= BigInt(input.appliedMaxOutputTokens))) {
    warnings.push(MODEL_USAGE_OPERATIONAL_WARNINGS.outputLimitReached);
  }
  return warnings;
}
