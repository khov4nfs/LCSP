-- Draft legal source versions inherit unchanged prepared rules from an earlier source version.
-- A catalog remembers the catalog it was carried from, and a carried result remembers the result it copies.

-- AlterTable
ALTER TABLE "LegalRuleCatalogVersion" ADD COLUMN     "basedOnCatalogVersionId" TEXT;

-- AlterTable
ALTER TABLE "PreparationRuleResult" ADD COLUMN     "carriedForwardFromId" TEXT;

-- CreateIndex
CREATE INDEX "LegalRuleCatalogVersion_basedOnCatalogVersionId_idx" ON "LegalRuleCatalogVersion"("basedOnCatalogVersionId");

-- CreateIndex
CREATE INDEX "PreparationRuleResult_carriedForwardFromId_idx" ON "PreparationRuleResult"("carriedForwardFromId");

-- AddForeignKey
ALTER TABLE "LegalRuleCatalogVersion" ADD CONSTRAINT "LegalRuleCatalogVersion_basedOnCatalogVersionId_fkey" FOREIGN KEY ("basedOnCatalogVersionId") REFERENCES "LegalRuleCatalogVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PreparationRuleResult" ADD CONSTRAINT "PreparationRuleResult_carriedForwardFromId_fkey" FOREIGN KEY ("carriedForwardFromId") REFERENCES "PreparationRuleResult"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
