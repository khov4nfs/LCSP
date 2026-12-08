import type { BillingLlmUsageReportRequest } from "@lcsp/contracts/billing";
import type { LlmUsageRecordInput } from "../../../application/commands/billing-usage.types.js";

/**
 * Business purpose: Preserve worker usage evidence and execution classification at the application boundary.
 * Business rules: Optional legacy metadata remains absent; token integers are exact and scope comes from server authorization.
 * Execution flow: 1. Copy validated identity and operation. 2. Normalize provider/model. 3. Convert numeric token strings and time.
 * Failure cases: Invalid integers or timestamps are rejected by the transport contract before mapping.
 * Side effects: Pure mapping; no database or provider calls.
 */
export function toLlmUsageRecordInput(
  body: BillingLlmUsageReportRequest,
  userId: string | null,
): LlmUsageRecordInput {
  return {
    userId,
    assessmentId: body.assessmentId,
    attemptStatus: body.attemptStatus,
    failureClass: body.failureClass,
    inputTokensIncludingCache: toBigInt(body.inputTokensIncludingCache),
    cacheWrite5mTokens: toBigInt(body.cacheWrite5mTokens),
    cacheWrite1hTokens: toBigInt(body.cacheWrite1hTokens),
    visibleOutputTokens: toBigInt(body.visibleOutputTokens),
    runId: body.runId,
    invocationId: body.invocationId,
    agentRole: body.agentRole,
    // Forward recorded feature without replacing it using a role/model guess.
    operationType: body.operationType,
    durationMs: body.durationMs,
    provider: body.provider.trim().toUpperCase(),
    model: body.model.trim(),
    effectiveRuntimeModel: body.effectiveRuntimeModel,
    providerResponseId: body.providerResponseId,
    inputTokens: toBigInt(body.inputTokens),
    cachedInputTokens: toBigInt(body.cachedInputTokens),
    cacheWriteTokens: toBigInt(body.cacheWriteTokens),
    outputTokens: toBigInt(body.outputTokens),
    reasoningTokens: toBigInt(body.reasoningTokens),
    totalTokens: toBigInt(body.totalTokens),
    occurredAt: new Date(body.occurredAt),
  };
}

function toBigInt(value: string | undefined): bigint | undefined {
  return value === undefined ? undefined : BigInt(value);
}
