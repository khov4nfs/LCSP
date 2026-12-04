-- CreateEnum
CREATE TYPE "LegalRelationKind" AS ENUM ('LEGAL_BASIS', 'IMPLEMENTS', 'AMENDS', 'REPEALS', 'REPLACES', 'CITES');

-- CreateEnum
CREATE TYPE "LegalRelationGranularity" AS ENUM ('PROVISION', 'PHRASE');

-- CreateEnum
CREATE TYPE "LegalRelationReviewState" AS ENUM ('SUGGESTED', 'CONFIRMED', 'REJECTED');

-- AlterTable
ALTER TABLE "LegalDocumentChunk" ADD COLUMN     "legalEffectRelationId" TEXT,
ADD COLUMN     "recordedLegalEffectStatus" "LegalEffectStatus";

-- CreateTable
CREATE TABLE "LegalDocumentRelation" (
    "id" TEXT NOT NULL,
    "materializationId" TEXT NOT NULL,
    "legalSourceVersionId" TEXT NOT NULL,
    "referenceId" TEXT,
    "kind" "LegalRelationKind" NOT NULL,
    "granularity" "LegalRelationGranularity",
    "fromNodeId" TEXT NOT NULL,
    "toNodeId" TEXT,
    "fromDocumentId" TEXT NOT NULL,
    "toDocumentId" TEXT,
    "targetText" TEXT NOT NULL,
    "evidenceText" TEXT NOT NULL,
    "evidenceSha256" TEXT NOT NULL,
    "matchKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LegalDocumentRelation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LegalDocumentRelationDecision" (
    "legalSourceVersionId" TEXT NOT NULL,
    "matchKey" TEXT NOT NULL,
    "decision" "LegalRelationReviewState" NOT NULL,
    "decidedBy" TEXT NOT NULL,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LegalDocumentRelationDecision_pkey" PRIMARY KEY ("legalSourceVersionId","matchKey")
);

-- CreateIndex
CREATE INDEX "LegalRelation_match_idx" ON "LegalDocumentRelation"("legalSourceVersionId", "matchKey");

-- CreateIndex
CREATE INDEX "LegalRelation_from_idx" ON "LegalDocumentRelation"("materializationId", "fromDocumentId");

-- CreateIndex
CREATE INDEX "LegalRelation_to_idx" ON "LegalDocumentRelation"("materializationId", "toDocumentId");

-- AddForeignKey
ALTER TABLE "LegalDocumentRelation" ADD CONSTRAINT "LegalDocumentRelation_materializationId_legalSourceVersion_fkey" FOREIGN KEY ("materializationId", "legalSourceVersionId") REFERENCES "LegalDocumentMaterialization"("id", "legalSourceVersionId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "LegalDocumentRelationDecision" ADD CONSTRAINT "LegalDocumentRelationDecision_legalSourceVersionId_fkey" FOREIGN KEY ("legalSourceVersionId") REFERENCES "LegalSourceVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;
