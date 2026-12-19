import {
  REASSESSMENT_BUSINESS_CONTEXT_MODES,
  REASSESSMENT_EXECUTION_MODES,
  REASSESSMENT_LEGAL_VERSION_TYPES,
  REASSESSMENT_RUN_TIMINGS,
  REASSESSMENT_SCOPE_TYPES,
  REASSESSMENT_SELECTOR_TYPES,
  type ReassessmentRunTiming,
} from "@lcsp/contracts/assessment-domain";
import { z } from "zod";

import { REASSESSMENT_VALIDATION_KEYS } from "../config/reassessment.config";

/** A full commit id; shorter or symbolic text is a branch or tag, never a commit. */
const FULL_COMMIT_ID = /^[0-9a-f]{40,64}$/iu;

export const reassessmentRepositoryFormSchema = z
  .object({
    baseRepositorySnapshotId: z.string().min(1),
    mode: z.enum(REASSESSMENT_SELECTOR_TYPES),
    value: z.string(),
  })
  .superRefine((repository, context) => {
    if (repository.mode === REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT) return;
    const text = repository.value.trim();
    if (!text) {
      context.addIssue({
        code: "custom",
        path: ["value"],
        message: REASSESSMENT_VALIDATION_KEYS.revisionRequired,
      });
    } else if (
      repository.mode === REASSESSMENT_SELECTOR_TYPES.COMMIT &&
      !FULL_COMMIT_ID.test(text)
    ) {
      context.addIssue({
        code: "custom",
        path: ["value"],
        message: REASSESSMENT_VALIDATION_KEYS.commitInvalid,
      });
    }
  });

/** What the customer chose on the configure screen. The server resolves it to exact commits and ids. */
export const reassessmentFormSchema = z
  .object({
    repositories: z.array(reassessmentRepositoryFormSchema).min(1),
    legalMode: z.enum(REASSESSMENT_LEGAL_VERSION_TYPES),
    ruleSetVersionId: z.string(),
    scopeType: z.enum(REASSESSMENT_SCOPE_TYPES),
    customRuleIds: z.array(z.string()),
    businessContextMode: z.enum(REASSESSMENT_BUSINESS_CONTEXT_MODES),
    executionMode: z.enum(REASSESSMENT_EXECUTION_MODES),
  })
  .superRefine((form, context) => {
    if (
      form.legalMode === REASSESSMENT_LEGAL_VERSION_TYPES.SPECIFIC_RULE_SET &&
      !form.ruleSetVersionId
    ) {
      context.addIssue({
        code: "custom",
        path: ["ruleSetVersionId"],
        message: REASSESSMENT_VALIDATION_KEYS.ruleSetRequired,
      });
    }
    if (
      form.scopeType === REASSESSMENT_SCOPE_TYPES.CUSTOM &&
      form.customRuleIds.length === 0
    ) {
      context.addIssue({
        code: "custom",
        path: ["customRuleIds"],
        message: REASSESSMENT_VALIDATION_KEYS.rulesRequired,
      });
    }
  });
export type ReassessmentFormValues = z.infer<typeof reassessmentFormSchema>;

/**
 * Business purpose: Make the customer acknowledge rules that will not be assessed, and only when there are any.
 * Business rules:
 * - The acknowledgement is required only when the reviewed plan lists rules missing from the chosen legal version.
 * - With nothing to acknowledge, the single checkbox never blocks starting.
 * Execution flow:
 * 1. Build a schema holding the acknowledgement.
 * 2. Add a rule that fails an unticked box when acknowledgement is required.
 * Failure cases:
 * - An unticked required acknowledgement fails with the "confirm which rules will not be assessed" message key.
 * Side effects:
 * - Pure construction of a validation schema.
 */
export function buildReassessmentReviewSchema(requiresAcknowledgement: boolean) {
  return z
    .object({
      acknowledged: z.boolean(),
      runTiming: z
        .enum(REASSESSMENT_RUN_TIMINGS)
        .default(REASSESSMENT_RUN_TIMINGS.DEFERRED),
    })
    .refine((review) => !requiresAcknowledgement || review.acknowledged, {
      path: ["acknowledged"],
      message: REASSESSMENT_VALIDATION_KEYS.unmappedNotAcknowledged,
    });
}
export type ReassessmentReviewFormValues = {
  acknowledged: boolean;
  runTiming: ReassessmentRunTiming;
};
