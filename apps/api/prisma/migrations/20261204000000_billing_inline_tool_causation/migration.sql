-- Tool origins are identifier-only invocation evidence, not expiring ciphertext or a second settlement record.
BEGIN;
LOCK TABLE "BillableInvocationAdmission", "WorkerToolCallCausation" IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM "WorkerToolCallCausation" c LEFT JOIN "BillableInvocationAdmission" a ON a.id=c."admissionId"
 WHERE a.id IS NULL OR c."invocationId"<>a."invocationId" OR c."runId"<>a."runId") THEN
  RAISE EXCEPTION 'Cannot migrate unbound tool-call causation';
 END IF;
END $$;
ALTER TABLE "BillableInvocationAdmission" ADD COLUMN "emittedToolCallIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
-- One invocation owns its complete stable ID set; reused provider IDs on other invocations stay separate and ambiguous.
UPDATE "BillableInvocationAdmission" a SET "emittedToolCallIds"=origin.ids
 FROM (SELECT "admissionId",array_agg(DISTINCT "toolCallId" ORDER BY "toolCallId") AS ids FROM "WorkerToolCallCausation" GROUP BY "admissionId") origin
 WHERE origin."admissionId"=a.id;
-- Archive original row identities before retirement without turning history into new billing authority.
INSERT INTO "AuditEvent" (id,"eventType","resourceId","correlationId",payload,"createdAt")
 SELECT 'legacy-tool-causation:'||c."admissionId",'BILLING_TOOL_CAUSATION_ARCHIVED',c."admissionId",'billing-tool-causation-consolidation',
 jsonb_build_object('legacyToolCallCausation',jsonb_agg(to_jsonb(c) ORDER BY c.id)),CURRENT_TIMESTAMP
 FROM "WorkerToolCallCausation" c GROUP BY c."admissionId";
CREATE INDEX "BillableInvocationAdmission_runId_idx" ON "BillableInvocationAdmission"("runId");
CREATE INDEX "BillableInvocationAdmission_emittedToolCallIds_idx" ON "BillableInvocationAdmission" USING GIN ("emittedToolCallIds");
DROP TABLE "WorkerToolCallCausation";
COMMIT;
