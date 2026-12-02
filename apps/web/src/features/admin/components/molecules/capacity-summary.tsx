import { resolveAppMessage, formatAppMessage } from "@/lib/i18n";
import { appLocale } from "@/lib/locale";
import { cn } from "@/lib/utils";
import type { CapacityBounds } from "../../types/admin-capacity.types";

type CapacitySummaryProps = CapacityBounds & {
  capacity: number;
  active: number;
  available: number;
  draining: number;
  controllerHealthy: boolean;
  className?: string;
};

/**
 * Business purpose: Present the configured processing capacity next to the live reservation counts so an operator can reconcile them at a glance.
 * Business rules:
 * - Shows only authoritative backend counts; available capacity is the controller-reported figure and is zero while metrics are stale.
 * Execution flow:
 * 1. Render the capacity headline. 2. Render active, available and draining counts. 3. Render the allowed range and controller freshness.
 * Failure cases:
 * - None; callers render loading and error states instead of passing partial data.
 * Side effects:
 * - Pure presentation.
 */
export function CapacitySummary({
  capacity,
  active,
  available,
  draining,
  minimum,
  maximum,
  controllerHealthy,
  className,
}: CapacitySummaryProps) {
  const format = (value: number) => value.toLocaleString(appLocale);
  const counts = [
    ["pages.admin.capacity.summary.active", active],
    ["pages.admin.capacity.summary.available", available],
    ["pages.admin.capacity.summary.draining", draining],
  ] as const;
  return (
    <section
      aria-labelledby="capacity-summary-label"
      data-component="CapacitySummary"
      className={cn(
        "flex flex-col gap-6 rounded-xl bg-bento-card p-5 text-bento-foreground",
        className,
      )}
    >
      <div className="space-y-3">
        <h2 id="capacity-summary-label" className="text-sm font-medium">
          {resolveAppMessage("pages.admin.capacity.summary.currentLabel")}
        </h2>
        <p className="text-2xl font-semibold text-bento-heading sm:text-3xl">
          {formatAppMessage("pages.admin.capacity.summary.unit", {
            count: format(capacity),
          })}
        </p>
      </div>
      <dl className="grid grid-cols-3 gap-3">
        {counts.map(([labelKey, value]) => (
          <div key={labelKey} className="space-y-1">
            <dt className="text-xs">{resolveAppMessage(labelKey)}</dt>
            <dd className="text-xl font-semibold text-bento-heading tabular-nums">
              {format(value)}
            </dd>
          </div>
        ))}
      </dl>
      <div className="mt-auto space-y-1 text-xs">
        <p>
          {formatAppMessage("pages.admin.capacity.summary.limits", {
            minimum: format(minimum),
            maximum: format(maximum),
          })}
        </p>
        <p>
          {resolveAppMessage("pages.admin.capacity.summary.controllerLabel")}:{" "}
          {resolveAppMessage(
            controllerHealthy
              ? "pages.admin.capacity.summary.controllerHealthy"
              : "pages.admin.capacity.summary.controllerStale",
          )}
        </p>
      </div>
    </section>
  );
}
