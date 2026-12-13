import { describe, expect, it } from "@jest/globals";
import {
  RULE_COMPARISON_VERDICTS as V,
  RULE_LINEAGE_RELATIONSHIPS as REL,
  RULE_LINEAGE_VERIFICATION_STATES as VS,
} from "@lcsp/contracts/assessment-domain";
import { matchRules } from "./rule-matching.js";
import {
  RULE_MATCH_KINDS as K,
  type LineageEdge,
  type RuleSnapshot,
} from "./types.js";

const snap = (id: string, over: Partial<RuleSnapshot> = {}): RuleSnapshot => ({
  assessmentRuleId: id,
  assessmentRuleVersion: "1",
  contentDigest: `d-${id}`,
  concept: id,
  mainGroup: null,
  legalRequirementIds: [],
  legalCitationKeys: [],
  inScope: true,
  verdict: V.COMPLIANT,
  ...over,
});
const edge = (
  s: string | null,
  t: string | null,
  relationship: LineageEdge["relationship"],
  verificationState: LineageEdge["verificationState"],
  groupId: string | null = null,
): LineageEdge => ({
  sourceRuleId: s,
  targetRuleId: t,
  relationship,
  verificationState,
  groupId,
});

describe("matchRules", () => {
  it("matches identical ids exactly with no lineage needed (same rule set)", () => {
    const m = matchRules({
      base: [snap("A"), snap("B")],
      target: [snap("A"), snap("B")],
      edges: [],
    });
    expect(m.map((x) => x.kind)).toEqual([K.PAIR, K.PAIR]);
    expect(m.every((x) => x.relationship === REL.UNCHANGED)).toBe(true);
  });
  it("marks a same-id rule with a changed digest MODIFIED", () => {
    const m = matchRules({
      base: [snap("A")],
      target: [snap("A", { contentDigest: "x" })],
      edges: [],
    });
    expect(m[0]).toMatchObject({ kind: K.PAIR, relationship: REL.MODIFIED });
  });
  it("pairs a renamed rule only through a VERIFIED lineage edge", () => {
    const m = matchRules({
      base: [snap("OLD")],
      target: [snap("NEW")],
      edges: [edge("OLD", "NEW", REL.REPLACED, VS.ADMIN_VERIFIED)],
    });
    expect(m).toEqual([
      expect.objectContaining({ kind: K.PAIR, relationship: REL.REPLACED }),
    ]);
  });
  it("does NOT pair a renamed rule through a PENDING edge; it becomes an unverified group", () => {
    const m = matchRules({
      base: [snap("OLD")],
      target: [snap("NEW")],
      edges: [edge("OLD", "NEW", REL.REPLACED, VS.PENDING_ADMIN_REVIEW)],
    });
    expect(m).toEqual([
      expect.objectContaining({ kind: K.GROUP, unverified: true }),
    ]);
  });
  it("ignores ADMIN_REJECTED edges and falls back to REMOVED + NEW", () => {
    const m = matchRules({
      base: [snap("OLD")],
      target: [snap("NEW")],
      edges: [edge("OLD", "NEW", REL.REPLACED, VS.ADMIN_REJECTED)],
    });
    expect(m.map((x) => x.kind).sort()).toEqual(
      [K.BASE_ONLY, K.TARGET_ONLY].sort(),
    );
  });
  it("returns a SPLIT as one GROUP, never a 1:1 pair", () => {
    const m = matchRules({
      base: [snap("S")],
      target: [snap("T1"), snap("T2")],
      edges: [
        edge("S", "T1", REL.SPLIT, VS.ADMIN_VERIFIED, "g"),
        edge("S", "T2", REL.SPLIT, VS.ADMIN_VERIFIED, "g"),
      ],
    });
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({
      kind: K.GROUP,
      relationship: REL.SPLIT,
      unverified: false,
    });
  });
  it("falls back to REMOVED and NEW for orphans with no edges", () => {
    const m = matchRules({ base: [snap("A")], target: [snap("B")], edges: [] });
    expect(m).toEqual([
      expect.objectContaining({ kind: K.BASE_ONLY, relationship: REL.REMOVED }),
      expect.objectContaining({ kind: K.TARGET_ONLY, relationship: REL.NEW }),
    ]);
  });
});
