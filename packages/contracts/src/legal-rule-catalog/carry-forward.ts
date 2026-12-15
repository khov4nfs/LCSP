import { z } from "zod";

/**
 * How a rule prepared on the base Legal Source Version stands on a draft that inherited its provisions.
 * Only UNCHANGED results may be carried onto the draft without a new preparation.
 */
export const CARRY_FORWARD_CLASSIFICATIONS = {
  UNCHANGED: "UNCHANGED",
  AMENDED: "AMENDED",
  // A scoped blocking effect prevents reuse even when both stored readings match.
  EFFECT_UNRESOLVED: "EFFECT_UNRESOLVED",
  CONTENT_CHANGED: "CONTENT_CHANGED",
  CITATION_REMOVED: "CITATION_REMOVED",
} as const;
export type CarryForwardClassification =
  (typeof CARRY_FORWARD_CLASSIFICATIONS)[keyof typeof CARRY_FORWARD_CLASSIFICATIONS];

/** What happened to one cited provision between the base source and the draft. */
export const CARRY_FORWARD_CITATION_CHANGES = {
  // Identify the uncertain citation independently of the rule's highest-severity classification.
  EFFECT_UNRESOLVED: "EFFECT_UNRESOLVED",
  AMENDED: "AMENDED",
  CONTENT_CHANGED: "CONTENT_CHANGED",
  REMOVED: "REMOVED",
} as const;
export type CarryForwardCitationChange =
  (typeof CARRY_FORWARD_CITATION_CHANGES)[keyof typeof CARRY_FORWARD_CITATION_CHANGES];

/** What carry-forward did with one rule prepared on the base catalog. */
export const CARRY_FORWARD_OUTCOMES = {
  /** A new revision was recorded on the target catalog, copied from the base result. */
  CARRIED: "CARRIED",
  /** The target already holds the same legal material, so no revision was needed. */
  ALREADY_CURRENT: "ALREADY_CURRENT",
  /** A cited provision changed, was amended or was removed, so the rule must be prepared again. */
  NEEDS_PREPARATION: "NEEDS_PREPARATION",
  /** The stored result cannot be expressed as an import and is never reshaped. */
  NOT_PORTABLE: "NOT_PORTABLE",
  /** The import could not bind the rule to exactly one rule of the target catalog. */
  UNMATCHED: "UNMATCHED",
} as const;
export type CarryForwardOutcome =
  (typeof CARRY_FORWARD_OUTCOMES)[keyof typeof CARRY_FORWARD_OUTCOMES];

/** Most new provisions listed in a report; the count is always exact. */
export const CARRY_FORWARD_NEW_PROVISION_LIST_LIMIT = 200;

export const carryForwardRequestSchema = z.strictObject({
  /** The catalog whose prepared results are carried onto the catalog named in the URL. */
  baseCatalogVersionId: z.uuid(),
  /** Report what would be carried without recording anything. */
  dryRun: z.boolean().default(false),
  /**
   * Carried results need fresh approval for the new source. An Admin may confirm them personally, with a reason
   * that is audited; without it each rule needs an independent approval, exactly as for any import.
   */
  selfAttestation: z
    .strictObject({
      confirmsSelfAttestation: z.literal(true),
      reason: z.string().trim().min(1).max(2000),
    })
    .optional(),
});
export type CarryForwardRequest = z.infer<typeof carryForwardRequestSchema>;

export const carryForwardRuleReportSchema = z.strictObject({
  /** The rule's legalRuleId on the base catalog. */
  legalRuleId: z.string().min(1),
  title: z.string(),
  outcome: z.enum(CARRY_FORWARD_OUTCOMES),
  /** Null when the rule was not classified because its stored result could not be read. */
  classification: z.enum(CARRY_FORWARD_CLASSIFICATIONS).nullable(),
  changes: z.array(
    z.strictObject({
      documentId: z.string(),
      locator: z.string(),
      change: z.enum(CARRY_FORWARD_CITATION_CHANGES),
    }),
  ),
  /** Why the import could not bind the rule; set only for UNMATCHED. */
  unmatchedReason: z.string().min(1).nullable(),
  /** The result recorded on the target catalog; null unless CARRIED on a real run. */
  resultId: z.uuid().nullable(),
  revision: z.number().int().positive().nullable(),
});
export type CarryForwardRuleReport = z.infer<
  typeof carryForwardRuleReportSchema
>;

export const carryForwardReportSchema = z.strictObject({
  baseCatalogVersionId: z.uuid(),
  targetCatalogVersionId: z.uuid(),
  dryRun: z.boolean(),
  counts: z.strictObject({
    CARRIED: z.number().int().nonnegative(),
    ALREADY_CURRENT: z.number().int().nonnegative(),
    NEEDS_PREPARATION: z.number().int().nonnegative(),
    NOT_PORTABLE: z.number().int().nonnegative(),
    UNMATCHED: z.number().int().nonnegative(),
  }),
  rules: z.array(carryForwardRuleReportSchema),
  /** Provisions the target source has and the base source did not; nothing is prepared for them. */
  newProvisionCount: z.number().int().nonnegative(),
  newProvisions: z
    .array(z.strictObject({ documentId: z.string(), locator: z.string() }))
    .max(CARRY_FORWARD_NEW_PROVISION_LIST_LIMIT),
});
export type CarryForwardReport = z.infer<typeof carryForwardReportSchema>;
