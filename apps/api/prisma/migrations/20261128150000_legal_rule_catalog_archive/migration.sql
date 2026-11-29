-- Catalogs that already own immutable preparation history (results, confirmed selections)
-- cannot be hard-deleted, so deleting them archives the row. Archived catalogs must not keep
-- reserving their version name, so uniqueness applies to non-archived catalogs only.
ALTER TABLE "LegalRuleCatalogVersion" ADD COLUMN "deletedAt" TIMESTAMP(3);

DROP INDEX "LegalRuleCatalogVersion_version_key";
CREATE UNIQUE INDEX "LegalRuleCatalogVersion_version_active_key" ON "LegalRuleCatalogVersion"("version") WHERE "deletedAt" IS NULL;
