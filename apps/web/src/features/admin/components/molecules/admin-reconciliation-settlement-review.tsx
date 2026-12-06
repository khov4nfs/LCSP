"use client";
import {ArrowLeftIcon,CheckIcon} from "lucide-react";
import {MODEL_USAGE_DEBIT_MODES} from "@lcsp/contracts/billing";
import type {ReconciliationSettlementReviewProps} from "../../types/admin-reconciliation-settlement.types";
import {Button} from "@/components/ui/button";
import {formatUsageCount} from "@/features/billing/utils/customer-usage";
import {formatAdminMoneyCredits} from "../../utils/admin-number-format";
import {getAppLocaleSnapshot} from "@/lib/locale";
import {settlementMessage as m} from "../../utils/admin-reconciliation-settlement";
/**
 * Business purpose: Show the exact server-priced outcome for explicit Admin confirmation.
 * Business rules:
 * - Prices, wallet impact and debit mode come from the reviewed server quote; browser calculations never authorize a debit.
 * Execution flow: 1. Present priced amount and actual wallet debit. 2. Show provider evidence and balance impact. 3. Offer edit or explicit confirmation.
 * Failure cases:
 * - Missing optional balances remain omitted; stale quotes are rejected by the API and shown by the form container.
 * Side effects:
 * - Invokes explicit parent callbacks only; never computes or changes billing amounts.
 */
export function AdminReconciliationSettlementReview({preview,usage,pending,onBack,onConfirm}:ReconciliationSettlementReviewProps) {
  const locale=getAppLocaleSnapshot();const credits=(value:string)=>formatAdminMoneyCredits(value,locale);
  return <section className="space-y-4" aria-label={m("reviewTitle")}>
    <div className="grid gap-3 sm:grid-cols-2"><div className="rounded-lg border border-border p-4"><p className="text-sm text-muted-foreground">{m("calculated")}</p><p className="mt-1 text-2xl font-semibold tabular-nums">{credits(preview.calculatedMicrocredits)}</p></div><div className="rounded-lg border border-primary/20 bg-primary/5 p-4"><p className="text-sm text-muted-foreground">{m("debit")}</p><p className="mt-1 text-2xl font-semibold tabular-nums">{credits(preview.debitedMicrocredits)}</p></div></div>
    <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
      <div><dt className="text-muted-foreground">{m("debitMode")}</dt><dd className="mt-1 font-medium">{m(preview.debitMode===MODEL_USAGE_DEBIT_MODES.ON?"onMode":preview.debitMode===MODEL_USAGE_DEBIT_MODES.SHADOW?"shadowMode":"offMode")}</dd></div>
      <div><dt className="text-muted-foreground">{m("providerResponseId")}</dt><dd className="mt-1 break-all font-medium">{usage.providerResponseId}</dd></div>
      {preview.walletBalanceMicrocredits!==null?<div><dt className="text-muted-foreground">{m("balanceBefore")}</dt><dd className="mt-1 tabular-nums">{credits(preview.walletBalanceMicrocredits)}</dd></div>:null}
      {preview.walletAfterMicrocredits!==null?<div><dt className="text-muted-foreground">{m("balanceAfter")}</dt><dd className="mt-1 tabular-nums">{credits(preview.walletAfterMicrocredits)}</dd></div>:null}
    </dl>
    <div className="flex flex-wrap gap-x-6 gap-y-2 rounded-lg bg-muted/40 p-3 text-sm"><span>{m("inputTokens")}: <strong className="tabular-nums">{formatUsageCount(String(usage.inputTokens),locale)}</strong></span><span>{m("outputTokens")}: <strong className="tabular-nums">{formatUsageCount(String(usage.outputTokens),locale)}</strong></span></div>
    <p className="text-sm text-muted-foreground">{usage.auditRationale}</p>
    <div className="flex flex-wrap justify-between gap-3 border-t border-border pt-4"><Button type="button" variant="outline" onClick={onBack} disabled={pending}><ArrowLeftIcon className="size-4" aria-hidden="true"/>{m("back")}</Button><Button type="button" onClick={onConfirm} disabled={pending}><CheckIcon className="size-4" aria-hidden="true"/>{m(pending?"confirming":"confirm")}</Button></div>
  </section>;
}
