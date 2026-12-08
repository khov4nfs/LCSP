"use client";

import type { LegalSourceDocumentFormProps } from "../../types/legal-source-lifecycle.types";

import { zodResolver } from "@hookform/resolvers/zod";
import { LEGAL_SOURCE_SUPPORTED_MEDIA_TYPES } from "@lcsp/contracts/legal-source";
import type { MessageKey } from "@lcsp/i18n";
import { FormProvider, useForm } from "react-hook-form";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { resolveAppMessage } from "@/lib/i18n";
import { useUploadLegalSourceDocumentMutation } from "@/lib/api/legal-source-queries";
import { legalSourceErrorMessageKey } from "../../lib/legal-source-errors";
import { uploadLegalSourceDocumentFormSchema } from "../../schemas/legal-source-form-schemas";
import type {
  UploadLegalSourceDocumentFormValues,
  UploadLegalSourceDocumentSubmission,
} from "../../types/legal-source-form-values";
import {
  LEGAL_SOURCE_STRUCTURE_PROFILE_OPTIONS,
  LEGAL_SOURCE_PURPOSE_OPTIONS,
} from "../../config/legal-source-display.config";
import {
  LegalSourceFileField,
  LegalSourceSelectField,
} from "./legal-source-form-fields";

const t = (key: string) => resolveAppMessage(key as MessageKey);

export function LegalSourceUploadForm({
  versionId,
  onSuccess,
}: LegalSourceDocumentFormProps) {
  const upload = useUploadLegalSourceDocumentMutation(versionId);
  const form = useForm<
    UploadLegalSourceDocumentFormValues,
    unknown,
    UploadLegalSourceDocumentSubmission
  >({
    resolver: zodResolver(uploadLegalSourceDocumentFormSchema),
    defaultValues: {
      file: undefined,
      corpusRole: LEGAL_SOURCE_PURPOSE_OPTIONS[0].value,
      structureProfile: LEGAL_SOURCE_STRUCTURE_PROFILE_OPTIONS[0].value,
    },
  });

  /**
   * Business purpose: Submit a draft document with its persisted corpus purpose and structure profile.
   * Business rules: Title, effective status, effective date, and provision metadata are extracted automatically from the uploaded file header; purpose uses the shared corpus-role contract and authorization/draft eligibility remain server-owned.
   * Execution flow:
   * 1. Validate the form and submit its file, corpusRole, and structureProfile through the domain mutation.
   * 2. Reset input and notify the container only after a validated server success.
   * Failure cases: Validation or upstream failures retain input and show the localized error so the administrator can retry.
   * Side effects: Calls document ingestion, which persists bytes/metadata and queues processing and audit; updates form and dialog state.
   */
  async function submit(values: UploadLegalSourceDocumentSubmission) {
    const body = new FormData();
    body.set("file", values.file);
    body.set("corpusRole", values.corpusRole);
    body.set("structureProfile", values.structureProfile);
    try {
      await upload.mutateAsync(body);
      form.reset();
      onSuccess?.();
    } catch (error) {
      const messageKey = legalSourceErrorMessageKey(error);
      form.setError("root.server", { message: messageKey });
    }
  }

  return (
    <FormProvider {...form}>
      <form
        onSubmit={form.handleSubmit(submit)}
        className="flex flex-col gap-4"
      >
        <fieldset
          disabled={form.formState.isSubmitting}
          className="flex min-w-0 flex-col gap-4"
        >
          {/* Omit field-level helper notes to keep the upload modal concise. */}
          <LegalSourceFileField<UploadLegalSourceDocumentFormValues>
            name="file"
            id="legal-source-file"
            labelKey="pages.legalSources.fileLabel"
            accept={LEGAL_SOURCE_SUPPORTED_MEDIA_TYPES.join(",")}
          />
          {/* Omit purposeHelp and manual header/effect metadata inputs (title, sourceEffectStatus, effectiveDate, provisionStatusesJson) because they are extracted from the uploaded file header. */}
          <LegalSourceSelectField<UploadLegalSourceDocumentFormValues>
            name="corpusRole"
            id="legal-source-upload-purpose"
            labelKey="pages.legalLifecycle.purpose"
            options={[...LEGAL_SOURCE_PURPOSE_OPTIONS]}
          />
          <LegalSourceSelectField<UploadLegalSourceDocumentFormValues>
            name="structureProfile"
            id="legal-source-structure-profile"
            labelKey="pages.legalSources.structureProfileLabel"
            options={LEGAL_SOURCE_STRUCTURE_PROFILE_OPTIONS.map((option) => ({
              ...option,
            }))}
          />
          {form.formState.errors.root?.server?.message ? (
            <p className="text-sm text-destructive" role="alert">
              {t(form.formState.errors.root.server.message)}
            </p>
          ) : null}
          <div>
            <Button
              type="submit"
              disabled={upload.isPending || form.formState.isSubmitting}
            >
              {t(
                upload.isPending
                  ? "pages.legalSources.submittingDocument"
                  : "pages.legalSources.upload",
              )}
              {upload.isPending ? (
                <Spinner data-icon="inline-end" aria-hidden="true" />
              ) : null}
            </Button>
          </div>
        </fieldset>
      </form>
    </FormProvider>
  );
}
