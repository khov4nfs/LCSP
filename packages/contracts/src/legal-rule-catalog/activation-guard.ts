import { z } from "zod";
import { ruleSetDiffSchema } from "../compliance-rule-set/rule-set-diff.ts";

/** Whether an ACTIVE result can be carried into a new selection unchanged. */
export const ACTIVE_BASELINE_ITEM_STATUSES = {
  CURRENT: "CURRENT",
  STALE: "STALE",
  MISSING: "MISSING",
} as const;
export type ActiveBaselineItemStatus =
  (typeof ACTIVE_BASELINE_ITEM_STATUSES)[keyof typeof ACTIVE_BASELINE_ITEM_STATUSES];

export const legalRuleActivationPreviewSchema = z.strictObject({
  diff: ruleSetDiffSchema,
  activeRuleSetVersionId: z.uuid().nullable(),
  removedCount: z.number().int().nonnegative(),
  requiresAcknowledgement: z.boolean(),
});
export type LegalRuleActivationPreview = z.infer<
  typeof legalRuleActivationPreviewSchema
>;

export const activeBaselineItemSchema = z.strictObject({
  /** This catalog's LegalRule id, or null when the rule no longer exists in the catalog. */
  ruleId: z.uuid().nullable(),
  legalRuleId: z.string().min(1),
  status: z.enum(ACTIVE_BASELINE_ITEM_STATUSES),
  /** CURRENT: the ACTIVE result. STALE: the catalog's latest result, if any. MISSING: null. */
  resultId: z.uuid().nullable(),
  revision: z.number().int().positive().nullable(),
});
export const activeBaselineSchema = z.strictObject({
  activeRuleSetVersionId: z.uuid().nullable(),
  items: z.array(activeBaselineItemSchema),
});
export type ActiveBaseline = z.infer<typeof activeBaselineSchema>;
