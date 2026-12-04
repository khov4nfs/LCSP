"use client";
import { usageAgentLabel } from "../../utils/admin-usage-labels";
import { USAGE_METADATA_SOURCES } from "@lcsp/contracts/billing";
import { USAGE_FEATURE_LABEL_KEYS } from "../../config/admin-usage.config";
import { useState } from "react";
import type {
  UsageInvocation,
  UsageInvocationsProps,
} from "../../types/admin-usage.types";
import type { MessageKey } from "@lcsp/i18n";
import { resolveAppMessage } from "@/lib/i18n";
import { getAppLocaleSnapshot } from "@/lib/locale";
import {
  formatUsageCredits,
  formatUsageDateTime,
  formatUsageCount,
} from "@/features/billing/utils/customer-usage";
import { EyeIcon } from "lucide-react";
import { ActionButton } from "@/components/molecules/action-button";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogBody,
} from "@/components/ui/dialog";
import {
  USAGE_DETAIL_TOKEN_FIELDS,
  USAGE_INVOCATION_COLUMNS,
  USAGE_INVOCATION_DETAILS,
} from "../../config/admin-usage.config";
/**
 * Business purpose: Display the paginated admin AI invocation log table and per-invocation detail modal.
 * Business rules:
 * - Preserves exact backend invocation telemetry, attempt status, and settled credits without extrapolating missing values.
 * Execution flow:
 * 1. Render tabular invocation rows with action button to open the detail Dialog.
 * 2. Display selected invocation details when opened.
 * Failure cases:
 * - Empty invocation list displays the localized empty message.
 * Side effects:
 * - Local UI dialog selection state only.
 */
export function AdminUsageInvocations({ items }: UsageInvocationsProps) {
  const locale = getAppLocaleSnapshot();
  const [selected, select] = useState<UsageInvocation | null>(null);
  const m = (key: string) =>
    resolveAppMessage(`pages.admin.usage.${key}` as MessageKey);
  return (
    <>
      {/* Mobile records keep identity and the inspect action visible together; the desktop table remains available at wider widths. */}
      <div className="space-y-3 md:hidden">
        {items.map((item) => (
          <article
            key={item.id}
            className="space-y-3 rounded-lg border border-border bg-card p-4"
          >
            <div>
              <p className="break-all font-medium">{item.model}</p>
              <p className="break-all text-sm text-muted-foreground">
                {item.provider} · {usageAgentLabel(item.agentRole)}
              </p>
            </div>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <dt className="text-muted-foreground">{m("status")}</dt>
                <dd>{m(item.attemptStatus ?? "UNKNOWN")}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{m("creditsUsed")}</dt>
                <dd>
                  {item.debitedMicrocredits == null
                    ? m("notSettled")
                    : formatUsageCredits(item.debitedMicrocredits, locale)}
                </dd>
              </div>
            </dl>
            <p className="break-all text-xs text-muted-foreground">
              {formatUsageDateTime(item.occurredAt, locale)}
            </p>
            {/* Icon-only action keeps its accessible name and keyboard tooltip; the hit target remains touch-sized. */}
            <Tooltip>
              <TooltipTrigger
                render={
                  <ActionButton
                    icon={EyeIcon}
                    variant="outline"
                    size="icon"
                    className="size-11 p-0"
                    onClick={() => select(item)}
                    aria-label={`${m("details")} ${item.model} ${formatUsageDateTime(item.occurredAt, locale)}`}
                  />
                }
              />
              <TooltipContent>{m("details")}</TooltipContent>
            </Tooltip>
          </article>
        ))}
        {!items.length ? (
          <p className="p-4 text-sm text-muted-foreground">{m("empty")}</p>
        ) : null}
      </div>
      <div
        className="hidden overflow-x-auto rounded-lg border border-border bg-card md:block"
        data-component="AdminUsageInvocations"
      >
        <table className="w-full text-left text-sm">
          <caption className="sr-only">{m("invocations")}</caption>
          <thead className="bg-muted/30 text-xs text-muted-foreground">
            <tr>
              {USAGE_INVOCATION_COLUMNS.map((k) => (
                <th key={k} className="p-3 font-medium">
                  {m(k)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id} className="border-t">
                <td className="p-3">
                  {formatUsageDateTime(item.occurredAt, locale)}
                </td>
                <td className="max-w-64 break-words p-3">
                  <span className="font-medium">{item.model}</span>
                  <span className="block text-xs text-muted-foreground">
                    {usageAgentLabel(item.agentRole)}
                  </span>
                </td>
                <td className="p-3">
                  <span>{m(item.attemptStatus ?? "UNKNOWN")}</span>
                  {item.failureClass ? (
                    <span className="block max-w-40 break-words text-xs text-muted-foreground">
                      {item.failureClass}
                    </span>
                  ) : null}
                </td>
                <td className="max-w-48 break-words p-3">
                  {item.userEmail ??
                    (item.userId ? m("userUnavailable") : m("platform"))}
                </td>
                <td className="whitespace-nowrap p-3 tabular-nums">
                  {item.durationMs == null
                    ? "—"
                    : new Intl.NumberFormat(locale, {
                        style: "unit",
                        unit: "millisecond",
                        maximumFractionDigits: 0,
                      }).format(item.durationMs)}
                </td>
                {/* Token buckets are adjacent to their settled charge; missing telemetry stays distinct from zero. */}
                {(
                  [
                    "inputTokensIncludingCache",
                    "cachedInputTokens",
                    "outputTokens",
                  ] as const
                ).map((key) => (
                  <td key={key} className="p-3 tabular-nums">
                    {item.tokens[key] == null
                      ? "—"
                      : formatUsageCount(item.tokens[key], locale)}
                  </td>
                ))}
                <td className="p-3">
                  {item.debitedMicrocredits == null
                    ? m("notSettled")
                    : formatUsageCredits(item.debitedMicrocredits, locale)}
                </td>
                <td className="p-3">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <ActionButton
                          icon={EyeIcon}
                          variant="outline"
                          size="icon"
                          className="size-11 p-0"
                          onClick={() => select(item)}
                          aria-label={`${m("details")} ${item.model} ${formatUsageDateTime(item.occurredAt, locale)}`}
                        />
                      }
                    />
                    <TooltipContent>{m("details")}</TooltipContent>
                  </Tooltip>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!items.length ? (
          <p className="p-6 text-muted-foreground">{m("empty")}</p>
        ) : null}
      </div>
      <Dialog
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open) select(null);
        }}
      >
        <DialogContent closeLabel={m("close")} aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{m("details")}</DialogTitle>
          </DialogHeader>
          <DialogBody className="max-h-128 space-y-3 overflow-y-auto">
            {selected ? (
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div className="col-span-2">
                  <p className="font-semibold">{selected.model}</p>
                  <p className="text-sm text-muted-foreground">
                    {selected.provider} ·{" "}
                    {m(selected.attemptStatus ?? "UNKNOWN")}
                  </p>
                </div>
                <div>
                  <dt className="text-muted-foreground">{m("userEmail")}</dt>
                  <dd className="break-words">
                    {selected.userEmail ??
                      (selected.userId ? m("userUnavailable") : m("platform"))}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{m("assessmentId")}</dt>
                  <dd>
                    {selected.assessmentName ??
                      (selected.assessmentId
                        ? m("assessmentUnavailable")
                        : "—")}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">
                    {m("operationType")}
                  </dt>
                  <dd>
                    {selected.operationType
                      ? USAGE_FEATURE_LABEL_KEYS[selected.operationType]
                        ? m(USAGE_FEATURE_LABEL_KEYS[selected.operationType])
                        : selected.operationType
                      : m("UNKNOWN")}
                  </dd>
                  <dd className="text-xs text-muted-foreground">
                    {m(
                      selected.operationTypeSource ??
                        USAGE_METADATA_SOURCES.unknown,
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{m("durationMs")}</dt>
                  <dd>
                    {selected.durationMs == null
                      ? "—"
                      : new Intl.NumberFormat(locale, {
                          style: "unit",
                          unit: "millisecond",
                          maximumFractionDigits: 0,
                        }).format(selected.durationMs)}
                  </dd>
                  <dd className="text-xs text-muted-foreground">
                    {m(
                      selected.durationSource ?? USAGE_METADATA_SOURCES.unknown,
                    )}
                  </dd>
                </div>
                {USAGE_DETAIL_TOKEN_FIELDS.filter(
                  (k) => selected.tokens[k] !== null,
                ).map((k) => (
                  <div key={k}>
                    <dt className="text-muted-foreground">{m(k)}</dt>
                    <dd>
                      {selected.tokens[k] == null
                        ? "—"
                        : formatUsageCount(selected.tokens[k], locale)}
                    </dd>
                  </div>
                ))}
                <div>
                  <dt className="text-muted-foreground">{m("creditsUsed")}</dt>
                  <dd className="font-semibold">
                    {selected.debitedMicrocredits == null
                      ? m("notSettled")
                      : formatUsageCredits(
                          selected.debitedMicrocredits,
                          locale,
                        )}
                  </dd>
                </div>
              </dl>
            ) : null}
            {selected ? (
              <details className="border-t border-border pt-3">
                <summary className="cursor-pointer text-sm">
                  {m("technicalDetails")}
                </summary>
                <dl className="mt-3 grid gap-3 text-sm">
                  {USAGE_INVOCATION_DETAILS.map((key) => (
                    <div key={key}>
                      <dt className="text-muted-foreground">{m(key)}</dt>
                      <dd className="break-all">
                        {key === "durationMs" && selected.durationMs != null
                          ? new Intl.NumberFormat(locale, {
                              style: "unit",
                              unit: "millisecond",
                              maximumFractionDigits: 0,
                            }).format(selected.durationMs)
                          : (selected[key] ?? "—")}
                      </dd>
                    </div>
                  ))}
                </dl>
              </details>
            ) : null}
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}
