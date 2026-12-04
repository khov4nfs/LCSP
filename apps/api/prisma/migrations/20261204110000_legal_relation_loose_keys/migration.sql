-- Existing rows keep their exact match keys and have no loose rejection history.
ALTER TABLE "LegalDocumentRelation" ADD COLUMN "looseKey" TEXT;
ALTER TABLE "LegalDocumentRelationDecision" ADD COLUMN "looseKey" TEXT;

-- Keep lookups for prior rejections scoped to the library version.
CREATE INDEX "LegalRelationDecision_loose_idx" ON "LegalDocumentRelationDecision"("legalSourceVersionId", "looseKey");
