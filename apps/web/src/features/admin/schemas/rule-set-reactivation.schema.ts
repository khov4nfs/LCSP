import { z } from "zod";
import { RULE_SET_REACTIVATION_REASONS } from "@lcsp/contracts/compliance-rule-set";

/**
 * Business purpose: Validate an Admin's explicit semantic-containment confirmation before reactivating a superseded Rule Set version.
 *
 * Business rules:
 * - Reactivation requires selecting the canonical reason (`SEMANTIC_AUTHORITY_CONTAINMENT`) and explicitly checking attestation confirmation.
 *
 * Execution flow:
 * 1. Validate that the attestation checkbox is true and reason matches the contract constant.
 *
 * Failure cases:
 * - Unchecked confirmation fails with the localized required message key.
 *
 * Side effects:
 * - Pure form validation schema; no network or storage effects.
 */
export const ruleSetReactivationFormSchema = z.object({
  reason: z.literal(
    RULE_SET_REACTIVATION_REASONS.SEMANTIC_AUTHORITY_CONTAINMENT,
  ),
  confirmsSemanticContainment: z.boolean().refine((value) => value === true, {
    message:
      "pages.complianceRuleSets.reactivation.errors.confirmationRequired",
  }),
});

export type RuleSetReactivationFormValues = z.infer<
  typeof ruleSetReactivationFormSchema
>;
