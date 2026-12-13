"use client";

import { FormRadioField } from "@/components/molecules/form-radio-field";

import {
  REASSESSMENT_CONTEXT_OPTIONS,
  REASSESSMENT_FIELDS,
} from "../../config/reassessment.config";
import type { ReassessmentFormValues } from "../../schemas/reassessment-form.schema";

/**
 * Business purpose: Let the customer say whether to answer the business questions again or review earlier answers.
 * Business rules:
 * - Earlier answers are only suggestions; the choice never accepts anything on the customer's behalf.
 * Execution flow:
 * 1. Offer the two choices with their explanations.
 * Failure cases:
 * - None; both choices are always valid.
 * Side effects:
 * - Updates the form; nothing is sent until the customer previews.
 */
export function ReassessmentContextField() {
  return (
    <FormRadioField<ReassessmentFormValues>
      name={REASSESSMENT_FIELDS.businessContextMode}
      id="reassessment-context"
      legendKey="assessment.reassessment.context.heading"
      descriptionKey="assessment.reassessment.context.description"
      options={REASSESSMENT_CONTEXT_OPTIONS}
    />
  );
}
