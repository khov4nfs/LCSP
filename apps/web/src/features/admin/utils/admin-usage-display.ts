/**
 * Business purpose: Show response time in units an operator can compare at a glance.
 * Business rules:
 * - Missing durations remain unavailable; milliseconds switch to seconds at one second without changing stored timing.
 * Execution flow: 1. Check evidence. 2. Select a readable unit. 3. Apply locale formatting.
 * Failure cases:
 * - Absent or non-finite timing displays a dash instead of a fabricated zero.
 * Side effects:
 * - Pure formatting; no report or invocation mutation.
 */
export function formatUsageLatency(duration: number | null | undefined, locale: string) {
  if (duration == null || !Number.isFinite(duration)) return "—";
  return new Intl.NumberFormat(locale, {
    style: "unit", unit: duration < 1000 ? "millisecond" : "second",
    maximumFractionDigits: duration < 1000 ? 0 : 1,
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
export function formatUsageErrorRate(calls: number, failed: number, locale: string) {
  return calls ? new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format(failed / calls) : "—";
}
