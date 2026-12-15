-- Freeze evaluation time and its legal projection on each immutable audit member. Existing requests remain unknown.
ALTER TABLE "AssessmentRuleAuditRequest"
  ADD COLUMN "legalEvaluationAt" TIMESTAMPTZ(3);

ALTER TABLE "AssessmentRuleAuditItem"
  ADD COLUMN "legalDependencyDigest" TEXT,
  ADD COLUMN "legalDependencyManifest" JSONB;
