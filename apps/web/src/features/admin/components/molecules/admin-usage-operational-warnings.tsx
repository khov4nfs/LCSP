"use client";
import { TriangleAlertIcon } from "lucide-react";
import { MODEL_USAGE_OPERATIONAL_WARNINGS } from "@lcsp/contracts/billing";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { getAppLocaleSnapshot } from "@/lib/locale";
import { formatUsageCount } from "@/features/billing/utils/customer-usage";
import { formatAdminMoneyCredits } from "../../utils/admin-number-format";
import { USAGE_OPERATIONAL_WARNING_LABELS } from "../../config/admin-usage.config";
import type { UsageOperationalWarningsProps } from "../../types/admin-usage.types";
import { usageMessage as m } from "./admin-usage-chart";

/**
 * Business purpose: Show Admin configuration signals independently from model failure and unresolved billing cases.
 * Business rules:
 * - Render only server-classified warnings and original recorded limits; no charge or usage is inferred from current configuration.
 * - An informational warning does not relabel the invocation as failed or offer a reconciliation decision.
 * Execution flow:
 * 1. Read canonical warnings. 2. Show a compact history indicator or detailed cost/output comparisons.
 * Failure cases:
 * - Absent historical limits stay omitted; an invocation without warnings renders no indicator.
 * Side effects:
 * - Presentation only; never mutates wallets, requests a provider call, or opens a reconciliation case.
 */
export function AdminUsageOperationalWarnings({ item, compact = false }: UsageOperationalWarningsProps) {
  const warnings = item.operationalWarnings ?? [];
  const locale = getAppLocaleSnapshot();
  if (!warnings.length) return null;
  // Use the same evidence in History and Details so a successful paid call is never mistaken for a blocked case.
  if (compact) return <Tooltip><TooltipTrigger aria-label={m("operationalWarnings")} className="inline-flex shrink-0 items-center rounded-sm p-1 text-admin-warning-foreground focus-visible:outline-2 focus-visible:outline-ring" data-operational-warning><TriangleAlertIcon className="size-4" aria-hidden="true" /></TooltipTrigger><TooltipContent>{warnings.map(code => <p key={code}>{m(USAGE_OPERATIONAL_WARNING_LABELS[code])}</p>)}</TooltipContent></Tooltip>;
  return <section aria-label={m("operationalWarnings")} className="space-y-3 rounded-lg border border-admin-warning-border bg-admin-warning-surface p-4 text-sm" data-operational-warning>
    <h3 className="flex items-center gap-2 font-semibold text-admin-warning-foreground"><TriangleAlertIcon className="size-4 shrink-0" aria-hidden="true" />{m("operationalWarnings")}</h3>
    {warnings.map(code => <div key={code} className="space-y-1"><p className="font-medium">{m(USAGE_OPERATIONAL_WARNING_LABELS[code])}</p>
      {code === MODEL_USAGE_OPERATIONAL_WARNINGS.costAboveEstimate ? <dl className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
        {item.expectedCostMicrocredits != null ? <div><dt className="inline">{m("costEstimate")}: </dt><dd className="inline tabular-nums">{formatAdminMoneyCredits(item.expectedCostMicrocredits, locale)}</dd></div> : null}
        {item.calculatedMicrocredits != null ? <div><dt className="inline">{m("actualCost")}: </dt><dd className="inline tabular-nums">{formatAdminMoneyCredits(item.calculatedMicrocredits, locale)}</dd></div> : null}
      </dl> : <dl className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted-foreground">
        {item.outputTokenLimit != null ? <div><dt className="inline">{m("outputTokenLimit")}: </dt><dd className="inline tabular-nums">{formatUsageCount(String(item.outputTokenLimit), locale)}</dd></div> : null}
        {item.tokens.outputTokens != null ? <div><dt className="inline">{m("outputTokens")}: </dt><dd className="inline tabular-nums">{formatUsageCount(item.tokens.outputTokens, locale)}</dd></div> : null}
      </dl>}
    </div>)}
  </section>;
}
