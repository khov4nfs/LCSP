import {
  customerUsageQuerySchema,
  formatMicrocreditsToDecimal,
  PREPAID_BILLING_CONFIG,
} from "@lcsp/contracts/billing";
import type { Locale } from "@lcsp/contracts/shared";

import { CUSTOMER_USAGE_PAGE_SIZE } from "../config/customer-usage.config";

/**
 * Business purpose: Select a fixed inclusive UTC-day window for the customer's usage report.
 * Business rules:
 * - Include today and the preceding days; keep absolute timestamps in the cache key rather than a rolling label.
 * Execution flow:
 * 1. Anchor at today's UTC midnight and validate the requested window with the customer contract.
 * Failure cases:
 * - Invalid dates or periods outside the shared reporting bounds are rejected.
 * Side effects:
 * - Pure query construction; no billing or browser storage mutation.
 */
export function customerUsagePeriod(days = 30, now = new Date()) {
  const today = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  );
  return customerUsageQuerySchema.parse({
    from: new Date(today - (days - 1) * 86400000).toISOString(),
    to: new Date(today + 86400000 - 1).toISOString(),
    page: 1,
    pageSize: CUSTOMER_USAGE_PAGE_SIZE,
  });
}

/**
 * Business purpose: Display provider token counts without losing precision for large receipts.
 * Business rules:
 * - Counts are nonnegative integer strings; missing values remain unknown at the calling surface.
 * Execution flow:
 * 1. Convert the validated integer to BigInt and format it with the selected application locale.
 * Failure cases:
 * - Invalid count strings throw; successful API payloads must pass the shared schema first.
 * Side effects:
 * - Pure localized display formatting.
 */
export function formatUsageCount(value: string | number, locale: Locale) {
  return new Intl.NumberFormat(locale).format(BigInt(value));
}

/**
 * Business purpose: Show a confirmed wallet debit as its exact VND service-value equivalent.
 * Business rules:
 * - The prepaid contract currently defines one credit per VND; preserve all six microcredit decimals without USD conversion or number rounding.
 * Execution flow: 1. Validate the configured parity. 2. Format the integer amount and append its exact localized fraction before the currency symbol.
 * Failure cases:
 * - Unsupported credit/VND parity or invalid amounts reject; callers handle missing settlements separately.
 * Side effects:
 * - Pure display formatting; no price calculation or wallet mutation.
 */
export function formatUsageChargeVnd(value: string, locale: Locale): string {
  if (PREPAID_BILLING_CONFIG.creditUnitsPerVnd !== "1")
    throw new Error("Unsupported credit/VND parity");
  const [whole, fraction] = formatMicrocreditsToDecimal(BigInt(value)).split(
    ".",
  );
  const parts = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: PREPAID_BILLING_CONFIG.currency,
    maximumFractionDigits: 0,
  }).formatToParts(BigInt(whole!));
  const lastInteger = parts.map((part) => part.type).lastIndexOf("integer");
  const decimal = new Intl.NumberFormat(locale)
    .formatToParts(1.1)
    .find((part) => part.type === "decimal")!.value;
  // Keep very large settled amounts and sub-VND charges exact; currency formatting must not silently round to zero.
  return parts
    .map(
      (part, index) =>
        part.value +
        (index === lastInteger && fraction ? decimal + fraction : ""),
    )
    .join("");
}

/**
 * Business purpose: Display usage receipt and refresh timestamps consistently in the active language.
 * Business rules:
 * - Timestamp display uses the browser timezone; reporting-day boundaries remain UTC.
 * Execution flow:
 * 1. Format the validated timestamp with the locale's medium date and short time convention.
 * Failure cases:
 * - Invalid timestamps reject formatting; report timestamps must pass contract validation first.
 * Side effects:
 * - Pure presentation formatting with no storage or request effects.
 */
export function formatUsageDateTime(
  value: string | number,
  locale: Locale,
): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

/**
 * Business purpose: Display settled wallet usage in credits instead of its cash-value equivalent.
 * Business rules:
 * - Preserve all six microcredit decimals and locale grouping without floating point conversion.
 * Execution flow: 1. Convert microcredits to exact decimal credits. 2. Group the integer and localize the fractional separator.
 * Failure cases:
 * - Invalid integer input rejects formatting; absent settlements are handled by the caller.
 * Side effects:
 * - Pure presentation formatting; never mutates wallet balance or pricing.
 */
export function formatUsageCredits(value: string, locale: Locale): string {
  // Formatting the integer as BigInt retains precision even for large wallet charges.
  const [whole, fraction] = formatMicrocreditsToDecimal(BigInt(value)).split(".");
  const formatter = new Intl.NumberFormat(locale);
  const decimal = formatter.formatToParts(1.1).find((part) => part.type === "decimal")!.value;
  return formatter.format(BigInt(whole!)) + (fraction ? decimal + fraction : "");
}
