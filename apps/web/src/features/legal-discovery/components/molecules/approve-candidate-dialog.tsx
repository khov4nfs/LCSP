"use client";

import type { CandidateView } from "@lcsp/contracts/legal-discovery";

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
import { Spinner } from "@/components/ui/spinner";
import { resolveAppMessage } from "@/lib/i18n";

const t = resolveAppMessage;

type ApproveCandidateDialogProps = {
  candidate: CandidateView | null;
  /** Display name of the open library draft; null when none is open; undefined while that is not known yet. */
  openDraftLabel: string | null | undefined;
  pending: boolean;
  onConfirm: (candidate: CandidateView) => void;
  onCancel: () => void;
};

/**
 * Business purpose: Make an administrator confirm adding a law to the library draft, and show exactly where it
 * will go, so nobody is surprised when someone else is editing that draft.
 *
 * Business rules:
 * - The dialog names the open draft, or says a new draft will be created from the active library when none is
 *   open; while the draft is not known yet it says the server chooses it, rather than guessing.
 * - It states that approving does not activate the library.
 * - It cannot be dismissed while the request is running.
 *
 * Execution flow:
 * 1. Open when a candidate is chosen and show its title with the destination.
 * 2. Confirm calls `onConfirm`; cancel (or Escape) calls `onCancel` unless a request is pending.
 *
 * Failure cases:
 * - Failures are reported by the page, which keeps the list unchanged.
 *
 * Side effects:
 * - None; the approval itself is delegated to `onConfirm`.
 */
export function ApproveCandidateDialog({
  candidate,
  openDraftLabel,
  pending,
  onConfirm,
  onCancel,
}: ApproveCandidateDialogProps) {
  return (
    <Dialog
      open={candidate !== null}
      onOpenChange={(next) => {
        if (!next && !pending) onCancel();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("pages.legalDiscovery.approveDialog.title")}</DialogTitle>
          <DialogDescription>{t("pages.legalDiscovery.approveDialog.description")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-2 text-sm">
          <p className="font-medium">{candidate?.title}</p>
          <p>
            <span className="text-muted-foreground">
              {t("pages.legalDiscovery.approveDialog.targetLabel")}:{" "}
            </span>
            {openDraftLabel === undefined
              ? t("pages.legalDiscovery.approveDialog.targetUnknown")
              : openDraftLabel
                ? `${t("pages.legalDiscovery.approveDialog.targetOpenDraft")} — ${openDraftLabel}`
                : t("pages.legalDiscovery.approveDialog.targetNewDraft")}
          </p>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
            {t("pages.legalDiscovery.actions.cancel")}
          </Button>
          <Button
            type="button"
            disabled={pending || candidate === null}
            onClick={() => candidate && onConfirm(candidate)}
          >
            {pending ? <Spinner /> : null}
            {t("pages.legalDiscovery.actions.confirmApprove")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
