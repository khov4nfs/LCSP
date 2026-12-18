-- The worker downloads the base and target commit archives through an analysis-scoped endpoint that leases the
-- owner's repository connection. Additive only: two nullable columns, no existing data changes.
ALTER TABLE "CodeImpactAnalysis" ADD COLUMN "connectionId" TEXT;
ALTER TABLE "CodeImpactAnalysis" ADD COLUMN "repositoryFullName" TEXT;
