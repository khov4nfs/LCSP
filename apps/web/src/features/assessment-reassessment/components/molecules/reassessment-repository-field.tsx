"use client";

import {
  REASSESSMENT_SELECTOR_TYPES,
  type ReassessmentOptions,
} from "@lcsp/contracts/assessment-domain";
import { useFormContext } from "react-hook-form";

import { FormRadioField } from "@/components/molecules/form-radio-field";
import { FormTextField } from "@/components/molecules/form-text-field";
import { useAppLocale } from "@/components/providers/locale-provider";

import {
  REASSESSMENT_REVISION_INPUTS,
  REASSESSMENT_REVISION_OPTIONS,
} from "../../config/reassessment.config";
import type { ReassessmentFormValues } from "../../schemas/reassessment-form.schema";
import { reassessmentCopy } from "../../utils/reassessment-copy";
import { shortCommit } from "../../utils/reassessment-request";

type RepositoryOption = ReassessmentOptions["repositories"][number];

/**
 * Business purpose: Let the customer choose which version of one repository to assess, with the extra input each
 * choice needs shown only when it is chosen.
 * Business rules:
 * - Keeping the previous commit needs no input; a branch, commit or tag needs the customer to name it.
 * - Switching choice clears what was typed for the previous one, and a branch choice starts from the branch the
 *   original assessment used, so the customer never submits text that belongs to another kind of choice.
 * Execution flow:
 * 1. Show the repository with its assessed commit. 2. Offer the four choices with their inputs.
 * 3. On a change of choice, reset the typed value and its error.
 * Failure cases:
 * - Missing or malformed text is reported under the input by the form's validation.
 * Side effects:
 * - Updates the form fields of this repository; nothing is sent until the customer previews.
 */
export function ReassessmentRepositoryField({
  index,
  repository,
}: {
  index: number;
  repository: RepositoryOption;
}) {
  const locale = useAppLocale();
  const { setValue, clearErrors } = useFormContext<ReassessmentFormValues>();
  const valueName = `repositories.${index}.value` as const;

  const options = REASSESSMENT_REVISION_OPTIONS.map((option) => {
    const input =
      option.value === REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT
        ? undefined
        : REASSESSMENT_REVISION_INPUTS[option.value];
    return {
      value: option.value,
      labelKey: option.labelKey,
      descriptionKey: option.descriptionKey,
      content: input ? (
        <FormTextField<ReassessmentFormValues>
          name={valueName}
          id={`reassessment-repository-${index}-value`}
          labelKey={input.labelKey}
          placeholderKey={input.placeholderKey}
          autoComplete="off"
        />
      ) : undefined,
    };
  });

  function resetTypedValue(mode: string) {
    setValue(
      valueName,
      mode === REASSESSMENT_SELECTOR_TYPES.BRANCH
        ? (repository.branch ?? "")
        : "",
      { shouldDirty: true },
    );
    clearErrors(valueName);
  }

  return (
    <div className="space-y-3 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold break-all">
          {repository.repositoryFullName}
        </h3>
        <code className="rounded-sm bg-muted px-1.5 py-0.5 text-xs">
          {reassessmentCopy(locale, "assessment.reassessment.base.commit", {
            commit: shortCommit(repository.commit),
          })}
        </code>
      </div>
      {repository.sourcePathPrefix ? (
        <p className="text-xs break-all text-muted-foreground">
          {reassessmentCopy(
            locale,
            "assessment.reassessment.repositories.sourceFolder",
            { path: repository.sourcePathPrefix },
          )}
        </p>
      ) : null}
      <FormRadioField<ReassessmentFormValues>
        name={`repositories.${index}.mode`}
        id={`reassessment-repository-${index}-mode`}
        legendKey="assessment.reassessment.repositories.heading"
        legendSuffix={repository.repositoryFullName}
        options={options}
        onValueChange={resetTypedValue}
      />
    </div>
  );
}
