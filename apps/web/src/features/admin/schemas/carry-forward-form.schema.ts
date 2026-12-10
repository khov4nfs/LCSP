import { z } from "zod";
import type { CarryForwardRequest } from "@lcsp/contracts/legal-rule-catalog";

/**
 * Business purpose: Keep the Admin's carry-forward choices as one form value, so checking and carrying use exactly what was chosen.
 *
 * Business rules:
 * - An earlier catalog must be chosen; the API still decides whether it can be carried from.
 * - Confirming that the unchanged rules still apply to the new source needs a non-blank reason, mirroring the API contract.
 *
 * Execution flow:
 * 1. Require a base catalog.
 * 2. When the Admin confirms, require a reason after trimming.
 *
 * Failure cases:
 * - A missing catalog, or a confirmation without a reason, fails with a message key resolved from @lcsp/i18n.
 *
 * Side effects:
 * - Pure validation; nothing is sent.
 */
export const carryForwardFormSchema = z
  .object({
    baseCatalogVersionId: z.string().min(1, "carryForward.baseRequired"),
    confirm: z.boolean(),
    reason: z.string().max(2000),
  })
  .superRefine((values, context) => {
    if (values.confirm && values.reason.trim().length === 0)
      context.addIssue({
        code: "custom",
        path: ["reason"],
        message: "carryForward.reasonRequired",
      });
  });

export type CarryForwardFormValues = z.infer<typeof carryForwardFormSchema>;

/**
 * Business purpose: Turn the Admin's choices into the request the API accepts, for a check or a real run.
 *
 * Business rules:
 * - A confirmation and its reason are sent only when the Admin ticked the confirmation; a reason typed and then unticked is never sent.
 * - The reason is sent trimmed, so audit text carries no stray whitespace.
 *
 * Execution flow:
 * 1. Start from the base catalog and the dry-run choice.
 * 2. Add the confirmation only when it was given.
 *
 * Failure cases:
 * - None; callers validate the form before building a request.
 *
 * Side effects:
 * - Pure construction; nothing is sent.
 */
export function buildCarryForwardRequest(
  values: CarryForwardFormValues,
  dryRun: boolean,
): CarryForwardRequest {
  return {
    baseCatalogVersionId: values.baseCatalogVersionId,
    dryRun,
    ...(values.confirm && {
      selfAttestation: {
        confirmsSelfAttestation: true as const,
        reason: values.reason.trim(),
      },
    }),
  };
}
