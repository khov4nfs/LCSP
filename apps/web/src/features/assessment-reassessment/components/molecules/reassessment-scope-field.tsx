"use client";

import {
  REASSESSMENT_SCOPE_TYPES,
  type ReassessmentOptions,
} from "@lcsp/contracts/assessment-domain";

import { FormRadioField } from "@/components/molecules/form-radio-field";
import { useAppLocale } from "@/components/providers/locale-provider";

import {
  REASSESSMENT_FIELDS,
  REASSESSMENT_SCOPE_OPTIONS,
} from "../../config/reassessment.config";
import type { ReassessmentFormValues } from "../../schemas/reassessment-form.schema";
import { reassessmentCopy } from "../../utils/reassessment-copy";
import { ReassessmentRuleChecklist } from "./reassessment-rule-checklist";

/**
 * Business purpose: Let the customer choose which rules the new assessment covers.
 * Business rules:
 * - Reusing the earlier rules is offered only when the original assessment recorded a selection.
 * - The checklist is shown only under the "choose again" option.
 * Execution flow:
 * 1. Build the three options, filling the earlier-rules hint with the real count.
 * 2. Mount the checklist under the custom option.
 * Failure cases:
 * - An empty custom selection is reported by the checklist's validation message.
 * Side effects:
 * - Updates the form; nothing is sent until the customer previews.
 */
export function ReassessmentScopeField({
  options,
}: {
  options: ReassessmentOptions;
}) {
  const locale = useAppLocale();
  const previousCount = options.previousSelectedRuleIds.length;
  return (
    <FormRadioField<ReassessmentFormValues>
      name={REASSESSMENT_FIELDS.scopeType}
      id="reassessment-scope"
      legendKey="assessment.reassessment.scope.heading"
      descriptionKey="assessment.reassessment.scope.description"
      options={REASSESSMENT_SCOPE_OPTIONS.map((option) => {
        if (option.value === REASSESSMENT_SCOPE_TYPES.PREVIOUS_SELECTED_RULES) {
          return {
            value: option.value,
            labelKey: option.labelKey,
            disabled: previousCount === 0,
            description: reassessmentCopy(
              locale,
              "assessment.reassessment.scope.previousHint",
              { count: previousCount },
            ),
          };
        }
        return {
          value: option.value,
          labelKey: option.labelKey,
          descriptionKey: option.descriptionKey,
          content:
            option.value === REASSESSMENT_SCOPE_TYPES.CUSTOM ? (
              <ReassessmentRuleChecklist rules={options.rules} />
            ) : undefined,
        };
      })}
    />
  );
}
