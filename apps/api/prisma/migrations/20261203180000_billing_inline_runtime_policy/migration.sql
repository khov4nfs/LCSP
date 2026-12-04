-- Why: Routing metadata describes an invocation and does not need a separate table.
-- How: Copy the exact effective identity onto each usage before dropping its FK/table.
-- Invariants: No admission, receipt or charge is synthesized; unknown policy stays null.
-- Prisma's timestamp-without-time-zone effectiveAt values represent UTC, so format
-- them directly instead of shifting through the session timezone.
BEGIN;
LOCK TABLE "LlmUsageEvent", "RuntimeModelPolicySnapshot" IN ACCESS EXCLUSIVE MODE;
ALTER TABLE "LlmUsageEvent" ADD COLUMN "effectiveRuntimeModel" JSONB;
UPDATE "LlmUsageEvent" usage SET "effectiveRuntimeModel" = jsonb_build_object(
  'provider', policy.provider, 'model', policy.model,
  'policyVersion', policy."policyVersion",
  'effectiveAt', to_char(policy."effectiveAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
)
FROM "RuntimeModelPolicySnapshot" policy
WHERE usage."runtimePolicySnapshotId" = policy.id;
ALTER TABLE "LlmUsageEvent" DROP CONSTRAINT "LlmUsageEvent_runtimePolicySnapshotId_fkey";
ALTER TABLE "LlmUsageEvent" DROP COLUMN "runtimePolicySnapshotId";
DROP TABLE "RuntimeModelPolicySnapshot";
-- Preserve lookup performance for the role/version consistency check without a table.
CREATE INDEX "LlmUsageEvent_runtimePolicyLookup" ON "LlmUsageEvent"
  ("agentRole", ("effectiveRuntimeModel"->>'policyVersion'))
  WHERE "effectiveRuntimeModel" IS NOT NULL;
COMMIT;
