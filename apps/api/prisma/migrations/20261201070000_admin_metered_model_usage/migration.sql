-- Pin the admin funding decision without creating a customer wallet.
ALTER TYPE "AdmissionFundingPrincipal" ADD VALUE 'ADMIN_METERED';

-- The text comparison lets this constraint be installed in the enum migration transaction.
ALTER TABLE "BillableInvocationAdmission"
  ADD CONSTRAINT "BillableInvocationAdmission_admin_metered_check"
  CHECK (
    "fundingPrincipal"::text <> 'ADMIN_METERED'
    OR ("userId" IS NOT NULL AND "walletId" IS NULL AND "debitMode" = 'OFF')
  );

-- Keep confirmed token usage when an admin invocation has no applicable price.
ALTER TABLE "ModelUsageReceipt"
  ALTER COLUMN "calculatedMicrocredits" DROP NOT NULL;
