import { AUTH_ACCOUNT_STATUSES, AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { BILLING_ERROR_CODES } from "@lcsp/contracts/billing";
import { HttpStatus } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import { problemException } from "../http/filters/error.factory.js";

export type SpendableBalanceWalletSnapshot = {
  availableCredits: bigint;
  balanceMicrocredits?: bigint | null;
  accountingUnitVersion?: number;
};

/**
 * Business purpose: Determine whether a wallet snapshot holds positive spendable credit under its active accounting unit.
 *
 * Business rules:
 * - Version 2 wallets are authoritative on `balanceMicrocredits > 0n` so positive fractional credits remain spendable.
 * - Version 1 wallets are authoritative on legacy whole-credit `availableCredits > 0n`.
 * - Missing wallets or unrecognized accounting versions are treated as having zero spendable balance.
 *
 * Execution flow:
 * 1. Return false when no wallet record exists.
 * 2. Evaluate positive balance according to `accountingUnitVersion` (defaulting to version 1 when omitted).
 *
 * Failure cases:
 * - Non-positive balances and unknown versions return false without throwing.
 *
 * Side effects:
 * - Pure read-only predicate; performs no persistence or wallet mutation.
 */
export function walletHasSpendableBalance(
  wallet: SpendableBalanceWalletSnapshot | null | undefined,
): boolean {
  if (!wallet) return false;
  const unitVersion = wallet.accountingUnitVersion ?? 1;
  if (unitVersion === 2) {
    return (wallet.balanceMicrocredits ?? 0n) > 0n;
  }
  if (unitVersion === 1) {
    return wallet.availableCredits > 0n;
  }
  return false;
}

/**
 * Business purpose: Fail closed with HTTP 402 PAYMENT_REQUIRED before queueing billable discovery or rule-audit work for an empty customer wallet.
 *
 * Business rules:
 * - Active administrator accounts are platform-metered and never blocked by customer wallet balance.
 * - Customer owners must have positive spendable balance in their shared wallet; missing or zero-balance wallets reject atomically.
 *
 * Execution flow:
 * 1. Resolve the owner's role and access status (using the caller's snapshot or loading from DB).
 * 2. Bypass wallet balance check only when the owner is an active administrator.
 * 3. Read the owner's `BillingWallet` inside the caller transaction and throw 402 PAYMENT_REQUIRED if empty.
 *
 * Failure cases:
 * - Throws `HttpStatus.PAYMENT_REQUIRED` with `BILLING_ERROR_CODES.paymentRequired` when spendable balance is absent.
 *
 * Side effects:
 * - Read-only query inside the caller's existing transaction; does not reserve or debit funds.
 */
export async function assertOwnerHasSpendableBillingBalanceInTx(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    correlationId: string;
    owner?: { role: string; accessStatus: string } | null;
  },
): Promise<void> {
  // Why: Active admins run under ADMIN_METERED attribution, while customers require prepaid wallet funds before enqueueing billable work.
  // How: Check owner privilege first, then validate spendable balance on the owner's shared BillingWallet inside the transaction.
  // Invariant: Emits canonical 402 PAYMENT_REQUIRED without mutating wallet state or creating outbox commands.
  const owner =
    input.owner ??
    (await tx.user.findUnique({
      where: { id: input.ownerId },
      select: { role: true, accessStatus: true },
    }));
  const isActiveAdmin =
    owner?.role === AUTH_USER_ROLES.admin &&
    owner?.accessStatus === AUTH_ACCOUNT_STATUSES.active;
  if (isActiveAdmin) {
    return;
  }

  const wallet = await tx.billingWallet.findUnique({
    where: { userId: input.ownerId },
    select: {
      availableCredits: true,
      balanceMicrocredits: true,
      accountingUnitVersion: true,
    },
  });
  if (!walletHasSpendableBalance(wallet)) {
    throw problemException(
      BILLING_ERROR_CODES.paymentRequired,
      input.correlationId,
      { status: HttpStatus.PAYMENT_REQUIRED },
    );
  }
}
