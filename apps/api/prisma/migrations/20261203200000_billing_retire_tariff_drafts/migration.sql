-- Drafts are candidates, never billable authority. Archive them before retiring their storage.
BEGIN;
LOCK TABLE "CustomerModelTariffDraft" IN ACCESS EXCLUSIVE MODE;
INSERT INTO "AuditEvent" (id, "eventType", "correlationId", "resourceId", payload, "createdAt")
SELECT 'legacy-tariff-draft:' || d.id, 'MODEL_PRICING_DRAFT_CREATED',
  'billing-draft-retirement', d.id,
  jsonb_build_object('legacyDraft', (
    SELECT jsonb_object_agg(key, CASE WHEN jsonb_typeof(value)='number'
      THEN to_jsonb(value #>> '{}') ELSE value END)
    FROM jsonb_each(to_jsonb(d))
  )), d."createdAt"
FROM "CustomerModelTariffDraft" d;
-- Existing published snapshots, sourceDraftId identifiers and effective assignments are untouched.
DROP TABLE "CustomerModelTariffDraft";
COMMIT;
