import type { ModelPricingCoverageRow } from "@lcsp/contracts/billing";
import type { Locale } from "@lcsp/contracts/shared";
import { resolveAppMessage } from "@/lib/i18n";
import { formatMicrocreditRate } from "../../utils/admin-pricing-format";
import { PRICING_SCOPE_LABEL_KEYS } from "../../config/admin-pricing.config";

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
 * Business purpose: Identify whether the displayed rate is usable and which scope supplied it.
 * Business rules: Missing coverage stays explicit; scope labels never imply a new or synthesized fallback tariff.
 * Execution flow: 1. Read the server coverage verdict. 2. Resolve its actual scope. 3. Include the pinned version when supplied.
 * Failure cases: A missing scope is labelled as a coverage gap.
 * Side effects: Read-only presentation of server evidence.
 */
export function PricingCoverageState({
  row,
}: {
  row: ModelPricingCoverageRow;
}) {
  // Text carries status independently of color, including the unavailable state on mobile.
  return (
    <div className="space-y-1">
      <div
        className={
          row.hasCoverage
            ? "text-sm font-medium text-foreground"
            : "text-sm font-medium text-destructive"
        }
      >
        {resolveAppMessage(
          row.hasCoverage
            ? "pages.admin.pricing.labels.covered"
            : "pages.admin.pricing.labels.coverageGap",
        )}
        {row.hasCoverage && row.snapshotVersion !== null
          ? ` · v${row.snapshotVersion}`
          : ""}
      </div>
      <div className="text-xs text-muted-foreground">
        {row.fallbackSource
          ? resolveAppMessage(PRICING_SCOPE_LABEL_KEYS[row.fallbackSource])
          : resolveAppMessage("pages.admin.pricing.workbench.noAssignedPrice")}
      </div>
    </div>
  );
}
