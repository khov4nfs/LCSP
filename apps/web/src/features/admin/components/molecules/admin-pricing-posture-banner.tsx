import type { ModelUsageDebitMode } from "@lcsp/contracts/billing";
import { resolveAppMessage } from "@/lib/i18n";
import { PRICING_DEBIT_MODE_LABEL_KEYS } from "../../config/admin-pricing.config";

type Props = {
  debitMode: ModelUsageDebitMode;
};

export function AdminPricingPostureBanner({ debitMode }: Props) {
  // Report actual runtime posture without warning pills or the redundant database UTC timestamp line.
  return (
    <section
      aria-label={resolveAppMessage("pages.admin.pricing.postureBannerAria")}
      className="flex flex-col gap-2 text-xs text-muted-foreground sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-6"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span
          data-testid="pricing-debit-mode-badge"
          className="font-medium text-foreground"
        >
          <span className="sr-only">
            {resolveAppMessage("pages.admin.pricing.debitModeLabel")}{" "}
          </span>
          {resolveAppMessage(PRICING_DEBIT_MODE_LABEL_KEYS[debitMode])}
        </span>
        <span>{resolveAppMessage("pages.admin.pricing.readOnlyBadge")}</span>
      </div>
    </section>
  );
}
