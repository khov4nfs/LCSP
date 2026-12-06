import { formatAppMessage } from "@/lib/i18n";
import {
  AI_PROVIDER_REQUEST_STATES,
  type AiProviderEvidence,
} from "@lcsp/contracts/shared";
import type { ReconciliationSettlementUsage } from "@lcsp/contracts/billing";
/**
 * Business purpose: Prefill only explicit provider usage while preserving unknown buckets and the existing response/message identity.
 * Business rules:
 * - Require matching case/invocation and safe integer counts; provider quota units never become fees and request ids never replace message ids.
 * Execution flow:
 * 1. Validate evidence binding. 2. Copy explicit counts. 3. Reference the immutable artifact in the manual review rationale.
 * Failure cases:
 * - Wrong invocation or unsafe counts rejects the prefill; omitted fields stay absent rather than invented zero.
 * Side effects:
 * - Pure form projection; settlement still requires the existing server preview and confirmation.
 */
export function providerSettlementEvidence(
  evidence: AiProviderEvidence,
  caseId: string,
  invocationId: string,
  existing: ReconciliationSettlementUsage,
  recorded: Partial<ReconciliationSettlementUsage> = {},
): ReconciliationSettlementUsage {
  if (evidence.caseId !== caseId || evidence.invocationId !== invocationId)
    throw new Error("Evidence identity mismatch");
  if (
    evidence.request.state !== AI_PROVIDER_REQUEST_STATES.succeeded ||
    evidence.request.inputTokens === null ||
    evidence.request.outputTokens === null
  )
    throw new Error("Incomplete provider usage");
  const next = {
    ...existing,
    auditRationale: formatAppMessage(
      "pages.admin.aiConfiguration.providerEvidenceRationale",
      { evidenceId: evidence.evidenceId },
    ),
  };
  for (const field of [
    "inputTokens",
    "outputTokens",
    "cachedInputTokens",
    "cacheWriteTokens",
  ] as const) {
    const value = evidence.request[field];
    if (value === null) continue;
    const count = Number(value);
    if (!Number.isSafeInteger(count) || count < 0)
      throw new Error("Unsafe provider token count");
    if (recorded[field] !== undefined && recorded[field] !== count)
      throw new Error("Conflicting recorded usage");
    next[field] = count;
  }
  return next;
}
