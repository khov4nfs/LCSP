import { describe, expect, it } from "@jest/globals";
import {
  SHADOW_COMPARED_FIELDS,
  SHADOW_OUTCOMES,
  shadowMetricsSchema,
  shadowMismatchFieldsSchema,
} from "../src/assessment-domain/reassessment-shadow.ts";

const SCREAMING_SNAKE_CASE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/u;

describe("reassessment shadow contract", () => {
  it("uses SCREAMING_SNAKE_CASE value sets whose values equal their keys", () => {
    for (const values of [SHADOW_OUTCOMES, SHADOW_COMPARED_FIELDS]) {
      for (const [key, value] of Object.entries(values)) {
        expect(value).toMatch(SCREAMING_SNAKE_CASE);
        expect(value).toBe(key);
      }
    }
    expect(Object.values(SHADOW_OUTCOMES)).toEqual([
      "MATCH",
      "MISMATCH",
      "NOT_COMPARABLE",
    ]);
  });

  it("accepts an empty-system metrics read model with null ratios", () => {
    const parsed = shadowMetricsSchema.safeParse({
      shadowComparisons: 0,
      wouldReuseRules: 0,
      match: 0,
      mismatch: 0,
      notComparable: 0,
      unresolved: 0,
      incorrectReuseCount: 0,
      decisionAccuracy: null,
      conservativeFallbackRate: null,
      rulesWouldReuseFraction: null,
      observedReassessments: 0,
      observedPlanRules: 0,
      byCodeVerdict: [],
      generatedAt: "2026-12-18T00:00:00.000Z",
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects an unknown mismatch field and an empty field list", () => {
    expect(
      shadowMismatchFieldsSchema.safeParse({ fields: [], criterionIds: [] })
        .success,
    ).toBe(false);
    expect(
      shadowMismatchFieldsSchema.safeParse({
        fields: ["RATIONALE"],
        criterionIds: [],
      }).success,
    ).toBe(false);
    expect(
      shadowMismatchFieldsSchema.safeParse({
        fields: [SHADOW_COMPARED_FIELDS.CRITERIA],
        criterionIds: ["C1"],
      }).success,
    ).toBe(true);
  });
});
