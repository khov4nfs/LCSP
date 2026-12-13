"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import type { ReassessmentOptions } from "@lcsp/contracts/assessment-domain";
import { resolveMessage, type MessageKey } from "@lcsp/i18n";
import type { ReactNode } from "react";
import { FormProvider, useForm } from "react-hook-form";

import { useAppLocale } from "@/components/providers/locale-provider";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

import {
  reassessmentFormSchema,
  type ReassessmentFormValues,
} from "../../schemas/reassessment-form.schema";
import { reassessmentCopy } from "../../utils/reassessment-copy";
import { ReassessmentBaseSummary } from "../molecules/reassessment-base-summary";
import { ReassessmentContextField } from "../molecules/reassessment-context-field";
import { ReassessmentExecutionNote } from "../molecules/reassessment-execution-note";
import { ReassessmentLegalField } from "../molecules/reassessment-legal-field";
import { ReassessmentRepositoryField } from "../molecules/reassessment-repository-field";
import { ReassessmentScopeField } from "../molecules/reassessment-scope-field";

function FormSection({
  id,
  children,
}: {
  id: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className="space-y-4 rounded-lg border border-border bg-card p-4"
    >
      {children}
    </section>
  );
}

/**
 * Business purpose: Let the customer choose what a reassessment should use, then preview it before anything is created.
 * Business rules:
 * - Starts from "same code, same legal version, same rules" so only deliberate changes alter the assessment.
 * - Form state lives in react-hook-form and is validated by the feature schema; field components bind through the form
 *   context instead of receiving values and errors from this container.
 * - Previewing creates and bills nothing; the next screen shows exactly what would run.
 * Execution flow:
 * 1. Show the original assessment, then the code, legal, scope and business-context choices and the run type.
 * 2. Validate on submit and hand the choices to the caller to turn into a preview.
 * Failure cases:
 * - Invalid choices are explained inline under the field; a refused preview is shown above the button.
 * Side effects:
 * - None here; the caller sends the preview request.
 */
export function ReassessmentForm({
  options,
  defaultValues,
  errorKey,
  onPreview,
}: {
  options: ReassessmentOptions;
  defaultValues: ReassessmentFormValues;
  /** Why the last preview was refused, if it was. */
  errorKey: MessageKey | null;
  /** Resolves when the preview finished; the form stays locked while it runs. */
  onPreview: (values: ReassessmentFormValues) => Promise<void>;
}) {
  const locale = useAppLocale();
  const form = useForm<ReassessmentFormValues>({
    resolver: zodResolver(reassessmentFormSchema),
    defaultValues,
  });

  return (
    <FormProvider {...form}>
      <form
        noValidate
        onSubmit={(event) => void form.handleSubmit(onPreview)(event)}
        className="space-y-5"
      >
        <ReassessmentBaseSummary options={options} />

        <FormSection id="reassessment-repositories-heading">
          <div className="space-y-1">
            <h2
              id="reassessment-repositories-heading"
              className="text-base font-semibold"
            >
              {reassessmentCopy(locale, "assessment.reassessment.repositories.heading")}
            </h2>
            <p className="text-sm text-muted-foreground">
              {reassessmentCopy(
                locale,
                "assessment.reassessment.repositories.description",
              )}
            </p>
          </div>
          {options.repositories.map((repository, index) => (
            <ReassessmentRepositoryField
              key={repository.baseRepositorySnapshotId}
              index={index}
              repository={repository}
            />
          ))}
        </FormSection>

        <FormSection id="reassessment-legal-section">
          <ReassessmentLegalField options={options} />
        </FormSection>

        <FormSection id="reassessment-scope-section">
          <ReassessmentScopeField options={options} />
        </FormSection>

        <FormSection id="reassessment-context-section">
          <ReassessmentContextField />
        </FormSection>

        <ReassessmentExecutionNote />

        {errorKey ? (
          <Alert variant="destructive">
            <AlertDescription>{resolveMessage(locale, errorKey)}</AlertDescription>
          </Alert>
        ) : null}

        <div className="flex justify-end">
          <Button
            type="submit"
            size="lg"
            disabled={form.formState.isSubmitting}
            aria-busy={form.formState.isSubmitting}
          >
            {reassessmentCopy(
              locale,
              form.formState.isSubmitting
                ? "assessment.reassessment.actions.previewing"
                : "assessment.reassessment.actions.preview",
            )}
          </Button>
        </div>
      </form>
    </FormProvider>
  );
}
