import {
  RULE_TRANSITIONS,
  type RuleComparison,
  type RuleTransition,
} from "@lcsp/contracts/assessment-domain";
import type { ComparisonLineageGroup } from "../types/comparison.types";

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
 * Business purpose: Count transitions for each rule's main group.
 * Business rules:
 * - A displayed rule belongs to one group. Missing main groups stay visible together.
 * Execution flow:
 * 1. Bucket by main group.
 * 2. Count each transition and return in label order.
 * Failure cases:
 * - An empty list returns no groups.
 * Side effects:
 * - Pure aggregation.
 */
export function groupRulesByMainGroup(rules: readonly RuleComparison[]) {
  const groups = new Map<
    string | null,
    Partial<Record<RuleTransition, number>>
  >();
  for (const rule of rules) {
    const counts = groups.get(rule.mainGroup) ?? {};
    counts[rule.transition] = (counts[rule.transition] ?? 0) + 1;
    groups.set(rule.mainGroup, counts);
  }
  return Array.from(groups, ([group, counts]) => ({
    group,
    counts,
    total: Object.values(RULE_TRANSITIONS).reduce(
      (total, transition) => total + (counts[transition] ?? 0),
      0,
    ),
  })).sort((left, right) =>
    (left.group ?? "").localeCompare(right.group ?? ""),
  );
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
