import { randomUUID } from "node:crypto";
import {
  ModelUsageRecordKind,
  LlmUsageStatus,
  Prisma,
  type ModelUsageReceipt,
} from "@prisma/client";

type Database = Pick<Prisma.TransactionClient, "modelUsageReceipt">;
export type TelemetryCreate = Omit<
  Prisma.ModelUsageReceiptUncheckedCreateInput,
  "admissionId" | "recordKind" | "invocationId" | "operationType"
> & {
  invocationId: string;
  operationType?: string | null;
  admissionId?: string | null;
};
/**
 * Business purpose: Expose the original telemetry identity without leaking settlement storage fields.
 * Business rules:
 * - Only TELEMETRY rows with a complete observation identity may leave this boundary.
 * Execution flow: 1. Validate kind and identity. 2. Project original fields and historical amounts.
 * Failure cases:
 * - Financial rows or corrupt observations fail closed.
 * Side effects:
 * - Pure projection; never changes wallet, admission or receipt.
 */
export function projectUsageTelemetry(row: ModelUsageReceipt) {
  if (
    row.recordKind !== ModelUsageRecordKind.TELEMETRY ||
    !row.telemetryEventId ||
    !row.observedInvocationId ||
    !row.provider ||
    !row.model ||
    !row.status
  )
    throw new Error("Invalid usage telemetry record");
  // Storage IDs are namespaced so a telemetry observation and settlement may share a physical invocation.
  // Preserve the external telemetry contract; observed charges are informational, not ledger debits.
  return {
    id: row.telemetryEventId,
    invocationId: row.observedInvocationId,
    userId: row.userId,
    assessmentId: row.assessmentId,
    runId: row.runId,
    agentRole: row.agentRole,
    provider: row.provider,
    model: row.model,
    status: row.status,
    availabilityReason: row.availabilityReason,
    providerResponseId: row.providerResponseId,
    attemptStatus: row.attemptStatus,
    failureClass: row.failureClass,
    referenceCostSnapshot: row.referenceCostSnapshot,
    effectiveRuntimeModel: row.effectiveRuntimeModel,
    inputTokensIncludingCache: row.inputTokensIncludingCache,
    inputTokens: row.inputTokens,
    cachedInputTokens: row.cachedInputTokens,
    cacheWriteTokens: row.cacheWriteTokens,
    cacheWrite5mTokens: row.cacheWrite5mTokens,
    cacheWrite1hTokens: row.cacheWrite1hTokens,
    outputTokens: row.outputTokens,
    visibleOutputTokens: row.visibleOutputTokens,
    reasoningTokens: row.reasoningTokens,
    totalTokens: row.totalTokens,
    pricingSnapshotId: row.pricingSnapshotId,
    providerCostCredits: row.providerCostCredits,
    customerChargeVnd: row.customerChargeVnd,
    reservationId: row.reservationId,
    chargedCredits: row.chargedCredits,
    operationType: row.operationType,
    protocol: row.protocol,
    appliedMaxOutputTokens: row.appliedMaxOutputTokens,
    finishReason: row.finishReason,
    providerCompletionState: row.providerCompletionState,
    durationMs: row.durationMs,
    modelStep: row.modelStep,
    attemptOrdinal: row.attemptOrdinal,
    logicalOperationId: row.logicalOperationId,
    admissionId: row.telemetryAdmissionId,
    pricingResolution: row.pricingResolution,
    chargedMicrocredits: row.observedChargeMicrocredits,
    occurredAt: row.occurredAt,
    createdAt: row.createdAt,
  };
}
/**
 * Business purpose: Persist usage observations in the receipt table without creating a financial settlement.
 * Business rules:
 * - Namespace storage identity; never attach an admission FK or populate real financial amounts.
 * Execution flow: 1. Separate historical metadata. 2. Insert a TELEMETRY row. 3. Return its public projection.
 * Failure cases:
 * - Duplicate observation keys or invalid input reject the enclosing transaction.
 * Side effects:
 * - Inserts one observation; no wallet or ledger write.
 */
export async function createUsageTelemetry(
  db: Database,
  input: TelemetryCreate,
) {
  const {
    id = randomUUID(),
    invocationId,
    admissionId,
    chargedMicrocredits,
    operationType,
    ...data
  } = input;
  // Last-write overrides prohibit callers from turning observations into paid receipts.
  const row = await db.modelUsageReceipt.create({
    data: {
      ...data,
      id: `telemetry:${id}`,
      invocationId: `telemetry:${id}`,
      telemetryEventId: id,
      observedInvocationId: invocationId,
      telemetryAdmissionId: admissionId,
      observedChargeMicrocredits: chargedMicrocredits,
      operationType: operationType ?? null,
      recordKind: ModelUsageRecordKind.TELEMETRY,
      status: input.status ?? LlmUsageStatus.SETTLED,
      admissionId: null,
      calculatedMicrocredits: null,
      debitedMicrocredits: 0n,
      chargedMicrocredits: 0n,
      shadowMicrocredits: null,
      paymentRequired: false,
      settlementIdempotencyKey: null,
      settledAt: null,
    },
  });
  return projectUsageTelemetry(row);
}
/**
 * Business purpose: Enrich an existing telemetry attempt with late provider usage.
 * Business rules:
 * - Updates are scoped to telemetry ID and kind; settled financial receipts cannot be modified.
 * Execution flow: 1. Translate observation fields. 2. Update the matching row. 3. Project telemetry.
 * Failure cases:
 * - Missing observations or database constraints reject the update.
 * Side effects:
 * - Updates observation metadata only; financial fields remain untouched.
 */
export async function updateUsageTelemetry(
  db: Database,
  id: string,
  input: Partial<Omit<TelemetryCreate, "id">>,
) {
  const { invocationId, admissionId, chargedMicrocredits, ...data } = input;
  // Never allow the observation's storage identity or authority to change during a late callback.
  const row = await db.modelUsageReceipt.update({
    where: { telemetryEventId: id, recordKind: ModelUsageRecordKind.TELEMETRY },
    data: {
      ...data,
      operationType: input.operationType ?? undefined,
      observedInvocationId: invocationId,
      telemetryAdmissionId: admissionId,
      observedChargeMicrocredits: chargedMicrocredits,
    },
  });
  return projectUsageTelemetry(row);
}
