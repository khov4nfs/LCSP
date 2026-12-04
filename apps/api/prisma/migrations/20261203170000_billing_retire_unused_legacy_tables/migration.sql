-- Why: The shared-wallet path no longer reads old pricing snapshots or reservation
-- invocation claims. Preserve linked historical values on their existing parent
-- records before removing the two unused tables; do not alter any wallet balance.
-- How: Store numeric values as JSON strings so bigint/decimal history survives JS
-- readers exactly. Leave unpriced telemetry and unrelated reference metadata intact.
BEGIN;
LOCK TABLE "LlmUsageEvent", "ModelPricingSnapshot", "BillingReservation",
  "BillingReservationInvocationClaim" IN ACCESS EXCLUSIVE MODE;

UPDATE "LlmUsageEvent" AS usage
SET "referenceCostSnapshot" =
  CASE
    WHEN usage."referenceCostSnapshot" IS NULL THEN '{}'::jsonb
    WHEN jsonb_typeof(usage."referenceCostSnapshot") = 'object' THEN usage."referenceCostSnapshot"
    ELSE jsonb_build_object('previousReferenceCostSnapshot', usage."referenceCostSnapshot")
  END || jsonb_build_object('legacyModelPricingSnapshot', (
    SELECT jsonb_object_agg(key, CASE WHEN jsonb_typeof(value) = 'number'
      THEN to_jsonb(value #>> '{}') ELSE value END)
    FROM jsonb_each(to_jsonb(price))
  ))
FROM "ModelPricingSnapshot" AS price
WHERE usage."pricingSnapshotId" = price.id;

-- Temporary compatibility history until reservation retirement; no new table or
-- reservation allocation is introduced. Financial projections remain untouched.
ALTER TABLE "BillingReservation" ADD COLUMN "legacyInvocationClaims" JSONB;
UPDATE "BillingReservation" AS reservation
SET "legacyInvocationClaims" = (
  SELECT jsonb_agg(history.payload ORDER BY history.id)
  FROM (
    SELECT claim.id, (
      SELECT jsonb_object_agg(key, CASE WHEN jsonb_typeof(value) = 'number'
        THEN to_jsonb(value #>> '{}') ELSE value END)
      FROM jsonb_each(to_jsonb(claim))
    ) AS payload
    FROM "BillingReservationInvocationClaim" AS claim
    WHERE claim."reservationId" = reservation.id
  ) AS history
)
WHERE EXISTS (SELECT 1 FROM "BillingReservationInvocationClaim" claim WHERE claim."reservationId" = reservation.id);

ALTER TABLE "LlmUsageEvent" DROP CONSTRAINT "LlmUsageEvent_pricingSnapshotId_fkey";
DROP TABLE "BillingReservationInvocationClaim";
DROP TABLE "ModelPricingSnapshot";
COMMIT;
