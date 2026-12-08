import {
  BILLING_ADMIN_PERIODS,
  BILLING_ADMIN_PAYMENT_FILTERS,
  BILLING_ADMIN_ATTENTION_STATUSES,
  type BillingAdminPeriod,
  type BillingAdminPaymentFilter,
} from "@lcsp/contracts/billing";
import type { Prisma } from "@prisma/client";

/**
 * Business purpose: Align dashboard totals, daily chart and exported payments to one UTC calendar window.
 * Business rules:
 * - Rolling periods include today plus the preceding N minus one UTC dates; MTD begins at UTC month start.
 * Execution flow:
 * 1. Normalize the supplied server clock to UTC midnight.
 * 2. Move to month start or the selected period's first included date.
 * Failure cases:
 * - Input period and clock are validated by the caller; no browser timezone participates.
 * Side effects:
 * - Pure date calculation; does not modify the supplied clock.
 */
export function billingAdminPeriodStart(
  now: Date,
  period: BillingAdminPeriod,
): Date {
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  if (period === BILLING_ADMIN_PERIODS.mtd) start.setUTCDate(1);
  else
    start.setUTCDate(
      start.getUTCDate() -
        (period === BILLING_ADMIN_PERIODS.d7
          ? 6
          : period === BILLING_ADMIN_PERIODS.d90
            ? 89
            : 29),
    );
  return start;
}

/**
 * Business purpose: Translate Admin list and export filters into the same persisted payment-status scope.
 * Business rules:
 * - Needs attention includes unmatched, amount mismatch and needs review; it is not a stored payment status.
 * Execution flow:
 * 1. Return the canonical pending-state group, an exact status, or an unfiltered scope.
 * Failure cases:
 * - Invalid filter values are rejected by the shared query schema before persistence access.
 * Side effects:
 * - Pure persistence-filter mapping; no financial mutations.
 */
export function billingAdminPaymentStatusWhere(
  status: BillingAdminPaymentFilter,
): Prisma.PaymentTransactionWhereInput["reconciliationStatus"] {
  return status === BILLING_ADMIN_PAYMENT_FILTERS.needsAttention
    ? { in: [...BILLING_ADMIN_ATTENTION_STATUSES] }
    : status === BILLING_ADMIN_PAYMENT_FILTERS.all
      ? undefined
      : status;
}

/**
 * Business purpose: Find payments by recorded account identity or payment reference across all report pages.
 * Business rules:
 * - Search is Admin-only at the controller boundary, bounded by the shared DTO and parameterized through Prisma.
 * - Follow both the linked order owner and direct payment owner; never search webhook secrets or raw payloads.
 * Execution flow:
 * 1. Trim the optional search term.
 * 2. Return case-insensitive account and reference predicates or an unfiltered scope.
 * Failure cases:
 * - Empty search adds no constraint; invalid oversized input is rejected before persistence access.
 * Side effects:
 * - Pure query construction; no state changes.
 */
export function billingAdminSearchWhere(
  search?: string,
): Prisma.PaymentTransactionWhereInput {
  const term = search?.trim();
  if (!term) return {};
  return {
    OR: [
      { providerTransactionId: { contains: term, mode: "insensitive" } },
      {
        billingOrder: { paymentCode: { contains: term, mode: "insensitive" } },
      },
      {
        user: {
          OR: [
            { email: { contains: term, mode: "insensitive" } },
            { displayName: { contains: term, mode: "insensitive" } },
          ],
        },
      },
      {
        billingOrder: {
          user: {
            OR: [
              { email: { contains: term, mode: "insensitive" } },
              { displayName: { contains: term, mode: "insensitive" } },
            ],
          },
        },
      },
    ],
  };
}
