import { resolveAppMessage } from "@/lib/i18n";

type Props = {
  models: number;
  gaps: number;
  assignments: number;
  snapshots: number;
};

/**
 * Business purpose: Keep the real pricing inventory visible without displacing the model prices.
 * Business rules: Counts come from the loaded overview; only actual coverage gaps receive warning emphasis.
 * Execution flow: 1. Receive overview counts. 2. Pair each count with its translated meaning.
 * Failure cases: The parent withholds this summary when the overview fails to load.
 * Side effects: Read-only presentation; no extra requests or mutations.
 */
export function AdminPricingOperationalSummary({
  models,
  gaps,
  assignments,
  snapshots,
}: Props) {
  // A single inventory line supports the price comparison task rather than competing with it as dashboard cards.
  return (
    <dl
      data-testid="pricing-operational-summary"
      className="grid grid-cols-2 gap-x-6 gap-y-3 border-y border-border py-4 text-sm lg:flex lg:flex-wrap lg:gap-x-8"
    >
      <div className="flex items-baseline gap-2">
        <dt className="text-muted-foreground">
          {resolveAppMessage("pages.admin.pricing.workbench.models")}
        </dt>
        <dd className="text-lg font-semibold tabular-nums text-foreground">
          {models}
        </dd>
      </div>
      <div className="flex items-baseline gap-2">
        <dt className="text-muted-foreground">
          {resolveAppMessage("pages.admin.pricing.workbench.assignments")}
        </dt>
        <dd className="text-lg font-semibold tabular-nums text-foreground">
          {assignments}
        </dd>
      </div>
      <div className="flex items-baseline gap-2">
        <dt className="text-muted-foreground">
          {resolveAppMessage("pages.admin.pricing.workbench.snapshots")}
        </dt>
        <dd className="text-lg font-semibold tabular-nums text-foreground">
          {snapshots}
        </dd>
      </div>
      <div className="flex items-baseline gap-2">
        <dt className="text-muted-foreground">
          {resolveAppMessage("pages.admin.pricing.workbench.gaps")}
        </dt>
        <dd
          className={
            gaps > 0
              ? "text-lg font-semibold tabular-nums text-admin-warning-foreground"
              : "text-lg font-semibold tabular-nums text-foreground"
          }
        >
          {gaps}
        </dd>
      </div>
    </dl>
  );
}
