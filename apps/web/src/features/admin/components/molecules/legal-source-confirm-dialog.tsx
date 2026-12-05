"use client";

import type { MessageKey } from "@lcsp/i18n";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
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

export function LegalSourceConfirmDialog({
  open,
  onOpenChange,
  titleKey,
  descriptionKey,
  confirmKey,
  pendingKey,
  pending,
  disabled,
  context,
  destructive,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  titleKey: string;
  // Allow omitting descriptionKey when the confirmation title alone is sufficient.
  descriptionKey?: string;
  confirmKey: string;
  pendingKey: string;
  pending: boolean;
  disabled?: boolean;
  context?: string;
  destructive?: boolean;
  onConfirm: () => void;
}) {
  const t = (key: string) => resolveAppMessage(key as MessageKey);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <DialogContent
        closeLabel={t("pages.legalSources.cancel")}
        showCloseButton={!pending}
      >
        <DialogHeader className="flex-col">
          <DialogTitle>{t(titleKey)}</DialogTitle>
          {descriptionKey ? (
            <DialogDescription>{t(descriptionKey)}</DialogDescription>
          ) : null}
        </DialogHeader>
        <DialogBody>
          {context ? <p className="break-all text-sm">{context}</p> : null}
        </DialogBody>
        <DialogFooter className="flex-row justify-end">
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            {t("pages.legalSources.cancel")}
          </Button>
          <Button
            type="button"
            variant={destructive ? "destructive" : "default"}
            disabled={pending || disabled}
            onClick={onConfirm}
          >
            {t(pending ? pendingKey : confirmKey)}
            {pending ? <Spinner data-icon="inline-end" aria-hidden="true" /> : null}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
