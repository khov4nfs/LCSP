-- AlterTable
ALTER TABLE "LegalDocumentChunk" ADD COLUMN     "recordedLegalStatusSourceRef" TEXT;

-- AlterTable: relation ids are unique per materialization, not globally.
ALTER TABLE "LegalDocumentRelation" DROP CONSTRAINT "LegalDocumentRelation_pkey",
ADD CONSTRAINT "LegalDocumentRelation_pkey" PRIMARY KEY ("id", "materializationId");
