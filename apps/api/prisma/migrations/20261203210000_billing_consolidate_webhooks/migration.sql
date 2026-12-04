-- Consolidate ingress and reconciliation without turning receipt existence into a financial decision.
BEGIN;
LOCK TABLE "SePayWebhookEvent", "PaymentTransaction" IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM "PaymentTransaction" p JOIN "SePayWebhookEvent" e ON e.id=p."webhookEventId" WHERE p.provider<>e.provider OR p."providerTransactionId"<>e."providerTransactionId") THEN
  RAISE EXCEPTION 'Mismatched webhook/payment identity';
 END IF;
 IF EXISTS (SELECT 1 FROM "SePayWebhookEvent" e LEFT JOIN "PaymentTransaction" p ON p.provider=e.provider AND p."providerTransactionId"=e."providerTransactionId"
  WHERE p.id IS NULL AND e."securityAcceptedAt" IS NOT NULL AND NOT(COALESCE(e."sanitizedPayload"->>'amountMinorUnits','') ~ '^\d+$' AND length(e."sanitizedPayload"->>'amountMinorUnits')<=19 AND (CASE WHEN COALESCE(e."sanitizedPayload"->>'amountMinorUnits','') ~ '^\d+$' THEN (e."sanitizedPayload"->>'amountMinorUnits')::numeric ELSE -1 END) BETWEEN 0 AND 9223372036854775807)) THEN
  RAISE EXCEPTION 'Cannot retire accepted webhook without a valid amount';
 END IF;
END $$;
ALTER TABLE "PaymentTransaction" DROP CONSTRAINT IF EXISTS "PaymentTransaction_webhookEventId_fkey";
ALTER TABLE "PaymentTransaction" ADD COLUMN "processingComplete" BOOLEAN NOT NULL DEFAULT true,
 ADD COLUMN "sanitizedPayload" JSONB, ADD COLUMN "integrityHash" TEXT,
 ADD COLUMN "securityAcceptedAt" TIMESTAMP(3), ADD COLUMN "processedAt" TIMESTAMP(3);
-- Every legacy receipt is archived, including unverifiable orphans; no invented amount is used to create financial authority.
INSERT INTO "AuditEvent" (id,"eventType","correlationId","resourceId",payload,"createdAt")
 SELECT 'legacy-sepay-webhook:'||e.id,'SEPAY_WEBHOOK_ARCHIVED','billing-webhook-consolidation',e.id,jsonb_build_object('legacyWebhook',to_jsonb(e)),e."createdAt" FROM "SePayWebhookEvent" e;
UPDATE "PaymentTransaction" p SET "webhookEventId"=e.id,"sanitizedPayload"=e."sanitizedPayload","integrityHash"=e."integrityHash","securityAcceptedAt"=e."securityAcceptedAt","processedAt"=e."processedAt"
 FROM "SePayWebhookEvent" e WHERE p.provider=e.provider AND p."providerTransactionId"=e."providerTransactionId";
-- Pending authenticated work items retain their old webhookEventId, so queued outbox messages still resolve after deployment.
INSERT INTO "PaymentTransaction" (id,provider,"providerTransactionId","amountMinorUnits","webhookEventId","processingComplete","sanitizedPayload","integrityHash","securityAcceptedAt","processedAt","receivedAt","createdAt","updatedAt")
 SELECT 'payment-webhook:'||e.id,e.provider,e."providerTransactionId",(e."sanitizedPayload"->>'amountMinorUnits')::bigint,e.id,false,e."sanitizedPayload",e."integrityHash",e."securityAcceptedAt",e."processedAt",e."receivedAt",e."createdAt",e."createdAt"
 FROM "SePayWebhookEvent" e LEFT JOIN "PaymentTransaction" p ON p.provider=e.provider AND p."providerTransactionId"=e."providerTransactionId"
 WHERE p.id IS NULL AND e."securityAcceptedAt" IS NOT NULL;
DROP TABLE "SePayWebhookEvent";
COMMIT;
