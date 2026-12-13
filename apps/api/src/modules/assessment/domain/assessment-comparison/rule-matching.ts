import {
  RULE_LINEAGE_RELATIONSHIPS as REL,
  RULE_LINEAGE_VERIFICATION_STATES as VS,
} from "@lcsp/contracts/assessment-domain";
import {
  RULE_MATCH_KINDS as K,
  type LineageEdge,
  type RuleMatch,
  type RuleSnapshot,
} from "./types.js";

const TRUSTED: ReadonlySet<string> = new Set([
  VS.AUTO_VERIFIED,
  VS.ADMIN_VERIFIED,
]);

/**
 * Business purpose: Decide which rule in the earlier assessment is the same obligation as which rule in the later
 * one, so a verdict is only ever compared with its true counterpart.
 * Business rules:
 * - Identical assessmentRuleId is the same obligation (UNCHANGED, or MODIFIED when version/content differ).
 * - A renamed rule pairs only through a trusted lineage edge (AUTO_VERIFIED or ADMIN_VERIFIED).
 * - SPLIT, MERGED and unverified (PENDING) lineage are returned as groups and never as one-to-one pairs.
 * - ADMIN_REJECTED edges are ignored. Unmatched rules are REMOVED (base only) or NEW (target only).
 * - Matching never uses rule text, names or order.
 * Execution flow:
 * 1. Pair exact ids.
 * 2. Resolve the remaining rules through lineage edges: trusted 1:1 -> pair; trusted group or
 *    any pending edge -> group; trusted REMOVED/NEW -> single-sided. 3. Everything left is REMOVED/NEW.
 * Failure cases:
 * - Empty inputs return an empty result or the documented fallback.
 * Side effects:
 * - Pure calculation.
 */
export function matchRules(input: {
  base: readonly RuleSnapshot[];
  target: readonly RuleSnapshot[];
  edges: readonly LineageEdge[];
}): RuleMatch[] {
  const matches: RuleMatch[] = [];
  const baseById = new Map(input.base.map((r) => [r.assessmentRuleId, r]));
  const targetById = new Map(input.target.map((r) => [r.assessmentRuleId, r]));
  const usedBase = new Set<string>();
  const usedTarget = new Set<string>();

  for (const b of input.base) {
    const t = targetById.get(b.assessmentRuleId);
    if (!t) continue;
    usedBase.add(b.assessmentRuleId);
    usedTarget.add(t.assessmentRuleId);
    const modified =
      b.assessmentRuleVersion !== t.assessmentRuleVersion ||
      b.contentDigest !== t.contentDigest;
    matches.push({
      kind: K.PAIR,
      base: b,
      target: t,
      relationship: modified ? REL.MODIFIED : REL.UNCHANGED,
    });
  }

  const live = input.edges.filter(
    (e) =>
      e.verificationState !== VS.ADMIN_REJECTED &&
      e.relationship !== REL.UNCHANGED &&
      e.relationship !== REL.MODIFIED,
  );
  const grouped = new Map<string, LineageEdge[]>();
  const singles: LineageEdge[] = [];
  for (const e of live) {
    if (e.groupId)
      grouped.set(e.groupId, [...(grouped.get(e.groupId) ?? []), e]);
    else singles.push(e);
  }
  for (const [groupId, edges] of [...grouped].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const baseIds = [
      ...new Set(
        edges.map((e) => e.sourceRuleId).filter((x): x is string => !!x),
      ),
    ];
    const targetIds = [
      ...new Set(
        edges.map((e) => e.targetRuleId).filter((x): x is string => !!x),
      ),
    ];
    if (
      baseIds.some((id) => usedBase.has(id) || !baseById.has(id)) ||
      targetIds.some((id) => usedTarget.has(id) || !targetById.has(id))
    )
      continue;
    // Reserve each member so an unresolved or split group cannot reappear as a one-to-one pair.
    for (const id of baseIds) usedBase.add(id);
    for (const id of targetIds) usedTarget.add(id);
    matches.push({
      kind: K.GROUP,
      groupId,
      relationship: edges[0].relationship,
      base: baseIds.map((id) => baseById.get(id)!),
      target: targetIds.map((id) => targetById.get(id)!),
      unverified: !edges.every((e) => TRUSTED.has(e.verificationState)),
    });
  }
  for (const e of singles) {
    const b = e.sourceRuleId ? baseById.get(e.sourceRuleId) : undefined;
    const t = e.targetRuleId ? targetById.get(e.targetRuleId) : undefined;
    if (
      (e.sourceRuleId && (!b || usedBase.has(e.sourceRuleId))) ||
      (e.targetRuleId && (!t || usedTarget.has(e.targetRuleId)))
    )
      continue;
    const trusted = TRUSTED.has(e.verificationState);
    if (b && t) {
      usedBase.add(b.assessmentRuleId);
      usedTarget.add(t.assessmentRuleId);
      matches.push(
        trusted
          ? { kind: K.PAIR, base: b, target: t, relationship: e.relationship }
          : {
              kind: K.GROUP,
              groupId: `${b.assessmentRuleId}→${t.assessmentRuleId}`,
              relationship: e.relationship,
              base: [b],
              target: [t],
              unverified: true,
            },
      );
    } else if (b && trusted) {
      usedBase.add(b.assessmentRuleId);
      matches.push({ kind: K.BASE_ONLY, base: b, relationship: REL.REMOVED });
    } else if (t && trusted) {
      usedTarget.add(t.assessmentRuleId);
      matches.push({ kind: K.TARGET_ONLY, target: t, relationship: REL.NEW });
    }
  }
  for (const b of input.base)
    if (!usedBase.has(b.assessmentRuleId))
      matches.push({ kind: K.BASE_ONLY, base: b, relationship: REL.REMOVED });
  for (const t of input.target)
    if (!usedTarget.has(t.assessmentRuleId))
      matches.push({ kind: K.TARGET_ONLY, target: t, relationship: REL.NEW });
  return matches;
}
