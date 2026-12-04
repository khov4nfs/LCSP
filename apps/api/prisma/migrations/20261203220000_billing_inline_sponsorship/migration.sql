-- Move historical rates to the physical invocation; new sponsored calls pin the shared published tariff.
BEGIN;
LOCK TABLE "PlatformSponsorshipPolicySnapshot", "BillableInvocationAdmission" IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM "BillableInvocationAdmission" a LEFT JOIN "PlatformSponsorshipPolicySnapshot" p ON p.id=a."sponsorshipPolicySnapshotId"
   WHERE a."sponsorshipPolicySnapshotId" IS NOT NULL AND (p.id IS NULL OR p.provider<>a."resolvedProvider" OR p."resolvedModel"<>a."resolvedModel")) THEN
  RAISE EXCEPTION 'Cannot retire unbound sponsorship policy';
 END IF;
END $$;
ALTER TABLE "BillableInvocationAdmission" ADD COLUMN "sponsorshipPolicy" JSONB;
-- Preserve decimal strings before JSON crosses JavaScript's safe-integer boundary; no repricing of historical work.
UPDATE "BillableInvocationAdmission" a SET "sponsorshipPolicy"=to_jsonb(p)||jsonb_build_object(
 'inputMicrocreditsPerMillion',p."inputMicrocreditsPerMillion"::text,
 'outputMicrocreditsPerMillion',p."outputMicrocreditsPerMillion"::text)
 FROM "PlatformSponsorshipPolicySnapshot" p WHERE p.id=a."sponsorshipPolicySnapshotId";
-- Keep unused policy history too, without turning it into admission or creating a new price assignment.
INSERT INTO "AuditEvent" (id,"eventType","correlationId","resourceId",payload,"createdAt")
 SELECT 'legacy-sponsorship:'||p.id,'BILLING_SPONSORSHIP_POLICY_ARCHIVED','billing-sponsorship-consolidation',p.id,
 jsonb_build_object('legacySponsorshipPolicy',to_jsonb(p)||jsonb_build_object(
 'inputMicrocreditsPerMillion',p."inputMicrocreditsPerMillion"::text,
 'outputMicrocreditsPerMillion',p."outputMicrocreditsPerMillion"::text)),p."createdAt"
 FROM "PlatformSponsorshipPolicySnapshot" p;
ALTER TABLE "BillableInvocationAdmission" DROP CONSTRAINT IF EXISTS "BillableInvocationAdmission_sponsorshipPolicySnapshotId_fkey";
DROP TABLE "PlatformSponsorshipPolicySnapshot";
-- Pin history once; ordinary consume/heartbeat/settlement updates remain allowed.
CREATE FUNCTION billing_preserve_inline_sponsorship_pin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW."sponsorshipPolicy" IS DISTINCT FROM OLD."sponsorshipPolicy" OR NEW."sponsorshipPolicySnapshotId" IS DISTINCT FROM OLD."sponsorshipPolicySnapshotId" THEN
  RAISE EXCEPTION 'Admission sponsorship pin is immutable';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER "BillableInvocationAdmission_sponsorship_pin_immutable" BEFORE UPDATE ON "BillableInvocationAdmission"
 FOR EACH ROW EXECUTE FUNCTION billing_preserve_inline_sponsorship_pin();
COMMIT;
