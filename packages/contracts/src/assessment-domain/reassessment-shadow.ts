import { z } from "zod";
import { CODE_RULE_VERDICTS } from "./code-impact.ts";

/**
 * Result of comparing one shadow verdict (a decision incremental reuse would have carried) with the decision the
 * real FULL run produced for the same rule. NOT_COMPARABLE means the real run did not give a comparable decision.
 */
export const SHADOW_OUTCOMES = {
  MATCH: "MATCH",
  MISMATCH: "MISMATCH",
  NOT_COMPARABLE: "NOT_COMPARABLE",
} as const;
export type ShadowOutcome =
  (typeof SHADOW_OUTCOMES)[keyof typeof SHADOW_OUTCOMES];

/** The parts of a decision the shadow comparison covers; a mismatch names every part that differs. */
export const SHADOW_COMPARED_FIELDS = {
  APPLICABILITY: "APPLICABILITY",
  COMPLIANCE: "COMPLIANCE",
  CRITERIA: "CRITERIA",
} as const;
export type ShadowComparedField =
  (typeof SHADOW_COMPARED_FIELDS)[keyof typeof SHADOW_COMPARED_FIELDS];

/** What is stored in `mismatchFields`: the differing parts and, for criteria, the criterion ids that differ. */
export const shadowMismatchFieldsSchema = z.strictObject({
  fields: z.array(z.enum(SHADOW_COMPARED_FIELDS)).min(1),
  criterionIds: z.array(z.string().min(1)),
});
export type ShadowMismatchFields = z.infer<typeof shadowMismatchFieldsSchema>;

const countSchema = z.number().int().nonnegative();
const ratioSchema = z.number().min(0).max(1).nullable();

/** Outcome counts of the would-reuse rules that carry one code verdict. */
export const shadowVerdictBreakdownSchema = z.strictObject({
  codeVerdict: z.enum(CODE_RULE_VERDICTS),
  wouldReuseRules: countSchema,
  match: countSchema,
  mismatch: countSchema,
  notComparable: countSchema,
  unresolved: countSchema,
});
export type ShadowVerdictBreakdown = z.infer<
  typeof shadowVerdictBreakdownSchema
>;

/**
 * Admin read model of the shadow gate (D8). Ratios are null when their denominator is zero, so an empty system
 * reports zeros and nulls rather than an error. Model-call, latency and gateway-retry figures are not part of it:
 * shadow adds no calls, and those come from the usage receipts of the real runs.
 */
export const shadowMetricsSchema = z.strictObject({
  /** Would-reuse rules whose real decision could be read: MATCH + MISMATCH. */
  shadowComparisons: countSchema,
  /** Would-reuse rules recorded in total, compared or not. */
  wouldReuseRules: countSchema,
  match: countSchema,
  mismatch: countSchema,
  notComparable: countSchema,
  /** Recorded rules whose real audit has not finished (or has not been compared yet). */
  unresolved: countSchema,
  /** MISMATCH rows that incremental reuse would have carried: the figure that must be zero to promote. */
  incorrectReuseCount: countSchema,
  /** MATCH / (MATCH + MISMATCH); null before the first comparison. */
  decisionAccuracy: ratioSchema,
  /** Rules of observed shadow plans that would still go to Root / all their rules; null without observed plans. */
  conservativeFallbackRate: ratioSchema,
  /** Would-reuse rules / all rules of observed shadow plans; null without observed plans. */
  rulesWouldReuseFraction: ratioSchema,
  observedReassessments: countSchema,
  observedPlanRules: countSchema,
  byCodeVerdict: z.array(shadowVerdictBreakdownSchema),
  generatedAt: z.iso.datetime(),
});
export type ShadowMetrics = z.infer<typeof shadowMetricsSchema>;
