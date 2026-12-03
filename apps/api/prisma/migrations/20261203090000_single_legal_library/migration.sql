-- Destructive cutover: remove source parents and their deletion receipts. The release assumes
-- a reset environment or an existing library with at most one open draft. Version IDs, labels,
-- historical activation states, document rows, chunks, and downstream pins are preserved.
BEGIN;

-- Fence concurrent inserts during the preflight and schema change. Refuse ambiguous draft
-- ownership before dropping any data instead of choosing a draft or rewriting history.
LOCK TABLE "LegalSourceVersion" IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF (SELECT count(*) FROM "LegalSourceVersion" WHERE "status" = 'DRAFT') > 1 THEN
    RAISE EXCEPTION 'Single legal library migration requires at most one existing DRAFT version';
  END IF;
END;
$$;

-- Keep the current Rule Set lifecycle and identity guards. With no source-deletion authority,
-- the former receipt-scoped exemptions disappear alongside the table they depended on.
CREATE OR REPLACE FUNCTION public.lcsp_compliance_rule_set_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'compliance rule set versions are immutable history and cannot be deleted';
  END IF;

  IF NEW."version" IS DISTINCT FROM OLD."version"
     OR NEW."legalSourceVersionId" IS DISTINCT FROM OLD."legalSourceVersionId"
     OR NEW."preparationRunId" IS DISTINCT FROM OLD."preparationRunId"
     OR NEW."selectedPreparationResults" IS DISTINCT FROM OLD."selectedPreparationResults"
     OR NEW."ruleSetDigest" IS DISTINCT FROM OLD."ruleSetDigest" THEN
    RAISE EXCEPTION 'compliance rule set identity is immutable';
  END IF;
  IF OLD."validationOutcome" IS NOT NULL AND (
       NEW."validationOutcome" IS DISTINCT FROM OLD."validationOutcome"
       OR NEW."validationFailures" IS DISTINCT FROM OLD."validationFailures") THEN
    RAISE EXCEPTION 'compliance rule set validation result is immutable once recorded';
  END IF;
  IF NEW."lifecycleState" <> OLD."lifecycleState" AND NOT (
       (OLD."lifecycleState" = 'BUILDING' AND NEW."lifecycleState" IN ('ACTIVE', 'INVALID'))
    OR (OLD."lifecycleState" = 'ACTIVE' AND NEW."lifecycleState" IN ('SUPERSEDED', 'INVALID'))
    OR (OLD."lifecycleState" = 'SUPERSEDED' AND NEW."lifecycleState" IN ('ACTIVE', 'INVALID'))
  ) THEN
    RAISE EXCEPTION 'illegal compliance rule set lifecycle transition % -> %', OLD."lifecycleState", NEW."lifecycleState";
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.lcsp_compliance_rule_set_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION '% rows are immutable once written', TG_TABLE_NAME;
END;
$function$;

CREATE OR REPLACE FUNCTION public.lcsp_frozen_claim_inventory_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'Frozen claim inventory is immutable; reopen a new revision';
END;
$function$;

CREATE OR REPLACE FUNCTION public.lcsp_review_frontier_frozen()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_TABLE_NAME = 'RuleSetPreparationReviewFrontier' THEN
    IF OLD."frozenAt" IS NOT NULL THEN
      RAISE EXCEPTION 'Frozen review frontier is immutable';
    END IF;
  ELSE
    IF EXISTS (
      SELECT 1
      FROM "RuleSetPreparationReviewFrontier" f
      WHERE f."preparationRunId" = COALESCE(NEW."preparationRunId", OLD."preparationRunId")
        AND f."inventoryRevision" = COALESCE(NEW."inventoryRevision", OLD."inventoryRevision")
        AND f."frozenAt" IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'Frozen review dispositions are immutable';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$function$;

-- Detach the two parent-specific triggers and indexes before removing the relationship.
-- Version content, validation, and downstream pin constraints retain their existing triggers.
DROP TRIGGER "LegalSourceVersion_assign_parent" ON "LegalSourceVersion";
DROP TRIGGER "LegalSourceVersion_archived_guard" ON "LegalSourceVersion";
DROP FUNCTION lcsp_assign_legal_source_parent();
DROP FUNCTION lcsp_guard_archived_source_version();
DROP INDEX "LegalSourceVersion_legalSourceId_createdAt_idx";
DROP INDEX "LegalSourceVersion_single_draft_per_source_key";
ALTER TABLE "LegalSourceVersion" DROP COLUMN "legalSourceId";
DROP TABLE "LegalSource";
DROP TABLE "LegalSourceDeletionReceipt";
DROP TYPE "LegalSourceDeletionReasonCode";

-- Every DRAFT row has the same indexed value. Historical states are excluded from the index.
CREATE UNIQUE INDEX "LegalSourceVersion_single_draft_key"
  ON "LegalSourceVersion" ((true)) WHERE "status" = 'DRAFT';

COMMIT;
