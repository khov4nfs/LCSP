import {
  RULE_COMPARISON_VERDICTS,
  type RuleComparison,
} from "@lcsp/contracts/assessment-domain";
import type {
  ComparisonCatalogBucket,
  ComparisonLineageGroup,
} from "../types/comparison.types";

/**
 * Business purpose: Describe whether an accepted rule verdict changed.
 * Business rules:
 * - Only one-to-one rows with a recorded verdict on both sides receive a change status.
 * Execution flow:
 * 1. Exclude missing and unrun decisions or compound lineage.
 * 2. Compare the two canonical verdicts, including applicability changes.
 * Failure cases:
 * - Missing or unpaired decisions return null.
 * Side effects:
 * - Pure calculation.
 */
export function verdictChanged(rule: RuleComparison): boolean | null {
  if (
    rule.lineageGroupId ||
    !rule.previousVerdict ||
    !rule.currentVerdict ||
    rule.previousVerdict === RULE_COMPARISON_VERDICTS.NOT_RUN ||
    rule.currentVerdict === RULE_COMPARISON_VERDICTS.NOT_RUN
  )
    return null;
  return rule.previousVerdict !== rule.currentVerdict;
}

/**
 * Business purpose: Keep a selected comparison rule addressable when readers navigate or share the URL.
 * Business rules:
 * - Use the exact matching side's rule ID. Before-only lineage members must remain distinct from after-only members.
 * Execution flow:
 * 1. Use the target rule identity when present and otherwise retain the base identity.
 * Failure cases:
 * - A row with no identity cannot represent an authorized comparison rule.
 * Side effects:
 * - Pure projection of the selected row.
 */
export function comparisonRuleKey(rule: RuleComparison) {
  return rule.currentRuleId
    ? `after:${rule.currentRuleId}`
    : `before:${rule.previousRuleId}`;
}

/**
 * Business purpose: Display the share of common rules represented by a verdict.
 * Business rules:
 * - Empty denominators cannot produce a percentage claim.
 * Execution flow:
 * 1. Handle an empty denominator.
 * 2. Round the quotient for display.
 * Failure cases:
 * - An empty comparison returns zero for bar sizing.
 * Side effects:
 * - Pure calculation.
 */
export function percentOf(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 100) : 0;
}

/**
 * Business purpose: Keep split, merged and pending rule links together when rendering comparison rows.
 * Business rules:
 * - Each linked group appears once. Its individual members are never presented as verdict pairs.
 * Execution flow:
 * 1. Collect ungrouped rows.
 * 2. Bucket linked rows by their lineage group.
 * Failure cases:
 * - Missing lineage IDs are treated as ordinary rows.
 * Side effects:
 * - Pure projection.
 */
export function splitGroupedRows(rules: readonly RuleComparison[]) {
  const rows: RuleComparison[] = [];
  const groups = new Map<string, ComparisonLineageGroup>();
  for (const rule of rules) {
    if (rule.lineageGroupId === null) {
      rows.push(rule);
      continue;
    }
    const group = groups.get(rule.lineageGroupId) ?? {
      groupId: rule.lineageGroupId,
      rules: [],
    };
    group.rules.push(rule);
    groups.set(group.groupId, group);
  }
  return { rows, groups: [...groups.values()] };
}

/**
 * Business purpose:
 * Let readers open the verdicts for a catalog group as one list.
 * Business rules:
 * - Ordinary rules belong to their displayed catalog group. A lineage group must stay together even when its members span catalog groups.
 * Execution flow:
 * 1. Separate one-to-one rows from compound lineage.
 * 2. Place each row and compound group into its catalog bucket.
 * 3. Order the catalog buckets with uncategorized entries last.
 * Failure cases:
 * - Missing catalog metadata and cross-catalog lineage remain discoverable in the uncategorized bucket.
 * Side effects:
 * - Read-only projection. The response rows are preserved.
 */
export function bucketComparisonRules(rules: readonly RuleComparison[]) {
  const { rows, groups } = splitGroupedRows(rules);
  const buckets = new Map<string | null, ComparisonCatalogBucket>();
  for (const row of rows) {
    const bucket = buckets.get(row.mainGroup) ?? {
      group: row.mainGroup,
      rows: [],
      lineageGroups: [],
    };
    bucket.rows.push(row);
    buckets.set(row.mainGroup, bucket);
  }
  for (const lineage of groups) {
    const catalogGroups = new Set(lineage.rules.map((row) => row.mainGroup));
    const group =
      catalogGroups.size === 1 ? (lineage.rules[0]?.mainGroup ?? null) : null;
    const bucket = buckets.get(group) ?? { group, rows: [], lineageGroups: [] };
    bucket.lineageGroups.push(lineage);
    buckets.set(group, bucket);
  }
  const uncategorized = buckets.get(null);
  buckets.delete(null);
  const sorted = [...buckets.values()].sort((left, right) =>
    (left.group ?? "").localeCompare(right.group ?? ""),
  );
  return uncategorized ? [...sorted, uncategorized] : sorted;
}
