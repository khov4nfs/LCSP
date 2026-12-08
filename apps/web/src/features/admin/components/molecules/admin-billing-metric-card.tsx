import { Skeleton } from "@/components/ui/skeleton";
import { InfoIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip";
import type { AdminBillingMetricCardProps } from "../../types/admin-billing-metric.types";

/**
 * Business purpose: Display a single admin billing KPI card with loading skeleton and tabular numeric formatting.
 * Business rules:
 * - Renders skeleton placeholders while loading and em-dash fallback when value is undefined.
 * - Uses semantic card and foreground tokens from globals.css.
 * Execution flow:
 * 1. Render loading skeletons when isLoading is true; otherwise render label, tabular value, and subtitle.
 * Failure cases:
 * - Missing value falls back to em-dash without fabricating metrics.
 * Side effects:
 * - Pure presentational component.
 */
export function AdminBillingMetricCard({
  label,
  value,
  subtitle,
  isLoading,
  className,
  explanation,
}: AdminBillingMetricCardProps) {
  return (
    <section
      // Stretch all KPI surfaces equally; optional accents identify actionable exceptions.
      className={cn(
        "flex h-full min-h-36 flex-col justify-between gap-3 rounded-xl border border-border bg-card p-5 shadow-xs",
        className,
      )}
      data-component="AdminBillingMetricCard"
    >
      {isLoading ? (
        <>
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-4 w-48" />
        </>
      ) : (
        <>
          <span className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
            {label}
            {explanation ? (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={explanation}
                      className="shrink-0 cursor-pointer rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  }
                >
                  <InfoIcon className="size-4" aria-hidden="true" />
                </TooltipTrigger>
                <TooltipContent className="max-w-72">
                  {explanation}
                </TooltipContent>
              </Tooltip>
            ) : null}
          </span>
          <span className="text-3xl font-semibold tracking-tight text-foreground tabular-nums">
            {value ?? "\u2014"}
          </span>
          <span className="text-sm leading-4 text-muted-foreground">
            {subtitle}
          </span>
        </>
      )}
    </section>
  );
}
