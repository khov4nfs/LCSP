import { describe, expect, it } from "@jest/globals";
import {
  RULE_CHANGE_SIGNALS as SIG,
  RULE_COMPARISON_VERDICTS as V,
  RULE_LINEAGE_RELATIONSHIPS as REL,
  RULE_NOT_COMPARABLE_REASONS as NR,
  RULE_TRANSITIONS as T,
} from "@lcsp/contracts/assessment-domain";
import {
  compareMatchedRules,
  computeScopeDifference,
  summarizeComparison,
} from "./rule-comparison.js";
import {
  RULE_MATCH_KINDS as K,
  type RuleMatch,
  type RuleSnapshot,
} from "./types.js";

const snap = (
  id: string,
  verdict: RuleSnapshot["verdict"],
  over: Partial<RuleSnapshot> = {},
): RuleSnapshot => ({
  assessmentRuleId: id,
  assessmentRuleVersion: "1",
  contentDigest: `d-${id}`,
  concept: id,
  mainGroup: "G1",
  legalRequirementIds: ["q"],
  legalCitationKeys: ["c"],
  inScope: true,
  verdict,
  ...over,
});
const pair = (
  b: RuleSnapshot,
  t: RuleSnapshot,
  relationship: RuleMatch["relationship"] = REL.UNCHANGED,
): RuleMatch => ({ kind: K.PAIR, base: b, target: t, relationship });

describe("compareMatchedRules", () => {
  it("classifies pairs and carries ids, verdicts and concept", () => {
    const [r] = compareMatchedRules([
      pair(snap("A", V.NON_COMPLIANT), snap("A", V.COMPLIANT)),
    ]);
    expect(r).toMatchObject({
      previousRuleId: "A",
      currentRuleId: "A",
      transition: T.IMPROVED,
      concept: "A",
    });
  });
  it("emits per-rule proven signals for a modified rule", () => {
    const [r] = compareMatchedRules([
      pair(
        snap("A", V.COMPLIANT),
        snap("A", V.COMPLIANT, {
          assessmentRuleVersion: "2",
          contentDigest: "z",
          legalRequirementIds: ["q2"],
          legalCitationKeys: ["c2"],
        }),
        REL.MODIFIED,
      ),
    ]);
    expect(r.changeSignals).toEqual([
      SIG.RULE_VERSION_CHANGED,
      SIG.RULE_CONTENT_CHANGED,
      SIG.LEGAL_REQUIREMENTS_CHANGED,
      SIG.LEGAL_CITATIONS_CHANGED,
    ]);
  });
  it("flags REPLACED_VIA_LINEAGE on a renamed pair", () => {
    const [r] = compareMatchedRules([
      pair(snap("OLD", V.COMPLIANT), snap("NEW", V.COMPLIANT), REL.REPLACED),
    ]);
    expect(r.changeSignals).toContain(SIG.REPLACED_VIA_LINEAGE);
  });
  it("never one-to-one compares a split: every member is NOT_COMPARABLE with the group id", () => {
    const rows = compareMatchedRules([
      {
        kind: K.GROUP,
        groupId: "g",
        relationship: REL.SPLIT,
        unverified: false,
        base: [snap("S", V.COMPLIANT)],
        target: [snap("T1", V.COMPLIANT), snap("T2", V.NON_COMPLIANT)],
      },
    ]);
    expect(rows).toHaveLength(3);
    expect(
      rows.every(
        (x) =>
          x.transition === T.NOT_COMPARABLE &&
          x.lineageGroupId === "g" &&
          x.notComparableReason === NR.SPLIT_OR_MERGED,
      ),
    ).toBe(true);
  });
  it("uses LINEAGE_UNVERIFIED for an unverified group", () => {
    const rows = compareMatchedRules([
      {
        kind: K.GROUP,
        groupId: "g",
        relationship: REL.REPLACED,
        unverified: true,
        base: [snap("O", V.COMPLIANT)],
        target: [snap("N", V.COMPLIANT)],
      },
    ]);
    expect(
      rows.every((x) => x.notComparableReason === NR.LINEAGE_UNVERIFIED),
    ).toBe(true);
  });
  it("reports NEW_RULE and REMOVED_RULE with a null counterpart", () => {
    const rows = compareMatchedRules([
      {
        kind: K.BASE_ONLY,
        base: snap("A", V.COMPLIANT),
        relationship: REL.REMOVED,
      },
      {
        kind: K.TARGET_ONLY,
        target: snap("B", V.COMPLIANT),
        relationship: REL.NEW,
      },
    ]);
    expect(rows[0]).toMatchObject({
      transition: T.REMOVED_RULE,
      currentRuleId: null,
      currentVerdict: null,
    });
    expect(rows[1]).toMatchObject({
      transition: T.NEW_RULE,
      previousRuleId: null,
      previousVerdict: null,
    });
  });
  it("does not treat a rule that was not run as compliant", () => {
    const [r] = compareMatchedRules([
      pair(snap("A", V.NOT_RUN, { inScope: false }), snap("A", V.COMPLIANT)),
    ]);
    expect(r).toMatchObject({
      transition: T.NOT_COMPARABLE,
      notComparableReason: NR.NOT_RUN_BASE,
    });
  });

  it("excludes catalog matches outside both scopes while keeping selected and linked rules", () => {
    const outside = (id: string) => snap(id, V.NOT_RUN, { inScope: false });
    // A small selected audit draws from a wider catalog, including one-sided rules and lineage groups.
    const rows = compareMatchedRules([
      pair(outside("unused-on-both"), outside("unused-on-both")),
      pair(outside("run-in-target"), snap("run-in-target", V.COMPLIANT)),
      pair(outside("pending-in-target"), snap("pending-in-target", V.NOT_RUN)),
      {
        kind: K.TARGET_ONLY,
        target: outside("unused-new"),
        relationship: REL.NEW,
      },
      {
        kind: K.BASE_ONLY,
        base: outside("unused-removed"),
        relationship: REL.REMOVED,
      },
      {
        kind: K.GROUP,
        groupId: "selected-split",
        relationship: REL.SPLIT,
        unverified: false,
        base: [snap("old-selected", V.COMPLIANT)],
        target: [outside("new-linked")],
      },
      {
        kind: K.GROUP,
        groupId: "unused-split",
        relationship: REL.SPLIT,
        unverified: false,
        base: [outside("old-unused")],
        target: [outside("new-unused")],
      },
    ]);

    expect(rows.map(({ concept }) => concept).sort()).toEqual([
      "new-linked",
      "old-selected",
      "pending-in-target",
      "run-in-target",
    ]);
    expect(
      rows.find(({ concept }) => concept === "run-in-target"),
    ).toMatchObject({
      transition: T.NOT_COMPARABLE,
      notComparableReason: NR.NOT_RUN_BASE,
    });
  });
});

describe("summarizeComparison", () => {
  it("counts only rules applicable and decided on both sides in the common set", () => {
    const rows = compareMatchedRules([
      pair(snap("A", V.NON_COMPLIANT), snap("A", V.COMPLIANT)),
      pair(snap("B", V.NON_COMPLIANT), snap("B", V.NON_COMPLIANT)),
      pair(snap("C", V.NOT_APPLICABLE), snap("C", V.COMPLIANT)),
      pair(snap("D", V.NOT_RUN, { inScope: false }), snap("D", V.COMPLIANT)),
    ]);
    const s = summarizeComparison(rows);
    expect(s.commonRuleCount).toBe(2);
    expect(s.base).toEqual({
      compliant: 0,
      nonCompliant: 2,
      insufficientEvidence: 0,
    });
    expect(s.target).toEqual({
      compliant: 1,
      nonCompliant: 1,
      insufficientEvidence: 0,
    });
    expect(s).toMatchObject({
      improved: 1,
      regressed: 0,
      issueRemains: 1,
      notComparable: 2,
    });
  });
});

describe("computeScopeDifference", () => {
  it("lists unmatched in-scope rules without treating split members as one-to-one matches", () => {
    const result = computeScopeDifference(
      [
        {
          kind: K.BASE_ONLY,
          base: snap("removed", V.COMPLIANT),
          relationship: REL.REMOVED,
        },
        {
          kind: K.TARGET_ONLY,
          target: snap("added", V.COMPLIANT),
          relationship: REL.NEW,
        },
        {
          kind: K.GROUP,
          groupId: "split",
          relationship: REL.SPLIT,
          unverified: false,
          base: [snap("parent", V.COMPLIANT)],
          target: [snap("child", V.COMPLIANT)],
        },
      ],
      "FULL_RULE_SET",
      "FULL_RULE_SET",
      false,
    );
    expect(result).toMatchObject({
      onlyInBaseScope: ["parent", "removed"],
      onlyInTargetScope: ["added", "child"],
    });
  });
  it("lists rules in scope on one side only and says the scopes are not equivalent", () => {
    const d = computeScopeDifference(
      [
        pair(snap("A", V.COMPLIANT), snap("A", V.NOT_RUN, { inScope: false })),
        pair(snap("B", V.COMPLIANT), snap("B", V.COMPLIANT)),
      ],
      "SELECTED_RULES",
      "SELECTED_RULES",
      true,
    );
    expect(d).toEqual({
      equivalent: false,
      sameRuleSet: true,
      onlyInBaseScope: ["A"],
      onlyInTargetScope: [],
    });
  });
  it("is not equivalent when the rule set differs even with identical scope", () => {
    expect(
      computeScopeDifference([], "FULL_RULE_SET", "FULL_RULE_SET", false)
        .equivalent,
    ).toBe(false);
  });
});
