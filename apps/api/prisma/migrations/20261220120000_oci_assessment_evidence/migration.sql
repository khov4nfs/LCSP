-- Keep verified image observations distinct from repository files and human answers.
ALTER TYPE "AssessmentEvidenceType" ADD VALUE IF NOT EXISTS 'OCI_ARTIFACT';
