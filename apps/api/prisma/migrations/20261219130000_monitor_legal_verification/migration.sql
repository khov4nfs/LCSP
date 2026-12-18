-- Keep legal verification stable across independent Git and legal checks.
ALTER TABLE "ComplianceMonitor" ADD COLUMN "legalBaselineUnverifiable" BOOLEAN NOT NULL DEFAULT false;
