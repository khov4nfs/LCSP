-- Why: A replacement worker must see the same run safety reservations without SQLite.
-- How: Store one immutable budget and physical attempts under a PostgreSQL row lock.
-- Invariant: These records never debit a wallet or replace BillableInvocationAdmission.
CREATE TYPE "RunSafetyAttemptState" AS ENUM ('ADMITTED', 'IN_FLIGHT', 'SETTLED', 'OUTCOME_UNKNOWN', 'DENIED');
CREATE TABLE "RunSafetyBudget" (
  "runId" TEXT NOT NULL PRIMARY KEY,
  "fingerprint" TEXT NOT NULL,
  "envelope" JSONB NOT NULL,
  "stopped" TEXT,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL
);
CREATE TABLE "RunSafetyAttempt" (
  "runId" TEXT NOT NULL,
  "attemptId" TEXT NOT NULL,
  "state" "RunSafetyAttemptState" NOT NULL,
  "identity" JSONB NOT NULL,
  "inputExposure" BIGINT NOT NULL,
  "outputExposure" BIGINT NOT NULL,
  "usage" JSONB,
  "history" JSONB NOT NULL,
  CONSTRAINT "RunSafetyAttempt_pkey" PRIMARY KEY ("runId", "attemptId"),
  CONSTRAINT "RunSafetyAttempt_runId_fkey" FOREIGN KEY ("runId") REFERENCES "RunSafetyBudget"("runId") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "RunSafetyAttempt_inputExposure_check" CHECK ("inputExposure" >= 0),
  CONSTRAINT "RunSafetyAttempt_outputExposure_check" CHECK ("outputExposure" >= 0)
);
CREATE INDEX "RunSafetyAttempt_runId_state_idx" ON "RunSafetyAttempt"("runId", "state");
