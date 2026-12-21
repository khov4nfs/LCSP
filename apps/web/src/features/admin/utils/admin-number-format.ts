import {
  AI_PROVIDER_QUOTA_UNITS,
  type AiProviderAccount,
  type Locale,
} from "@lcsp/contracts/shared";

const MICROCREDITS_PER_CENT = BigInt(10000);
const HALF_CENT_MICROCREDITS = BigInt(5000);
const CENTS_PER_CREDIT = BigInt(100);
const MICROCREDITS_PER_CREDIT_NUMBER = 1_000_000;

/**
 * Business purpose: Format Admin integer statistical counts (tokens, calls, totals) without decimal places.
 * Business rules:
 * - Never emit fractional digits on Admin count or token metrics.
 * - Accept `bigint`, integer strings, or finite numbers while preserving 64-bit integer precision.
 * Execution flow:
 * 1. Parse integer strings/bigints with `BigInt`; format finite numbers with `maximumFractionDigits: 0`.
 * 2. Group digits using the active locale's grouping separator.
 * Failure cases:
 * - Non-integer strings reject via `BigInt` when invalid; nullish/non-finite numbers return the unknown marker `"—"`.
 * Side effects:
 * - Pure presentation formatting; never mutates underlying telemetry.
 */
export function formatAdminIntegerStat(
  value: number | bigint | string | null | undefined,
  locale: Locale | string,
): string {
  if (value === null || value === undefined) {
    return "—";
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      return "—";
    }
    return new Intl.NumberFormat(locale, {
      maximumFractionDigits: 0,
    }).format(value);
  }
  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: 0,
  }).format(BigInt(value));
}

/**
 * Business purpose: Format compact chart axis and bar labels for Admin token/usage stats with zero decimal digits.
 * Business rules:
 * - Token and call charts round compact magnitudes to whole units (`maximumFractionDigits: 0`) so partial decimals never clutter axes.
 * Execution flow:
 * 1. Convert `bigint` or numeric input to `Number`.
 * 2. Format with compact notation and `maximumFractionDigits: 0`.
 * Failure cases:
 * - Non-finite numbers fall back to `"—"`.
 * Side effects:
 * - Pure chart label projection.
 */
export function formatAdminCompactStat(
  value: number | bigint,
  locale: Locale | string,
): string {
  const numeric = typeof value === "bigint" ? Number(value) : value;
  if (!Number.isFinite(numeric)) {
    return "—";
  }
  return new Intl.NumberFormat(locale, {
    notation: "compact",
    maximumFractionDigits: 0,
  }).format(numeric);
}

/**
 * Business purpose: Format an Admin ratio (`0..1`) as a whole-number percentage with zero decimal places.
 * Business rules:
 * - Error rates, share breakdowns, and payment success percentages round to the nearest integer percent.
 * Execution flow:
 * 1. Validate finite ratio input.
 * 2. Format using `style: "percent"` and `maximumFractionDigits: 0`.
 * Failure cases:
 * - Non-finite ratios return `"—"`.
 * Side effects:
 * - Pure presentation formatting.
 */
export function formatAdminPercent(
  ratio: number,
  locale: Locale | string,
): string {
  if (!Number.isFinite(ratio)) {
    return "—";
  }
  return new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 0,
  }).format(ratio);
}

/**
 * Business purpose: Format an already-scaled Admin percentage (`0..100`) as a whole integer without fractional digits.
 * Business rules:
 * - Overview and quota percentage numbers round cleanly to integer representation (`96.1` -> `96`).
 * Execution flow:
 * 1. Validate finite percentage input.
 * 2. Format with `maximumFractionDigits: 0`.
 * Failure cases:
 * - Missing or non-finite values return `"—"`.
 * Side effects:
 * - Pure presentation formatting.
 */
export function formatAdminPercentValue(
  percentValue: number | null | undefined,
  locale: Locale | string,
): string {
  if (percentValue === null || percentValue === undefined || !Number.isFinite(percentValue)) {
    return "—";
  }
  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: 0,
  }).format(percentValue);
}

/**
 * Business purpose: Format Admin settled/estimated credit amounts cleanly with exactly 2 decimal places.
 * Business rules:
 * - Round microcredit integer strings/bigints half-away-from-zero to hundredths (`10,000` microcredits = `0.01` credit).
 * - Always render 2 fractional digits (including `.00` / `,00` on exact whole amounts) while preserving exact `BigInt` precision.
 * Execution flow:
 * 1. Parse microcredits into `bigint` and isolate sign.
 * 2. Round absolute microcredits half-up to cent precision (`(abs + 5000n) / 10000n`).
 * 3. Format grouped whole integer via `Intl.NumberFormat(locale)` and append the localized 2-digit fractional part.
 * Failure cases:
 * - Invalid integer strings reject via `BigInt`.
 * Side effects:
 * - Pure display formatting; persisted microcredit totals remain untouched.
 */
export function formatAdminMoneyCredits(
  microcredits: string | bigint,
  locale: Locale | string,
): string {
  // Why: Admin Usage and Model Reconciliation show monetary credit charges/balances that need consistent 2-decimal precision
  // instead of 6-digit microcredit tails or dropped trailing zeros.
  // How: Use BigInt half-away-from-zero rounding to 0.01 credit and stitch localized integer grouping with 2 padded fraction digits.
  // Invariants: Avoids IEEE-754 precision loss on large wallet/usage aggregates and never renders "-0.00".
  const raw = typeof microcredits === "bigint" ? microcredits : BigInt(microcredits);
  const negative = raw < BigInt(0);
  const abs = negative ? -raw : raw;
  const roundedCents = (abs + HALF_CENT_MICROCREDITS) / MICROCREDITS_PER_CENT;
  const whole = roundedCents / CENTS_PER_CREDIT;
  const cents = Number(roundedCents % CENTS_PER_CREDIT);
  const sign = negative && roundedCents > BigInt(0) ? "-" : "";

  const formatter = new Intl.NumberFormat(locale);
  const decimalSeparator =
    formatter.formatToParts(1.1).find((part) => part.type === "decimal")?.value ?? ".";
  return `${sign}${formatter.format(whole)}${decimalSeparator}${String(cents).padStart(2, "0")}`;
}

/**
 * Business purpose: Format compact chart axes and bar tops for Admin credit money metrics with 2 decimal places.
 * Business rules:
 * - Scale microcredits to credits (`1e6`) and format with `minimumFractionDigits: 2, maximumFractionDigits: 2`.
 * Execution flow:
 * 1. Divide `microcredits` by `1_000_000`.
 * 2. Format with compact notation and fixed 2 decimal places.
 * Failure cases:
 * - Returns `"—"` when non-finite.
 * Side effects:
 * - Pure chart label formatting.
 */
export function formatAdminCompactMoneyCredits(
  microcredits: bigint,
  locale: Locale | string,
): string {
  const credits = Number(microcredits) / MICROCREDITS_PER_CREDIT_NUMBER;
  if (!Number.isFinite(credits)) {
    return "—";
  }
  return new Intl.NumberFormat(locale, {
    notation: "compact",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(credits);
}

/**
 * Business purpose: Format Admin VND currency figures consistently with 2 decimal digits.
 * Business rules:
 * - Display VND monetary amounts in Admin Billing and Payment workflows with `minimumFractionDigits: 2, maximumFractionDigits: 2`.
 * - Missing amounts render `"—"`.
 * Execution flow:
 * 1. Parse string amounts via `BigInt` or accept finite `bigint`/`number`.
 * 2. Format using `Intl.NumberFormat` with `style: "currency"`, `currency: "VND"`, and 2 decimal places.
 * Failure cases:
 * - Invalid strings throw through `BigInt`; missing values return `"—"`.
 * Side effects:
 * - Pure presentation formatting.
 */
export function formatAdminMoneyVnd(
  amountVnd: string | bigint | number | null | undefined,
  locale: Locale | string,
): string {
  if (amountVnd === null || amountVnd === undefined) {
    return "—";
  }
  const numericValue =
    typeof amountVnd === "bigint" || typeof amountVnd === "number"
      ? amountVnd
      : BigInt(amountVnd);
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "VND",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(numericValue);
}

/**
 * Business purpose: Format pre-scaled numeric Admin money amounts (e.g. 30-day credit spend) with 2 decimal digits.
 * Business rules:
 * - Always render 2 fractional digits (`minimumFractionDigits: 2, maximumFractionDigits: 2`).
 * Execution flow:
 * 1. Guard finite numeric input.
 * 2. Format via `Intl.NumberFormat(locale)` with fixed 2 decimals.
 * Failure cases:
 * - Missing or non-finite values return `"—"`.
 * Side effects:
 * - Pure presentation formatting.
 */
export function formatAdminDecimalMoney(
  amount: number | null | undefined,
  locale: Locale | string,
): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) {
    return "—";
  }
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

/**
 * Business purpose: Format a provider account's remaining balance/quota according to its declared quota unit.
 * Business rules:
 * - Currency-denominated balances (`CURRENCY_USD`, `CURRENCY_CNY`) format as localized currency with 2–4 decimal places instead of integer `BigInt`.
 * - Integer token/request units keep exact `BigInt` integer formatting without fractional digits.
 * - Missing quota or missing remaining amount returns `null` so callers display the unknown label.
 * Execution flow:
 * 1. Return `null` when `quota` or `quota.remaining` is absent.
 * 2. Dispatch currency units to `Intl.NumberFormat(..., { style: "currency" })`.
 * 3. Format integral units via `BigInt` + `Intl.NumberFormat`.
 * Failure cases:
 * - Non-finite currency strings return `null` rather than throwing or showing `NaN`.
 * Side effects:
 * - Pure presentation formatting; never converts between provider currency and LCSP credits.
 */
export function formatAdminProviderQuotaRemaining(
  quota: AiProviderAccount["quota"] | null | undefined,
  locale: Locale | string,
): string | null {
  if (!quota || quota.remaining == null) {
    return null;
  }
  // Why: DeepSeek /user/balance returns decimal currency strings (e.g. "14.52"), whereas BigInt("14.52") throws SyntaxError.
  // How: Branch on canonical AI_PROVIDER_QUOTA_UNITS so currency units use Intl currency formatting and integer units preserve BigInt precision.
  // Invariants: Never fabricates zero on parse errors and never converts vendor currency into LCSP wallet credits.
  if (
    quota.unit === AI_PROVIDER_QUOTA_UNITS.currencyUsd ||
    quota.unit === AI_PROVIDER_QUOTA_UNITS.currencyCny
  ) {
    const parsed = Number(quota.remaining);
    if (!Number.isFinite(parsed)) {
      return null;
    }
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency:
        quota.unit === AI_PROVIDER_QUOTA_UNITS.currencyUsd ? "USD" : "CNY",
      minimumFractionDigits: 2,
      maximumFractionDigits: 4,
    }).format(parsed);
  }
  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: 0,
  }).format(BigInt(quota.remaining));
}
