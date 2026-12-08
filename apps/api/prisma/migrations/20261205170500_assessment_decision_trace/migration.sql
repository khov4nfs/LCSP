-- CreateEnum
CREATE TYPE "LifecycleDecisionPhase" AS ENUM ('REPOSITORY_ANALYSIS', 'BUSINESS_CONTEXT', 'RULE_SELECTION', 'APPLICABILITY', 'AUDIT_RULE', 'FINDING_VERIFICATION', 'RISK_ASSESSMENT', 'GAP_ANALYSIS', 'REMEDIATION_RECOMMENDATION', 'REPORT_GENERATION');

-- CreateEnum
CREATE TYPE "DecisionSource" AS ENUM ('AGENT', 'HUMAN', 'SERVER_VERIFIED');

-- CreateEnum
CREATE TYPE "DecisionDisposition" AS ENUM ('AUTO_ACCEPT', 'INVESTIGATE_FURTHER', 'REQUEST_HUMAN_INPUT', 'DEFER_AS_UNKNOWN');

-- CreateEnum
CREATE TYPE "EvidenceSufficiencyStatus" AS ENUM ('SUFFICIENT', 'INSUFFICIENT', 'CONFLICTING', 'UNVERIFIABLE');

-- CreateEnum
CREATE TYPE "DecisionVerificationStatus" AS ENUM ('VERIFIED', 'REJECTED', 'PENDING_VERIFICATION', 'UNVERIFIED');

-- CreateTable
CREATE TABLE "AssessmentDecisionTrace" (
    "traceId" UUID NOT NULL,
    "assessmentId" TEXT NOT NULL,
    "decisionId" UUID,
    "phase" "LifecycleDecisionPhase" NOT NULL,
    "decisionSource" "DecisionSource" NOT NULL,
    "disposition" "DecisionDisposition" NOT NULL,
    "evidenceSufficiency" "EvidenceSufficiencyStatus" NOT NULL,
    "evidenceRefs" JSONB NOT NULL,
    "legalReferences" JSONB NOT NULL,
    "factDependencies" JSONB NOT NULL,
    "decisionRationale" TEXT NOT NULL,
    "verificationStatus" "DecisionVerificationStatus" NOT NULL,
    "policyVersion" TEXT NOT NULL,
    "snapshotRevision" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "invalidatedAt" TIMESTAMPTZ(3),

    CONSTRAINT "AssessmentDecisionTrace_pkey" PRIMARY KEY ("traceId")
);

-- CreateIndex
CREATE INDEX "AssessmentDecisionTrace_assessmentId_phase_verificationStatus_idx" ON "AssessmentDecisionTrace"("assessmentId", "phase", "verificationStatus");

-- CreateIndex
CREATE INDEX "AssessmentDecisionTrace_decisionId_assessmentId_idx" ON "AssessmentDecisionTrace"("decisionId", "assessmentId");

-- AddForeignKey
ALTER TABLE "AssessmentDecisionTrace" ADD CONSTRAINT "AssessmentDecisionTrace_decisionId_assessmentId_fkey" FOREIGN KEY ("decisionId", "assessmentId") REFERENCES "AssessmentRuleDecision"("decisionId", "assessmentId") ON DELETE CASCADE ON UPDATE RESTRICT;
