import type { AdminBillingTrendCardProps } from "../../types/admin-billing-trend.types";
import { resolveAppMessage } from "@/lib/i18n";
import { getAppLocaleSnapshot } from "@/lib/locale";
import { groupBillingTrend } from "../../utils/admin-billing-trend";
import { formatAdminMoneyVnd } from "../../utils/admin-number-format";
import {
  Tooltip,
  TooltipProvider,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip";

/**
 * Business purpose: Compare successful top-ups within the selected UTC report window.
 * Business rules:
 * - Zero amounts remain at baseline; visual heights are bounded to 100 percent using exact integer amounts.
 * - Daily or seven-day display buckets expose inclusive UTC dates and exact VND totals without discarding daily data.
 * Execution flow:
 * 1. Find the maximum recorded amount and render a compact empty state when the whole period is zero.
 * 2. Draw bounded columns with a VND scale, UTC date ranges and keyboard-accessible tooltips.
 * Failure cases:
 * - All-zero periods never divide by zero or suggest that payments occurred.
 * Side effects:
 * - Read-only presentation; never changes order, wallet or payment data.
 */
export function AdminBillingTrendCard({ trend }: AdminBillingTrendCardProps) {
  // Longer windows use fewer, wider columns while preserving the complete period total.
  const buckets = groupBillingTrend(trend);
  const maximum = buckets.reduce(
    (max, point) =>
      BigInt(point.amountVnd) > max ? BigInt(point.amountVnd) : max,
    BigInt(0),
  );
  const locale = getAppLocaleSnapshot();
  const formatCurrency = (amount: string | bigint | number) =>
    formatAdminMoneyVnd(amount, locale);
  const date = new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "short",
    timeZone: "UTC",
  });
  return (
    <section
      className="rounded-xl border border-border bg-card p-5 shadow-xs"
      data-component="AdminBillingTrendCard"
    >
      <h2 className="text-lg font-semibold">
        {resolveAppMessage("pages.admin.billing.trend.title")}
      </h2>
      {maximum === BigInt(0) ? (
        <p className="mt-3 text-sm text-muted-foreground" role="status">
          {resolveAppMessage("pages.admin.billing.trend.empty")}
        </p>
      ) : (
        <TooltipProvider>
          <div
            className="mt-5 flex gap-3"
            role="group"
            aria-label={resolveAppMessage("pages.admin.billing.trend.title")}
          >
            <div
              className="flex h-44 shrink-0 flex-col justify-between text-xs tabular-nums text-muted-foreground"
              aria-hidden="true"
            >
              <span>{formatCurrency(maximum)}</span>
              <span>{formatCurrency(maximum / BigInt(2))}</span>
              <span>{formatCurrency(0)}</span>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex h-44 items-end gap-1 border-b border-border sm:gap-2">
                {buckets.map((point) => {
                  // Only normalized plot percentages become Number; monetary values retain bigint precision.
                  const height =
                    Number(
                      (BigInt(point.amountVnd) * BigInt(10000)) / maximum,
                    ) / 100;
                  const from = date.format(new Date(`${point.day}T00:00:00Z`));
                  const to = date.format(new Date(`${point.endDay}T00:00:00Z`));
                  const label = `${point.day === point.endDay ? from : `${from} – ${to}`} · ${formatCurrency(BigInt(point.amountVnd))} · UTC`;
                  return (
                    <Tooltip key={point.day}>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            aria-label={label}
                            className="group flex h-full min-w-0 flex-1 items-end rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          />
                        }
                      >
                        <span
                          data-billing-bar
                          className="w-full rounded-t-sm bg-primary/80 transition-colors group-hover:bg-primary group-focus-visible:bg-primary"
                          style={{ height: `${height}%` }}
                        />
                      </TooltipTrigger>
                      <TooltipContent>{label}</TooltipContent>
                    </Tooltip>
                  );
                })}
              </div>
              <div
                className="mt-2 flex justify-between gap-2 text-xs text-muted-foreground"
                aria-hidden="true"
              >
                {[0, Math.floor((buckets.length - 1) / 2), buckets.length - 1]
                  .filter(
                    (index, position, indices) =>
                      indices.indexOf(index) === position,
                  )
                  .map((index) => (
                    <span key={index}>
                      {date.format(
                        new Date(
                          `${index === buckets.length - 1 ? buckets[index]!.endDay : buckets[index]!.day}T00:00:00Z`,
                        ),
                      )}
                    </span>
                  ))}
              </div>
            </div>
          </div>
        </TooltipProvider>
      )}
    </section>
  );
}
