import type { ModelPricingCoverageRow } from "@lcsp/contracts/billing";
import type { Locale } from "@lcsp/contracts/shared";
import { resolveAppMessage } from "@/lib/i18n";
import { formatMicrocreditRate } from "../../utils/admin-pricing-format";

export function PricingModelIdentity({
  row,
}: {
  row: ModelPricingCoverageRow;
}) {
  // Provider is secondary provenance; exact model identity remains readable even when the ID is long.
  return (
    <div className="min-w-0 space-y-1">
      <div className="break-all text-sm font-semibold text-foreground">
        {row.resolvedModel}
      </div>
      <div className="text-xs text-muted-foreground">{row.provider}</div>
    </div>
  );
}

/**
 * Business purpose: Present exact customer rates in the credits unit an Admin enters in the price form.
 * Business rules: Never convert through Number; missing coverage must not appear as a zero price.
 * Execution flow: 1. Detect missing rates. 2. Format the canonical BigInt decimal. 3. Show credits per million tokens.
 * Failure cases: Missing rates render the translated unavailable marker; invalid integer data fails in the existing formatter.
 * Side effects: Pure display; does not change tariff math or persisted prices.
 */
export function PricingRate({
  microcredits,
  locale,
}: {
  microcredits: string | null;
  locale: Locale;
}) {
  // The working unit comes first; raw microcredit precision remains available in the existing detail dialog.
  if (microcredits === null)
    return (
      <span className="text-sm text-muted-foreground">
        {resolveAppMessage("pages.admin.pricing.labels.coverageGap")}
      </span>
    );
  const rate = formatMicrocreditRate(microcredits, locale);
  return (
    <div className="space-y-0.5 tabular-nums">
      <div className="text-base font-semibold text-foreground">
        {rate.creditsDecimal}
      </div>
      <div className="text-xs text-muted-foreground">
        {resolveAppMessage("pages.admin.pricing.workbench.creditsPerMillion")}
      </div>
    </div>
  );
}

/**
 * Business purpose: Display the resolved tariff snapshot version concisely without repeating coverage or fallback scope captions.
 * Business rules:
 * - Covered rows render only the pinned snapshot version badge text (e.g., `v2`, `v1`) with no "Covered" prefix or scope subtitle.
 * - Uncovered rows render only the missing-coverage indicator so pricing gaps remain unmistakable without verbose hints.
 * Execution flow:
 * 1. Check whether `row.hasCoverage` is true.
 * 2. Format `v{snapshotVersion}` when covered, or resolve the localized missing-coverage label when uncovered.
 * Failure cases: Covered rows without a numeric `snapshotVersion` fall back cleanly to the shared localized unavailable marker.
 * Side effects: Read-only presentation component.
 */
export function PricingCoverageState({
  row,
}: {
  row: ModelPricingCoverageRow;
}) {
  // Rationale (Why): Keep the Resolution source column compact with version-only text (`v1`, `v2`) while retaining missing-coverage alerts.
  if (!row.hasCoverage) {
    return (
      <span className="text-sm font-medium text-destructive">
        {resolveAppMessage("pages.admin.pricing.labels.coverageGap")}
      </span>
    );
  }

  return (
    <span className="text-sm font-medium tabular-nums text-foreground">
      {row.snapshotVersion !== null
        ? `v${row.snapshotVersion}`
        : resolveAppMessage("common.ui.notAvailable")}
    </span>
  );
}
