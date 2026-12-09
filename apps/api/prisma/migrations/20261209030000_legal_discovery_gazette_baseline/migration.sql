-- Existing installations still need the baseline even if RSS already has a cursor.
ALTER TABLE "LegalDiscoveryJobState" ADD COLUMN "bootstrapCompletedAt" TIMESTAMP(3);
