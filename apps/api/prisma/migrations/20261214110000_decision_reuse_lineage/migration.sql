-- Preserve the execution method of all existing Root decisions and keep derived decisions independent of base deletion.
CREATE TYPE "DecisionExecutionMethod" AS ENUM ('AGENT_INVESTIGATION', 'REVALIDATED_REUSE');
CREATE TYPE "DecisionReuseOutcome" AS ENUM ('ACCEPTED', 'REJECTED');

ALTER TABLE "AssessmentRuleDecision"
  ADD COLUMN "derivedFromDecisionId" UUID,
  ADD COLUMN "executionMethod" "DecisionExecutionMethod" NOT NULL DEFAULT 'AGENT_INVESTIGATION',
  ADD COLUMN "validationReceiptId" UUID;

-- A missing historical decision or manifest is an observable rejected attempt, represented by nullable provenance.
CREATE TABLE "AssessmentDecisionReuseReceipt" (
  "receiptId" UUID NOT NULL,
  "reassessmentId" UUID NOT NULL,
  "targetAssessmentId" TEXT NOT NULL,
  "assessmentRuleId" TEXT NOT NULL,
  "baseDecisionId" UUID,
  "targetDecisionId" UUID,
  "outcome" "DecisionReuseOutcome" NOT NULL,
  "failureCodes" JSONB NOT NULL DEFAULT '[]',
  "checks" JSONB NOT NULL,
  "baseDependencyDigest" TEXT,
  "targetDependencyDigest" TEXT NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AssessmentDecisionReuseReceipt_pkey" PRIMARY KEY ("receiptId"),
  CONSTRAINT "AssessmentDecisionReuseReceipt_reassessmentId_fkey" FOREIGN KEY ("reassessmentId")
    REFERENCES "AssessmentReassessment"("id") ON DELETE CASCADE ON UPDATE RESTRICT
);

-- The per-rule key makes retries idempotent. The target index supports receipt lookup without a base decision join.
CREATE UNIQUE INDEX "AssessmentDecisionReuseReceipt_reassessmentId_assessmentRuleId_key"
  ON "AssessmentDecisionReuseReceipt"("reassessmentId", "assessmentRuleId");
CREATE INDEX "AssessmentDecisionReuseReceipt_targetAssessmentId_idx"
  ON "AssessmentDecisionReuseReceipt"("targetAssessmentId");
