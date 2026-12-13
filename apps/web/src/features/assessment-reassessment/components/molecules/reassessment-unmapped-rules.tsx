"use client";

import type {
  ReassessmentOptions,
  ReassessmentPlanPayload,
} from "@lcsp/contracts/assessment-domain";
import { resolveMessage, type MessageKey } from "@lcsp/i18n";
import { TriangleAlertIcon } from "lucide-react";
import { Controller, useFormContext } from "react-hook-form";

import { useAppLocale } from "@/components/providers/locale-provider";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldError } from "@/components/ui/field";

import type { ReassessmentReviewFormValues } from "../../schemas/reassessment-form.schema";
import { reassessmentCopy } from "../../utils/reassessment-copy";
import { ruleConceptLabel } from "../../utils/reassessment-plan";

/**
 * Business purpose: Make sure the customer knows which of their rules will NOT be assessed in the chosen legal version,
 * and has to say so before starting, so nothing is dropped silently.
 * Business rules:
 * - Lists every requested rule that does not exist in the chosen legal version, by name, with the version it had before.
 * - Starting stays blocked until the customer acknowledges; the acknowledgement covers all listed rules at once.
 * Execution flow:
 * 1. Show the explanation and the rule names. 2. Bind one acknowledgement checkbox to the review form.
 * Failure cases:
 * - Rendering nothing when there are no unmapped rules; an unticked box is rejected by the review form's validation.
 * Side effects:
 * - Updates the review form's acknowledgement.
 */
export function ReassessmentUnmappedRules({
  plan,
  options,
}: {
  plan: ReassessmentPlanPayload;
  options: ReassessmentOptions;
}) {
  const locale = useAppLocale();
  const { control } = useFormContext<ReassessmentReviewFormValues>();
  if (plan.unmappedRules.length === 0) return null;
  return (
    <section aria-labelledby="reassessment-unmapped-heading" className="space-y-3">
      <Alert>
        <TriangleAlertIcon aria-hidden="true" />
        <AlertTitle id="reassessment-unmapped-heading">
          {reassessmentCopy(locale, "assessment.reassessment.review.unmappedHeading")}
        </AlertTitle>
        <AlertDescription>
          {reassessmentCopy(locale, "assessment.reassessment.review.unmappedBody")}
        </AlertDescription>
      </Alert>
      <ul className="max-h-60 space-y-1 overflow-y-auto rounded-lg border border-border p-3 text-sm">
        {plan.unmappedRules.map((rule) => (
          <li key={rule.assessmentRuleId}>
            {reassessmentCopy(locale, "assessment.reassessment.review.unmappedItem", {
              rule: ruleConceptLabel(options, rule.assessmentRuleId),
              version: rule.assessmentRuleVersion,
            })}
          </li>
        ))}
      </ul>
      <Controller
        control={control}
        name="acknowledged"
        render={({ field, fieldState }) => (
          <div className="space-y-1.5">
          <label
            htmlFor="reassessment-acknowledge"
            className="flex cursor-pointer items-start gap-3 text-sm font-medium"
          >
            <Checkbox
              id="reassessment-acknowledge"
              checked={field.value}
              onCheckedChange={(checked) => field.onChange(checked === true)}
              className="mt-0.5"
            />
            <span>
              {reassessmentCopy(locale, "assessment.reassessment.review.acknowledgeAll")}
            </span>
          </label>
          {fieldState.error?.message ? (
            <FieldError>
              {resolveMessage(locale, fieldState.error.message as MessageKey)}
            </FieldError>
          ) : null}
          </div>
        )}
      />
    </section>
  );
}
