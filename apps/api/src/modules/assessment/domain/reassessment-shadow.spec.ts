import { describe, expect, it } from "@jest/globals";
import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
} from "@lcsp/contracts/assessment";
import {
  CODE_RULE_VERDICTS,
  SHADOW_COMPARED_FIELDS,
  SHADOW_OUTCOMES,
  shadowMetricsSchema,
} from "@lcsp/contracts/assessment-domain";
import {
  buildShadowMetrics,
  compareShadowDecisions,
  toComparableDecision,
  type ComparableDecision,
} from "./reassessment-shadow.js";

const compliant: ComparableDecision = {
  applicability: RULE_DECISION_APPLICABILITIES.APPLICABLE,
  compliance: RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT,
  criteria: [
    { criterionId: "C-1", outcome: RULE_DECISION_CRITERION_OUTCOMES.MET },
    { criterionId: "C-2", outcome: RULE_DECISION_CRITERION_OUTCOMES.MET },
  ],
};

describe("compareShadowDecisions", () => {
  it("matches identical conclusions regardless of criterion order", () => {
    expect(
      compareShadowDecisions(compliant, {
        ...compliant,
        criteria: [...compliant.criteria].reverse(),
      }),
    ).toEqual({ outcome: SHADOW_OUTCOMES.MATCH, mismatch: null });
  });

  it("names every differing part and the differing criterion ids", () => {
    const result = compareShadowDecisions(compliant, {
      applicability: RULE_DECISION_APPLICABILITIES.APPLICABLE,
      compliance: RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT,
      criteria: [
        { criterionId: "C-1", outcome: RULE_DECISION_CRITERION_OUTCOMES.MET },
        {
          criterionId: "C-2",
          outcome: RULE_DECISION_CRITERION_OUTCOMES.NOT_MET,
        },
        { criterionId: "C-3", outcome: RULE_DECISION_CRITERION_OUTCOMES.MET },
      ],
    });
    expect(result).toEqual({
      outcome: SHADOW_OUTCOMES.MISMATCH,
      mismatch: {
        fields: [
          SHADOW_COMPARED_FIELDS.COMPLIANCE,
          SHADOW_COMPARED_FIELDS.CRITERIA,
        ],
        criterionIds: ["C-2", "C-3"],
      },
    });
  });

  it("flags a different applicability even when no criteria exist", () => {
    const result = compareShadowDecisions(
      {
        applicability: RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE,
        compliance: null,
        criteria: [],
      },
      compliant,
    );
    expect(result.outcome).toBe(SHADOW_OUTCOMES.MISMATCH);
    expect(result.mismatch?.fields).toEqual([
      SHADOW_COMPARED_FIELDS.APPLICABILITY,
      SHADOW_COMPARED_FIELDS.COMPLIANCE,
      SHADOW_COMPARED_FIELDS.CRITERIA,
    ]);
  });
});

describe("toComparableDecision", () => {
  it("is null for something that is not a valid rule decision", () => {
    expect(toComparableDecision({})).toBeNull();
    expect(toComparableDecision(null)).toBeNull();
  });
});

describe("buildShadowMetrics", () => {
  const now = new Date("2026-12-18T00:00:00.000Z");

  it("reports zeros and nulls for an empty system", () => {
    const metrics = buildShadowMetrics({
      groups: [],
      plans: { observedReassessments: 0, observedPlanRules: 0 },
      generatedAt: now,
    });
    expect(shadowMetricsSchema.parse(metrics)).toEqual({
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
      generatedAt: now.toISOString(),
    });
  });

  it("derives accuracy, incorrect reuse and plan ratios without counting uncompared rows as agreement", () => {
    const metrics = buildShadowMetrics({
      groups: [
        {
          codeVerdict: CODE_RULE_VERDICTS.CLEAN,
          shadowOutcome: SHADOW_OUTCOMES.MATCH,
          count: 6,
        },
        {
          codeVerdict: CODE_RULE_VERDICTS.CLEAN,
          shadowOutcome: SHADOW_OUTCOMES.MISMATCH,
          count: 2,
        },
        {
          codeVerdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
          shadowOutcome: SHADOW_OUTCOMES.MATCH,
          count: 2,
        },
        {
          codeVerdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
          shadowOutcome: SHADOW_OUTCOMES.NOT_COMPARABLE,
          count: 1,
        },
        {
          codeVerdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
          shadowOutcome: null,
          count: 4,
        },
      ],
      plans: { observedReassessments: 3, observedPlanRules: 30 },
      generatedAt: now,
    });
    expect(metrics).toMatchObject({
      shadowComparisons: 10,
      wouldReuseRules: 15,
      match: 8,
      mismatch: 2,
      notComparable: 1,
      unresolved: 4,
      incorrectReuseCount: 2,
      decisionAccuracy: 0.8,
      rulesWouldReuseFraction: 0.5,
      conservativeFallbackRate: 0.5,
      observedReassessments: 3,
      observedPlanRules: 30,
    });
    expect(metrics.byCodeVerdict).toEqual([
      {
        codeVerdict: CODE_RULE_VERDICTS.CLEAN,
        wouldReuseRules: 8,
        match: 6,
        mismatch: 2,
        notComparable: 0,
        unresolved: 0,
      },
      {
        codeVerdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
        wouldReuseRules: 7,
        match: 2,
        mismatch: 0,
        notComparable: 1,
        unresolved: 4,
      },
    ]);
  });

  it("never reports a fraction above one when rows outnumber the observed plan rules", () => {
    const metrics = buildShadowMetrics({
      groups: [
        {
          codeVerdict: CODE_RULE_VERDICTS.CLEAN,
          shadowOutcome: SHADOW_OUTCOMES.MATCH,
          count: 5,
        },
      ],
      plans: { observedReassessments: 1, observedPlanRules: 3 },
      generatedAt: now,
    });
    expect(metrics.rulesWouldReuseFraction).toBe(1);
    expect(metrics.conservativeFallbackRate).toBe(0);
  });
});
