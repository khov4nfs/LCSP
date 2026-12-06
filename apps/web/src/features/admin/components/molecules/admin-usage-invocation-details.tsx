"use client";
import { AlertCircleIcon } from "lucide-react";
import { MODEL_ATTEMPT_STATUSES, USAGE_METADATA_SOURCES } from "@lcsp/contracts/billing";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogBody } from "@/components/ui/dialog";
import { CopyTextButton } from "@/components/atoms/copy-text-button";
import { resolveAppMessage } from "@/lib/i18n";
import { getAppLocaleSnapshot } from "@/lib/locale";
import { formatUsageCount, formatUsageDateTime } from "@/features/billing/utils/customer-usage";
import { formatUsageLatency } from "../../utils/admin-usage-display";
import { formatAdminMoneyCredits } from "../../utils/admin-number-format";
import { usageAgentLabel, usageFeatureLabel } from "../../utils/admin-usage-labels";
import { USAGE_DETAIL_TOKEN_FIELDS, USAGE_INVOCATION_DETAILS } from "../../config/admin-usage.config";
import type { UsageInvocationDetailsProps } from "../../types/admin-usage.types";
import { AdminUsageOperationalWarnings } from "./admin-usage-operational-warnings";
import { AdminUsageStatus } from "./admin-usage-status";
import { usageMessage as m } from "./admin-usage-chart";

/**
 * Business purpose: Explain one physical model attempt through its outcome, consumption and execution context.
 * Business rules:
 * - Provider tokens and settled credits are displayed separately; absent values are never synthesized as zero.
 * - Technical references and metadata provenance remain available without repeating the primary summary.
 * Execution flow: 1. Show outcome and measured totals. 2. Show context and token buckets. 3. Expose copyable references on expansion.
 * Failure cases:
 * - Failure class is shown only when recorded; absent settlement remains explicitly unsettled.
 * Side effects:
 * - Opens/closes a local dialog; copy actions write only the selected reference to the browser clipboard.
 */
export function AdminUsageInvocationDetails({ item, onClose }: UsageInvocationDetailsProps) {
  const locale = getAppLocaleSnapshot();
  return <Dialog open={item !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-4xl" closeLabel={m("close")} aria-describedby={undefined}>
      <DialogHeader><div className="min-w-0"><DialogTitle>{m("details")}</DialogTitle>{item ? <p className="mt-1 text-xs text-muted-foreground">{formatUsageDateTime(item.occurredAt, locale)}</p> : null}</div></DialogHeader>
      {item ? <DialogBody className="min-h-0 gap-5 overflow-y-auto">
        <section aria-label={m("requestSummary")}>
          <div className="flex flex-wrap items-center justify-between gap-3"><div className="min-w-0"><h3 className="break-words text-lg font-semibold">{item.model}</h3><p className="mt-1 text-sm text-muted-foreground">{item.provider}</p></div><AdminUsageStatus status={item.attemptStatus} /></div>
          {/* Recorded failures are surfaced first; neither successful transport nor an absent error invents a failure reason. */}
          {item.attemptStatus === MODEL_ATTEMPT_STATUSES.FAILED && item.failureClass ? <div role="note" className="mt-4 flex items-center gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2 text-sm text-destructive"><AlertCircleIcon className="size-4 shrink-0" aria-hidden="true" /><span>{m("failureClass")}: <strong className="break-all">{item.failureClass}</strong></span></div> : null}
          <div className="mt-4"><AdminUsageOperationalWarnings item={item} /></div>
          <dl className="mt-5 grid grid-cols-3 gap-3 rounded-lg bg-muted/40 p-4">
            <div><dt className="text-xs text-muted-foreground">{m("totalTokens")}</dt><dd className="mt-1 break-words text-lg font-semibold tabular-nums">{item.tokens.totalTokens == null ? "—" : formatUsageCount(item.tokens.totalTokens, locale)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{m("creditsUsed")}</dt><dd className="mt-1 break-all text-lg font-semibold tabular-nums">{item.debitedMicrocredits == null ? m("notSettled") : formatAdminMoneyCredits(item.debitedMicrocredits, locale)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{m("durationMs")}</dt><dd className="mt-1 text-lg font-semibold tabular-nums">{formatUsageLatency(item.durationMs, locale)}</dd></div>
          </dl>
        </section>
        <div className="grid gap-5 md:grid-cols-2">
          <section><h3 className="mb-3 text-sm font-semibold">{m("executionContext")}</h3><dl className="space-y-3 text-sm">
            <div><dt className="text-xs text-muted-foreground">{m("userEmail")}</dt><dd className="mt-0.5 break-words">{item.userEmail ?? (item.userId ? m("userUnavailable") : m("platform"))}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{m("assessmentId")}</dt><dd className="mt-0.5 break-words">{item.assessmentName ?? (item.assessmentId ? m("assessmentUnavailable") : m("platform"))}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{m("agentRole")}</dt><dd className="mt-0.5">{usageAgentLabel(item.agentRole)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{m("operationType")}</dt><dd className="mt-0.5">{usageFeatureLabel(item.operationType)}</dd></div>
          </dl></section>
          <section><h3 className="mb-3 text-sm font-semibold">{m("tokenBreakdown")}</h3><dl className="divide-y divide-border rounded-lg border border-border px-3 text-sm">
            {USAGE_DETAIL_TOKEN_FIELDS.filter((field) => field !== "reasoningTokens" || item.tokens[field] != null).map((field) => <div key={field} className="flex items-baseline justify-between gap-3 py-2"><dt className="text-muted-foreground">{m(field)}</dt><dd className="font-medium tabular-nums">{item.tokens[field] == null ? "—" : formatUsageCount(item.tokens[field], locale)}</dd></div>)}
          </dl></section>
        </div>
        <details className="border-t border-border pt-4"><summary className="cursor-pointer text-sm font-medium">{m("technicalDetails")}</summary>
          <dl className="mt-3 grid gap-4 text-sm sm:grid-cols-2">
            {USAGE_INVOCATION_DETAILS.map((key) => <div key={key}><dt className="text-xs text-muted-foreground">{m(key)}</dt><dd className="mt-1 break-all font-mono text-xs">{item[key] ?? "—"}</dd>{item[key] ? <div className="mt-2"><CopyTextButton value={item[key]} copyLabel={m("copyReference")} copiedLabel={resolveAppMessage("pages.admin.actions.copied")} failureLabel={resolveAppMessage("pages.admin.actions.copyFailed")} /></div> : null}</div>)}
            <div><dt className="text-xs text-muted-foreground">{m("operationType")}</dt><dd>{m(item.operationTypeSource ?? USAGE_METADATA_SOURCES.unknown)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{m("durationMs")}</dt><dd>{m(item.durationSource ?? USAGE_METADATA_SOURCES.unknown)}</dd></div>
          </dl>
        </details>
      </DialogBody> : null}
    </DialogContent>
  </Dialog>;
}
