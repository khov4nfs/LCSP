-- Reconciliation is invocation-owned metadata; existing immutable audit history also owns decision replay and archived provider logs.
BEGIN;
LOCK TABLE "BillableInvocationAdmission", "BillingReconciliationCase", "BillingReconciliationDecisionReceipt", "ProviderLogArtifact" IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM "BillingReconciliationCase" c LEFT JOIN "BillableInvocationAdmission" a ON a.id=c."admissionId"
 WHERE a.id IS NULL OR c."invocationId"<>a."invocationId" OR c.provider<>a."resolvedProvider") THEN
  RAISE EXCEPTION 'Cannot migrate unbound reconciliation case';
 END IF;
END $$;
ALTER TABLE "BillableInvocationAdmission" ADD COLUMN "reconciliationCaseId" TEXT,
 ADD COLUMN "reconciliationState" "BillingReconciliationState", ADD COLUMN "reconciliationUpdatedAt" TIMESTAMPTZ(3), ADD COLUMN "reconciliationData" JSONB;
UPDATE "BillableInvocationAdmission" a SET "reconciliationCaseId"=c."caseId", "reconciliationState"=c.state,
 "reconciliationUpdatedAt"=c."updatedAt", "reconciliationData"=to_jsonb(c)
 FROM "BillingReconciliationCase" c WHERE c."admissionId"=a.id;
CREATE UNIQUE INDEX "BillableInvocationAdmission_reconciliationCaseId_key" ON "BillableInvocationAdmission"("reconciliationCaseId");
CREATE INDEX "BillableInvocationAdmission_reconciliationState_reconciliationUpdatedAt_idx" ON "BillableInvocationAdmission"("reconciliationState","reconciliationUpdatedAt");
-- Keep the original response exactly; an old lost response must replay without applying another decision.
INSERT INTO "AuditEvent" (id,"eventType","actorId","resourceId","correlationId",payload,"createdAt")
 SELECT 'billing-recon-decision:'||r."idempotencyKey",'billing.reconciliation.decided',r."decidedBy",r."caseId",'billing-reconciliation-consolidation',
 to_jsonb(r)||jsonb_build_object('legacyDecisionReceipt',to_jsonb(r)),r."createdAt" FROM "BillingReconciliationDecisionReceipt" r;
-- These are historical records only; no artifact is promoted into new release authority.
INSERT INTO "AuditEvent" (id,"eventType","resourceId","correlationId",payload,"createdAt")
 SELECT 'legacy-provider-log:'||p."artifactId",'BILLING_PROVIDER_LOG_ARCHIVED',p."artifactId",'billing-reconciliation-consolidation',
 jsonb_build_object('legacyProviderLogArtifact',to_jsonb(p)),p."ingestedAt" FROM "ProviderLogArtifact" p;
DROP TABLE "BillingReconciliationDecisionReceipt";
DROP TABLE "ProviderLogArtifact";
DROP TABLE "BillingReconciliationCase";
COMMIT;
