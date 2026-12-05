"use client";
import { useRef, useState } from "react";
import { BanIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { resolveAppMessage } from "@/lib/i18n";
import { useCancelAdminPriceSchedule } from "@/lib/api/admin-pricing-queries";
import type { AdminCancelPriceDialogProps } from "../../types/admin-pricing.types";

// A dedicated confirmation keeps cancellation separate from read-only inspection and price editing.
export function AdminCancelPriceDialog({
  row,
  locale,
  onClose,
  onCancelled,
}: AdminCancelPriceDialogProps) {
  const mutation = useCancelAdminPriceSchedule();
  const pending = useRef(false);
  const [failed, setFailed] = useState(false);
  const utc = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
  /**
   * Business purpose: Cancel only the selected period after explicit administrator confirmation.
   * Business rules:
   * - Send the captured expected version and suppress duplicate submissions; keep the dialog mounted while the outcome is pending.
   * Execution flow: 1. Lock submission. 2. Submit the selected period. 3. Refresh pricing via the mutation hook. 4. Close on acknowledged success.
   * Failure cases:
   * - Stale/started periods or uncertain transport results keep the dialog available for retry or dismissal with translated feedback.
   * Side effects:
   * - One cancellation mutation, cache refresh and parent success feedback; no direct rate or wallet changes.
   */
  async function confirmCancellation() {
    if (pending.current || !row.assignment) return;
    pending.current = true;
    setFailed(false);
    try {
      await mutation.mutateAsync({
        id: row.assignment.id,
        expectedVersion: row.assignment.version,
      });
      onCancelled();
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending.current) onClose();
      }}
    >
      <DialogContent
        showCloseButton={!mutation.isPending}
        closeLabel={resolveAppMessage("pages.admin.pricing.dialog.close")}
      >
        <DialogHeader>
          <DialogTitle>
            {resolveAppMessage("pages.admin.pricing.labels.cancelTitle")}
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <div className="min-w-0">
            <p className="break-all font-medium">
              {row.snapshot?.resolvedModel ??
                resolveAppMessage("pages.admin.pricing.labels.none")}
            </p>
            <p className="text-sm text-muted-foreground">
              {row.snapshot?.provider}
            </p>
          </div>
          {row.assignment ? (
            <p className="text-sm tabular-nums">
              {resolveAppMessage(
                "pages.admin.pricing.columns.effectiveInterval",
              )}
              : {utc.format(new Date(row.assignment.effectiveFrom))}
            </p>
          ) : null}
          <DialogDescription>
            {resolveAppMessage("pages.admin.pricing.labels.cancelDescription")}
          </DialogDescription>
          {failed ? (
            <p role="alert" className="text-sm text-destructive">
              {resolveAppMessage("pages.admin.pricing.labels.cancelFailed")}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="flex-row flex-wrap justify-end">
          <Button
            type="button"
            variant="outline"
            disabled={mutation.isPending}
            onClick={onClose}
          >
            {resolveAppMessage("pages.admin.pricing.labels.keepSchedule")}
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={mutation.isPending}
            onClick={() => void confirmCancellation()}
          >
            <BanIcon aria-hidden="true" />
            {resolveAppMessage(
              mutation.isPending
                ? "pages.admin.pricing.labels.cancelling"
                : "pages.admin.pricing.labels.confirmCancel",
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
