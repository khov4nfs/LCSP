import { Badge } from "@/components/ui/badge";
import { resolveAppMessage } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type { MessageKey } from "@lcsp/i18n";

type Props = {
  models: number;
  gaps: number;
  assignments: number;
  snapshots: number;
};

/**
 * Business purpose: Present the four key pricing inventory counts inside color-coded badges so Admin can scan coverage health at a glance.
 * Business rules:
 * - Each metric (`models`, `assignments`, `snapshots`, `gaps`) receives its own distinct color palette so badges are visually separable.
 * - Counts reflect the exact loaded overview response; uncovered models (`gaps > 0`) emphasize danger/warning styling.
 * Execution flow:
 * 1. Map the four inventory metrics to their localized message keys, numeric values, and distinct Badge class tokens.
 * 2. Render each metric inside a semantic `<dl>` item styled with shadcn `Badge` (`data-slot="badge"`).
 * Failure cases: When `gaps === 0`, the missing-price badge renders in a calmer neutral slate tone instead of red/amber alert tones.
 * Side effects: Read-only presentation; no network calls or state mutations.
 */
export function AdminPricingOperationalSummary({
  models,
  gaps,
  assignments,
  snapshots,
}: Props) {
  // Parameterize summary badges cleanly so all four metrics stay uniform in structure while using distinct color palettes.
  const summaryBadges: readonly {
    key: string;
    labelKey: MessageKey;
    value: number;
    badgeClassName: string;
  }[] = [
    {
      key: "models",
      labelKey: "pages.admin.pricing.workbench.models",
      value: models,
      badgeClassName:
        "border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200",
    },
    {
      key: "assignments",
      labelKey: "pages.admin.pricing.workbench.assignments",
      value: assignments,
      badgeClassName:
        "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200",
    },
    {
      key: "snapshots",
      labelKey: "pages.admin.pricing.workbench.snapshots",
      value: snapshots,
      badgeClassName:
        "border-violet-200 bg-violet-50 text-violet-900 dark:border-violet-800 dark:bg-violet-950/60 dark:text-violet-200",
    },
    {
      key: "gaps",
      labelKey: "pages.admin.pricing.workbench.gaps",
      value: gaps,
      badgeClassName:
        gaps > 0
          ? "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200"
          : "border-slate-200 bg-slate-100 text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200",
    },
  ];

  return (
    <dl
      data-testid="pricing-operational-summary"
      className="flex flex-wrap items-center gap-2.5 border-y border-border py-4 text-sm"
    >
      {summaryBadges.map((item) => (
        <Badge
          key={item.key}
          variant="outline"
          render={<div />}
          className={cn(
            "h-auto gap-1.5 rounded-full px-3 py-1 text-xs font-medium",
            item.badgeClassName,
          )}
        >
          <dt>{`${resolveAppMessage(item.labelKey)}:`}</dt>
          <dd className="text-sm font-bold tabular-nums">{item.value}</dd>
        </Badge>
      ))}
    </dl>
  );
}
