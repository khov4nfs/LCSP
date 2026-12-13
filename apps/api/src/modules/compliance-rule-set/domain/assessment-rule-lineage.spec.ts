import { describe, expect, it } from "@jest/globals";
import {
  RULE_LINEAGE_RELATIONSHIPS as REL,
  RULE_LINEAGE_VERIFICATION_STATES as VS,
} from "@lcsp/contracts/assessment-domain";
import {
  buildRuleLineage,
  type RuleLineageInput,
} from "./assessment-rule-lineage.js";

const rule = (
  id: string,
  over: Partial<RuleLineageInput> = {},
): RuleLineageInput => ({
  assessmentRuleId: id,
  assessmentRuleVersion: "1",
  contentDigest: `d-${id}`,
  legalRequirementIds: [`req-${id}`],
  citationKeys: [`doc\u0000${id}`],
  ...over,
});
const by = (
  drafts: ReturnType<typeof buildRuleLineage>,
  s: string | null,
  t: string | null,
) => drafts.find((d) => d.sourceRuleId === s && d.targetRuleId === t);

describe("buildRuleLineage", () => {
  it("links identical ids as UNCHANGED and AUTO_VERIFIED", () => {
    const d = buildRuleLineage([rule("A")], [rule("A")]);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({
      relationship: REL.UNCHANGED,
      verificationState: VS.AUTO_VERIFIED,
    });
  });
  it("flags a same-id rule whose version or digest differs as MODIFIED", () => {
    const d = buildRuleLineage(
      [rule("A")],
      [rule("A", { contentDigest: "other" })],
    );
    expect(d[0].relationship).toBe(REL.MODIFIED);
  });
  it("proposes REPLACED (pending review) for one orphan on each side sharing a legal requirement", () => {
    const d = buildRuleLineage(
      [rule("OLD", { legalRequirementIds: ["q1"] })],
      [rule("NEW", { legalRequirementIds: ["q1"] })],
    );
    expect(by(d, "OLD", "NEW")).toMatchObject({
      relationship: REL.REPLACED,
      verificationState: VS.PENDING_ADMIN_REVIEW,
    });
  });
  it("proposes SPLIT for one source overlapping two targets, one shared groupId", () => {
    const d = buildRuleLineage(
      [rule("S", { legalRequirementIds: ["q1", "q2"] })],
      [
        rule("T1", { legalRequirementIds: ["q1"] }),
        rule("T2", { legalRequirementIds: ["q2"] }),
      ],
    );
    expect(
      d.every(
        (x) =>
          x.relationship === REL.SPLIT &&
          x.verificationState === VS.PENDING_ADMIN_REVIEW,
      ),
    ).toBe(true);
    expect(new Set(d.map((x) => x.groupId)).size).toBe(1);
    expect(d).toHaveLength(2);
  });
  it("proposes MERGED for two sources overlapping one target", () => {
    const d = buildRuleLineage(
      [
        rule("S1", { legalRequirementIds: ["q1"] }),
        rule("S2", { legalRequirementIds: ["q2"] }),
      ],
      [rule("T", { legalRequirementIds: ["q1", "q2"] })],
    );
    expect(d.every((x) => x.relationship === REL.MERGED)).toBe(true);
  });
  it("marks an orphan with no shared requirement or citation REMOVED/NEW, auto-verified with its basis", () => {
    const d = buildRuleLineage([rule("GONE")], [rule("FRESH")]);
    expect(by(d, "GONE", null)).toMatchObject({
      relationship: REL.REMOVED,
      verificationState: VS.AUTO_VERIFIED,
    });
    expect(by(d, null, "FRESH")).toMatchObject({
      relationship: REL.NEW,
      verificationState: VS.AUTO_VERIFIED,
    });
    expect(by(d, "GONE", null)!.evidence).toMatchObject({
      basis: "NO_SHARED_LEGAL_REQUIREMENT",
    });
  });
  it("overlaps through a shared citation even when requirement ids differ", () => {
    const d = buildRuleLineage(
      [
        rule("OLD", {
          legalRequirementIds: ["a"],
          citationKeys: ["doc\u0000Art5"],
        }),
      ],
      [
        rule("NEW", {
          legalRequirementIds: ["b"],
          citationKeys: ["doc\u0000Art5"],
        }),
      ],
    );
    expect(by(d, "OLD", "NEW")!.relationship).toBe(REL.REPLACED);
  });
  it("never matches by concept text or position", () => {
    const d = buildRuleLineage(
      [rule("A", { legalRequirementIds: ["x"], citationKeys: ["c1"] })],
      [rule("B", { legalRequirementIds: ["y"], citationKeys: ["c2"] })],
    );
    expect(d.map((x) => x.relationship).sort()).toEqual(
      [REL.NEW, REL.REMOVED].sort(),
    );
  });
  it("is deterministic regardless of input order", () => {
    const s = [
      rule("S1", { legalRequirementIds: ["q1"] }),
      rule("S2", { legalRequirementIds: ["q2"] }),
    ];
    const t = [rule("T", { legalRequirementIds: ["q1", "q2"] })];
    expect(buildRuleLineage(s, t)).toEqual(
      buildRuleLineage([...s].reverse(), t),
    );
  });
});
