import type { Locale } from "@lcsp/contracts/shared";
import {
  formatAdminMoneyCredits,
  formatAdminPercent,
} from "./admin-number-format";

/**
 * Business purpose: Show response time in units an operator can compare at a glance.
 * Business rules:
 * - Missing durations remain unavailable; milliseconds switch to seconds at one second without changing stored timing.
 * - Admin statistical metrics display whole integer values (`maximumFractionDigits: 0`) with zero decimal places.
 * Execution flow: 1. Check evidence. 2. Select a readable unit. 3. Apply locale integer formatting.
 * Failure cases:
 * - Absent or non-finite timing displays a dash instead of a fabricated zero.
 * Side effects:
 * - Pure formatting; no report or invocation mutation.
 */
export function formatUsageLatency(
  duration: number | null | undefined,
  locale: string,
) {
  if (duration == null || !Number.isFinite(duration)) return "—";
  // Why: Admin statistical metrics exclude fractional digits even when durations scale from ms to seconds.
  // How: Set maximumFractionDigits: 0 across both millisecond and second units.
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: duration < 1000 ? "millisecond" : "second",
    maximumFractionDigits: 0,
  }).format(duration < 1000 ? duration : duration / 1000);
}

/**
 * Business purpose: Compare failed provider attempts without mistaking an empty period for perfect reliability.
 * Business rules:
 * - The denominator is all recorded calls in the selected scope; an empty scope has no error rate.
 * Execution flow: 1. Check the call count. 2. Divide recorded failures by calls. 3. Format as a percentage.
 * Failure cases:
 * - With no calls, return unavailable rather than an invented zero-percent success claim.
 * Side effects:
 * - Pure formatting; never changes attempt statuses or retries.
 */
export function formatUsageErrorRate(
  calls: number,
  failed: number,
  locale: string,
) {
  if (!calls) return "—";
  // Why: Sub-percent failure rates (e.g. 8/2014 = 0.4%) must remain visible instead of rounding to 0%.
  return new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 1,
  }).format(failed / calls);
}

/**
 * Business purpose: Make peak credit amounts readable without changing the exact settlement value.
 * Business rules:
 * - Round nonnegative display amounts to two decimal places using BigInt integer arithmetic; persisted microcredits remain untouched.
 * Execution flow: 1. Round the display copy to one hundredth of a credit with fixed 2-decimal output.
 * Failure cases:
 * - Invalid integer strings reject formatting; negative usage amounts are not valid peak inputs.
 * Side effects:
 * - Pure presentation only; does not modify billing totals or receipts.
 */
export function formatUsagePeakCredits(value: bigint, locale: Locale): string {
  return formatAdminMoneyCredits(value, locale);
}
