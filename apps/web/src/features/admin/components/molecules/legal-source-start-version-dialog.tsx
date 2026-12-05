"use client";

import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { FormProvider, useForm } from "react-hook-form";
import { LEGAL_SOURCE_LIFECYCLE_STATUSES } from "@lcsp/contracts/legal-source";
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
import { formatAppMessage, resolveAppMessage } from "@/lib/i18n";
import { useCreateLegalLibraryVersionMutation } from "@/lib/api/legal-library-version-queries";
import { legalSourceErrorMessageKey } from "../../lib/legal-source-errors";
import { startLegalSourceVersionFormSchema } from "../../schemas/legal-source-form-schemas";
import type { LegalSourceStartVersionDialogProps } from "../../types/legal-library-version.types";
import type {
  StartLegalSourceVersionFormValues,
  StartLegalSourceVersionSubmission,
} from "../../types/legal-source-form-values";
import {
  legalLibraryVersionHref,
  formatLegalLibraryVersionLabel,
  projectLegalLibraryStartVersionBases,
} from "../../utils/legal-library-version-overview";
import { LegalSourceSelectField } from "./legal-source-form-fields";

const t = (key: string) => resolveAppMessage(key as MessageKey);

export function LegalSourceStartVersionDialog({
  versions,
  canCreateVersion,
  triggerLabelKey = "pages.legalSources.startNewVersion",
}: LegalSourceStartVersionDialogProps) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const start = useCreateLegalLibraryVersionMutation();
  const bases = projectLegalLibraryStartVersionBases(versions);
  const form = useForm<
    StartLegalSourceVersionFormValues,
    unknown,
    StartLegalSourceVersionSubmission
  >({
    resolver: zodResolver(startLegalSourceVersionFormSchema),
    // The empty value sends no base, so the server applies its own default (ACTIVE first).
    defaultValues: { basedOnVersionId: "" },
  });

  /**
   * Business purpose: Create an eligible draft of the single legal library and open its server-assigned identity.
   * Business rules: Respect canCreateVersion; the server selects the label, rechecks authorization and the base version, and returns the already-open draft instead of a second one.
   * Execution flow:
   * 1. Submit the chosen base (none for the server default) while draft creation is eligible.
   * 2. Navigate to the returned draft after validated server success.
   * Failure cases: Rejection leaves the dialog open with input and a localized error.
   * Side effects: Creates an audited draft, invalidates the version-list cache and navigates to its version route.
   */
  async function submit(values: StartLegalSourceVersionSubmission) {
    if (!canCreateVersion || start.isPending) return;
    try {
      const created = await start.mutateAsync(values);
      setOpen(false);
      router.push(legalLibraryVersionHref(created.id));
    } catch (error) {
      form.setError("root.server", {
        message: legalSourceErrorMessageKey(error),
      });
    }
  }

  const defaultBase = bases.defaultBase;
  const options = defaultBase
    ? [
        {
          value: "",
          label: formatAppMessage(
            defaultBase.status === LEGAL_SOURCE_LIFECYCLE_STATUSES.active
              ? "pages.legalSources.startFromActiveVersion"
              : "pages.legalSources.startFromSupersededVersion",
            { version: formatLegalLibraryVersionLabel(defaultBase.version) },
          ),
        },
        ...bases.explicitBases.map((version) => ({
          value: version.id,
          label: formatLegalLibraryVersionLabel(version.version),
        })),
      ]
    : [];

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!start.isPending) setOpen(next);
      }}
    >
      <Button
        type="button"
        disabled={!canCreateVersion}
        onClick={() => {
          if (canCreateVersion) setOpen(true);
        }}
      >
        {t(triggerLabelKey)}
      </Button>
      <DialogContent closeLabel={t("pages.legalSources.cancel")}>
        <DialogHeader>
          <DialogTitle>{t("pages.legalSources.startVersionTitle")}</DialogTitle>
          <DialogDescription>
            {t("pages.legalSources.startVersionDescription")}
          </DialogDescription>
        </DialogHeader>
        <FormProvider {...form}>
          <form onSubmit={form.handleSubmit(submit)}>
            <DialogBody>
              {defaultBase ? (
                <LegalSourceSelectField<StartLegalSourceVersionFormValues>
                  name="basedOnVersionId"
                  id="legal-source-based-on"
                  labelKey="pages.legalSources.basedOnVersionLabel"
                  options={options}
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  {t("pages.legalSources.startVersionEmptyHint")}
                </p>
              )}
              {form.formState.errors.root?.server?.message ? (
                <p className="text-sm text-destructive" role="alert">
                  {t(form.formState.errors.root.server.message)}
                </p>
              ) : null}
              <DialogFooter className="flex-row justify-end px-0 pb-0">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setOpen(false)}
                  disabled={start.isPending}
                >
                  {t("pages.legalSources.cancel")}
                </Button>
                <Button
                  type="submit"
                  disabled={start.isPending || !canCreateVersion}
                >
                  {t(
                    start.isPending
                      ? "pages.legalSources.startingVersion"
                      : "pages.legalSources.startNewVersion",
                  )}
                  {start.isPending ? (
                    <Spinner data-icon="inline-end" aria-hidden="true" />
                  ) : null}
                </Button>
              </DialogFooter>
            </DialogBody>
          </form>
        </FormProvider>
      </DialogContent>
    </Dialog>
  );
}
