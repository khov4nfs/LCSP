// rule-set-diff.ts
import {
  RULE_SET_DIFF_CHANGE_KINDS as K,
  type RuleSetDiff,
} from "@lcsp/contracts/compliance-rule-set";
import type { RuleCatalogGroupId } from "@lcsp/contracts/assessment-domain";

export interface RuleFingerprint {
  assessmentRuleId: string;
  contentDigest: string;
  concept: string;
  // Historical data can omit the group declaration.
  mainGroup?: RuleCatalogGroupId;
}

// The comparison's internal result becomes the shared payload after adding the version IDs.
export type RuleSetDiffResult = Omit<
  RuleSetDiff,
  "baseRuleSetVersionId" | "candidateRuleSetVersionId"
>;

/**
 * Business purpose: Show an Admin exactly which Assessment Rules a Rule Set publication adds, removes or changes relative to another Rule Set.
 *
 * Business rules:
 * - Rules are matched by assessmentRuleId; a rule is CHANGED only when its content digest differs.
 * - Output depends only on the two inputs, never on their order, so a preview and a later comparison agree.
 * - An identifier repeated inside one side is a data defect and is rejected rather than silently collapsed.
 * - Removed rows keep the base version's group; added and changed rows use the candidate rule's group.
 *
 * Execution flow:
 * 1. Index each side by assessmentRuleId.
 * 2. Walk the union of identifiers in sorted order and classify each as ADDED, REMOVED, CHANGED or unchanged.
 * 3. Count the identifiers present on both sides as overlap.
 *
 * Failure cases:
 * - A duplicate assessmentRuleId within base or candidate throws an Error; callers surface it as an integrity failure.
 *
 * Side effects:
 * - Pure computation; reads and writes nothing.
 */
export function diffRuleSets(
  base: readonly RuleFingerprint[],
  candidate: readonly RuleFingerprint[],
): RuleSetDiffResult {
  const baseById = indexById(base, "base");
  const candidateById = indexById(candidate, "candidate");
  const ids = [...new Set([...baseById.keys(), ...candidateById.keys()])].sort(
    (left, right) => (left < right ? -1 : left > right ? 1 : 0),
  );
  const result: RuleSetDiffResult = {
    added: 0,
    removed: 0,
    changed: 0,
    unchanged: 0,
    overlap: 0,
    entries: [],
  };
  // Keep group metadata on the same side as the displayed concept so removed rules retain their historical group.
  for (const id of ids) {
    const before = baseById.get(id);
    const after = candidateById.get(id);
    if (before && after) result.overlap += 1;
    if (!before && after) {
      result.added += 1;
      result.entries.push({
        assessmentRuleId: id,
        concept: after.concept,
        mainGroup: after.mainGroup,
        kind: K.ADDED,
        baseDigest: null,
        candidateDigest: after.contentDigest,
      });
    } else if (before && !after) {
      result.removed += 1;
      result.entries.push({
        assessmentRuleId: id,
        concept: before.concept,
        mainGroup: before.mainGroup,
        kind: K.REMOVED,
        baseDigest: before.contentDigest,
        candidateDigest: null,
      });
    } else if (before && after) {
      if (before.contentDigest !== after.contentDigest) {
        result.changed += 1;
        result.entries.push({
          assessmentRuleId: id,
          concept: after.concept,
          mainGroup: after.mainGroup,
          kind: K.CHANGED,
          baseDigest: before.contentDigest,
          candidateDigest: after.contentDigest,
        });
      } else result.unchanged += 1;
    }
  }
  return result;
}

/**
 * Business purpose: Build the identifier lookup for one side of a Rule Set comparison while guaranteeing each Assessment Rule appears once.
 *
 * Business rules:
 * - assessmentRuleId is the identity used to match rules across Rule Sets; two rules with the same identity on one side are ambiguous.
 * - The side label is used only to tell the Admin which input is defective (base or candidate).
 *
 * Execution flow:
 * 1. Visit each fingerprint in input order.
 * 2. Reject the first repeated assessmentRuleId.
 * 3. Store each fingerprint keyed by its identifier.
 *
 * Failure cases:
 * - A repeated assessmentRuleId throws an Error naming the identifier and side; no partial index is returned.
 *
 * Side effects:
 * - Pure computation; builds an in-memory Map only.
 */
function indexById(rules: readonly RuleFingerprint[], side: string) {
  const byId = new Map<string, RuleFingerprint>();
  for (const rule of rules) {
    if (byId.has(rule.assessmentRuleId))
      throw new Error(
        `duplicate assessmentRuleId ${rule.assessmentRuleId} in ${side}`,
      );
    byId.set(rule.assessmentRuleId, rule);
  }
  return byId;
}
