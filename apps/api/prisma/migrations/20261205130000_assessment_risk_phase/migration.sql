ALTER TABLE "AssessmentCase" ADD COLUMN "riskAssessmentPhase" JSONB;

-- Compatibility for reports already frozen before this deployment only.
UPDATE "AssessmentCase" AS c SET "riskAssessmentPhase" = '{"state":"LEGACY_FINALIZING"}'::jsonb
FROM "Assessment" AS a WHERE a."id" = c."assessmentId" AND a."lifecycleState" = 'FINALIZING';
