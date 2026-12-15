import { z } from "zod";

/** How one legal document relates to another. Derived from document structure, never inferred by a model. */
export const LEGAL_RELATION_KINDS = {
  LEGAL_BASIS: "LEGAL_BASIS",
  IMPLEMENTS: "IMPLEMENTS",
  AMENDS: "AMENDS",
  REPEALS: "REPEALS",
  REPLACES: "REPLACES",
  CITES: "CITES",
} as const;
export type LegalRelationKind =
  (typeof LEGAL_RELATION_KINDS)[keyof typeof LEGAL_RELATION_KINDS];

/** An amendment either adds or rewrites a provision, or only substitutes or deletes wording inside one. */
export const LEGAL_RELATION_GRANULARITIES = {
  PROVISION: "PROVISION",
  PHRASE: "PHRASE",
} as const;
export type LegalRelationGranularity =
  (typeof LEGAL_RELATION_GRANULARITIES)[keyof typeof LEGAL_RELATION_GRANULARITIES];

/**
 * What a confirmed amendment does to the wording of the provision it targets. Only these three are derived today;
 * inserting, suspending and conditional transitional effects are deliberately not modelled yet.
 */
export const LEGAL_EFFECT_OPERATIONS = {
  REPLACE_TEXT: "REPLACE_TEXT",
  REPLACE_PROVISION: "REPLACE_PROVISION",
  REMOVE_PROVISION: "REMOVE_PROVISION",
} as const;
export type LegalEffectOperation =
  (typeof LEGAL_EFFECT_OPERATIONS)[keyof typeof LEGAL_EFFECT_OPERATIONS];

/** Why an amendment did not change the effective wording of its target; the original text is never guessed at. */
export const LEGAL_EFFECTIVE_PROVISION_ISSUES = {
  NOT_CONFIRMED: "NOT_CONFIRMED",
  NOT_YET_EFFECTIVE: "NOT_YET_EFFECTIVE",
  TARGET_NOT_FOUND: "TARGET_NOT_FOUND",
  TARGET_REMOVED: "TARGET_REMOVED",
  OLD_TEXT_NOT_FOUND: "OLD_TEXT_NOT_FOUND",
  OLD_TEXT_AMBIGUOUS: "OLD_TEXT_AMBIGUOUS",
  INVALID_OPERATION: "INVALID_OPERATION",
  // Same-date amendments require review when the resulting wording depends on their order.
  SAME_DATE_CONFLICT: "SAME_DATE_CONFLICT",
} as const;
export type LegalEffectiveProvisionIssue =
  (typeof LEGAL_EFFECTIVE_PROVISION_ISSUES)[keyof typeof LEGAL_EFFECTIVE_PROVISION_ISSUES];

// Carry-forward and reassessment share a fail-closed policy. Future amendments alone do not block reliance today.
export const LEGAL_EFFECTIVE_PROVISION_BLOCKING_ISSUES: ReadonlySet<LegalEffectiveProvisionIssue> =
  new Set(
    Object.values(LEGAL_EFFECTIVE_PROVISION_ISSUES).filter(
      (issue) => issue !== LEGAL_EFFECTIVE_PROVISION_ISSUES.NOT_YET_EFFECTIVE,
    ),
  );

export const LEGAL_RELATION_REVIEW_STATES = {
  SUGGESTED: "SUGGESTED",
  CONFIRMED: "CONFIRMED",
  REJECTED: "REJECTED",
} as const;
export type LegalRelationReviewState =
  (typeof LEGAL_RELATION_REVIEW_STATES)[keyof typeof LEGAL_RELATION_REVIEW_STATES];

/** Whether a relation currently changes the effect status of its target. */
export const LEGAL_RELATION_EFFECT_STATES = {
  NOT_APPLICABLE: "NOT_APPLICABLE",
  PENDING_EFFECTIVE_DATE: "PENDING_EFFECTIVE_DATE",
  ACTIVE: "ACTIVE",
  BLOCKED_BY_MANUAL_STATUS: "BLOCKED_BY_MANUAL_STATUS",
} as const;
export type LegalRelationEffectState =
  (typeof LEGAL_RELATION_EFFECT_STATES)[keyof typeof LEGAL_RELATION_EFFECT_STATES];

export const LEGAL_RELATION_DIRECTIONS = {
  INCOMING: "INCOMING",
  OUTGOING: "OUTGOING",
  BOTH: "BOTH",
} as const;
export type LegalRelationDirection =
  (typeof LEGAL_RELATION_DIRECTIONS)[keyof typeof LEGAL_RELATION_DIRECTIONS];

/** Kinds that can change legal effect and therefore need an administrator's decision. */
export const LEGAL_RELATION_REVIEWABLE_KINDS: ReadonlySet<LegalRelationKind> =
  new Set([
    LEGAL_RELATION_KINDS.AMENDS,
    LEGAL_RELATION_KINDS.REPEALS,
    LEGAL_RELATION_KINDS.REPLACES,
  ]);

/**
 * Kinds that act on legal effect by default until an administrator rejects them. An amendment is deliberately
 * absent: it rewrites wording, so it acts only after an explicit confirmation.
 */
export const LEGAL_RELATION_AUTO_CONFIRMED_KINDS: ReadonlySet<LegalRelationKind> =
  new Set([LEGAL_RELATION_KINDS.REPEALS, LEGAL_RELATION_KINDS.REPLACES]);

/**
 * Business purpose: Build a Zod enum from a contract value-set object so schemas and constants never drift.
 *
 * Business rules:
 * - The accepted values are exactly the values of the `as const` object; none are added or hidden.
 *
 * Execution flow:
 * 1. Read the object's values.
 * 2. Return them as a non-empty tuple for `z.enum`.
 *
 * Failure cases:
 * - An empty object would produce an invalid enum; the contract objects are never empty.
 *
 * Side effects:
 * - None: pure projection.
 */
const enumValues = <T extends Record<string, string>>(values: T) =>
  Object.values(values) as [T[keyof T], ...T[keyof T][]];

const relationProvisionHierarchySchema = z.object({
  chapter: z.string().nullable().optional(),
  article: z.string().nullable().optional(),
  // A relation targeting the whole article can include its heading and all descendant provisions.
  articleText: z.string().nullable().optional(),
  clause: z.string().nullable().optional(),
  point: z.string().nullable().optional(),
});

export const legalDocumentRelationSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(enumValues(LEGAL_RELATION_KINDS)),
  granularity: z.enum(enumValues(LEGAL_RELATION_GRANULARITIES)).nullable(),
  reviewState: z.enum(enumValues(LEGAL_RELATION_REVIEW_STATES)),
  // Expose the warning independently of the review state used to evaluate legal effects.
  changedSinceRejection: z.boolean(),
  fromDocumentId: z.string().min(1),
  fromDocumentTitle: z.string().nullable().optional(),
  fromNodeId: z.string().min(1),
  fromLocator: z.string().nullable(),
  fromTitle: z.string().nullable().optional(),
  fromContent: z.string().nullable().optional(),
  fromHierarchy: relationProvisionHierarchySchema.nullable().optional(),
  toDocumentId: z.string().nullable(),
  toDocumentTitle: z.string().nullable().optional(),
  toNodeId: z.string().nullable(),
  toLocator: z.string().nullable(),
  toTitle: z.string().nullable().optional(),
  toContent: z.string().nullable().optional(),
  toHierarchy: relationProvisionHierarchySchema.nullable().optional(),
  targetText: z.string(),
  evidenceText: z.string(),
  effectiveDate: z.string().nullable(),
  effectEligibility: z.enum(enumValues(LEGAL_RELATION_EFFECT_STATES)),
  conflict: z.boolean(),
});
export type LegalDocumentRelationView = z.infer<
  typeof legalDocumentRelationSchema
>;
export const legalDocumentRelationListSchema = z.array(
  legalDocumentRelationSchema,
);

export const legalRelationListQuerySchema = z.object({
  documentId: z.string().min(1).optional(),
  nodeId: z.string().min(1).optional(),
  direction: z
    .enum(enumValues(LEGAL_RELATION_DIRECTIONS))
    .default(LEGAL_RELATION_DIRECTIONS.BOTH),
});
export type LegalRelationListQuery = z.infer<
  typeof legalRelationListQuerySchema
>;

export const reviewLegalRelationRequestSchema = z.object({
  decision: z.enum([
    LEGAL_RELATION_REVIEW_STATES.CONFIRMED,
    LEGAL_RELATION_REVIEW_STATES.REJECTED,
  ]),
});
export type ReviewLegalRelationRequest = z.infer<
  typeof reviewLegalRelationRequestSchema
>;
export type LegalRelationReviewDecision = z.infer<
  typeof reviewLegalRelationRequestSchema
>["decision"];
