"use client";

import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  type LegalSourceChunkStatus,
  type LegalSourceDocumentView,
} from "@lcsp/contracts/legal-source";
import type { MessageKey } from "@lcsp/i18n";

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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { resolveAppMessage } from "@/lib/i18n";
import { useUpdateLegalSourceDocumentEffectMutation } from "@/lib/api/legal-source-queries";
import { LEGAL_SOURCE_CHUNK_STATUSES as Statuses } from "@lcsp/contracts/legal-source";
import {
  legalSourceEffectFormSchema,
  type LegalSourceEffectFormInput,
} from "../../schemas/legal-source-effect-form-schema";
import { legalSourceErrorMessageKey } from "../../lib/legal-source-errors";

const t = (key: string) => resolveAppMessage(key as MessageKey);
const statusValues = Object.values(Statuses) as LegalSourceChunkStatus[];

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Business purpose: Prefill the administrator's legal-effect form from the legal source.
 * Business rules:
 * - Use a saved review first, then the API's date-based default.
 * - A default from file evidence must carry the cited clause and any signing-date excerpt.
 * Execution flow:
 * 1. Resolve the supported status and its existing review or source reference.
 * 2. Load the document date and any saved provision overrides into the form.
 * Failure cases:
 * - An unsupported status uses UNKNOWN. A missing or oversized reference remains editable in the form.
 * Side effects:
 * - Pure form initialization. Saving the form is the administrator's separate decision.
 */
function initialValues(
  document: LegalSourceDocumentView,
): LegalSourceEffectFormInput {
  const provenance = record(document.provenance);
  const effect = record(provenance?.legalEffectMetadata);
  const proposedStatus = effect?.status ?? document.sourceEffectStatus;
  const status =
    statusValues.find((value) => value === proposedStatus) ?? Statuses.UNKNOWN;
  let sourceRef = typeof effect?.sourceRef === "string" ? effect.sourceRef : "";
  if (!effect && status !== Statuses.UNKNOWN) {
    // Reuse the file citations so the prefilled status can be saved with evidence.
    const evidence = record(provenance?.extractedCommencement);
    const signingDate = record(evidence?.signingDateSource);
    const reference =
      [evidence?.excerpt, signingDate?.excerpt]
        .filter((value): value is string => typeof value === "string")
        .join(" ") || document.sourceUrl;
    if (reference.length <= 500) sourceRef = reference;
  }
  return {
    status,
    sourceRef,
    effectiveDate: document.effectiveDate?.slice(0, 10) ?? "",
    provisionStatuses: JSON.stringify(
      provenance?.provisionStatuses ?? {},
      null,
      2,
    ),
  };
}

export function LegalSourceEffectMetadataDialog({
  versionId,
  document,
  open,
  onOpenChange,
  onError,
}: {
  versionId: string;
  document: LegalSourceDocumentView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onError: (key: string) => void;
}) {
  const update = useUpdateLegalSourceDocumentEffectMutation(versionId);
  const form = useForm<
    LegalSourceEffectFormInput,
    undefined,
    ReturnType<typeof legalSourceEffectFormSchema.parse>
  >({
    resolver: zodResolver(legalSourceEffectFormSchema),
    defaultValues: initialValues(document),
  });

  useEffect(() => {
    if (open) form.reset(initialValues(document));
  }, [document, form, open]);

  async function save(
    values: ReturnType<typeof legalSourceEffectFormSchema.parse>,
  ) {
    try {
      await update.mutateAsync({ documentRowId: document.id, ...values });
      onOpenChange(false);
    } catch (error) {
      onError(legalSourceErrorMessageKey(error));
    }
  }

  const fieldError = (name: keyof LegalSourceEffectFormInput) => {
    const message = form.formState.errors[name]?.message;
    return typeof message === "string" ? t(message) : null;
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90vh] overflow-y-auto sm:max-w-2xl"
        closeLabel={t("pages.legalSources.cancel")}
      >
        {/* Omit updateEffectDescription note; keep dialog header focused on the title. */}
        <DialogHeader>
          <DialogTitle>{t("pages.legalSources.updateEffectTitle")}</DialogTitle>
        </DialogHeader>
        <form onSubmit={form.handleSubmit(save)}>
          <DialogBody>
            <div className="flex flex-col gap-2">
              <Label htmlFor="legal-effect-status">
                {t("pages.legalSources.legalEffectStatusLabel")}
              </Label>
              <select
                id="legal-effect-status"
                className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
                {...form.register("status")}
              >
                {statusValues.map((status) => (
                  <option key={status} value={status}>
                    {t(`pages.legalSources.effectStatuses.${status}`)}
                  </option>
                ))}
              </select>
              {fieldError("status") ? (
                <p className="text-sm text-destructive">
                  {fieldError("status")}
                </p>
              ) : null}
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="legal-effect-source-ref">
                {t("pages.legalSources.effectSourceRefLabel")}
              </Label>
              {/* Omit effectDefaultHelper note to keep the effect metadata form concise. */}
              <Input
                id="legal-effect-source-ref"
                {...form.register("sourceRef")}
              />
              {fieldError("sourceRef") ? (
                <p className="text-sm text-destructive">
                  {fieldError("sourceRef")}
                </p>
              ) : null}
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor="legal-effect-date">
                {t("pages.legalSources.effectiveDateLabel")}
              </Label>
              <Input
                id="legal-effect-date"
                type="date"
                {...form.register("effectiveDate")}
              />
              {fieldError("effectiveDate") ? (
                <p className="text-sm text-destructive">
                  {fieldError("effectiveDate")}
                </p>
              ) : null}
            </div>
            {/* Omit manual JSON provision overrides textarea; existing provisionStatuses remain preserved in form state. */}
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              {t("pages.legalSources.cancel")}
            </Button>
            <Button type="submit" disabled={update.isPending}>
              {t(
                update.isPending
                  ? "pages.legalSources.savingEffect"
                  : "pages.legalSources.saveEffect",
              )}
              {update.isPending ? (
                <Spinner data-icon="inline-end" aria-hidden="true" />
              ) : null}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
