"use client";

import type { LegalSourceActivationDialogProps } from "../../types/legal-source-lifecycle.types";

import { resolveAppMessage as t } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import type { MessageKey } from "@lcsp/i18n";
import { LegalRelationEffectSummaryNotice } from "./legal-relation-effect-summary-notice";
import { LegalSourceReadinessChecklist } from "./legal-source-readiness-checklist";
import { formatLegalLibraryVersionLabel } from "../../utils/legal-library-version-overview";

export function LegalSourceActivationDialog({
  open,
  onOpenChange,
  version,
  activeVersion,
  activeVersionLoading = false,
  activeVersionUnavailable = false,
  relationEffectSummary,
  pending,
  errorKey,
  onConfirm,
}: LegalSourceActivationDialogProps) {
  // Confirming supersedes the live corpus, so an unknown active version must block the action.
  const activeVersionUnknown = activeVersionLoading || activeVersionUnavailable;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        closeLabel={t("pages.legalSources.cancel")}
      >
        {/* Omit activationContext description and raw version UUID; show concise Phiên bản: <label>. */}
        <DialogHeader className="flex-col">
          <DialogTitle>{t("pages.legalSources.activateTitle")}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <p className="font-medium">
            {t("pages.legalSources.versionLabel")}:{" "}
            {formatLegalLibraryVersionLabel(version.version)}
          </p>
          {activeVersionUnknown ? (
            <p
              className={
                activeVersionUnavailable
                  ? "text-sm text-destructive"
                  : "text-sm text-muted-foreground"
              }
              role={activeVersionUnavailable ? "alert" : "status"}
            >
              {t(
                activeVersionUnavailable
                  ? "pages.legalLifecycle.activeVersionUnavailable"
                  : "pages.legalLifecycle.activeVersionLoading",
              )}
            </p>
          ) : (
            <p className="text-sm">
              {t("pages.legalLifecycle.activeVersion")}:{" "}
              {activeVersion ?? t("pages.legalLifecycle.notRecorded")}
            </p>
          )}
          <LegalSourceReadinessChecklist version={version} />
          {relationEffectSummary ? (
            <LegalRelationEffectSummaryNotice summary={relationEffectSummary} />
          ) : null}
          {errorKey ? (
            <Alert variant="destructive">
              <AlertDescription>{t(errorKey as MessageKey)}</AlertDescription>
            </Alert>
          ) : null}
        </DialogBody>
        <DialogFooter className="sm:flex-row sm:justify-end">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("pages.legalSources.cancel")}
          </Button>
          <Button
            disabled={!version.canActivate || pending || activeVersionUnknown}
            onClick={onConfirm}
          >
            {t(
              pending
                ? "pages.legalSources.activating"
                : "pages.legalSources.confirmActivate",
            )}
            {pending ? <Spinner data-icon="inline-end" aria-hidden="true" /> : null}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
