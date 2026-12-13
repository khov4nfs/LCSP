import { describe, expect, it } from "@jest/globals";
import {
  RULE_TRANSITIONS,
  ruleComparisonSchema,
  RULE_COMPARISON_VERDICTS,
  RULE_LINEAGE_RELATIONSHIPS,
} from "../src/assessment-domain/comparison.ts";

describe("ruleComparisonSchema", () => {
  const base = {
    previousRuleId: "R1",
    currentRuleId: "R1",
    previousVerdict: RULE_COMPARISON_VERDICTS.NON_COMPLIANT,
    currentVerdict: RULE_COMPARISON_VERDICTS.COMPLIANT,
    transition: RULE_TRANSITIONS.IMPROVED,
    detail: null,
    applicabilityChange: null,
    notComparableReason: null,
    lineageRelationship: RULE_LINEAGE_RELATIONSHIPS.UNCHANGED,
    lineageGroupId: null,
    changeSignals: [],
    concept: "Audit logging",
    mainGroup: null,
  };
  it("accepts a one-to-one improved rule", () => {
    expect(ruleComparisonSchema.parse(base)).toEqual(base);
  });
  it("rejects an unknown transition", () => {
    expect(() =>
      ruleComparisonSchema.parse({ ...base, transition: "BETTER" }),
    ).toThrow();
  });
  it("rejects extra keys", () => {
    expect(() => ruleComparisonSchema.parse({ ...base, extra: 1 })).toThrow();
  });
});
