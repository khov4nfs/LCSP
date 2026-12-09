-- CreateEnum
CREATE TYPE "LegalDiscoverySource" AS ENUM ('CONG_BAO', 'VBPL');

-- CreateEnum
CREATE TYPE "LegalDiscoveryJobKind" AS ENUM ('DISCOVER', 'CHECK_LIBRARY');

-- CreateEnum
CREATE TYPE "LegalDiscoveryCandidateStatus" AS ENUM ('PENDING_REVIEW', 'FILTERED_OUT', 'APPROVED', 'IMPORTED', 'IMPORT_FAILED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "LegalDiscoveryAlertStatus" AS ENUM ('OPEN', 'ACKNOWLEDGED');

-- CreateEnum
CREATE TYPE "LegalDiscoveryAlertReason" AS ENUM ('EFFECT_STATUS_CHANGED', 'CONTENT_CHANGED');

-- CreateTable
CREATE TABLE "LegalDiscoveryCandidate" (
    "id" TEXT NOT NULL,
    "candidateKey" TEXT NOT NULL,
    "status" "LegalDiscoveryCandidateStatus" NOT NULL,
    "title" TEXT NOT NULL,
    "documentNumber" TEXT,
    "documentType" TEXT,
    "issuingBody" TEXT,
    "issuedDate" TEXT,
    "effectiveDate" TEXT,
    "importUrl" TEXT NOT NULL,
    "sourceRefs" JSONB NOT NULL,
    "relevanceScore" DOUBLE PRECISION NOT NULL,
    "matchedReasons" JSONB NOT NULL,
    "failureCode" TEXT,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "importedDocumentRowId" TEXT,
    "targetDraftVersionId" TEXT,
    "discoveredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LegalDiscoveryCandidate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LegalDiscoveryJobState" (
    "id" TEXT NOT NULL,
    "source" "LegalDiscoverySource" NOT NULL,
    "jobKind" "LegalDiscoveryJobKind" NOT NULL,
    "cursor" TEXT,
    "lastSuccessAt" TIMESTAMP(3),
    "lastFailureAt" TIMESTAMP(3),
    "lastFailureCode" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LegalDiscoveryJobState_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LegalDocumentObservation" (
    "documentId" TEXT NOT NULL,
    "source" "LegalDiscoverySource" NOT NULL,
    "effectStatus" TEXT NOT NULL,
    "contentSha256" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LegalDocumentObservation_pkey" PRIMARY KEY ("documentId")
);

-- CreateTable
CREATE TABLE "LegalDocumentUpdateAlert" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "reason" "LegalDiscoveryAlertReason" NOT NULL,
    "status" "LegalDiscoveryAlertStatus" NOT NULL DEFAULT 'OPEN',
    "detail" JSONB NOT NULL,
    "acknowledgedBy" TEXT,
    "acknowledgedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LegalDocumentUpdateAlert_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LegalDiscoveryCandidate_candidateKey_key" ON "LegalDiscoveryCandidate"("candidateKey");

-- CreateIndex
CREATE INDEX "LegalDiscoveryCandidate_status_discoveredAt_idx" ON "LegalDiscoveryCandidate"("status", "discoveredAt");

-- CreateIndex
CREATE UNIQUE INDEX "LegalDiscoveryJobState_source_jobKind_key" ON "LegalDiscoveryJobState"("source", "jobKind");

-- CreateIndex
CREATE INDEX "LegalDocumentUpdateAlert_status_createdAt_idx" ON "LegalDocumentUpdateAlert"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "LegalDocumentUpdateAlert_documentId_fingerprint_key" ON "LegalDocumentUpdateAlert"("documentId", "fingerprint");

