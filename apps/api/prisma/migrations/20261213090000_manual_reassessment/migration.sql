-- CreateEnum
CREATE TYPE "ReassessmentTriggerType" AS ENUM ('MANUAL_RERUN', 'MANUAL_CODE_REASSESSMENT', 'MANUAL_LEGAL_REASSESSMENT', 'MANUAL_CODE_AND_LEGAL_REASSESSMENT');

-- CreateEnum
CREATE TYPE "ReassessmentExecutionMode" AS ENUM ('FULL');

-- CreateEnum
CREATE TYPE "ReassessmentStatus" AS ENUM ('PREPARING', 'READY_FOR_AUDIT', 'AUDIT_SUBMITTED', 'FAILED');

-- CreateEnum
CREATE TYPE "ReassessmentPlanStatus" AS ENUM ('OPEN', 'CONSUMED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "ReassessmentSelectorType" AS ENUM ('SAME_COMMIT', 'BRANCH', 'COMMIT', 'REF');

-- CreateTable
CREATE TABLE "ReassessmentPlan" (
    "id" UUID NOT NULL,
    "baseAssessmentId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "planDigest" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "ReassessmentPlanStatus" NOT NULL DEFAULT 'OPEN',
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReassessmentPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssessmentReassessment" (
    "id" UUID NOT NULL,
    "baseAssessmentId" TEXT NOT NULL,
    "targetAssessmentId" TEXT,
    "planId" UUID NOT NULL,
    "triggerType" "ReassessmentTriggerType" NOT NULL,
    "executionMode" "ReassessmentExecutionMode" NOT NULL,
    "baseRuleSetVersionId" TEXT NOT NULL,
    "targetRuleSetVersionId" TEXT NOT NULL,
    "baseRepositoryDigest" TEXT NOT NULL,
    "targetRepositoryDigest" TEXT,
    "planDigest" TEXT NOT NULL,
    "legalEvaluationDate" DATE NOT NULL,
    "historicalLegalBasis" BOOLEAN NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" "ReassessmentStatus" NOT NULL DEFAULT 'PREPARING',
    "failureCode" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "AssessmentReassessment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssessmentReassessmentRepository" (
    "reassessmentId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "repositoryKey" TEXT NOT NULL,
    "baseSnapshotId" TEXT NOT NULL,
    "targetSnapshotId" TEXT,
    "previousCommit" TEXT NOT NULL,
    "targetCommit" TEXT NOT NULL,
    "selectorType" "ReassessmentSelectorType" NOT NULL,
    "changed" BOOLEAN NOT NULL,

    CONSTRAINT "AssessmentReassessmentRepository_pkey" PRIMARY KEY ("reassessmentId","ordinal")
);

-- CreateIndex
CREATE INDEX "ReassessmentPlan_baseAssessmentId_status_idx" ON "ReassessmentPlan"("baseAssessmentId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ReassessmentPlan_id_planDigest_key" ON "ReassessmentPlan"("id", "planDigest");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentReassessment_targetAssessmentId_key" ON "AssessmentReassessment"("targetAssessmentId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentReassessment_planId_key" ON "AssessmentReassessment"("planId");

-- CreateIndex
CREATE INDEX "AssessmentReassessment_baseAssessmentId_idx" ON "AssessmentReassessment"("baseAssessmentId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentReassessment_baseAssessmentId_idempotencyKey_key" ON "AssessmentReassessment"("baseAssessmentId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentReassessment_planId_planDigest_key" ON "AssessmentReassessment"("planId", "planDigest");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentReassessmentRepository_reassessmentId_repositoryK_key" ON "AssessmentReassessmentRepository"("reassessmentId", "repositoryKey");

-- AddForeignKey
ALTER TABLE "ReassessmentPlan" ADD CONSTRAINT "ReassessmentPlan_baseAssessmentId_ownerId_fkey" FOREIGN KEY ("baseAssessmentId", "ownerId") REFERENCES "Assessment"("id", "ownerId") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AssessmentReassessment" ADD CONSTRAINT "AssessmentReassessment_baseAssessmentId_fkey" FOREIGN KEY ("baseAssessmentId") REFERENCES "Assessment"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AssessmentReassessment" ADD CONSTRAINT "AssessmentReassessment_targetAssessmentId_fkey" FOREIGN KEY ("targetAssessmentId") REFERENCES "Assessment"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AssessmentReassessment" ADD CONSTRAINT "AssessmentReassessment_planId_planDigest_fkey" FOREIGN KEY ("planId", "planDigest") REFERENCES "ReassessmentPlan"("id", "planDigest") ON DELETE NO ACTION ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AssessmentReassessment" ADD CONSTRAINT "AssessmentReassessment_baseRuleSetVersionId_fkey" FOREIGN KEY ("baseRuleSetVersionId") REFERENCES "ComplianceRuleSetVersion"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AssessmentReassessment" ADD CONSTRAINT "AssessmentReassessment_targetRuleSetVersionId_fkey" FOREIGN KEY ("targetRuleSetVersionId") REFERENCES "ComplianceRuleSetVersion"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AssessmentReassessmentRepository" ADD CONSTRAINT "AssessmentReassessmentRepository_reassessmentId_fkey" FOREIGN KEY ("reassessmentId") REFERENCES "AssessmentReassessment"("id") ON DELETE CASCADE ON UPDATE RESTRICT;


-- ---------------------------------------------------------------------------------------------
-- Historical rule-set admission. The case guard still refuses every non-ACTIVE rule set unless the
-- transaction explicitly opts in with set_config('lcsp.rule_set_admission', 'HISTORICAL', true),
-- which only the application admission policy does, and then only for SUPERSEDED + PASSED sets.
-- BUILDING and INVALID rule sets are never pinnable. Everything else is unchanged.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.lcsp_assessment_case_guard()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  rule_set_state "ArtifactLifecycleState";
  rule_set_outcome "ComplianceRuleSetValidationOutcome";
  historical_opt_in boolean := coalesce(current_setting('lcsp.rule_set_admission', true), '') = 'HISTORICAL';
  snapshot_commit text;
  snapshot_assessment text;
  job_snapshot text;
BEGIN
  IF NEW."ruleSetVersionId" IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD."ruleSetVersionId" IS DISTINCT FROM NEW."ruleSetVersionId") THEN
    IF TG_OP = 'UPDATE' AND OLD."ruleSetVersionId" IS NOT NULL THEN
      RAISE EXCEPTION 'assessment compliance rule set pin is immutable' USING ERRCODE = 'check_violation';
    END IF;
    SELECT "lifecycleState", "validationOutcome" INTO rule_set_state, rule_set_outcome
      FROM "ComplianceRuleSetVersion" WHERE "id" = NEW."ruleSetVersionId";
    IF rule_set_state IS DISTINCT FROM 'ACTIVE'
       AND NOT (historical_opt_in AND rule_set_state = 'SUPERSEDED' AND rule_set_outcome = 'PASSED') THEN
      RAISE EXCEPTION 'an assessment can only pin an ACTIVE compliance rule set' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."ruleSetVersionId" IS NOT NULL AND NEW."ruleSetVersionId" IS NULL THEN
    RAISE EXCEPTION 'assessment compliance rule set pin is immutable' USING ERRCODE = 'check_violation';
  END IF;

  IF NEW."repositorySnapshotId" IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD."repositorySnapshotId" IS DISTINCT FROM NEW."repositorySnapshotId"
          OR OLD."repositoryCommit" IS DISTINCT FROM NEW."repositoryCommit"
          OR OLD."repositoryScanJobId" IS DISTINCT FROM NEW."repositoryScanJobId") THEN
    IF TG_OP = 'UPDATE' AND OLD."repositorySnapshotId" IS NOT NULL THEN
      RAISE EXCEPTION 'assessment repository pin is immutable' USING ERRCODE = 'check_violation';
    END IF;
    SELECT "commitSha", "assessmentId" INTO snapshot_commit, snapshot_assessment
      FROM "RepositorySnapshot" WHERE "id" = NEW."repositorySnapshotId";
    IF snapshot_assessment IS DISTINCT FROM NEW."assessmentId" OR lower(snapshot_commit) IS DISTINCT FROM NEW."repositoryCommit" THEN
      RAISE EXCEPTION 'repository pin must match its own snapshot and commit' USING ERRCODE = 'check_violation';
    END IF;
    SELECT "snapshotId" INTO job_snapshot FROM "RepositoryScanJob"
      WHERE "id" = NEW."repositoryScanJobId" AND "assessmentId" = NEW."assessmentId";
    IF job_snapshot IS DISTINCT FROM NEW."repositorySnapshotId" THEN
      RAISE EXCEPTION 'repository scan job must belong to the pinned snapshot' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."repositorySnapshotId" IS NOT NULL AND NEW."repositorySnapshotId" IS NULL THEN
    RAISE EXCEPTION 'assessment repository pin is immutable' USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'UPDATE' AND NEW."caseRevision" < OLD."caseRevision" THEN
    RAISE EXCEPTION 'case revision cannot move backwards' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."ruleSetVersionId" IS NOT NULL AND NEW."pinnedAt" IS NULL THEN
    NEW."pinnedAt" := now();
  END IF;
  RETURN NEW;
END $function$;
