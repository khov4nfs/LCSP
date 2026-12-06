"use client";
import { useRef } from "react";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { resolveAppMessage } from "@/lib/i18n";
import { PAYMENT_DETAIL_KEYS } from "../../config/payment-investigation.config";
import { AdminPaymentStatusBadge } from "../molecules/admin-payment-status-badge";
import { PaymentEvidenceSummary } from "../molecules/payment-evidence-summary";
import { PaymentDecisionForm } from "./payment-decision-form";
import type { PaymentInvestigationDialogProps } from "../../types/payment-investigation.types";

/**
 * Business purpose: Put payment evidence beside the explicit Admin decision in one bounded review surface.
 * Business rules:
 * - Receipt facts stay read-only; the child form retains all version, owner and financial guards.
 * - Desktop columns scroll inside the dialog; mobile stacks compact evidence with persistent confirmation controls.
 * Execution flow:
 * 1. Open on the selected payment and focus the heading.
 * 2. Render evidence and the versioned form; close on dismissal or successful decision.
 * Failure cases:
 * - No selection keeps the dialog closed; API failures remain localized in the decision panel.
 * Side effects:
 * - Display and close callbacks; explicit writes remain owned by the child form.
 */
export function PaymentInvestigationDialog({
  payment,
  closeLabel,
  onClose,
  ...evidence
}: PaymentInvestigationDialogProps) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  return (
    <Dialog
      open={payment !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] lg:h-[min(46rem,calc(100dvh-2rem))] lg:max-w-5xl"
        initialFocus={titleRef}
        closeLabel={closeLabel}
        data-component="PaymentInvestigationDialog"
      >
        {payment ? (
          <>
            <DialogHeader className="shrink-0 bg-card py-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <DialogTitle ref={titleRef} tabIndex={-1} className="text-xl">
                    {resolveAppMessage(PAYMENT_DETAIL_KEYS.title)}
                  </DialogTitle>
                  <AdminPaymentStatusBadge
                    mode="webhook"
                    label={evidence.getWebhookStatusLabel(payment)}
                    reconciliationStatus={payment.reconciliationStatus}
                  />
                </div>
                <DialogDescription>
                  {resolveAppMessage(PAYMENT_DETAIL_KEYS.description)}
                </DialogDescription>
              </div>
            </DialogHeader>
            {/* Separate read authority from write controls; desktop panes scroll independently. */}
            <DialogBody className="min-h-0 gap-0 overflow-y-auto p-0 text-sm lg:grid lg:flex-1 lg:grid-cols-2 lg:overflow-hidden">
              <div className="bg-muted/15 lg:min-h-0 lg:overflow-y-auto lg:border-r">
                <PaymentEvidenceSummary payment={payment} {...evidence} />
              </div>
              <PaymentDecisionForm
                key={payment.id}
                payment={payment}
                onClose={onClose}
              />
            </DialogBody>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
