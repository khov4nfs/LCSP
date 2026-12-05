"use client";
import { CopyIcon, LockIcon } from "lucide-react";
import type { MessageKey } from "@lcsp/i18n";
import { Badge } from "@/components/ui/badge";
import { ActionButton } from "@/components/molecules/action-button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { resolveAppMessage } from "@/lib/i18n";
import { AdminDetailRow } from "../atoms/admin-detail-row";
import { PricingScopeBadge } from "../atoms/pricing-scope-badge";
import {
  PricingAssignmentStatusBadge,
  PricingDraftStatusBadge,
} from "../atoms/pricing-status-badge";
import {
  PRICING_DETAIL_KINDS,
  type AdminPricingDetailDialogProps,
} from "../../types/admin-pricing.types";
import { pricingDetailView } from "../../utils/admin-pricing-detail-view";
import { PricingRateSchedule } from "./admin-pricing-rate-schedule";
import { OperationalAssumptionsRows } from "./admin-pricing-assumptions";

// Operational facts stay visible first; the original references, microcredits and legacy planning notes remain inspectable below.
export function AdminPricingDetailDialog({
  target,
  locale,
  onClose,
  onCopyId,
  copiedId,
  copyFailed,
  copyNotice,
}: AdminPricingDetailDialogProps) {
  const view = target ? pricingDetailView(target, locale) : null;
  const titleKey =
    target?.kind === PRICING_DETAIL_KINDS.coverage
      ? "pages.admin.pricing.dialog.coverageTitle"
      : target?.kind === PRICING_DETAIL_KINDS.assignment
        ? "pages.admin.pricing.dialog.assignmentTitle"
        : target?.kind === PRICING_DETAIL_KINDS.draft
          ? "pages.admin.pricing.dialog.draftTitle"
          : "pages.admin.pricing.dialog.snapshotTitle";
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[min(90dvh,56rem)] sm:max-w-2xl"
        closeLabel={resolveAppMessage("pages.admin.pricing.dialog.close")}
      >
        <DialogHeader>
          <div className="space-y-1">
            <DialogTitle>{resolveAppMessage(titleKey)}</DialogTitle>
            <DialogDescription>
              {resolveAppMessage("pages.admin.pricing.dialog.overviewHeading")}
            </DialogDescription>
          </div>
        </DialogHeader>
        {target && view ? (
          <DialogBody className="min-h-0 space-y-5 overflow-y-auto">
            <section data-testid="pricing-detail-summary" className="space-y-3">
              <h3 className="break-words text-lg font-semibold">
                {view.model}
              </h3>
              <div className="flex flex-wrap gap-2">
                <PricingScopeBadge
                  scope={
                    target.kind === PRICING_DETAIL_KINDS.coverage
                      ? target.item.fallbackSource
                      : target.item.scope
                  }
                />
                {target.kind === PRICING_DETAIL_KINDS.assignment ? (
                  <PricingAssignmentStatusBadge status={target.item.status} />
                ) : null}
                {target.kind === PRICING_DETAIL_KINDS.draft ? (
                  <PricingDraftStatusBadge status={target.item.status} />
                ) : null}
                {target.kind === PRICING_DETAIL_KINDS.snapshot ? (
                  <Badge variant="outline">
                    <LockIcon aria-hidden="true" />
                    {resolveAppMessage(
                      "pages.admin.pricing.labels.immutableTag",
                    )}
                  </Badge>
                ) : null}
              </div>
              <div>
                {view.summary.map((row) => (
                  <AdminDetailRow
                    key={row.field}
                    className="items-start gap-4 [&>div]:min-w-0 [&>div]:break-words [&>div]:text-right [&>span]:shrink-0"
                    label={resolveAppMessage(
                      `pages.admin.pricing.dialog.fields.${row.field}` as MessageKey,
                    )}
                    value={row.value}
                  />
                ))}
              </div>
            </section>
            {view.rates ? (
              <PricingRateSchedule rates={view.rates} locale={locale} />
            ) : null}
            <details
              key={view.copyableId ?? view.model}
              data-testid="pricing-detail-technical"
              className="rounded-md border border-border p-3"
            >
              <summary className="cursor-pointer text-sm font-medium focus-visible:outline-ring">
                {resolveAppMessage(
                  "pages.admin.pricing.dialog.technicalDetails",
                )}
              </summary>
              <div className="mt-4 space-y-4">
                {view.copyableId ? (
                  <ActionButton
                    icon={CopyIcon}
                    complete={copiedId === view.copyableId}
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onCopyId(view.copyableId!)}
                  >
                    {resolveAppMessage("pages.admin.pricing.labels.copyId")}
                  </ActionButton>
                ) : null}
                {copyFailed ? (
                  <p role="alert" className="text-sm text-destructive">
                    {resolveAppMessage("pages.admin.actions.copyFailed")}
                  </p>
                ) : copyNotice ? (
                  <p role="status" className="break-all text-sm">
                    {copyNotice}
                  </p>
                ) : null}
                <div>
                  {view.technical.map((row) => (
                    <AdminDetailRow
                      key={row.field}
                      className="items-start gap-4 [&>div]:min-w-0 [&>div]:break-all [&>div]:text-right [&>span]:shrink-0"
                      label={resolveAppMessage(
                        `pages.admin.pricing.dialog.fields.${row.field}` as MessageKey,
                      )}
                      value={row.value}
                    />
                  ))}
                </div>
                {view.rates ? (
                  <PricingRateSchedule
                    rates={view.rates}
                    locale={locale}
                    technical
                  />
                ) : null}
                {target.kind === PRICING_DETAIL_KINDS.draft &&
                target.item.operationalAssumptions ? (
                  <OperationalAssumptionsRows
                    assumptions={target.item.operationalAssumptions}
                  />
                ) : null}
              </div>
            </details>
          </DialogBody>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
