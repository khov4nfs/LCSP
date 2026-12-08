-- Why: Shared-wallet billing no longer allocates or withholds credit per assessment.
-- How: Under table locks, reconcile old holds, archive their history on wallets,
-- return held balances without appending another credit, then retire the table.
-- Invariants: A disagreement rolls back the entire migration; unheld wallets and
-- ledger entries are untouched. Numeric history remains exact JSON strings.
BEGIN;
LOCK TABLE "BillingWallet", "CreditLedgerEntry", "BillingReservation", "LlmUsageEvent"
  IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "BillingWallet" w
    LEFT JOIN LATERAL (
      SELECT COALESCE(sum(r."remainingCredits") FILTER (WHERE r.status = 'RESERVED'), 0) AS held
      FROM "BillingReservation" r WHERE r."walletId" = w.id
    ) hold ON true
    LEFT JOIN LATERAL (
      SELECT COALESCE(sum(e."deltaCredits"), 0) AS credits,
        COALESCE(sum(COALESCE(e."deltaMicrocredits", e."deltaCredits" * 1000000)), 0) AS micros
      FROM "CreditLedgerEntry" e WHERE e."walletId" = w.id
    ) ledger ON true
    WHERE (w."reservedCredits" <> 0 OR hold.held <> 0) AND (
      w."reservedCredits" <> hold.held OR hold.held < 0 OR
      w."availableCredits" + w."reservedCredits" <>
        CASE WHEN w."accountingUnitVersion" = 1 THEN ledger.credits
          ELSE trunc(greatest(ledger.micros, 0) / 1000000) END OR
      (w."accountingUnitVersion" = 2 AND w."balanceMicrocredits" <> ledger.micros)
    )
  ) THEN
    RAISE EXCEPTION 'reservation retirement requires matching wallet, hold and ledger';
  END IF;
END $$;

ALTER TABLE "BillingWallet" ADD COLUMN "legacyReservationHistory" JSONB;
UPDATE "BillingWallet" w
SET "legacyReservationHistory" = (
  SELECT jsonb_agg(history.payload ORDER BY history.id)
  FROM (
    SELECT r.id, (
      SELECT jsonb_object_agg(key, CASE WHEN jsonb_typeof(value) = 'number'
        THEN to_jsonb(value #>> '{}') ELSE value END)
      FROM jsonb_each(to_jsonb(r))
    ) AS payload FROM "BillingReservation" r WHERE r."walletId" = w.id
  ) history
), version = version + 1
WHERE EXISTS (SELECT 1 FROM "BillingReservation" r WHERE r."walletId" = w.id);

-- Releasing a hold restores availability, not wealth: no new ledger credit.
UPDATE "BillingWallet" w
SET "availableCredits" = CASE WHEN w."accountingUnitVersion" = 1 THEN ledger.credits
      ELSE trunc(greatest(ledger.micros, 0) / 1000000) END,
    "reservedCredits" = 0, "balanceMicrocredits" = ledger.micros
FROM (
  SELECT "walletId", sum("deltaCredits") AS credits,
    sum(COALESCE("deltaMicrocredits", "deltaCredits" * 1000000)) AS micros
  FROM "CreditLedgerEntry" GROUP BY "walletId"
) ledger
WHERE w.id = ledger."walletId" AND w."reservedCredits" <> 0;

ALTER TABLE "LlmUsageEvent" DROP CONSTRAINT "LlmUsageEvent_reservationId_fkey";
DROP TABLE "BillingReservation";
DROP TYPE IF EXISTS "BillingReservationStatus";
COMMIT;
