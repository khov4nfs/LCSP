import { createHash } from "node:crypto";
import {
  RULE_LINEAGE_RELATIONSHIPS as REL,
  RULE_LINEAGE_VERIFICATION_STATES as VS,
  type RuleLineageRelationship,
  type RuleLineageVerificationState,
} from "@lcsp/contracts/assessment-domain";

export interface RuleLineageInput {
  assessmentRuleId: string;
  assessmentRuleVersion: string;
  contentDigest: string;
  legalRequirementIds: readonly string[];
  citationKeys: readonly string[];
}
export interface RuleLineageDraft {
  sourceRuleId: string | null;
  targetRuleId: string | null;
  edgeKey: string;
  groupId: string | null;
  relationship: RuleLineageRelationship;
  verificationState: RuleLineageVerificationState;
  // Every persisted review hint is a JSON-safe derivation from published rule inputs.
  evidence: Record<string, string | boolean | number | string[]>;
}

/**
 * Business purpose: Identify an ordered lineage edge for storage and review.
 * Business rules:
 * - Missing rules occupy an empty side of the key.
 * Execution flow:
 * 1. Join source and target identifiers in order.
 * Failure cases:
 * - One-sided rules retain their own selectors.
 * Side effects:
 * - Returns a key without persistence.
 */
export const edgeKeyOf = (s: string | null, t: string | null) =>
  `${s ?? ""}→${t ?? ""}`;
/**
 * Business purpose: Identify a connected lineage group independently of input order.
 * Business rules:
 * - Include every member and its source or target side.
 * Execution flow:
 * 1. Sort and hash the encoded member IDs.
 * Failure cases:
 * - The caller supplies the nonempty component.
 * Side effects:
 * - Computes an in-memory ID.
 */
const groupIdOf = (ids: readonly string[]) =>
  createHash("sha256")
    .update([...ids].sort().join("\u0000"))
    .digest("hex")
    .slice(0, 16);
/**
 * Business purpose: Find evidence that two orphan rules share a legal basis.
 * Business rules:
 * - Use requirement IDs and citation locations only.
 * Execution flow:
 * 1. Intersect both sets of legal keys.
 * Failure cases:
 * - Empty intersections justify no lineage candidate.
 * Side effects:
 * - Reads the rules without changing them.
 */
const overlaps = (a: RuleLineageInput, b: RuleLineageInput) => ({
  requirements: a.legalRequirementIds.filter((x) =>
    b.legalRequirementIds.includes(x),
  ),
  citations: a.citationKeys.filter((x) => b.citationKeys.includes(x)),
});

/**
 * Business purpose: Work out how each Assessment Rule of one Rule Set version relates to the next version's rules,
 * so an obligation can be followed across legal updates even when its rule id changed.
 * Business rules:
 * - Rules with the same assessmentRuleId are the same obligation (carry-forward keeps the id): UNCHANGED, or
 *   MODIFIED when the version or content digest differs. These are provable and AUTO_VERIFIED.
 * - Rules whose id exists on one side only are matched ONLY through shared legal requirement ids or shared
 *   source citations (document + locator). Never by concept text, name or position.
 * - Any such inferred match (REPLACED, SPLIT, MERGED) is PENDING_ADMIN_REVIEW; an orphan with no shared
 *   requirement or citation is REMOVED/NEW and AUTO_VERIFIED, with the basis recorded.
 * - Output depends only on the two inputs, never on their order.
 * Execution flow:
 * 1. Match identical ids.
 * 2. Build an overlap graph over the remaining source/target rules.
 * 3. For each connected component: 1:1 -> REPLACED, 1:n -> SPLIT, n:1 or n:m -> MERGED, source-only -> REMOVED,
 *    target-only -> NEW. 4. Emit one draft per edge with a stable group id for multi-rule components.
 * Failure cases:
 * - None thrown; duplicate ids within one side are the caller's integrity defect (the loader rejects them).
 * Side effects:
 * - Pure calculation.
 */
export function buildRuleLineage(
  source: readonly RuleLineageInput[],
  target: readonly RuleLineageInput[],
): RuleLineageDraft[] {
  const drafts: RuleLineageDraft[] = [];
  const targetById = new Map(target.map((r) => [r.assessmentRuleId, r]));
  const sourceById = new Map(source.map((r) => [r.assessmentRuleId, r]));
  for (const s of [...source].sort((a, b) =>
    a.assessmentRuleId.localeCompare(b.assessmentRuleId),
  )) {
    const t = targetById.get(s.assessmentRuleId);
    if (!t) continue;
    const changed =
      s.assessmentRuleVersion !== t.assessmentRuleVersion ||
      s.contentDigest !== t.contentDigest;
    drafts.push({
      sourceRuleId: s.assessmentRuleId,
      targetRuleId: t.assessmentRuleId,
      edgeKey: edgeKeyOf(s.assessmentRuleId, t.assessmentRuleId),
      groupId: null,
      relationship: changed ? REL.MODIFIED : REL.UNCHANGED,
      verificationState: VS.AUTO_VERIFIED,
      evidence: {
        basis: "EXACT_RULE_ID",
        versionChanged: s.assessmentRuleVersion !== t.assessmentRuleVersion,
        contentDigestChanged: s.contentDigest !== t.contentDigest,
      },
    });
  }
  const sOrphans = source
    .filter((r) => !targetById.has(r.assessmentRuleId))
    .sort((a, b) => a.assessmentRuleId.localeCompare(b.assessmentRuleId));
  const tOrphans = target
    .filter((r) => !sourceById.has(r.assessmentRuleId))
    .sort((a, b) => a.assessmentRuleId.localeCompare(b.assessmentRuleId));

  // Union-find over `s:<id>` / `t:<id>` nodes.
  const parent = new Map<string, string>();
  /**
   * Business purpose: Find a lineage component's current representative.
   * Business rules:
   * - Source and target rule nodes have separate IDs.
   * Execution flow:
   * 1. Initialize and follow the root pointer, then compress it.
   * Failure cases:
   * - An isolated node is its own representative.
   * Side effects:
   * - Updates only the in-memory parent index.
   */
  const find = (x: string): string => {
    if (!parent.has(x)) parent.set(x, x);
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(x, root);
    return root;
  };
  /**
   * Business purpose: Connect two orphan rules with shared legal evidence.
   * Business rules:
   * - Only nodes sharing a legal basis reach this operation.
   * Execution flow:
   * 1. Link their root nodes in the parent index.
   * Failure cases:
   * - Already connected nodes retain their component.
   * Side effects:
   * - Updates only the in-memory parent index.
   */
  const union = (a: string, b: string) => parent.set(find(a), find(b));
  for (const s of sOrphans) find(`s:${s.assessmentRuleId}`);
  for (const t of tOrphans) find(`t:${t.assessmentRuleId}`);
  const edges: Array<{
    s: RuleLineageInput;
    t: RuleLineageInput;
    ov: ReturnType<typeof overlaps>;
  }> = [];
  for (const s of sOrphans) {
    for (const t of tOrphans) {
      const ov = overlaps(s, t);
      if (ov.requirements.length > 0 || ov.citations.length > 0) {
        edges.push({ s, t, ov });
        union(`s:${s.assessmentRuleId}`, `t:${t.assessmentRuleId}`);
      }
    }
  }
  const components = new Map<
    string,
    { s: RuleLineageInput[]; t: RuleLineageInput[] }
  >();
  for (const s of sOrphans) {
    const c = components.get(find(`s:${s.assessmentRuleId}`)) ?? {
      s: [],
      t: [],
    };
    c.s.push(s);
    components.set(find(`s:${s.assessmentRuleId}`), c);
  }
  for (const t of tOrphans) {
    const c = components.get(find(`t:${t.assessmentRuleId}`)) ?? {
      s: [],
      t: [],
    };
    c.t.push(t);
    components.set(find(`t:${t.assessmentRuleId}`), c);
  }
  for (const c of components.values()) {
    if (c.t.length === 0) {
      for (const s of c.s)
        drafts.push(orphan(s.assessmentRuleId, null, REL.REMOVED));
    } else if (c.s.length === 0) {
      for (const t of c.t)
        drafts.push(orphan(null, t.assessmentRuleId, REL.NEW));
    } else {
      const relationship =
        c.s.length === 1 && c.t.length === 1
          ? REL.REPLACED
          : c.s.length === 1
            ? REL.SPLIT
            : REL.MERGED;
      const groupId = groupIdOf([
        ...c.s.map((r) => `s:${r.assessmentRuleId}`),
        ...c.t.map((r) => `t:${r.assessmentRuleId}`),
      ]);
      for (const e of edges.filter(
        (x) => c.s.includes(x.s) && c.t.includes(x.t),
      )) {
        drafts.push({
          sourceRuleId: e.s.assessmentRuleId,
          targetRuleId: e.t.assessmentRuleId,
          edgeKey: edgeKeyOf(e.s.assessmentRuleId, e.t.assessmentRuleId),
          groupId: relationship === REL.REPLACED ? null : groupId,
          relationship,
          verificationState: VS.PENDING_ADMIN_REVIEW,
          evidence: {
            basis: "SHARED_LEGAL_BASIS",
            sharedLegalRequirementIds: e.ov.requirements,
            sharedCitationCount: e.ov.citations.length,
            manyToMany: c.s.length > 1 && c.t.length > 1,
          },
        });
      }
    }
  }
  return drafts.sort((a, b) => a.edgeKey.localeCompare(b.edgeKey));
}

/**
 * Business purpose: Record a new or removed rule with no shared legal basis.
 * Business rules:
 * - Exactly one side is present for an orphan.
 * Execution flow:
 * 1. Build the ordered edge and attach the verified derivation evidence.
 * Failure cases:
 * - The missing counterpart is an expected orphan.
 * Side effects:
 * - Returns a draft and performs no writes.
 */
function orphan(
  s: string | null,
  t: string | null,
  relationship: RuleLineageRelationship,
): RuleLineageDraft {
  return {
    sourceRuleId: s,
    targetRuleId: t,
    edgeKey: edgeKeyOf(s, t),
    groupId: null,
    relationship,
    verificationState: VS.AUTO_VERIFIED,
    evidence: { basis: "NO_SHARED_LEGAL_REQUIREMENT" },
  };
}
