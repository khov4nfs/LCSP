-- Existing monitors continue polling until the owner configures a signed webhook.
ALTER TABLE "ComplianceMonitor" ADD COLUMN "webhookSecretCiphertext" TEXT;
