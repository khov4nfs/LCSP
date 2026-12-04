-- Keep runtime history on its existing owner; never manufacture admissions for orphan records.
BEGIN;
LOCK TABLE "RunSafetyBudget", "RunSafetyAttempt", "ModelOutputEvaluation", "RuleSetPreparationRun", "BillableInvocationAdmission" IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "RunSafetyBudget" b LEFT JOIN "RuleSetPreparationRun" r ON r.id=b."runId" WHERE r.id IS NULL)
    OR EXISTS (SELECT 1 FROM "RunSafetyAttempt" t LEFT JOIN "RunSafetyBudget" b ON b."runId"=t."runId" WHERE b."runId" IS NULL)
    OR EXISTS (SELECT 1 FROM "ModelOutputEvaluation" e LEFT JOIN "BillableInvocationAdmission" a
      ON a.id=e."admissionId" OR (e."admissionId" IS NULL AND a."invocationId"=e."invocationId") WHERE a.id IS NULL OR a."invocationId"<>e."invocationId") THEN
    RAISE EXCEPTION 'Cannot retire unbound runtime history';
  END IF;
END $$;
ALTER TABLE "RuleSetPreparationRun" ADD COLUMN "runSafetyState" JSONB;
ALTER TABLE "BillableInvocationAdmission" ADD COLUMN "outputEvaluation" JSONB;
UPDATE "RuleSetPreparationRun" r SET "runSafetyState" = to_jsonb(b) || jsonb_build_object('attempts', COALESCE((
  SELECT jsonb_agg(to_jsonb(t) || jsonb_build_object('inputExposure',t."inputExposure"::text,'outputExposure',t."outputExposure"::text) ORDER BY t."attemptId")
  FROM "RunSafetyAttempt" t WHERE t."runId"=b."runId"
), '[]'::jsonb)) FROM "RunSafetyBudget" b WHERE b."runId"=r.id;
UPDATE "BillableInvocationAdmission" a SET "outputEvaluation" = to_jsonb(e)
  FROM "ModelOutputEvaluation" e WHERE a.id=e."admissionId" OR (e."admissionId" IS NULL AND a."invocationId"=e."invocationId");
-- Drop only after every stored record has an owner and exact bigint exposure was serialized as text.
DROP TABLE "RunSafetyAttempt";
DROP TABLE "RunSafetyBudget";
DROP TABLE "ModelOutputEvaluation";
COMMIT;
