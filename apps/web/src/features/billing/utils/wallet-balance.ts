import {
  BILLING_ERROR_CODES,
  type BillingWalletView,
} from "@lcsp/contracts/billing";

import { ApiRequestError } from "@/lib/api/api-request";

/**
 * Business purpose: Determine on the client whether a customer wallet has spendable credit/token balance.
 *
 * Business rules:
 * - Uses authoritative server `hasSpendableBalance` when provided (preserving fractional v2 microcredit solvency).
 * - Falls back to `BigInt(availableCredits) > 0n` for older/minimal wallet fixtures without `hasSpendableBalance`.
 *
 * Execution flow:
 * 1. Return false when wallet data is absent.
 * 2. Return explicit `hasSpendableBalance` if boolean, otherwise parse integer `availableCredits` safely as `bigint`.
 *
 * Failure cases:
 * - Malformed integer strings fail closed (`false`) instead of throwing.
 *
 * Side effects:
 * - Pure read-only predicate; performs no network requests or state mutations.
 */
export function hasSpendableWalletBalance(
  wallet: BillingWalletView | undefined,
): boolean {
  if (!wallet) return false;
  if (typeof wallet.hasSpendableBalance === "boolean") {
    return wallet.hasSpendableBalance;
  }
  try {
    return BigInt(wallet.availableCredits) > BigInt(0);
  } catch {
    return false;
  }
}

/**
 * Business purpose: Identify HTTP 402 PAYMENT_REQUIRED rejections from shared `ApiRequestError` responses.
 *
 * Business rules:
 * - Matches only explicit `BILLING_ERROR_CODES.paymentRequired` problem codes.
 *
 * Execution flow:
 * 1. Check whether `error` is an `ApiRequestError` carrying `BILLING_ERROR_CODES.paymentRequired`.
 *
 * Failure cases:
 * - Non-API errors and unrelated problem codes return false.
 *
 * Side effects:
 * - Pure type/problem predicate.
 */
export function isPaymentRequiredProblem(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    error.problemCode === BILLING_ERROR_CODES.paymentRequired
  );
}
