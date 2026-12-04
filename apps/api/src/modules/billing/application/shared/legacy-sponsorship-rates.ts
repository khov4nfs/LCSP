import {
  TOKEN_BUCKET_POLICIES,
  type MicrocreditTariffRates,
} from "@lcsp/contracts/billing";

/**
 * Business purpose: Recover exact historical sponsored prices pinned on an admission before the policy table was retired.
 * Business rules:
 * - Identity, provider and model must match; rates must be unsigned integer strings. No defaults or current prices replace missing history.
 * Execution flow: 1. Validate the stored object and identity. 2. Validate rate strings. 3. Return the original two-bucket tariff.
 * Failure cases:
 * - Missing, mismatched or malformed history returns null so settlement keeps its existing pricing-integrity failure path.
 * Side effects:
 * - Pure read-only conversion; no wallet, admission or policy data is modified.
 */
export function legacySponsorshipRates(
  value: unknown,
  identity: { id: string; provider: string; model: string },
): MicrocreditTariffRates | null {
  // A legacy alias alone is not enough to invent monetary rates after the source table is gone.
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const policy = value as Record<string, unknown>;
  if (
    policy.id !== identity.id ||
    policy.provider !== identity.provider ||
    policy.resolvedModel !== identity.model
  )
    return null;
  const input = policy.inputMicrocreditsPerMillion;
  const output = policy.outputMicrocreditsPerMillion;
  if (
    typeof input !== "string" ||
    !/^\d+$/.test(input) ||
    typeof output !== "string" ||
    !/^\d+$/.test(output)
  )
    return null;
  return {
    input: BigInt(input),
    output: BigInt(output),
    reasoningPolicy: TOKEN_BUCKET_POLICIES.unsupported,
    cachedInputPolicy: TOKEN_BUCKET_POLICIES.unsupported,
    cacheWritePolicy: TOKEN_BUCKET_POLICIES.unsupported,
  };
}
