"use client";
import type { BillingReconciliationCaseItem } from "@lcsp/contracts/billing";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { resolveAppMessage } from "@/lib/i18n";
import { getAppLocaleSnapshot } from "@/lib/locale";
import {
  formatUsageDateTime,
  formatUsageCount,
} from "@/features/billing/utils/customer-usage";
import { formatAdminMoneyCredits } from "../../utils/admin-number-format";
import { reconciliationView } from "../../utils/admin-model-reconciliation-view";
import { AdminReconciliationImpact } from "../molecules/admin-reconciliation-impact";

type Props = {
  cases: readonly BillingReconciliationCaseItem[];
  onInspect: (id: string) => void;
};
/**
 * Business purpose: Present actionable billing cases using business names and their actual impact on customer progress.
 * Business rules:
 * - Financial exposure is never displayed as a debit; unknown amounts remain unavailable.
 * - Full names remain accessible through tooltips; resource IDs stay in the details dialog.
 * Execution flow:
 * 1. Render an empty state or bounded operational rows. 2. Open one selected case from its row or keyboard button.
 * Failure cases:
 * - Missing operational projections use neutral labels without falling back to opaque identifiers.
 * Side effects:
 * - Read-only rendering and selection; no billing mutation.
 */
export function AdminModelReconciliationTable({ cases, onInspect }: Props) {
  const m = (
    key: "customer" | "model" | "reason" | "impact" | "debited" | "updated",
  ) => resolveAppMessage(`pages.admin.modelReconciliation.workspace.${key}`);
  const locale = getAppLocaleSnapshot();
  if (!cases.length)
    return (
      <p
        className="rounded-xl border border-dashed px-6 py-16 text-center text-sm text-muted-foreground"
        data-testid="model-reconciliation-empty"
      >
        {resolveAppMessage("pages.admin.modelReconciliation.empty")}
      </p>
    );
  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <div className="hidden lg:block">
        <Table
          className="w-full table-fixed"
          data-testid="model-reconciliation-table"
        >
          <colgroup>
            <col className="w-1/4" />
            <col className="w-1/6" />
            <col className="w-1/6" />
            <col className="w-1/5" />
            <col />
            <col />
          </colgroup>
          <TableHeader>
            <TableRow>
              {(
                [
                  "customer",
                  "model",
                  "reason",
                  "impact",
                  "debited",
                  "updated",
                ] as const
              ).map((k) => (
                <TableHead
                  key={k}
                  className="h-12 whitespace-normal px-4 text-xs"
                >
                  {m(k)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {cases.map((item) => {
              const view = reconciliationView(item);
              return (
                <TableRow
                  key={item.caseId}
                  className="cursor-pointer transition-colors hover:bg-muted/50 focus-within:bg-muted/50"
                  onClick={() => onInspect(item.caseId)}
                >
                  <TableCell className="overflow-hidden px-4 py-4">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            className="block w-full truncate text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            onClick={(e) => {
                              e.stopPropagation();
                              onInspect(item.caseId);
                            }}
                          />
                        }
                      >
                        {view.customer}
                      </TooltipTrigger>
                      <TooltipContent>{view.customer}</TooltipContent>
                    </Tooltip>
                    <p className="mt-1 truncate text-xs text-muted-foreground">
                      {view.assessment}
                    </p>
                  </TableCell>
                  <TableCell className="overflow-hidden px-4">
                    <Tooltip>
                      <TooltipTrigger
                        render={<span className="block truncate text-sm" />}
                      >
                        {view.model}
                      </TooltipTrigger>
                      <TooltipContent>{view.model}</TooltipContent>
                    </Tooltip>
                    <p className="mt-1 truncate text-xs text-muted-foreground">
                      {item.provider}
                    </p>
                  </TableCell>
                  <TableCell className="whitespace-normal px-4 text-sm">
                    {resolveAppMessage(view.reasonKey)}
                  </TableCell>
                  <TableCell className="px-4">
                    <AdminReconciliationImpact item={item} />
                  </TableCell>
                  <TableCell className="px-4 text-right text-sm tabular-nums">
                    {item.operational?.debitedMicrocredits != null ? (
                      formatAdminMoneyCredits(
                        item.operational.debitedMicrocredits,
                        locale,
                      )
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        {resolveAppMessage(
                          `pages.admin.modelReconciliation.workspace.${view.pricingPending ? "noDebit" : "pendingAmount"}`,
                        )}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-normal px-4 text-right text-xs text-muted-foreground">
                    {formatUsageDateTime(item.updatedAt, locale)}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <div className="divide-y lg:hidden">
        {cases.map((item) => {
          const view = reconciliationView(item);
          return (
            <button
              type="button"
              key={item.caseId}
              className="block w-full space-y-3 p-4 text-left hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => onInspect(item.caseId)}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate font-medium">{view.customer}</p>
                  <p className="mt-1 truncate text-xs text-muted-foreground">
                    {view.assessment}
                  </p>
                </div>
                <AdminReconciliationImpact item={item} />
              </div>
              <div className="flex justify-between gap-3 text-sm">
                <span>{resolveAppMessage(view.reasonKey)}</span>
                <span className="tabular-nums text-muted-foreground">
                  {item.operational?.totalTokens
                    ? formatUsageCount(item.operational.totalTokens, locale)
                    : resolveAppMessage("pages.admin.modelReconciliation.none")}
                </span>
              </div>
              <p className="truncate text-xs text-muted-foreground">
                {view.model}
              </p>
            </button>
          );
        })}
      </div>
    </div>
  );
}
