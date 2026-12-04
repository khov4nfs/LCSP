"use client";
import { useState } from "react";
import type {
  UsageInvocation,
  UsageInvocationsProps,
} from "../../types/admin-usage.types";
import type { MessageKey } from "@lcsp/i18n";
import { resolveAppMessage } from "@/lib/i18n";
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
  DialogDescription,
  DialogBody,
} from "@/components/ui/dialog";
import {
  USAGE_TOKEN_FIELDS,
  USAGE_INVOCATION_COLUMNS,
  USAGE_INVOCATION_DETAILS,
} from "../../config/admin-usage.config";
/**
 * Business purpose: Display the paginated admin AI invocation log table and per-invocation detail modal.
 * Business rules:
 * - Preserves exact backend invocation telemetry, attempt status, and reference cost without extrapolating missing values.
 * Execution flow:
 * 1. Render tabular invocation rows with action button to open the detail Dialog.
 * 2. Display selected invocation details when opened.
 * Failure cases:
 * - Empty invocation list displays the localized empty message.
 * Side effects:
 * - Local UI dialog selection state only.
 */
export function AdminUsageInvocations({ items }: UsageInvocationsProps) {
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
                {item.provider} · {item.agentRole}
              </p>
            </div>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <dt className="text-muted-foreground">{m("status")}</dt>
                <dd>{m(item.attemptStatus ?? "UNKNOWN")}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{m("estimatedCost")}</dt>
                <dd>
                  {item.referenceCost?.estimatedCostUsd == null
                    ? m(item.referenceCost?.status ?? "UNPRICED")
                    : `$${item.referenceCost.estimatedCostUsd}`}
                </dd>
              </div>
            </dl>
            <p className="break-all text-xs text-muted-foreground">
              {new Date(item.occurredAt).toISOString()}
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
                    aria-label={`${m("details")} ${item.invocationId}`}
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
                  {new Date(item.occurredAt).toISOString()}
                </td>
                <td className="p-3">{item.provider}</td>
                <td className="p-3">{item.model}</td>
                <td className="p-3">{item.agentRole}</td>
                <td className="p-3">{m(item.attemptStatus ?? "UNKNOWN")}</td>
                <td className="p-3">
                  {item.referenceCost?.estimatedCostUsd == null
                    ? m(item.referenceCost?.status ?? "UNPRICED")
                    : `$${item.referenceCost.estimatedCostUsd}`}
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
                          aria-label={`${m("details")} ${item.invocationId}`}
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
        <DialogContent closeLabel={m("close")}>
          <DialogHeader>
            <DialogTitle>{m("details")}</DialogTitle>
            <DialogDescription>{m("description")}</DialogDescription>
          </DialogHeader>
          <DialogBody className="max-h-128 space-y-3 overflow-y-auto">
            {selected ? (
              <dl className="grid grid-cols-2 gap-3 text-sm">
                {USAGE_INVOCATION_DETAILS.map((k) => (
                  <div key={k}>
                    <dt className="text-muted-foreground">{m(k)}</dt>
                    <dd className="break-all">{selected[k] ?? m("UNKNOWN")}</dd>
                  </div>
                ))}
                {USAGE_TOKEN_FIELDS.map((k) => (
                  <div key={k}>
                    <dt className="text-muted-foreground">{m(k)}</dt>
                    <dd>{selected.tokens[k] ?? m("UNKNOWN")}</dd>
                  </div>
                ))}
                <div>
                  <dt>{m("priceVersion")}</dt>
                  <dd className="break-all">
                    {selected.referenceCost?.priceVersionId ?? m("UNPRICED")}
                  </dd>
                </div>
                <div>
                  <dt>{m("canonicalModel")}</dt>
                  <dd>
                    {selected.referenceCost?.developer}{" "}
                    {selected.referenceCost?.canonicalModel ?? m("UNKNOWN")}
                  </dd>
                </div>
                <div>
                  <dt>{m("usageCompleteness")}</dt>
                  <dd>{m(selected.referenceCost?.status ?? "UNKNOWN")}</dd>
                </div>
                <div>
                  <dt>{m("knownSubtotal")}</dt>
                  <dd>
                    {selected.referenceCost
                      ? `$${selected.referenceCost.knownCostUsd}`
                      : m("UNKNOWN")}
                  </dd>
                </div>
                {selected.referenceCost?.sourceUrl ? (
                  <a
                    href={selected.referenceCost.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="col-span-2 underline"
                  >
                    {m("priceSource")}
                  </a>
                ) : null}
              </dl>
            ) : null}
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}
