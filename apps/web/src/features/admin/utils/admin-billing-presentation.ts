import { resolveAppMessage } from "@/lib/i18n";
import { getAppLocaleSnapshot } from "@/lib/locale";
import { formatAdminPercent } from "./admin-number-format";

/**
 * Business purpose: Display order credit units without implying a currency amount or completed wallet credit.
 * Business rules:
 * - Preserve exact integer credit units, including zero; missing values remain unknown.
 * Execution flow:
 * 1. Format the recorded integer using the active locale without a currency symbol.
 * Failure cases:
 * - Missing units display the shared unknown-value marker; malformed values are rejected by the API schema.
 * Side effects:
 * - Pure presentation; no money conversion or wallet mutation.
 */
export function formatBillingCredits(value: string | null | undefined): string {
  // Credit units are independent of the payment's VND amount, even when their numeric values coincide.
  return value == null
    ? "—"
    : new Intl.NumberFormat(getAppLocaleSnapshot()).format(BigInt(value));
}

/**
 * Business purpose: Show the recorded payment receipt time consistently for Admin comparison.
 * Business rules:
 * - All payment times are displayed in UTC, independently of the browser's timezone.
 * Execution flow:
 * 1. Parse the validated API timestamp and format date and time in the active locale.
 * Failure cases:
 * - Invalid timestamps remain unknown instead of showing a misleading date.
 * Side effects:
 * - Pure presentation with no changes to payment state.
 */
export function formatBillingReceivedAt(value: string): string {
  // An explicit timezone keeps the visible date aligned with the server's reporting window.
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : new Intl.DateTimeFormat(getAppLocaleSnapshot(), {
        dateStyle: "short",
        timeStyle: "short",
        timeZone: "UTC",
      }).format(date);
}

/**
 * Business purpose: Label the receipt-time column with its timezone for payment investigation.
 * Business rules:
 * - UTC belongs in the label so localized date text never implies the browser timezone.
 * Execution flow:
 * 1. Resolve the dedicated translated column label.
 * Failure cases:
 * - Translation completeness is enforced by the shared message contract.
 * Side effects:
 * - Read-only message lookup.
 */
export function billingReceivedLabel(): string {
  return resolveAppMessage("pages.admin.billing.columns.receivedUtc");
}

/**
 * Business purpose: Display a measured successful-payment percentage without confusing an empty cohort with failure.
 * Business rules:
 * - A known zero numerator is zero percent only when there are processed attempts; absent evidence stays unknown.
 * Execution flow:
 * 1. Validate the optional cohort counts and format their ratio in the active locale.
 * Failure cases:
 * - Empty, missing or inconsistent cohorts display a dash instead of a fabricated percentage.
 * Side effects:
 * - Pure presentation; no price calculation or financial mutation.
 */
export function billingPaymentSuccessRate(
  successful: number | undefined,
  processed: number | undefined,
): string {
  if (
    successful === undefined ||
    processed === undefined ||
    processed === 0 ||
    successful < 0 ||
    successful > processed
  )
    return "—";
  // Admin payment success percentages display whole integer percent values with zero fractional digits.
  return formatAdminPercent(successful / processed, getAppLocaleSnapshot());
}
