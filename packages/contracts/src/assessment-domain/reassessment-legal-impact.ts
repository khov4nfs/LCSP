import { z } from "zod";
import { CODE_IMPACT_REASONS, CODE_RULE_VERDICTS } from "./code-impact.ts";
import { legalChangeSchema, MANIFEST_COMPONENTS } from "./legal-dependency.ts";
import { ruleIdentitySchema } from "./rule-audits.ts";

// These classifications explain the planned work independently of the execution outcome.
export const REASSESSMENT_RULE_ACTIONS = {
  REVALIDATE: "REVALIDATE",
  REEVALUATE: "REEVALUATE",
  REINVESTIGATE: "REINVESTIGATE",
  NEW_RULE: "NEW_RULE",
  REMOVED_RULE: "REMOVED_RULE",
  REQUIRES_REVIEW: "REQUIRES_REVIEW",
} as const;
export type ReassessmentRuleAction =
  (typeof REASSESSMENT_RULE_ACTIONS)[keyof typeof REASSESSMENT_RULE_ACTIONS];

// Clients can translate these codes without relying on prose or internal database identifiers.
export const REASSESSMENT_PLAN_REASONS = {
  NO_LEGAL_CHANGE: "NO_LEGAL_CHANGE",
  BASE_MANIFEST_MISSING: "BASE_MANIFEST_MISSING",
  MANIFEST_INCOMPLETE: "MANIFEST_INCOMPLETE",
  EFFECT_UNRESOLVED: "EFFECT_UNRESOLVED",
  LINEAGE_UNVERIFIED: "LINEAGE_UNVERIFIED",
  LINEAGE_REBOUND: "LINEAGE_REBOUND",
  NEW_OBLIGATION: "NEW_OBLIGATION",
  OBLIGATION_REMOVED: "OBLIGATION_REMOVED",
  PROVISIONS_CHANGED: "PROVISIONS_CHANGED",
  INCOMING_RELATION_CHANGED: "INCOMING_RELATION_CHANGED",
  APPLICABILITY_CHANGED: "APPLICABILITY_CHANGED",
  EXCEPTIONS_CHANGED: "EXCEPTIONS_CHANGED",
  DEFINITIONS_CHANGED: "DEFINITIONS_CHANGED",
  RULE_CONTENT_CHANGED: "RULE_CONTENT_CHANGED",
  EFFECT_POLICY_CHANGED: "EFFECT_POLICY_CHANGED",
  SEMANTIC_CLOSURE_CHANGED: "SEMANTIC_CLOSURE_CHANGED",
  CODE_CHANGED: "CODE_CHANGED",
  ...CODE_IMPACT_REASONS,
} as const;

// A nullable decision/digest keeps removed and historically unrecorded obligations representable.
// Code fields are optional so legal-only and historical plan entries keep their original shape.
export const reassessmentRulePlanEntrySchema = z
  .strictObject({
    assessmentRuleId: z.string().min(1),
    action: z.enum(REASSESSMENT_RULE_ACTIONS),
    reasons: z.array(z.enum(REASSESSMENT_PLAN_REASONS)),
    changedComponents: z.array(z.enum(MANIFEST_COMPONENTS)),
    needsHumanReview: z.boolean(),
    targetDependencyDigest: z.string().nullable(),
    baseDecisionId: z.uuid().nullable(),
    codeVerdict: z.enum(CODE_RULE_VERDICTS).optional(),
    rebindRequired: z.boolean().optional(),
    codeReasons: z.array(z.enum(CODE_IMPACT_REASONS)).optional(),
  })
  .refine(
    (entry) =>
      entry.codeVerdict === undefined || entry.codeReasons !== undefined,
    {
      path: ["codeReasons"],
      message: "CODE_VERDICT_REQUIRES_REASONS",
    },
  );
export type ReassessmentRulePlanEntry = z.infer<
  typeof reassessmentRulePlanEntrySchema
>;

// Confirmation binds the entire target legal projection and the frozen review scope.
export const legalImpactSchema = z.strictObject({
  legalProjectionDigest: z.string().min(1),
  // Separate digest of administrator rule-lineage decisions that governed the preview scope.
  ruleLineageDigest: z.string().min(1).optional(),
  effectPolicyRevision: z.string().min(1),
  evaluatedAt: z.iso.datetime(),
  rulePlan: z.array(reassessmentRulePlanEntrySchema),
  newRules: z.array(ruleIdentitySchema),
  removedRules: z.array(ruleIdentitySchema),
  reviewRules: z.array(ruleIdentitySchema),
  changes: z.array(legalChangeSchema),
  uncoveredNewProvisions: z.array(
    z.strictObject({ documentId: z.string(), locator: z.string() }),
  ),
});
export type LegalImpact = z.infer<typeof legalImpactSchema>;
