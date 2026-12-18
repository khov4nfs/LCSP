-- Continuous compliance monitoring (LCSP-452 C1).
-- Additive only: eight new enums and five new tables. A monitor observes a finished baseline assessment and never
-- writes to it; the composite FK ties every monitor and event to the owning tenant.
CREATE TYPE "ComplianceExecutionPolicy" AS ENUM ('NOTIFY_ONLY', 'REQUIRE_APPROVAL', 'AUTO_REASSESS');

CREATE TYPE "ComplianceFreshnessStatus" AS ENUM ('CURRENT', 'CODE_OUTDATED', 'LAW_OUTDATED', 'CONTEXT_EXPIRED', 'REVIEW_REQUIRED', 'REASSESSMENT_RUNNING', 'MONITORING_UNAVAILABLE');

CREATE TYPE "ComplianceChangeEventKind" AS ENUM ('REPOSITORY_VERSION_CHANGED', 'LEGAL_RULE_SET_ACTIVATED', 'LEGAL_EFFECT_BECAME_APPLICABLE', 'BUSINESS_FACT_EXPIRED', 'COMPLIANCE_REASSESSMENT_REQUESTED');

CREATE TYPE "ComplianceChangeEventState" AS ENUM ('COALESCING', 'READY', 'PLANNED', 'AWAITING_APPROVAL', 'EXECUTING', 'COMPLETED', 'DISMISSED', 'SUPERSEDED', 'FAILED');

CREATE TYPE "ComplianceMonitorPauseReason" AS ENUM ('USER', 'REPOSITORY_ACCESS_LOST', 'BRANCH_DELETED', 'BUDGET_EXHAUSTED', 'CIRCUIT_OPEN', 'BASELINE_INELIGIBLE');

CREATE TYPE "ComplianceMonitorRepositoryState" AS ENUM ('ACTIVE', 'PAUSED', 'ACCESS_LOST', 'BRANCH_DELETED');

CREATE TYPE "ComplianceMonitorRunStatus" AS ENUM ('RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED');

CREATE TYPE "GithubWebhookDeliveryOutcome" AS ENUM ('ACCEPTED', 'DUPLICATE', 'IGNORED');

CREATE TABLE "ComplianceMonitor" (
  "id" UUID NOT NULL,
  "ownerId" TEXT NOT NULL,
  "baselineAssessmentId" TEXT NOT NULL,
  "executionPolicy" "ComplianceExecutionPolicy" NOT NULL DEFAULT 'NOTIFY_ONLY',
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "monitorGitChanges" BOOLEAN NOT NULL DEFAULT true,
  "monitorLegalChanges" BOOLEAN NOT NULL DEFAULT true,
  "budgetPolicy" JSONB,
  "legalScopePolicy" JSONB NOT NULL,
  "autoReassessConsentedAt" TIMESTAMPTZ(3),
  "pausedReason" "ComplianceMonitorPauseReason",
  "freshnessStatus" "ComplianceFreshnessStatus" NOT NULL DEFAULT 'CURRENT',
  "freshnessReasons" JSONB NOT NULL DEFAULT '[]',
  "freshnessEvaluatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "nextLegalCheckAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "ComplianceMonitor_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ComplianceMonitorRepository" (
  "monitorId" UUID NOT NULL,
  "repositoryKey" TEXT NOT NULL,
  "connectionId" TEXT NOT NULL,
  "repositoryFullName" TEXT NOT NULL,
  "branch" TEXT NOT NULL,
  "baselineCommit" TEXT NOT NULL,
  "lastObservedCommit" TEXT,
  "lastObservedAt" TIMESTAMPTZ(3),
  "state" "ComplianceMonitorRepositoryState" NOT NULL DEFAULT 'ACTIVE',
  "nextCheckAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ComplianceMonitorRepository_pkey" PRIMARY KEY ("monitorId", "repositoryKey")
);

CREATE TABLE "ComplianceChangeEvent" (
  "id" UUID NOT NULL,
  "monitorId" UUID NOT NULL,
  "ownerId" TEXT NOT NULL,
  "kind" "ComplianceChangeEventKind" NOT NULL,
  "state" "ComplianceChangeEventState" NOT NULL,
  "dedupeKey" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "planSummary" JSONB,
  "reassessmentId" UUID,
  "settleAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "ComplianceChangeEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ComplianceMonitorRun" (
  "id" UUID NOT NULL,
  "monitorId" UUID NOT NULL,
  "changeEventId" UUID NOT NULL,
  "reassessmentId" UUID,
  "estimatedCredits" INTEGER NOT NULL,
  "status" "ComplianceMonitorRunStatus" NOT NULL DEFAULT 'RUNNING',
  "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMPTZ(3),
  CONSTRAINT "ComplianceMonitorRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "GithubWebhookDelivery" (
  "deliveryId" TEXT NOT NULL,
  "connectionId" TEXT,
  "event" TEXT NOT NULL,
  "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "outcome" "GithubWebhookDeliveryOutcome" NOT NULL,
  CONSTRAINT "GithubWebhookDelivery_pkey" PRIMARY KEY ("deliveryId")
);

-- At most one monitor per owner and baseline (create returns 409 for a second one).
CREATE UNIQUE INDEX "ComplianceMonitor_ownerId_baselineAssessmentId_key"
  ON "ComplianceMonitor"("ownerId", "baselineAssessmentId");

CREATE UNIQUE INDEX "ComplianceMonitor_id_ownerId_key" ON "ComplianceMonitor"("id", "ownerId");

CREATE INDEX "ComplianceMonitor_ownerId_updatedAt_id_idx"
  ON "ComplianceMonitor"("ownerId", "updatedAt" DESC, "id");

CREATE INDEX "ComplianceMonitor_enabled_nextLegalCheckAt_idx"
  ON "ComplianceMonitor"("enabled", "nextLegalCheckAt");

CREATE INDEX "ComplianceMonitorRepository_state_nextCheckAt_idx"
  ON "ComplianceMonitorRepository"("state", "nextCheckAt");

CREATE UNIQUE INDEX "ComplianceChangeEvent_monitorId_dedupeKey_key"
  ON "ComplianceChangeEvent"("monitorId", "dedupeKey");

-- A monitor has at most one open event per kind: a burst of changes coalesces into one event.
CREATE UNIQUE INDEX "ComplianceChangeEvent_open_per_kind_key"
  ON "ComplianceChangeEvent"("monitorId", "kind")
  WHERE "state" IN ('COALESCING', 'READY', 'AWAITING_APPROVAL');

CREATE INDEX "ComplianceChangeEvent_monitorId_state_idx" ON "ComplianceChangeEvent"("monitorId", "state");

CREATE INDEX "ComplianceChangeEvent_ownerId_createdAt_id_idx"
  ON "ComplianceChangeEvent"("ownerId", "createdAt" DESC, "id");

CREATE INDEX "ComplianceChangeEvent_state_settleAt_idx" ON "ComplianceChangeEvent"("state", "settleAt");

CREATE INDEX "ComplianceMonitorRun_monitorId_status_idx" ON "ComplianceMonitorRun"("monitorId", "status");

CREATE INDEX "ComplianceMonitorRun_monitorId_startedAt_idx" ON "ComplianceMonitorRun"("monitorId", "startedAt");

CREATE INDEX "GithubWebhookDelivery_receivedAt_idx" ON "GithubWebhookDelivery"("receivedAt");

ALTER TABLE "ComplianceMonitor"
  ADD CONSTRAINT "ComplianceMonitor_baselineAssessmentId_ownerId_fkey"
  FOREIGN KEY ("baselineAssessmentId", "ownerId") REFERENCES "Assessment"("id", "ownerId") ON DELETE CASCADE ON UPDATE RESTRICT;

ALTER TABLE "ComplianceMonitorRepository"
  ADD CONSTRAINT "ComplianceMonitorRepository_monitorId_fkey"
  FOREIGN KEY ("monitorId") REFERENCES "ComplianceMonitor"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

ALTER TABLE "ComplianceChangeEvent"
  ADD CONSTRAINT "ComplianceChangeEvent_monitorId_ownerId_fkey"
  FOREIGN KEY ("monitorId", "ownerId") REFERENCES "ComplianceMonitor"("id", "ownerId") ON DELETE CASCADE ON UPDATE RESTRICT;

ALTER TABLE "ComplianceMonitorRun"
  ADD CONSTRAINT "ComplianceMonitorRun_monitorId_fkey"
  FOREIGN KEY ("monitorId") REFERENCES "ComplianceMonitor"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

ALTER TABLE "ComplianceMonitorRun"
  ADD CONSTRAINT "ComplianceMonitorRun_changeEventId_fkey"
  FOREIGN KEY ("changeEventId") REFERENCES "ComplianceChangeEvent"("id") ON DELETE CASCADE ON UPDATE RESTRICT;
