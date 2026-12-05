import type { PricingAssumptionsProps } from "../../types/admin-pricing.types";
import { Badge } from "@/components/ui/badge";
import { resolveAppMessage } from "@/lib/i18n";
import { AdminDetailRow } from "../atoms/admin-detail-row";

// Legacy draft planning notes stay available only inside technical details; they never price a model call.
export function OperationalAssumptionsRows({
  assumptions,
}: PricingAssumptionsProps) {
  const none = resolveAppMessage("pages.admin.pricing.labels.none");
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-xs font-semibold tracking-wide text-foreground uppercase">
          {resolveAppMessage("pages.admin.pricing.dialog.assumptionsHeading")}
        </h3>
        <Badge
          variant="outline"
          className="rounded-sm border-admin-warning-border bg-admin-warning-surface text-admin-warning-foreground"
        >
          <span>
            {resolveAppMessage(
              "pages.admin.pricing.labels.nonAuthoritativeTag",
            )}
          </span>
        </Badge>
      </div>
      <p className="text-xs text-muted-foreground">
        {resolveAppMessage("pages.admin.pricing.dialog.assumptionsWarning")}
      </p>
      <div className="rounded-md border border-border bg-muted/30 px-3 py-1">
        <AdminDetailRow
          label={resolveAppMessage(
            "pages.admin.pricing.dialog.fields.providerPriceSource",
          )}
          value={assumptions.providerPriceSource ?? none}
        />
        <AdminDetailRow
          label={resolveAppMessage(
            "pages.admin.pricing.dialog.fields.providerPriceVersion",
          )}
          value={assumptions.providerPriceVersion ?? none}
        />
        <AdminDetailRow
          label={resolveAppMessage(
            "pages.admin.pricing.dialog.fields.providerCurrency",
          )}
          value={assumptions.providerCurrency ?? none}
        />
        <AdminDetailRow
          label={resolveAppMessage(
            "pages.admin.pricing.dialog.fields.referenceFxVndPerUsd",
          )}
          value={assumptions.referenceFxVndPerUsd ?? none}
        />
        <AdminDetailRow
          label={resolveAppMessage(
            "pages.admin.pricing.dialog.fields.infrastructureOverheadPercent",
          )}
          value={
            assumptions.infrastructureOverheadPercent !== undefined
              ? `${assumptions.infrastructureOverheadPercent}%`
              : none
          }
        />
        <AdminDetailRow
          label={resolveAppMessage(
            "pages.admin.pricing.dialog.fields.markupMultiplier",
          )}
          value={
            assumptions.markupMultiplier !== undefined
              ? String(assumptions.markupMultiplier)
              : none
          }
        />
        <AdminDetailRow
          label={resolveAppMessage("pages.admin.pricing.dialog.fields.notes")}
          value={assumptions.notes ?? none}
        />
      </div>
    </div>
  );
}
