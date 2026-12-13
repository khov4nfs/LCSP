-- CreateTable
CREATE TABLE "AssessmentReassessmentContextCandidate" (
    "candidateId" UUID NOT NULL,
    "reassessmentId" UUID NOT NULL,
    "targetAssessmentId" TEXT NOT NULL,
    "baseFactId" UUID NOT NULL,
    "kind" "AssessmentFactKind" NOT NULL,
    "statement" TEXT NOT NULL,
    "useCaseId" TEXT,
    "question" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssessmentReassessmentContextCandidate_pkey" PRIMARY KEY ("candidateId")
);

-- CreateIndex
CREATE INDEX "AssessmentReassessmentContextCandidate_targetAssessmentId_idx" ON "AssessmentReassessmentContextCandidate"("targetAssessmentId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentReassessmentContextCandidate_reassessmentId_baseF_key" ON "AssessmentReassessmentContextCandidate"("reassessmentId", "baseFactId");

-- AddForeignKey
ALTER TABLE "AssessmentReassessmentContextCandidate" ADD CONSTRAINT "AssessmentReassessmentContextCandidate_reassessmentId_fkey" FOREIGN KEY ("reassessmentId") REFERENCES "AssessmentReassessment"("id") ON DELETE CASCADE ON UPDATE RESTRICT;
