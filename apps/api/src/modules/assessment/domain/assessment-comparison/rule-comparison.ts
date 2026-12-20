import {
  RULE_CHANGE_SIGNALS as SIG,
  RULE_COMPARISON_VERDICTS as V,
  RULE_LINEAGE_RELATIONSHIPS as REL,
  RULE_NOT_COMPARABLE_REASONS as NR,
  RULE_TRANSITIONS as T,
  RULE_TRANSITION_DETAILS,
  type AssessmentComparison,
  type RuleChangeSignal,
  type RuleComparison,
} from "@lcsp/contracts/assessment-domain";
import { classifyVerdictTransition } from "./rule-transition.js";
import {
  RULE_MATCH_KINDS as K,
  type RuleMatch,
  type RuleSnapshot,
} from "./types.js";

/**
 * Business purpose: Compare sorted legal basis identifiers.
 * Business rules:
 * - Inputs use canonical sorted keys.
 * Execution flow:
 * 1. Check the length and each position.
 * Failure cases:
 * - Different values indicate a changed legal basis.
 * Side effects:
 * - Reads only the supplied lists.
 */
const sameList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/**
 * Business purpose: Show which parts of a paired rule's identity and legal basis changed.
 * Business rules:
 * - Only trusted lineage can signal a verified replacement.
 * Execution flow:
 * 1. Compare rule versions, content and legal basis, then record the verified relationship.
 * Failure cases:
 * - An identical pair has no change signals.
 * Side effects:
 * - Returns an array without modifying the rules.
 */
function pairSignals(
  b: RuleSnapshot,
  t: RuleSnapshot,
  relationship: RuleMatch["relationship"],
): RuleChangeSignal[] {
  const s: RuleChangeSignal[] = [];
  if (b.assessmentRuleVersion !== t.assessmentRuleVersion)
    s.push(SIG.RULE_VERSION_CHANGED);
  if (b.contentDigest !== t.contentDigest) s.push(SIG.RULE_CONTENT_CHANGED);
  if (!sameList(b.legalRequirementIds, t.legalRequirementIds))
    s.push(SIG.LEGAL_REQUIREMENTS_CHANGED);
  if (!sameList(b.legalCitationKeys, t.legalCitationKeys))
    s.push(SIG.LEGAL_CITATIONS_CHANGED);
  if (relationship === REL.REPLACED) s.push(SIG.REPLACED_VIA_LINEAGE);
  return s;
}

/**
 * Business purpose: Assemble one comparison row for the customer.
 * Business rules:
 * - Absent counterparts and verdicts stay null.
 * Execution flow:
 * 1. Apply defaults then fill the match-specific fields.
 * Failure cases:
 * - A new or removed rule keeps a null counterpart.
 * Side effects:
 * - Returns a new comparison row.
 */
const row = (
  over: Partial<RuleComparison> &
    Pick<RuleComparison, "transition" | "lineageRelationship" | "concept">,
): RuleComparison => ({
  previousRuleId: null,
  currentRuleId: null,
  previousVerdict: null,
  currentVerdict: null,
  detail: null,
  applicabilityChange: null,
  notComparableReason: null,
  lineageGroupId: null,
  changeSignals: [],
  mainGroup: null,
  ...over,
});

/**
 * Business purpose: Turn matched rules into the per-rule comparison rows a customer reads, so every row states what
 * changed and why it can or cannot be compared.
 * Business rules:
 * - A match belongs in the comparison when at least one member was in scope. Keep all linked members of an included
 *   match so that a one-sided audit or a catalog split cannot look like a new rule or a one-to-one verdict pair.
 * - One-to-one pairs are classified by verdict; NEW/REMOVED rules have no counterpart verdict.
 * - Split, merged and unverified-lineage rules are never one-to-one compared: each member is NOT_COMPARABLE and
 *   shares a group id.
 * - Change signals list only differences proven by stored rule data, never causes.
 * - Provisional rows carry the decision pins from the same snapshots used for their verdicts.
 * Execution flow:
 * 1. Skip matches entirely outside both assessments' scopes.
 * 2. Build rows for the remaining matches and sort them by group, concept and IDs for a stable report.
 * Failure cases:
 * - When neither assessment covers any match, return an empty rule comparison.
 * Side effects:
 * - Pure calculation.
 */
export function compareMatchedRules(
  matches: readonly RuleMatch[],
): RuleComparison[] {
  const rows: RuleComparison[] = [];
  for (const m of matches) {
    // Catalog-wide matching resolves identity before this scope check, preserving an out-of-scope counterpart.
    if (m.kind === K.PAIR) {
      if (!m.base.inScope && !m.target.inScope) continue;
      const tr = classifyVerdictTransition(m.base.verdict, m.target.verdict);
      rows.push(
        row({
          ...tr,
          previousRuleId: m.base.assessmentRuleId,
          currentRuleId: m.target.assessmentRuleId,
          previousVerdict: m.base.verdict,
          currentVerdict: m.target.verdict,
          previousDecisionId: m.base.liveDecisionId,
          currentDecisionId: m.target.liveDecisionId,
          lineageRelationship: m.relationship,
          changeSignals: pairSignals(m.base, m.target, m.relationship),
          concept: m.target.concept,
          mainGroup: m.target.mainGroup,
        }),
      );
    } else if (m.kind === K.BASE_ONLY) {
      if (!m.base.inScope) continue;
      rows.push(
        row({
          transition: T.REMOVED_RULE,
          previousRuleId: m.base.assessmentRuleId,
          previousVerdict: m.base.verdict,
          previousDecisionId: m.base.liveDecisionId,
          lineageRelationship: m.relationship,
          concept: m.base.concept,
          mainGroup: m.base.mainGroup,
        }),
      );
    } else if (m.kind === K.TARGET_ONLY) {
      if (!m.target.inScope) continue;
      rows.push(
        row({
          transition: T.NEW_RULE,
          currentRuleId: m.target.assessmentRuleId,
          currentVerdict: m.target.verdict,
          currentDecisionId: m.target.liveDecisionId,
          lineageRelationship: m.relationship,
          concept: m.target.concept,
          mainGroup: m.target.mainGroup,
        }),
      );
    } else {
      // Include the entire lineage group when any of its members was selected.
      if (
        !m.base.some((rule) => rule.inScope) &&
        !m.target.some((rule) => rule.inScope)
      )
        continue;
      const reason = m.unverified ? NR.LINEAGE_UNVERIFIED : NR.SPLIT_OR_MERGED;
      const common = {
        transition: T.NOT_COMPARABLE,
        notComparableReason: reason,
        lineageRelationship: m.relationship,
        lineageGroupId: m.groupId,
      } as const;
      for (const b of m.base)
        rows.push(
          row({
            ...common,
            previousRuleId: b.assessmentRuleId,
            previousVerdict: b.verdict,
            previousDecisionId: b.liveDecisionId,
            concept: b.concept,
            mainGroup: b.mainGroup,
          }),
        );
      for (const t of m.target)
        rows.push(
          row({
            ...common,
            currentRuleId: t.assessmentRuleId,
            currentVerdict: t.verdict,
            currentDecisionId: t.liveDecisionId,
            concept: t.concept,
            mainGroup: t.mainGroup,
          }),
        );
    }
  }
  return rows.sort((a, b) =>
    `${a.lineageGroupId ?? ""}|${a.concept}|${a.previousRuleId ?? ""}|${a.currentRuleId ?? ""}`.localeCompare(
      `${b.lineageGroupId ?? ""}|${b.concept}|${b.previousRuleId ?? ""}|${b.currentRuleId ?? ""}`,
    ),
  );
}

const DECIDED: ReadonlySet<string> = new Set([
  V.COMPLIANT,
  V.NON_COMPLIANT,
  V.INSUFFICIENT_EVIDENCE,
]);
/**
 * Business purpose: Count verdicts over the common rule population.
 * Business rules:
 * - Only one-to-one applicable and decided pairs contribute.
 * Execution flow:
 * 1. Count each applicable verdict for the selected side.
 * Failure cases:
 * - An empty population yields zero counts.
 * Side effects:
 * - Returns counts without persistence.
 */
const tally = (verdicts: string[]) => ({
  compliant: verdicts.filter((v) => v === V.COMPLIANT).length,
  nonCompliant: verdicts.filter((v) => v === V.NON_COMPLIANT).length,
  insufficientEvidence: verdicts.filter((v) => v === V.INSUFFICIENT_EVIDENCE)
    .length,
});

/**
 * Business purpose: Give the dashboard honest headline numbers for the rules that can actually be compared.
 * Business rules:
 * - The common set contains only one-to-one pairs applicable and decided in BOTH assessments; percentages are
 *   computed over it, so "18/30 -> 24/30" always refers to the same 30 rules.
 * - Applicability changes, not-run rules, groups, NEW and REMOVED rules are counted separately, never as compliant.
 * Execution flow:
 * 1. Select common pairs.
 * 2. Tally verdicts per side.
 * 3. Count transitions.
 * Failure cases:
 * - Empty inputs return an empty result or the documented fallback.
 * Side effects:
 * - Pure calculation.
 */
export function summarizeComparison(
  rules: readonly RuleComparison[],
): AssessmentComparison["summary"] {
  const common = rules.filter(
    (r) =>
      r.previousVerdict &&
      r.currentVerdict &&
      r.previousRuleId &&
      r.currentRuleId &&
      r.lineageGroupId === null &&
      DECIDED.has(r.previousVerdict) &&
      DECIDED.has(r.currentVerdict),
  );
  /**
   * Business purpose: Count transition rows in the summary.
   * Business rules:
   * - Grouped lineage members contribute their individual rows.
   * Execution flow:
   * 1. Count rows with the requested transition.
   * Failure cases:
   * - An absent transition returns zero.
   * Side effects:
   * - Reads the supplied rows.
   */
  const count = (t: string) => rules.filter((r) => r.transition === t).length;
  return {
    commonRuleCount: common.length,
    base: tally(common.map((r) => r.previousVerdict!)),
    target: tally(common.map((r) => r.currentVerdict!)),
    improved: count(T.IMPROVED),
    regressed: count(T.REGRESSED),
    issueRemains: rules.filter(
      (r) =>
        r.transition === T.UNCHANGED &&
        r.detail === RULE_TRANSITION_DETAILS.ISSUE_REMAINS,
    ).length,
    newRules: count(T.NEW_RULE),
    removedRules: count(T.REMOVED_RULE),
    notComparable: count(T.NOT_COMPARABLE),
  };
}

/**
 * Business purpose: Tell the reader when two assessments did not cover the same rules or legal basis, so a
 * compliance percentage is not mistaken for like-for-like or for the statutory risk classification.
 * Business rules:
 * - Equivalent scopes use the same rule set and contain the same applicable rule identities.
 * - Rules without a one-to-one counterpart stay in their own side's scope list.
 * Execution flow:
 * 1. Compare paired scopes and collect in-scope rules without paired counterparts.
 * 2. Combine with the rule-set and scope-mode comparison.
 * Failure cases:
 * - Empty inputs return an empty result or the documented fallback.
 * Side effects:
 * - Pure calculation.
 */
export function computeScopeDifference(
  matches: readonly RuleMatch[],
  baseScopeMode: string,
  targetScopeMode: string,
  sameRuleSet: boolean,
): AssessmentComparison["scope"] {
  const onlyInBaseScope: string[] = [];
  const onlyInTargetScope: string[] = [];
  for (const m of matches) {
    if (m.kind === K.PAIR) {
      if (m.base.inScope && !m.target.inScope)
        onlyInBaseScope.push(m.base.assessmentRuleId);
      if (!m.base.inScope && m.target.inScope)
        onlyInTargetScope.push(m.target.assessmentRuleId);
    } else {
      // One-sided or grouped rules have no equivalent rule on the other side of the comparison.
      const baseRules =
        m.kind === K.GROUP ? m.base : m.kind === K.BASE_ONLY ? [m.base] : [];
      const targetRules =
        m.kind === K.GROUP
          ? m.target
          : m.kind === K.TARGET_ONLY
            ? [m.target]
            : [];
      for (const rule of baseRules)
        if (rule.inScope) onlyInBaseScope.push(rule.assessmentRuleId);
      for (const rule of targetRules)
        if (rule.inScope) onlyInTargetScope.push(rule.assessmentRuleId);
    }
  }
  return {
    equivalent:
      sameRuleSet &&
      baseScopeMode === targetScopeMode &&
      onlyInBaseScope.length === 0 &&
      onlyInTargetScope.length === 0,
    sameRuleSet,
    onlyInBaseScope: onlyInBaseScope.sort(),
    onlyInTargetScope: onlyInTargetScope.sort(),
  };
}
