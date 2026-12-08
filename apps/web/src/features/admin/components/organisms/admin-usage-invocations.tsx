"use client";
import { useState } from "react";
import { getAppLocaleSnapshot } from "@/lib/locale";
import { formatUsageDateTime, formatUsageCount } from "@/features/billing/utils/customer-usage";
import { formatUsageLatency } from "../../utils/admin-usage-display";
import { formatAdminMoneyCredits } from "../../utils/admin-number-format";
import { usageAgentLabel, usageFeatureLabel } from "../../utils/admin-usage-labels";
import type { UsageInvocation, UsageInvocationsProps } from "../../types/admin-usage.types";
import { USAGE_INVOCATION_COLUMNS, USAGE_HISTORY_COLUMN_WIDTHS } from "../../config/admin-usage.config";
import { AdminUsageInspectAction } from "../molecules/admin-usage-inspect-action";
import { AdminUsageOperationalWarnings } from "../molecules/admin-usage-operational-warnings";
import { AdminUsageStatus } from "../molecules/admin-usage-status";
import { AdminUsageInvocationDetails } from "../molecules/admin-usage-invocation-details";
import { usageMessage as m } from "../molecules/admin-usage-chart";

/**
 * Business purpose: Let administrators compare physical attempts and inspect the observation behind an unusual token, charge or failure value.
 * Business rules:
 * - Row totals use provider evidence and confirmed credits; unavailable tokens, settlement and timing remain distinct from zero.
 * - Desktop rows open the same observation by click, Enter or Space; mobile retains its explicit action and pagination remains owned by the report container.
 * Execution flow: 1. Render contextual rows. 2. Highlight recorded status. 3. Open structured inspection for the selected row.
 * Failure cases:
 * - Empty reports show the localized empty state; missing metadata is never inferred from current configuration.
 * Side effects:
 * - Local dialog selection only; no API mutations or provider calls.
 */
export function AdminUsageInvocations({ items }: UsageInvocationsProps) {
  const locale = getAppLocaleSnapshot();
  const [selected, select] = useState<UsageInvocation | null>(null);
  // Prefer the recorded profile name; legacy email labels stay in Details rather than impersonating a name.
  return <>
    {/* Mobile records preserve identity and metrics without a horizontally scrolling table. */}
    <div className="grid gap-3 md:grid-cols-2 xl:hidden">
      {items.map((item) => <article key={item.id} className="space-y-3 rounded-lg border border-border bg-card p-4">
        <div className="flex items-start justify-between gap-2"><div className="min-w-0"><p className="break-words font-semibold">{item.model}</p><p className="text-xs text-muted-foreground">{item.provider}</p></div><AdminUsageInspectAction item={item} onInspect={select} /></div>
        <p className="break-words text-sm">{(item.userLabel?.trim() && item.userLabel !== item.userEmail && !item.userLabel.includes("@") ? item.userLabel : (item.userId ? m("userUnavailable") : m("platform")))}<span className="mt-0.5 block text-xs text-muted-foreground">{item.assessmentName ?? (item.assessmentId ? m("assessmentUnavailable") : m("platform"))}</span></p>
        <div className="flex flex-wrap items-center justify-between gap-2"><span className="inline-flex flex-wrap items-center gap-2"><AdminUsageStatus status={item.attemptStatus} /><AdminUsageOperationalWarnings item={item} compact /></span><span className="text-xs text-muted-foreground">{formatUsageLatency(item.durationMs, locale)}</span></div>
        <p className="text-sm">{usageAgentLabel(item.agentRole)}<span className="block text-xs text-muted-foreground">{usageFeatureLabel(item.operationType)}</span></p>
        <dl className="grid grid-cols-2 gap-3 border-t border-border pt-3 text-sm">
          <div><dt className="text-xs text-muted-foreground">{m("totalTokens")}</dt><dd className="mt-1 font-semibold tabular-nums">{item.tokens.totalTokens == null ? "—" : formatUsageCount(item.tokens.totalTokens, locale)}</dd></div>
          <div><dt className="text-xs text-muted-foreground">{m("creditsUsed")}</dt><dd className="mt-1 break-all font-semibold tabular-nums">{item.debitedMicrocredits == null ? m("notSettled") : formatAdminMoneyCredits(item.debitedMicrocredits, locale)}</dd></div>
        </dl>
        <p className="text-xs text-muted-foreground">{formatUsageDateTime(item.occurredAt, locale)}</p>
      </article>)}
      {!items.length ? <p className="p-4 text-sm text-muted-foreground">{m("empty")}</p> : null}
    </div>
    <div className="hidden rounded-xl border border-border bg-card xl:block" data-component="AdminUsageInvocations">
      <table className="w-full table-fixed text-left text-sm">
        <caption className="sr-only">{m("invocations")}</caption>
        <colgroup>{USAGE_HISTORY_COLUMN_WIDTHS.map((width, index) => <col key={USAGE_INVOCATION_COLUMNS[index]} style={{ width: `${width}%` }} />)}</colgroup>
        {/* Headers remain fully readable; both time labels stay on one line in their wider columns while long row text truncates. */}
        <thead className="bg-muted/30 text-xs text-muted-foreground"><tr>{USAGE_INVOCATION_COLUMNS.map((key) => <th key={key} className={`px-3 py-3 font-medium ${key === "totalTokens" || key === "creditsUsed" || key === "durationMs" ? "text-right" : ""}`}><span className={`block max-w-full leading-snug ${(key === "durationMs" || key === "occurredAt" || key === "creditsUsed") ? "whitespace-nowrap" : "whitespace-normal wrap-anywhere"}`}>{m(key)}</span></th>)}</tr></thead>
        <tbody>{items.map((item) => <tr key={item.id} tabIndex={0} aria-haspopup="dialog" aria-label={`${m("details")} ${item.model} ${formatUsageDateTime(item.occurredAt, locale)}`} onClick={() => select(item)} onKeyDown={(event) => {
          // Match pointer activation without stealing Space from nested controls or scrolling the page.
          if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); select(item); }
        }} className="cursor-pointer border-t border-border align-middle transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none">
          <td className="overflow-hidden px-3 py-3"><time dateTime={item.occurredAt} className="block max-w-full truncate font-medium tabular-nums">{new Intl.DateTimeFormat(locale, { timeStyle: "short" }).format(new Date(item.occurredAt))}<span className="mt-0.5 block text-xs font-normal text-muted-foreground">{new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(item.occurredAt))}</span></time></td>
          <td className="overflow-hidden px-3 py-3"><p className="max-w-full truncate font-medium">{(item.userLabel?.trim() && item.userLabel !== item.userEmail && !item.userLabel.includes("@") ? item.userLabel : (item.userId ? m("userUnavailable") : m("platform")))}</p><p className="mt-0.5 max-w-full truncate text-xs text-muted-foreground">{item.assessmentName ?? (item.assessmentId ? m("assessmentUnavailable") : m("platform"))}</p></td>
          <td className="overflow-hidden px-3 py-3"><p className="max-w-full truncate font-medium">{item.model}</p><p className="mt-0.5 max-w-full truncate text-xs text-muted-foreground">{item.provider}</p></td>
          <td className="overflow-hidden px-3 py-3"><p className="max-w-full truncate">{usageAgentLabel(item.agentRole)}</p><p className="mt-0.5 max-w-full truncate text-xs text-muted-foreground">{usageFeatureLabel(item.operationType)}</p></td>
          <td className="overflow-hidden px-3 py-3"><span className="inline-flex flex-wrap items-center gap-2"><AdminUsageStatus status={item.attemptStatus} /><AdminUsageOperationalWarnings item={item} compact /></span></td>
          <td className="overflow-hidden max-w-full truncate px-3 py-3 text-right font-medium tabular-nums">{item.tokens.totalTokens == null ? "—" : formatUsageCount(item.tokens.totalTokens, locale)}</td>
          <td className="overflow-hidden truncate px-3 py-3 text-right font-medium tabular-nums">{item.debitedMicrocredits == null ? <span className="text-xs font-normal text-muted-foreground">{m("notSettled")}</span> : formatAdminMoneyCredits(item.debitedMicrocredits, locale)}</td>
          <td className="overflow-hidden whitespace-nowrap px-3 py-3 text-right tabular-nums">{formatUsageLatency(item.durationMs, locale)}</td>
        </tr>)}</tbody>
      </table>
      {!items.length ? <p className="p-6 text-muted-foreground">{m("empty")}</p> : null}
    </div>
    <AdminUsageInvocationDetails item={selected} onClose={() => select(null)} />
  </>;
}
