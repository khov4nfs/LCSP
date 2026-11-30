-- Why: A concurrent writer must not replace a paid answer after its first durable save.
-- How: CAS-version every explicit pre-terminal correction; initial response writes remain insert-once.
-- Invariant: The response encrypted under one physical invocation cannot be silently overwritten.
ALTER TABLE "WorkerRecoveryArtifact" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
