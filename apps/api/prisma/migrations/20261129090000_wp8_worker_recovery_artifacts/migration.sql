-- Why: Worker replacement must retain encrypted recovery material without a local SQLite volume.
-- How: Bind every short-lived ciphertext row to its authoritative admission.
-- Invariant: No plaintext capability token or model response is persisted in this table.
CREATE TYPE "WorkerRecoveryArtifactKind" AS ENUM ('CAPABILITY', 'USAGE', 'MODEL_RESPONSE');

CREATE TABLE "WorkerRecoveryArtifact" (
    "id" TEXT NOT NULL,
    "admissionId" TEXT NOT NULL,
    "invocationId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "stepId" TEXT,
    "kind" "WorkerRecoveryArtifactKind" NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "terminalAck" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "WorkerRecoveryArtifact_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "WorkerRecoveryArtifact_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "BillableInvocationAdmission"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "WorkerRecoveryArtifact_ciphertext_nonempty" CHECK (length("ciphertext") BETWEEN 1 AND 1048576),
    CONSTRAINT "WorkerRecoveryArtifact_response_step" CHECK ("kind" <> 'MODEL_RESPONSE' OR "stepId" IS NOT NULL)
);

CREATE UNIQUE INDEX "WorkerRecoveryArtifact_admissionId_kind_key" ON "WorkerRecoveryArtifact"("admissionId", "kind");
CREATE INDEX "WorkerRecoveryArtifact_runId_stepId_kind_terminalAck_idx" ON "WorkerRecoveryArtifact"("runId", "stepId", "kind", "terminalAck");
CREATE INDEX "WorkerRecoveryArtifact_kind_expiresAt_idx" ON "WorkerRecoveryArtifact"("kind", "expiresAt");
CREATE UNIQUE INDEX "WorkerRecoveryArtifact_response_run_step_key" ON "WorkerRecoveryArtifact"("runId", "stepId") WHERE "kind" = 'MODEL_RESPONSE';

-- Why: A worker must not rewrite an acknowledged paid answer or mutate row identities.
-- How: PostgreSQL rejects terminal response replacement and cross-admission row reassignment.
-- Invariant: The API can mark terminal and delete after checkpoint, while old ciphertext cannot be repointed.
CREATE FUNCTION "guardWorkerRecoveryArtifact"() RETURNS trigger AS $$
BEGIN
  IF OLD."admissionId" <> NEW."admissionId" OR OLD."invocationId" <> NEW."invocationId" OR OLD."runId" <> NEW."runId" OR OLD."kind" <> NEW."kind" OR OLD."stepId" IS DISTINCT FROM NEW."stepId" THEN
    RAISE EXCEPTION 'worker recovery identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."kind" = 'MODEL_RESPONSE' AND OLD."terminalAck" = true AND OLD."ciphertext" <> NEW."ciphertext" THEN
    RAISE EXCEPTION 'terminal response is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "WorkerRecoveryArtifact_guard" BEFORE UPDATE ON "WorkerRecoveryArtifact"
FOR EACH ROW EXECUTE FUNCTION "guardWorkerRecoveryArtifact"();

-- Why: Domain rejection evidence must retain its physical model origin after worker replacement.
-- How: Persist only run, tool-call and server invocation identifiers next to the admission.
-- Invariant: Reused provider tool-call IDs remain ambiguous; no fabricated verdict is created.
CREATE TABLE "WorkerToolCallCausation" (
    "id" TEXT NOT NULL,
    "admissionId" TEXT NOT NULL,
    "invocationId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "toolCallId" TEXT NOT NULL,
    CONSTRAINT "WorkerToolCallCausation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "WorkerToolCallCausation_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "BillableInvocationAdmission"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "WorkerToolCallCausation_run_tool_invocation_key" ON "WorkerToolCallCausation"("runId", "toolCallId", "invocationId");
CREATE INDEX "WorkerToolCallCausation_run_tool_idx" ON "WorkerToolCallCausation"("runId", "toolCallId");
CREATE INDEX "WorkerToolCallCausation_admission_idx" ON "WorkerToolCallCausation"("admissionId");
