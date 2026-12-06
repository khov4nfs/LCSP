import { billingNavigationSchema } from "../schemas/admin-billing.schema";
import type { BillingNavigation } from "../types/admin-billing-navigation.types";

/**
 * Business purpose: Restore a shareable Admin report view without trusting raw URL values.
 * Business rules:
 * - Invalid fields fall back individually; search is trimmed and bounded, page is a positive safe integer.
 * Execution flow:
 * 1. Parse the query string through the feature-local navigation schema.
 * Failure cases:
 * - Invalid bookmarks restore usable defaults rather than sending malformed API queries.
 * Side effects:
 * - Pure parsing with no authorization or data mutations.
 */
export function parseBillingNavigation(search: string): BillingNavigation {
  return billingNavigationSchema.parse(
    Object.fromEntries(new URLSearchParams(search)),
  );
}

/**
 * Business purpose: Persist the exact validated report selection for reload and browser history.
 * Business rules:
 * - Preserve unrelated URL fields; omit defaults to keep links concise.
 * Execution flow:
 * 1. Compare each validated field with its default and set or remove the corresponding parameter.
 * Failure cases:
 * - Invalid state is normalized by the same parser before serialization.
 * Side effects:
 * - Pure query-string construction.
 */
export function billingNavigationParams(
  state: BillingNavigation,
  original = "",
): string {
  const params = new URLSearchParams(original);
  const defaults = parseBillingNavigation("");
  for (const key of Object.keys(defaults) as Array<keyof BillingNavigation>) {
    if (state[key] === defaults[key]) params.delete(key);
    else params.set(key, String(state[key]));
  }
  return params.toString();
}

/**
 * Business purpose: Export external payment and customer strings as inert spreadsheet cell text.
 * Business rules:
 * - Quote CSV delimiters and neutralize leading formula operators or control whitespace.
 * Execution flow:
 * 1. Prefix unsafe spreadsheet text with an apostrophe.
 * 2. Escape embedded quotes and wrap the cell.
 * Failure cases:
 * - Empty cells remain empty; content is never evaluated or executed.
 * Side effects:
 * - Pure serialization; no financial writes.
 */
export function escapeBillingCsvValue(value: string): string {
  // CSV quoting alone does not prevent evaluation; include Unicode whitespace that spreadsheets may ignore.
  const safe = /^[\s\u0000-\u0020]*[=+\-@]|^[\t\r\n]/u.test(value)
    ? `'${value}`
    : value;
  return `"${safe.replaceAll('"', '""')}"`;
}
