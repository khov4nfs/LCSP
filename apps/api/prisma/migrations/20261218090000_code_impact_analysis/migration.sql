-- Owner-scoped cache of one Graphify impact analysis (API <-> agent runtime job boundary).
-- Additive only: a new enum and a new table; no existing object changes.
CREATE TYPE "CodeImpactAnalysisStatus" AS ENUM ('REQUESTED', 'RESOLVED', 'UNRESOLVED', 'FAILED');

CREATE TABLE "CodeImpactAnalysis" (
  "id" UUID NOT NULL,
  "ownerId" TEXT NOT NULL,
  "repositoryKey" TEXT NOT NULL,
  "baseCommit" TEXT NOT NULL,
  "targetCommit" TEXT NOT NULL,
  "sourcePathPrefix" TEXT,
  "changeSetDigest" TEXT NOT NULL,
  "status" "CodeImpactAnalysisStatus" NOT NULL DEFAULT 'REQUESTED',
  "result" JSONB,
  "resultDigest" TEXT,
  "graphIdentity" TEXT,
  "requestedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMPTZ(3),
  CONSTRAINT "CodeImpactAnalysis_pkey" PRIMARY KEY ("id")
);

-- One analysis per owner and commit range of a stored change set; the outbox idempotency key is the same tuple.
CREATE UNIQUE INDEX "CodeImpactAnalysis_range_key"
  ON "CodeImpactAnalysis"("ownerId", "repositoryKey", "baseCommit", "targetCommit", "changeSetDigest");
