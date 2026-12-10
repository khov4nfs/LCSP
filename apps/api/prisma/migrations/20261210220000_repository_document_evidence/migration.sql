-- Add a distinct document evidence kind; existing evidence is unchanged.
ALTER TYPE "AssessmentEvidenceType" ADD VALUE IF NOT EXISTS 'REPOSITORY_DOCUMENT';
