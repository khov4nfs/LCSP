import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
  RULE_DECISION_GAP_KINDS,
  RULE_DECISION_OUTCOMES,
  RULE_DECISION_REFERENCE_TYPES,
  deriveRuleCompliance,
  ruleDecisionOutcomeOf,
  ruleDecisionSchema,
} from "../src/assessment/agentic-runtime.ts";
import { ASSESSMENT_REPORT_SUMMARY_STATEMENTS } from "../src/assessment-report/constants.ts";
import {
  countReportOutcomes,
  reportSummaryStatementOf,
} from "../src/assessment-report/outcome-counts.ts";

const ID = "00000000-0000-4000-8000-000000000001";
const { MET, NOT_MET, NOT_DETERMINED } = RULE_DECISION_CRITERION_OUTCOMES;
const { COMPLIANT, NON_COMPLIANT, INSUFFICIENT_EVIDENCE } =
  RULE_DECISION_COMPLIANCE_OUTCOMES;

const reference = {
  type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
  evidenceId: ID,
};
const gap = {
  kind: RULE_DECISION_GAP_KINDS.NOT_FOUND,
  missingInformation: "Retention schedule for uploaded files",
  attempts: ["Searched the repository for retention jobs and TTL settings"],
};

function criterion(id: string, outcome: string, withGap = false) {
  return {
    criterionId: id,
    outcome,
    rationale: `Finding for ${id}`,
    references: [reference],
    ...(withGap ? { gap } : {}),
  };
}

function applicable(
  compliance: string,
  criteria: ReturnType<typeof criterion>[],
) {
  return {
    assessmentRuleId: "rule-1",
    assessmentRuleVersion: "1",
    scopeId: "ASSESSMENT",
    ruleSetVersionId: ID,
    repositorySnapshotId: ID,
    repositoryCommit: "a".repeat(40),
    caseRevision: 1,
    legalContextRefs: [{ legalContextId: "requirement-1" }],
    applicability: RULE_DECISION_APPLICABILITIES.APPLICABLE,
    rationale: "Overall finding",
    references: [reference],
    criteria,
    compliance,
  };
}

describe("rule decision outcomes", () => {
  it("carries a risk basis only on a violation, citing only the decision's own references", () => {
    const dimension = {
      level: "HIGH",
      rationale: "Reachable without the control",
      factIds: [],
      evidenceIds: [ID],
    };
    const riskBasis = { impact: dimension, exposure: dimension };
    const violation = applicable(NON_COMPLIANT, [criterion("c1", NOT_MET)]);
    expect(
      ruleDecisionSchema.safeParse({ ...violation, riskBasis }).success,
    ).toBe(true);
    expect(
      ruleDecisionSchema.safeParse({
        ...applicable(COMPLIANT, [criterion("c1", MET)]),
        riskBasis,
      }).success,
    ).toBe(false);
    const uncited = {
      ...dimension,
      evidenceIds: ["00000000-0000-4000-8000-000000000002"],
    };
    expect(
      ruleDecisionSchema.safeParse({
        ...violation,
        riskBasis: { impact: uncited, exposure: dimension },
      }).success,
    ).toBe(false);
  });

  // Why: Rule decisions persisted before submit_final_report must retain bounded recommendations so partial/selected-rule reports populate action plans.
  // How: Accept recommendations on APPLICABLE decisions (max 20) while rejecting them on NOT_APPLICABLE decisions.
  it("accepts bounded recommendations on an APPLICABLE decision and rejects them on NOT_APPLICABLE", () => {
    const violation = applicable(NON_COMPLIANT, [criterion("c1", NOT_MET)]);
    expect(
      ruleDecisionSchema.safeParse({
        ...violation,
        recommendations: ["Enforce auth token verification on /register."],
      }).success,
    ).toBe(true);

    expect(
      ruleDecisionSchema.safeParse({
        ...violation,
        recommendations: Array.from(
          { length: 21 },
          (_, index) => `Recommendation ${index + 1}`,
        ),
      }).success,
    ).toBe(false);

    expect(
      ruleDecisionSchema.safeParse({
        ...applicable(NON_COMPLIANT, []),
        applicability: RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE,
        compliance: null,
        recommendations: ["Should not exist on NOT_APPLICABLE"],
      }).success,
    ).toBe(false);
  });

  it("derives compliance from the criteria: a proven violation always wins", () => {
    expect(deriveRuleCompliance([{ outcome: MET }, { outcome: MET }])).toBe(
      COMPLIANT,
    );
    expect(
      deriveRuleCompliance([{ outcome: MET }, { outcome: NOT_DETERMINED }]),
    ).toBe(INSUFFICIENT_EVIDENCE);
    expect(
      deriveRuleCompliance([{ outcome: NOT_DETERMINED }, { outcome: NOT_MET }]),
    ).toBe(NON_COMPLIANT);
  });

  it("accepts an insufficient-evidence decision that names a gap for each undetermined criterion", () => {
    const parsed = ruleDecisionSchema.safeParse(
      applicable(INSUFFICIENT_EVIDENCE, [
        criterion("c1", MET),
        criterion("c2", NOT_DETERMINED, true),
      ]),
    );
    expect(parsed.success).toBe(true);
  });

  it("keeps a proven violation visible next to an undetermined criterion", () => {
    expect(
      ruleDecisionSchema.safeParse(
        applicable(NON_COMPLIANT, [
          criterion("c1", NOT_MET),
          criterion("c2", NOT_DETERMINED, true),
        ]),
      ).success,
    ).toBe(true);
    expect(
      ruleDecisionSchema.safeParse(
        applicable(INSUFFICIENT_EVIDENCE, [
          criterion("c1", NOT_MET),
          criterion("c2", NOT_DETERMINED, true),
        ]),
      ).success,
    ).toBe(false);
  });

  it("never lets an undetermined criterion pass as compliant", () => {
    expect(
      ruleDecisionSchema.safeParse(
        applicable(COMPLIANT, [
          criterion("c1", MET),
          criterion("c2", NOT_DETERMINED, true),
        ]),
      ).success,
    ).toBe(false);
  });

  it("rejects a non-compliant verdict without an unmet criterion and an abstention without an undetermined one", () => {
    expect(
      ruleDecisionSchema.safeParse(
        applicable(NON_COMPLIANT, [criterion("c1", MET)]),
      ).success,
    ).toBe(false);
    expect(
      ruleDecisionSchema.safeParse(
        applicable(INSUFFICIENT_EVIDENCE, [criterion("c1", MET)]),
      ).success,
    ).toBe(false);
  });

  it("requires a gap exactly when the criterion is undetermined", () => {
    expect(
      ruleDecisionSchema.safeParse(
        applicable(INSUFFICIENT_EVIDENCE, [criterion("c1", NOT_DETERMINED)]),
      ).success,
    ).toBe(false);
    expect(
      ruleDecisionSchema.safeParse(
        applicable(COMPLIANT, [criterion("c1", MET, true)]),
      ).success,
    ).toBe(false);
  });

  it("rejects a gap with no attempts or an unknown kind", () => {
    const noAttempts = {
      ...criterion("c1", NOT_DETERMINED),
      gap: { ...gap, attempts: [] },
    };
    const unknownKind = {
      ...criterion("c1", NOT_DETERMINED),
      gap: { ...gap, kind: "UNKNOWN_KIND" },
    };
    for (const bad of [noAttempts, unknownKind]) {
      expect(
        ruleDecisionSchema.safeParse(
          applicable(INSUFFICIENT_EVIDENCE, [bad as never]),
        ).success,
      ).toBe(false);
    }
  });

  it("keeps NOT_APPLICABLE free of compliance, including the abstention value", () => {
    const base = applicable(INSUFFICIENT_EVIDENCE, []);
    expect(
      ruleDecisionSchema.safeParse({
        ...base,
        applicability: RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE,
      }).success,
    ).toBe(false);
  });

  it("classifies every decision into exactly one presented outcome", () => {
    const applicability = RULE_DECISION_APPLICABILITIES.APPLICABLE;
    expect(
      ruleDecisionOutcomeOf({
        applicability: RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE,
        compliance: null,
      }),
    ).toBe(RULE_DECISION_OUTCOMES.NOT_APPLICABLE);
    expect(
      ruleDecisionOutcomeOf({ applicability, compliance: COMPLIANT }),
    ).toBe(RULE_DECISION_OUTCOMES.COMPLIANT);
    expect(
      ruleDecisionOutcomeOf({ applicability, compliance: NON_COMPLIANT }),
    ).toBe(RULE_DECISION_OUTCOMES.NON_COMPLIANT);
    expect(
      ruleDecisionOutcomeOf({
        applicability,
        compliance: INSUFFICIENT_EVIDENCE,
      }),
    ).toBe(RULE_DECISION_OUTCOMES.INSUFFICIENT_EVIDENCE);
    expect(() =>
      ruleDecisionOutcomeOf({ applicability, compliance: null }),
    ).toThrow();
  });
});

describe("report outcome counts", () => {
  const applicability = RULE_DECISION_APPLICABILITIES.APPLICABLE;
  const decisions = [
    { applicability, compliance: COMPLIANT },
    { applicability, compliance: NON_COMPLIANT },
    { applicability, compliance: INSUFFICIENT_EVIDENCE },
    { applicability, compliance: INSUFFICIENT_EVIDENCE },
    {
      applicability: RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE,
      compliance: null,
    },
  ];

  it("counts insufficient evidence on its own and never as non-compliant", () => {
    expect(countReportOutcomes(decisions)).toEqual({
      applicableCompliant: 1,
      applicableNonCompliant: 1,
      notApplicable: 1,
      insufficientEvidence: 2,
    });
  });

  it("only claims a clean headline when no rule is undetermined", () => {
    expect(
      reportSummaryStatementOf({
        applicableNonCompliant: 0,
        insufficientEvidence: 0,
      }),
    ).toBe(ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NO_NON_COMPLIANT_FINDINGS);
    expect(
      reportSummaryStatementOf({
        applicableNonCompliant: 0,
        insufficientEvidence: 2,
      }),
    ).toBe(
      ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NO_NON_COMPLIANT_FINDINGS_WITH_UNDETERMINED_RULES,
    );
    expect(
      reportSummaryStatementOf({
        applicableNonCompliant: 1,
        insufficientEvidence: 2,
      }),
    ).toBe(ASSESSMENT_REPORT_SUMMARY_STATEMENTS.NON_COMPLIANT_FINDINGS_PRESENT);
  });
});
