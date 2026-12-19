"use client";

import { FormRadioField } from "@/components/molecules/form-radio-field";

import {
  REASSESSMENT_EXECUTION_OPTIONS,
  REASSESSMENT_FIELDS,
} from "../../config/reassessment.config";
import type { ReassessmentFormValues } from "../../schemas/reassessment-form.schema";

/**
 * Business purpose: Let the customer choose whether to carry over valid rule results from the previous
 * assessment (INCREMENTAL) or evaluate every selected rule from scratch (FULL).
 * Business rules:
 * - Defaults to INCREMENTAL when previously evaluated rules exist so valid decisions are reused.
 * Execution flow:
 * 1. Render the radio options bound to `executionMode` in react-hook-form context.
 * Failure cases:
 * - None; both modes are always valid.
 * Side effects:
 * - Updates form state only; nothing is submitted until preview.
 */
export function ReassessmentExecutionNote() {
  return (
    <section
      aria-labelledby="reassessment-execution-heading"
      className="rounded-lg border border-border bg-card p-4"
    >
      <FormRadioField<ReassessmentFormValues>
        name={REASSESSMENT_FIELDS.executionMode}
        id="reassessment-execution"
        legendKey="assessment.reassessment.execution.heading"
        descriptionKey="assessment.reassessment.execution.description"
        options={REASSESSMENT_EXECUTION_OPTIONS}
      />
    </section>
  );
}
