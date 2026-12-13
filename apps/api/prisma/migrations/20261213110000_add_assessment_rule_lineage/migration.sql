-- CreateEnum
CREATE TYPE "AssessmentRuleLineageRelationship" AS ENUM ('UNCHANGED', 'MODIFIED', 'REPLACED', 'SPLIT', 'MERGED', 'REMOVED', 'NEW');

-- CreateEnum
CREATE TYPE "AssessmentRuleLineageVerificationState" AS ENUM ('AUTO_VERIFIED', 'PENDING_ADMIN_REVIEW', 'ADMIN_VERIFIED', 'ADMIN_REJECTED');

-- CreateTable
CREATE TABLE "AssessmentRuleLineage" (
    "id" UUID NOT NULL,
    "sourceRuleSetVersionId" TEXT NOT NULL,
    "targetRuleSetVersionId" TEXT NOT NULL,
    "sourceRuleId" TEXT,
    "targetRuleId" TEXT,
    "edgeKey" TEXT NOT NULL,
    "groupId" TEXT,
    "relationship" "AssessmentRuleLineageRelationship" NOT NULL,
    "verificationState" "AssessmentRuleLineageVerificationState" NOT NULL,
    "evidence" JSONB,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssessmentRuleLineage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AssessmentRuleLineage_targetRuleSetVersionId_sourceRuleSetV_idx" ON "AssessmentRuleLineage"("targetRuleSetVersionId", "sourceRuleSetVersionId", "verificationState");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentRuleLineage_sourceRuleSetVersionId_targetRuleSetV_key" ON "AssessmentRuleLineage"("sourceRuleSetVersionId", "targetRuleSetVersionId", "edgeKey");

-- AddForeignKey
ALTER TABLE "AssessmentRuleLineage" ADD CONSTRAINT "AssessmentRuleLineage_sourceRuleSetVersionId_fkey" FOREIGN KEY ("sourceRuleSetVersionId") REFERENCES "ComplianceRuleSetVersion"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AssessmentRuleLineage" ADD CONSTRAINT "AssessmentRuleLineage_targetRuleSetVersionId_fkey" FOREIGN KEY ("targetRuleSetVersionId") REFERENCES "ComplianceRuleSetVersion"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Keep one-sided changes and ordered version pairs structurally valid.
ALTER TABLE "AssessmentRuleLineage" ADD CONSTRAINT "AssessmentRuleLineage_shape_check" CHECK (
  ("relationship" = 'REMOVED' AND "sourceRuleId" IS NOT NULL AND "targetRuleId" IS NULL) OR
  ("relationship" = 'NEW'     AND "sourceRuleId" IS NULL     AND "targetRuleId" IS NOT NULL) OR
  ("relationship" NOT IN ('REMOVED','NEW') AND "sourceRuleId" IS NOT NULL AND "targetRuleId" IS NOT NULL)
);
ALTER TABLE "AssessmentRuleLineage" ADD CONSTRAINT "AssessmentRuleLineage_distinct_sets_check"
  CHECK ("sourceRuleSetVersionId" <> "targetRuleSetVersionId");
