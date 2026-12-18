-- Shadow evaluation of incremental code reuse (LCSP-452 B4).
-- Additive only: three new enums and one new table with a cascading FK to the reassessment lineage.
CREATE TYPE "CodeRuleVerdict" AS ENUM ('CLEAN', 'REBIND_REQUIRED', 'IMPACTED', 'UNKNOWN');

CREATE TYPE "ReassessmentRuleAction" AS ENUM ('REVALIDATE', 'REEVALUATE', 'REINVESTIGATE', 'NEW_RULE', 'REMOVED_RULE', 'REQUIRES_REVIEW');

CREATE TYPE "ShadowOutcome" AS ENUM ('MATCH', 'MISMATCH', 'NOT_COMPARABLE');

CREATE TABLE "ReassessmentShadowVerdict" (
  "id" UUID NOT NULL,
  "reassessmentId" UUID NOT NULL,
  "assessmentRuleId" TEXT NOT NULL,
  "wouldReuse" BOOLEAN NOT NULL,
  "codeVerdict" "CodeRuleVerdict" NOT NULL,
  "legalAction" "ReassessmentRuleAction" NOT NULL,
  "baseDecisionId" UUID NOT NULL,
  "shadowOutcome" "ShadowOutcome",
  "comparedDecisionId" UUID,
  "mismatchFields" JSONB,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ReassessmentShadowVerdict_pkey" PRIMARY KEY ("id")
);

-- One shadow verdict per rule of a reassessment; re-recording after a confirm replay is a no-op.
CREATE UNIQUE INDEX "ReassessmentShadowVerdict_reassessmentId_assessmentRuleId_key"
  ON "ReassessmentShadowVerdict"("reassessmentId", "assessmentRuleId");

CREATE INDEX "ReassessmentShadowVerdict_shadowOutcome_idx" ON "ReassessmentShadowVerdict"("shadowOutcome");

ALTER TABLE "ReassessmentShadowVerdict"
  ADD CONSTRAINT "ReassessmentShadowVerdict_reassessmentId_fkey"
  FOREIGN KEY ("reassessmentId") REFERENCES "AssessmentReassessment"("id") ON DELETE CASCADE ON UPDATE RESTRICT;
