"use client";

import { useState } from "react";
import { ShieldAlertIcon, AlertCircleIcon, RotateCcwIcon } from "lucide-react";
import type { MessageKey } from "@lcsp/i18n";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogBody,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { resolveAppMessage } from "@/lib/i18n";
import type { AdminSuspendModalProps } from "@/features/admin/types/admin.types";

type SuspendRestoreConfirmDialogProps = AdminSuspendModalProps & {
  mode?: "suspend" | "restore";
  onConfirm: (reason?: string) => void | Promise<void>;
};

/**
 * Business purpose: Confirm administrative account suspension (with required reason) or restoration before mutating server state.
 * Business rules:
 * - Suspension requires a non-empty reason string before submitting to the server.
 * - Restoration confirms intent without fabricating local status transitions; state updates only after server response.
 * Execution flow:
 * 1. Render mode-specific title, description, optional reason input, and audit trail notice.
 * 2. Validate reason when suspending and invoke onConfirm(reason).
 * Failure cases:
 * - Empty reason displays localized validation error and blocks submission.
 * - Server errors render via errorMessage alert without closing the dialog.
 * Side effects:
 * - Invokes parent mutation handler with validated reason.
 */
export function AdminSuspendModal({
  isOpen,
  user,
  onClose,
  onConfirm,
  isPending = false,
  errorMessage,
  mode = "suspend",
}: SuspendRestoreConfirmDialogProps) {
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);

  const isRestore = mode === "restore";
  const eyebrow = resolveAppMessage(
    "pages.admin.suspendModal.eyebrow" as MessageKey,
  );
  const title = resolveAppMessage(
    (isRestore
      ? "pages.admin.suspendModal.restoreTitle"
      : "pages.admin.suspendModal.title") as MessageKey,
  );
  const auditNote = resolveAppMessage(
    "pages.admin.suspendModal.auditNote" as MessageKey,
  );
  const cancelLabel = resolveAppMessage(
    "pages.admin.suspendModal.cancel" as MessageKey,
  );
  const confirmLabel = resolveAppMessage(
    (isRestore
      ? "pages.admin.suspendModal.confirmRestore"
      : "pages.admin.suspendModal.confirmSuspend") as MessageKey,
  );
  const pendingLabel = resolveAppMessage(
    (isRestore
      ? "pages.admin.suspendModal.restoring"
      : "pages.admin.suspendModal.suspending") as MessageKey,
  );

  const rawBody = resolveAppMessage(
    (isRestore
      ? "pages.admin.suspendModal.restoreBody"
      : "pages.admin.suspendModal.body") as MessageKey,
  );
  const formattedBody = rawBody
    .replace("{name}", user.fullName)
    .replace("{email}", user.email);

  function handleConfirmClick() {
    if (!isRestore) {
      const trimmed = reason.trim();
      if (!trimmed) {
        setReasonError(
          resolveAppMessage(
            "pages.admin.suspendModal.reasonRequired" as MessageKey,
          ),
        );
        return;
      }
      setReasonError(null);
      void onConfirm(trimmed);
      return;
    }
    void onConfirm();
  }

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !isPending) {
          setReasonError(null);
          onClose();
        }
      }}
    >
      <DialogContent
        data-figma-node={isRestore ? "1970:19780" : "1970:19434"}
        data-figma-name={
          isRestore
            ? "Prototype overlay / Restore confirmation"
            : "Prototype overlay / Request account suspension"
        }
        className="max-w-130 rounded-xl border border-border p-0 shadow-2xl"
      >
        <DialogHeader className="flex flex-col space-y-2 border-b-0 bg-transparent px-6 pt-6 pb-0">
          <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            {isRestore ? (
              <RotateCcwIcon className="size-4 text-primary" />
            ) : (
              <ShieldAlertIcon className="size-4 text-admin-warning-foreground" />
            )}
            <span>{eyebrow}</span>
          </div>
          <DialogTitle className="text-xl font-semibold tracking-tight text-foreground">
            {title}
          </DialogTitle>
        </DialogHeader>

        <DialogBody className="flex flex-col space-y-4 px-6 py-4">
          <DialogDescription className="text-sm leading-relaxed text-muted-foreground">
            {formattedBody}
          </DialogDescription>

          {!isRestore ? (
            <Field className="space-y-1.5">
              <FieldLabel
                htmlFor="suspend-reason-input"
                className="text-xs font-medium text-foreground"
              >
                {resolveAppMessage(
                  "pages.admin.suspendModal.reasonLabel" as MessageKey,
                )}
              </FieldLabel>
              <Input
                id="suspend-reason-input"
                value={reason}
                disabled={isPending}
                aria-invalid={reasonError ? "true" : undefined}
                placeholder={resolveAppMessage(
                  "pages.admin.suspendModal.reasonPlaceholder" as MessageKey,
                )}
                onChange={(e) => {
                  setReason(e.target.value);
                  if (reasonError) setReasonError(null);
                }}
              />
              {reasonError ? (
                <FieldError errors={[{ message: reasonError }]} />
              ) : null}
            </Field>
          ) : null}

          {errorMessage && (
            <p role="alert" className="text-xs text-destructive">
              {errorMessage}
            </p>
          )}

          <div className="flex items-center gap-2.5 rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-[11.5px] font-medium text-muted-foreground">
            <AlertCircleIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="leading-snug">{auditNote}</span>
          </div>
        </DialogBody>

        <DialogFooter className="flex flex-row items-center justify-end gap-2 px-6 pt-2 pb-6">
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setReasonError(null);
              onClose();
            }}
            disabled={isPending}
            className="h-9.5 w-27 rounded-lg border-border bg-secondary text-[12.5px] font-medium text-secondary-foreground shadow-xs hover:bg-secondary/80"
          >
            {cancelLabel}
          </Button>
          <Button
            type="button"
            variant={isRestore ? "default" : "destructive"}
            onClick={handleConfirmClick}
            disabled={isPending}
            className="h-9.5 min-w-34 rounded-lg px-4 text-[12.5px] font-semibold shadow-xs"
          >
            {isPending ? pendingLabel : confirmLabel}
            {isPending ? <Spinner data-icon="inline-end" aria-hidden="true" /> : null}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
