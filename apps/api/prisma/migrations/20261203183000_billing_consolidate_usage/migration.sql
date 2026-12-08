-- Consolidate observations without granting them settlement authority. Entire move is atomic.
BEGIN;
LOCK TABLE "LlmUsageEvent", "ModelUsageReceipt" IN ACCESS EXCLUSIVE MODE;
CREATE TYPE "ModelUsageRecordKind" AS ENUM ('TELEMETRY', 'SETTLEMENT');
ALTER TABLE "ModelUsageReceipt" ALTER COLUMN "admissionId" DROP NOT NULL,
  ALTER COLUMN "providerCompletionState" DROP NOT NULL,
  ALTER COLUMN "runtimePolicyVersion" DROP NOT NULL,
  ALTER COLUMN "operationType" DROP NOT NULL;
ALTER TABLE "ModelUsageReceipt"
  ADD COLUMN "recordKind" "ModelUsageRecordKind" NOT NULL DEFAULT 'SETTLEMENT',
  ADD COLUMN "telemetryEventId" TEXT,
  ADD COLUMN "observedInvocationId" TEXT,
  ADD COLUMN "telemetryAdmissionId" TEXT,
  ADD COLUMN "observedChargeMicrocredits" BIGINT,
  ADD COLUMN "userId" TEXT,
  ADD COLUMN "assessmentId" TEXT,
  ADD COLUMN "runId" TEXT,
  ADD COLUMN "agentRole" TEXT NOT NULL DEFAULT 'LEGACY',
  ADD COLUMN "provider" TEXT,
  ADD COLUMN "model" TEXT,
  ADD COLUMN "status" "LlmUsageStatus",
  ADD COLUMN "availabilityReason" TEXT,
  ADD COLUMN "attemptStatus" "ModelAttemptStatus",
  ADD COLUMN "failureClass" TEXT,
  ADD COLUMN "referenceCostSnapshot" JSONB,
  ADD COLUMN "inputTokensIncludingCache" BIGINT,
  ADD COLUMN "pricingSnapshotId" TEXT,
  ADD COLUMN "effectiveRuntimeModel" JSONB,
  ADD COLUMN "providerCostCredits" BIGINT,
  ADD COLUMN "customerChargeVnd" BIGINT,
  ADD COLUMN "reservationId" TEXT,
  ADD COLUMN "chargedCredits" BIGINT,
  ADD COLUMN "protocol" TEXT,
  ADD COLUMN "logicalOperationId" TEXT,
  ADD COLUMN "pricingResolution" "ModelPricingScope",
  ADD COLUMN "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

INSERT INTO "ModelUsageReceipt" ("id", "invocationId", "recordKind", "chargedMicrocredits", "calculatedMicrocredits", "telemetryEventId", "userId", "assessmentId", "runId", "agentRole", "provider", "model", "observedInvocationId", "status", "availabilityReason", "providerResponseId", "attemptStatus", "failureClass", "referenceCostSnapshot", "inputTokensIncludingCache", "cacheWrite5mTokens", "cacheWrite1hTokens", "visibleOutputTokens", "inputTokens", "cachedInputTokens", "cacheWriteTokens", "outputTokens", "reasoningTokens", "totalTokens", "pricingSnapshotId", "effectiveRuntimeModel", "providerCostCredits", "customerChargeVnd", "reservationId", "chargedCredits", "operationType", "protocol", "appliedMaxOutputTokens", "finishReason", "providerCompletionState", "durationMs", "modelStep", "attemptOrdinal", "logicalOperationId", "telemetryAdmissionId", "pricingResolution", "observedChargeMicrocredits", "occurredAt", "createdAt")
SELECT 'telemetry:' || id, 'telemetry:' || id, 'TELEMETRY', 0, NULL, "id", "userId", "assessmentId", "runId", "agentRole", "provider", "model", "invocationId", "status", "availabilityReason", "providerResponseId", "attemptStatus", "failureClass", "referenceCostSnapshot", "inputTokensIncludingCache", "cacheWrite5mTokens", "cacheWrite1hTokens", "visibleOutputTokens", "inputTokens", "cachedInputTokens", "cacheWriteTokens", "outputTokens", "reasoningTokens", "totalTokens", "pricingSnapshotId", "effectiveRuntimeModel", "providerCostCredits", "customerChargeVnd", "reservationId", "chargedCredits", "operationType", "protocol", "appliedMaxOutputTokens", "finishReason", "providerCompletionState", "durationMs", "modelStep", "attemptOrdinal", "logicalOperationId", "admissionId", "pricingResolution", "chargedMicrocredits", "occurredAt", "createdAt" AT TIME ZONE 'UTC' FROM "LlmUsageEvent";

-- Old telemetry holds owner links; financial ownership remains bound through admission.
ALTER TABLE "ModelUsageReceipt" ADD CONSTRAINT "ModelUsageReceipt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ModelUsageReceipt" ADD CONSTRAINT "ModelUsageReceipt_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "Assessment"(id) ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "ModelUsageReceipt_telemetryEventId_key" ON "ModelUsageReceipt"("telemetryEventId");
CREATE UNIQUE INDEX "ModelUsageReceipt_userId_observedInvocationId_key" ON "ModelUsageReceipt"("userId", "observedInvocationId");
CREATE UNIQUE INDEX "ModelUsageReceipt_provider_providerResponseId_key" ON "ModelUsageReceipt"(provider, "providerResponseId");
CREATE INDEX "ModelUsageReceipt_recordKind_occurredAt_idx" ON "ModelUsageReceipt"("recordKind", "occurredAt");
CREATE INDEX "ModelUsageReceipt_assessmentId_runId_createdAt_idx" ON "ModelUsageReceipt"("assessmentId", "runId", "createdAt");
CREATE INDEX "ModelUsageReceipt_userId_createdAt_idx" ON "ModelUsageReceipt"("userId", "createdAt");
CREATE INDEX "ModelUsageReceipt_provider_model_createdAt_idx" ON "ModelUsageReceipt"(provider, model, "createdAt");
CREATE INDEX "ModelUsageReceipt_inline_policy_idx" ON "ModelUsageReceipt"("agentRole", ("effectiveRuntimeModel"->>'policyVersion')) WHERE "recordKind"='TELEMETRY';
-- A telemetry record can describe observed usage, never claim a real debit or acquire admission authority.
ALTER TABLE "ModelUsageReceipt" ADD CONSTRAINT "ModelUsageReceipt_record_kind_check" CHECK (
  ("recordKind"='SETTLEMENT' AND "admissionId" IS NOT NULL AND "providerCompletionState" IS NOT NULL AND "runtimePolicyVersion" IS NOT NULL AND "operationType" IS NOT NULL AND "telemetryEventId" IS NULL)
  OR ("recordKind"='TELEMETRY' AND "admissionId" IS NULL AND "telemetryEventId" IS NOT NULL AND "observedInvocationId" IS NOT NULL
    AND provider IS NOT NULL AND model IS NOT NULL AND status IS NOT NULL
    AND "calculatedMicrocredits" IS NULL AND "debitedMicrocredits"=0 AND "chargedMicrocredits"=0
    AND "shadowMicrocredits" IS NULL AND "settlementIdempotencyKey" IS NULL AND "settledAt" IS NULL AND "paymentRequired"=false)
);
CREATE OR REPLACE FUNCTION "prevent_model_usage_receipt_mutation"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."recordKind"='SETTLEMENT' THEN RAISE EXCEPTION 'ModelUsageReceipt settlement rows are append-only'; END IF;
  IF TG_OP='UPDATE' AND (NEW."recordKind" IS DISTINCT FROM OLD."recordKind" OR NEW."telemetryEventId" IS DISTINCT FROM OLD."telemetryEventId" OR NEW."invocationId" IS DISTINCT FROM OLD."invocationId" OR NEW."observedInvocationId" IS DISTINCT FROM OLD."observedInvocationId") THEN
    RAISE EXCEPTION 'Usage record authority and identity cannot change';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
DROP TABLE "LlmUsageEvent";
COMMIT;
