import {
  MODEL_PRICING_SCOPES,
  normalizeModelPricingScopeKey,
  type CreateModelTariffDraftInput,
} from "@lcsp/contracts/billing";
import { InvalidBillingInputError } from "../../domain/billing.errors.js";
import { toMicrocreditTariffRates } from "./model-pricing-view.mapper.js";
import type { ModelPricingCalculatorService } from "../shared/model-pricing-calculator.service.js";
import type { RuntimeModelAllowlistService } from "../shared/runtime-model-allowlist.service.js";
/**
 * Business purpose: Parse optional tariff buckets without converting missing evidence to a free price.
 * Business rules:
 * - Null or missing buckets remain null; integer strings are converted exactly.
 * Execution flow: 1. Preserve null. 2. Parse supplied values as bigint.
 * Failure cases:
 * - Invalid integer text throws before persistence.
 * Side effects:
 * - Pure conversion only.
 */
function parseNullableBigInt(value: string | null | undefined): bigint | null {
  return value == null ? null : BigInt(value);
}
/**
 * Business purpose: Apply one shared scope, model allowlist and token-rate validation to pricing writes.
 * Business rules:
 * - Exact models must be allowlisted; every priced bucket must satisfy the canonical calculator.
 * Execution flow: 1. Normalize scope. 2. Validate model identity. 3. Parse and check integer rates.
 * Failure cases:
 * - Invalid scope, unknown models and incomplete bucket policies reject before persistence.
 * Side effects:
 * - Reads configured allowlist only; no database or wallet mutation.
 */
export function validateModelTariffInput(
  input: CreateModelTariffDraftInput,
  allowlistService: RuntimeModelAllowlistService,
  calculatorService: ModelPricingCalculatorService,
) {
  // Share the established pricing rules; direct creation changes workflow, never the settlement math.
  let normalizedScopeKey: string;
  try {
    normalizedScopeKey = normalizeModelPricingScopeKey(
      input.scope,
      input.provider,
      input.resolvedModel,
    );
  } catch (error) {
    throw new InvalidBillingInputError(
      error instanceof Error
        ? error.message
        : "Invalid model pricing scope identity",
    );
  }

  const provider =
    input.scope === MODEL_PRICING_SCOPES.globalDefault
      ? null
      : input.provider!.trim().toLowerCase();
  const resolvedModel =
    input.scope === MODEL_PRICING_SCOPES.exactModel
      ? input.resolvedModel!.trim()
      : null;

  if (input.scope === MODEL_PRICING_SCOPES.exactModel) {
    allowlistService.assertAllowlisted(provider!, resolvedModel!);
  }

  const rateColumns = {
    inputMicrocreditsPerMillion: BigInt(input.inputMicrocreditsPerMillion),
    outputMicrocreditsPerMillion: BigInt(input.outputMicrocreditsPerMillion),
    reasoningPolicy: input.reasoningPolicy,
    reasoningMicrocreditsPerMillion: parseNullableBigInt(
      input.reasoningMicrocreditsPerMillion,
    ),
    cachedInputPolicy: input.cachedInputPolicy,
    cachedInputMicrocreditsPerMillion: parseNullableBigInt(
      input.cachedInputMicrocreditsPerMillion,
    ),
    cacheWritePolicy: input.cacheWritePolicy,
    cacheWriteMicrocreditsPerMillion: parseNullableBigInt(
      input.cacheWriteMicrocreditsPerMillion,
    ),
    cacheWrite5mMicrocreditsPerMillion: parseNullableBigInt(
      input.cacheWrite5mMicrocreditsPerMillion,
    ),
    cacheWrite1hMicrocreditsPerMillion: parseNullableBigInt(
      input.cacheWrite1hMicrocreditsPerMillion,
    ),
  };

  calculatorService.assertCompleteTariffRates(
    toMicrocreditTariffRates(rateColumns),
  );

  return {
    scope: input.scope,
    provider,
    resolvedModel,
    normalizedScopeKey,
    ...rateColumns,
  };
}
