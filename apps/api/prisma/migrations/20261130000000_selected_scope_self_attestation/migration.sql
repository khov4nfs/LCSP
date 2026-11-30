-- Why: An Admin importing reviewed Assessment Rules may confirm them personally instead of waiting for a second reviewer.
-- How: Each authorization records how it was approved; only SELF_ATTESTED rows may share submitter and approver.
-- Invariant: Existing rows and the normal review flow stay INDEPENDENT_REVIEW and still require a different approver.
CREATE TYPE "PreparationScopeAttestation" AS ENUM ('INDEPENDENT_REVIEW', 'SELF_ATTESTED');
ALTER TABLE "SelectedRuleScopeAuthorization"
  ADD COLUMN "attestation" "PreparationScopeAttestation" NOT NULL DEFAULT 'INDEPENDENT_REVIEW';
ALTER TABLE "SelectedRuleScopeAuthorization" DROP CONSTRAINT "SelectedRuleScopeAuthorization_approval_check";
ALTER TABLE "SelectedRuleScopeAuthorization" ADD CONSTRAINT "SelectedRuleScopeAuthorization_approval_check" CHECK (
  ("state" = 'APPROVED' AND "approvedBy" IS NOT NULL AND "approvedAt" IS NOT NULL
    AND ("attestation" = 'SELF_ATTESTED' OR "approvedBy" <> "submittedBy"))
  OR ("state" <> 'APPROVED' AND "approvedBy" IS NULL AND "approvedAt" IS NULL)
);
