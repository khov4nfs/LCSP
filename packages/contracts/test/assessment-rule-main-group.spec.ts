import { describe, expect, it } from "@jest/globals";
import { assessmentRuleSchema } from "../src/compliance-rule-set/index.ts";
import { assessmentRuleImportItemSchema } from "../src/legal-rule-catalog/index.ts";
import { RULE_CATALOG_GROUP_IDS } from "../src/assessment-domain/index.ts";

const importRuleShape =
  assessmentRuleImportItemSchema.shape.assessmentRules.element.shape;

describe("mainGroup on Assessment Rules", () => {
  it("is optional on the shared rule schema so agent output and legacy rules stay valid", () => {
    expect(
      assessmentRuleSchema.shape.mainGroup.safeParse(undefined).success,
    ).toBe(true);
    expect(
      assessmentRuleSchema.shape.mainGroup.safeParse("NOT_A_GROUP").success,
    ).toBe(false);
  });

  it("is required on the import rule schema", () => {
    expect(importRuleShape.mainGroup.safeParse(undefined).success).toBe(false);
  });

  it.each(Object.values(RULE_CATALOG_GROUP_IDS))(
    "accepts the V2 group %s on import",
    (groupId) => {
      expect(importRuleShape.mainGroup.safeParse(groupId).success).toBe(true);
    },
  );

  it("rejects retired V1 group ids on import", () => {
    expect(
      importRuleShape.mainGroup.safeParse("ARCHITECTURE_SAFETY_BY_DESIGN")
        .success,
    ).toBe(false);
    expect(
      importRuleShape.mainGroup.safeParse("TESTING_CHANGE_ASSURANCE").success,
    ).toBe(false);
  });
});
