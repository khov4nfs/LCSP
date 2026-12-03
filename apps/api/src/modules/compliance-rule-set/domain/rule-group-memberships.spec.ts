import { describe, expect, it } from "@jest/globals";
import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_GROUP_IDS,
  RULE_CATALOG_TAXONOMY_VERSION,
} from "@lcsp/contracts/assessment-domain";
import {
  actorsOfPropositions,
  buildGroupMemberships,
  declaredMainGroup,
  type GroupableRule,
} from "./rule-group-memberships.js";

const rule = (id: string, mainGroup: unknown, ordinal = 0): GroupableRule => ({
  assessmentRuleId: id,
  assessmentRuleVersion: "v1",
  ordinal,
  contract: { mainGroup },
  actor: "Nhà cung cấp",
  sourceReferences: [{ documentId: "doc-1", locator: "art-1" }],
});

describe("declaredMainGroup", () => {
  it("returns the declared group and ignores missing or unknown values", () => {
    expect(declaredMainGroup({ mainGroup: "DATA_SUBJECT_RIGHTS" })).toBe(
      RULE_CATALOG_GROUP_IDS.DATA_SUBJECT_RIGHTS,
    );
    expect(declaredMainGroup({})).toBeNull();
    expect(
      declaredMainGroup({ mainGroup: "ARCHITECTURE_SAFETY_BY_DESIGN" }),
    ).toBeNull();
    expect(declaredMainGroup(null)).toBeNull();
    expect(declaredMainGroup("text")).toBeNull();
  });
});

describe("actorsOfPropositions", () => {
  it("joins distinct sorted actors and skips malformed propositions", () => {
    expect(
      actorsOfPropositions([
        { actor: "Bên xử lý" },
        { actor: "Bên kiểm soát" },
        { actor: "Bên xử lý" },
        null,
        [],
        { actor: 3 },
      ]),
    ).toBe("Bên kiểm soát; Bên xử lý");
  });
});

describe("buildGroupMemberships", () => {
  it("builds one row per rule that declares a group, with labels from the shared config", () => {
    const rows = buildGroupMemberships([
      rule("rule-a", RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE, 0),
      rule("rule-b", undefined, 1),
      rule("rule-c", RULE_CATALOG_GROUP_IDS.HUMAN_OVERSIGHT_INTERVENTION, 2),
    ]);
    expect(rows.map((row) => row.assessmentRuleId)).toEqual([
      "rule-a",
      "rule-c",
    ]);
    expect(rows[0]).toMatchObject({
      groupId: RULE_CATALOG_GROUP_IDS.CONSENT_AND_NOTICE,
      taxonomyVersion: RULE_CATALOG_TAXONOMY_VERSION,
      nameEn: RULE_CATALOG_GROUP_DEFINITIONS.CONSENT_AND_NOTICE.nameEn,
      nameVi: RULE_CATALOG_GROUP_DEFINITIONS.CONSENT_AND_NOTICE.nameVi,
      actor: "Nhà cung cấp",
      lifecycleStage: "SYSTEM_COMPLIANCE",
      ordinal: 0,
      sourceReferences: [{ documentId: "doc-1", locator: "art-1" }],
    });
    expect(rows[0].rationaleEn.length).toBeGreaterThan(0);
    expect(rows[1].ordinal).toBe(2);
  });

  it("returns no rows when no rule declares a group", () => {
    expect(buildGroupMemberships([rule("rule-a", undefined)])).toEqual([]);
  });
});
