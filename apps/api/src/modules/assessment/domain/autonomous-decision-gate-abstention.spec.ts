import { describe, expect, it } from "@jest/globals";
import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
  RULE_DECISION_GAP_KINDS,
  RULE_DECISION_GAP_SOURCES,
  RULE_DECISION_REFERENCE_TYPES,
  ruleDecisionSchema,
  type RuleDecision,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DECISION_SCOPE,
  ASSESSMENT_EVIDENCE_TYPES,
  DECISION_DISPOSITIONS,
  DECISION_SEMANTIC_FAILURE_CODES,
  DECISION_VALIDATION_FAILURE_CODES as FAIL,
  DECISION_VERIFICATION_STATUSES,
  EVIDENCE_SUFFICIENCY_STATUSES,
  LIFECYCLE_DECISION_PHASES,
  SEARCH_COVERAGE_SCOPE_KINDS,
} from "@lcsp/contracts/assessment-domain";

import {
  evaluateAutonomousProposalGate,
  evaluateRuleDecisionGate,
} from "./autonomous-decision-gate.js";
import type { DecisionValidationContext } from "./decision-validator.js";

const ids = {
  ruleSet: "11111111-1111-4111-8111-111111111111",
  snapshot: "66666666-6666-4666-8666-666666666666",
  source: "22222222-2222-4222-8222-222222222222",
  coverage: "44444444-4444-4444-8444-444444444444",
};
const COMMIT = "a".repeat(40);
const { MET, NOT_MET, NOT_DETERMINED } = RULE_DECISION_CRITERION_OUTCOMES;
const { COMPLIANT, NON_COMPLIANT, INSUFFICIENT_EVIDENCE } =
  RULE_DECISION_COMPLIANCE_OUTCOMES;

const sourceRef = {
  type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
  evidenceId: ids.source,
} as const;
const coverageRef = {
  type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
  evidenceId: ids.coverage,
} as const;

function coveragePayload(knownGaps: string[] = []) {
  return {
    scopes: [{ kind: SEARCH_COVERAGE_SCOPE_KINDS.SOURCE_DIRECTORY, path: "." }],
    queries: [
      {
        tool: "search_code",
        query: "retention",
        resultCount: 0,
        truncated: false,
      },
    ],
    inspectedEntryPoints: ["service.py"],
    knownGaps,
    directSourceFallbacks: [],
  };
}

function context(
  coverage: { knownGaps?: string[] } = {},
): DecisionValidationContext {
  return {
    caseRevision: 3,
    pins: {
      ruleSetVersionId: ids.ruleSet,
      repositorySnapshotId: ids.snapshot,
      repositoryCommit: COMMIT,
    },
    rule: {
      assessmentRuleId: "ER-RET",
      assessmentRuleVersion: "v1",
      criterionIds: new Set(["C-1", "C-2"]),
      legalContextIds: new Set(["LR-RET"]),
      declaredElements: new Map(),
    },
    evidence: new Map([
      [
        ids.source,
        {
          state: "ACCEPTED",
          repositoryCommit: COMMIT,
          type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
          payload: {},
        },
      ],
      [
        ids.coverage,
        {
          state: "ACCEPTED",
          repositoryCommit: COMMIT,
          type: ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE,
          payload: coveragePayload(coverage.knownGaps),
        },
      ],
    ]),
    facts: new Map(),
  };
}

const gap = {
  kind: RULE_DECISION_GAP_KINDS.NOT_FOUND,
  // A missing statutory threshold is for Root to investigate, never a question to the operator.
  source: RULE_DECISION_GAP_SOURCES.PINNED_LAW,
  missingInformation: "The statutory retention threshold in the pinned law",
  attempts: ["Searched the source tree for retention jobs and TTL settings"],
};

type CriterionSpec = {
  criterionId: string;
  outcome: string;
  references: readonly unknown[];
  gap?: typeof gap;
};

function decision(
  compliance: string,
  criteria: CriterionSpec[],
  overrides: Record<string, unknown> = {},
): RuleDecision {
  return {
    assessmentRuleId: "ER-RET",
    assessmentRuleVersion: "v1",
    scopeId: ASSESSMENT_DECISION_SCOPE,
    ruleSetVersionId: ids.ruleSet,
    repositorySnapshotId: ids.snapshot,
    repositoryCommit: COMMIT,
    caseRevision: 3,
    legalContextRefs: [{ legalContextId: "LR-RET" }],
    applicability: RULE_DECISION_APPLICABILITIES.APPLICABLE,
    rationale: "The retention duty applies to production records.",
    references: [sourceRef],
    criteria: criteria.map((criterion) => ({
      rationale: `Finding for ${criterion.criterionId}`,
      ...criterion,
    })),
    compliance,
    ...overrides,
  } as RuleDecision;
}

const met: CriterionSpec = {
  criterionId: "C-1",
  outcome: MET,
  references: [sourceRef],
};
const undetermined: CriterionSpec = {
  criterionId: "C-2",
  outcome: NOT_DETERMINED,
  references: [coverageRef],
  gap,
};
const unmet: CriterionSpec = {
  criterionId: "C-1",
  outcome: NOT_MET,
  references: [sourceRef],
};

describe("evaluateRuleDecisionGate: INSUFFICIENT_EVIDENCE", () => {
  it("accepts an abstention whose undetermined criterion cites complete search coverage, as a deferral", () => {
    const abstention = decision(INSUFFICIENT_EVIDENCE, [met, undetermined]);
    expect(ruleDecisionSchema.safeParse(abstention).success).toBe(true);

    const result = evaluateRuleDecisionGate(abstention, context());

    expect(result.validationFailures).toEqual([]);
    expect(result.semanticFailures).toEqual([]);
    expect(result.accepted).toBe(true);
    expect(result.sufficiency.status).toBe(
      EVIDENCE_SUFFICIENCY_STATUSES.UNVERIFIABLE,
    );
    expect(result.disposition).toBe(DECISION_DISPOSITIONS.DEFER_AS_UNKNOWN);
    expect(result.traceRecord.disposition).toBe(
      DECISION_DISPOSITIONS.DEFER_AS_UNKNOWN,
    );
    expect(result.traceRecord.verificationStatus).toBe(
      DECISION_VERIFICATION_STATUSES.VERIFIED,
    );
    expect(result.sufficiency.missingMaterialInfo).toEqual([
      gap.missingInformation,
    ]);
  });

  it("rejects an abstention whose undetermined criterion cites no search coverage", () => {
    const result = evaluateRuleDecisionGate(
      decision(INSUFFICIENT_EVIDENCE, [
        met,
        { ...undetermined, references: [sourceRef] },
      ]),
      context(),
    );

    expect(result.accepted).toBe(false);
    expect(result.validationFailures).toContainEqual({
      code: FAIL.ABSTENTION_COVERAGE_REQUIRED,
      ref: "C-2",
    });
    expect(result.disposition).toBe(DECISION_DISPOSITIONS.INVESTIGATE_FURTHER);
    expect(result.traceRecord.verificationStatus).toBe(
      DECISION_VERIFICATION_STATUSES.REJECTED,
    );
  });

  it("rejects an abstention that cites coverage with known gaps", () => {
    const result = evaluateRuleDecisionGate(
      decision(INSUFFICIENT_EVIDENCE, [met, undetermined]),
      context({ knownGaps: ["Index was incomplete."] }),
    );

    expect(result.accepted).toBe(false);
    expect(result.validationFailures).toContainEqual({
      code: FAIL.SEARCH_COVERAGE_INCOMPLETE,
      ref: ids.coverage,
    });
  });

  it("rejects a stale abstention instead of deferring it", () => {
    const result = evaluateRuleDecisionGate(
      decision(INSUFFICIENT_EVIDENCE, [met, undetermined], {
        caseRevision: 2,
      }),
      context(),
    );

    expect(result.accepted).toBe(false);
    expect(result.validationFailures.map((f) => f.code)).toContain(
      FAIL.CASE_REVISION_STALE,
    );
  });

  it("rejects an abstention that hides a proven violation", () => {
    const result = evaluateRuleDecisionGate(
      decision(INSUFFICIENT_EVIDENCE, [unmet, undetermined]),
      context(),
    );

    expect(result.accepted).toBe(false);
    expect(result.semanticFailures).toContain(
      DECISION_SEMANTIC_FAILURE_CODES.INSUFFICIENT_EVIDENCE_OUTCOME_FORBIDS_NOT_MET_CRITERION,
    );
  });

  it("rejects an abstention with no undetermined criterion", () => {
    const result = evaluateRuleDecisionGate(
      decision(INSUFFICIENT_EVIDENCE, [met, { ...met, criterionId: "C-2" }]),
      context(),
    );

    expect(result.accepted).toBe(false);
    expect(result.semanticFailures).toContain(
      DECISION_SEMANTIC_FAILURE_CODES.INSUFFICIENT_EVIDENCE_OUTCOME_REQUIRES_NOT_DETERMINED_CRITERION,
    );
  });

  it("never lets an undetermined criterion pass as compliant", () => {
    const result = evaluateRuleDecisionGate(
      decision(COMPLIANT, [met, undetermined]),
      context(),
    );

    expect(result.accepted).toBe(false);
    expect(result.semanticFailures).toContain(
      DECISION_SEMANTIC_FAILURE_CODES.COMPLIANT_OUTCOME_REQUIRES_ALL_CRITERIA_MET,
    );
  });

  it("accepts a proven violation recorded next to an undetermined criterion, through the normal path", () => {
    const mixed = decision(NON_COMPLIANT, [unmet, undetermined]);
    expect(ruleDecisionSchema.safeParse(mixed).success).toBe(true);

    const result = evaluateRuleDecisionGate(mixed, context());

    expect(result.accepted).toBe(true);
    expect(result.disposition).toBe(DECISION_DISPOSITIONS.AUTO_ACCEPT);
    expect(result.sufficiency.status).toBe(
      EVIDENCE_SUFFICIENCY_STATUSES.SUFFICIENT,
    );
  });

  it("still rejects a mixed decision whose gap has no search coverage", () => {
    const result = evaluateRuleDecisionGate(
      decision(NON_COMPLIANT, [
        unmet,
        { ...undetermined, references: [sourceRef] },
      ]),
      context(),
    );

    expect(result.accepted).toBe(false);
    expect(result.validationFailures).toContainEqual({
      code: FAIL.ABSTENTION_COVERAGE_REQUIRED,
      ref: "C-2",
    });
  });
});

describe("evaluateAutonomousProposalGate: deferral is separate from auto-accept", () => {
  const base = {
    phase: LIFECYCLE_DECISION_PHASES.AUDIT_RULE,
    conclusion: "APPLICABLE:INSUFFICIENT_EVIDENCE",
    evidenceRefs: ["ev-1"],
    legalReferences: ["req-1"],
    factDependencies: [],
    rationale: "Retention cannot be shown from the repository.",
    provenanceVerified: true,
    authorityValid: true,
    isComplete: true,
    isFresh: true,
    counterevidenceChecked: true,
    snapshotRevision: "case-rev:3@abc",
  };

  it("never accepts an abstention through the sufficient auto-accept path", () => {
    const result = evaluateAutonomousProposalGate({
      ...base,
      acceptDeferral: true,
    });

    expect(result.sufficiency.status).toBe(
      EVIDENCE_SUFFICIENCY_STATUSES.SUFFICIENT,
    );
    expect(result.accepted).toBe(false);
  });

  it("never accepts a conclusion as a deferral", () => {
    const result = evaluateAutonomousProposalGate({
      ...base,
      missingMaterialInfo: ["something"],
      isPermanentlyUnverifiable: true,
    });

    expect(result.sufficiency.disposition).toBe(
      DECISION_DISPOSITIONS.DEFER_AS_UNKNOWN,
    );
    expect(result.accepted).toBe(false);
  });

  it("refuses a deferral when anything besides the named gaps is unproven", () => {
    const result = evaluateAutonomousProposalGate({
      ...base,
      acceptDeferral: true,
      isFresh: false,
      missingMaterialInfo: ["something"],
      isPermanentlyUnverifiable: true,
    });

    expect(result.sufficiency.status).toBe(
      EVIDENCE_SUFFICIENCY_STATUSES.UNVERIFIABLE,
    );
    expect(result.accepted).toBe(false);
  });
});

// An accepted receipt remains reusable only for the investigation it actually records.
describe("criterion-specific investigation", () => {
  it("does not use an unrelated complete search as blanket coverage", () => {
    const ctx = context();
    const proposal = decision(INSUFFICIENT_EVIDENCE, [met, undetermined]);
    const payload = ctx.evidence.get(ids.coverage)!.payload as ReturnType<
      typeof coveragePayload
    >;
    payload.queries[0].query = "opening_statement";
    expect(evaluateRuleDecisionGate(proposal, ctx).accepted).toBe(false);
    payload.queries.push(...coveragePayload().queries);
    expect(evaluateRuleDecisionGate(proposal, ctx).accepted).toBe(true);
  });
  it("blocks an answerable deployment gap even with a complete receipt", () => {
    const proposal = decision(INSUFFICIENT_EVIDENCE, [met, undetermined]);
    proposal.criteria[1].gap = {
      kind: RULE_DECISION_GAP_KINDS.NOT_OBSERVABLE,
      missingInformation:
        "Who uses the product and for which business decision?",
      attempts: ["Searched retention jobs"],
    };
    expect(
      evaluateRuleDecisionGate(proposal, context()).validationFailures,
    ).toContainEqual({ code: FAIL.BUSINESS_FACT_REQUIRED, ref: "C-2" });
  });
});

// Repeating a receipt's query in an unrelated attempt must not manufacture relevance.
it("binds the query to pinned search hints even when the gap copies the receipt", () => {
  const ctx = context();
  ctx.rule!.investigationFocus = new Map([["C-2", "patient safety"]]);
  const proposal = decision(INSUFFICIENT_EVIDENCE, [met, undetermined]);
  expect(
    evaluateRuleDecisionGate(proposal, ctx).validationFailures,
  ).toContainEqual({
    code: FAIL.ABSTENTION_COVERAGE_UNRELATED,
    ref: "C-2",
  });
  ctx.rule!.investigationFocus = new Map([["C-2", "log retention"]]);
  expect(evaluateRuleDecisionGate(proposal, ctx).accepted).toBe(true);
});

// A common file name in another repository or a disjoint search hit cannot bridge
// a translated query to a criterion. Only the observed span is reusable.
it("ties a translated query to the exact cited source in the same repository", () => {
  const ctx = context();
  ctx.rule!.investigationFocus = new Map([["C-2", "thời hạn lưu"]]);
  const proposal = decision(INSUFFICIENT_EVIDENCE, [
    met,
    { ...undetermined, references: [coverageRef, sourceRef] },
  ]);
  const source = ctx.evidence.get(ids.source)!;
  const coverage = ctx.evidence.get(ids.coverage)!;
  source.payload = { path: "service.py", startLine: 10, endLine: 20 };
  const hit = { path: "service.py", startLine: 42, endLine: 42 };
  coverage.payload = {
    ...coveragePayload(),
    queries: [
      { ...coveragePayload().queries[0], resultCount: 1, matches: [hit] },
    ],
  };
  expect(evaluateRuleDecisionGate(proposal, ctx).accepted).toBe(false);
  hit.startLine = hit.endLine = 12;
  expect(evaluateRuleDecisionGate(proposal, ctx).accepted).toBe(true);
  source.repositoryKey = "other";
  expect(
    evaluateRuleDecisionGate(proposal, ctx).validationFailures,
  ).toContainEqual({
    code: FAIL.ABSTENTION_COVERAGE_UNRELATED,
    ref: "C-2",
  });
});

// A receipt proves where Root searched. It cannot answer a deployment question.
it.each([
  [
    RULE_DECISION_GAP_KINDS.NOT_FOUND,
    "How long uploaded records are retained in production",
  ],
  [
    RULE_DECISION_GAP_KINDS.NOT_OBSERVABLE,
    "Thời hạn lưu thực tế của kho nhật ký",
  ],
  [
    RULE_DECISION_GAP_KINDS.NOT_FOUND,
    "Quy trình và thời hạn lưu sau khi người dùng đóng tài khoản",
  ],
] as const)(
  "requires HITL despite complete coverage for %s: %s",
  (kind, missingInformation) => {
    for (const sibling of [met, unmet]) {
      const proposal = decision(
        sibling === met ? INSUFFICIENT_EVIDENCE : NON_COMPLIANT,
        [sibling, undetermined],
      );
      proposal.criteria[1].gap = { ...gap, kind, missingInformation };
      const result = evaluateRuleDecisionGate(proposal, context());
      expect(result.accepted).toBe(false);
      expect(result.validationFailures).toContainEqual({
        code: FAIL.BUSINESS_FACT_REQUIRED,
        ref: "C-2",
      });
    }
  },
);

// A legitimate legal gap may remain after learning the storage location. The same citation
// cannot waive the unanswered operational question, even during reassessment.
it("keeps legacy and operator gaps open while preserving an independent legal gap", () => {
  const proposal = decision(INSUFFICIENT_EVIDENCE, [met, undetermined]);
  const row = proposal.criteria[1];
  row.gap = { ...gap };
  expect(evaluateRuleDecisionGate(proposal, context()).accepted).toBe(true);
  delete row.gap.source;
  expect(ruleDecisionSchema.safeParse(proposal).success).toBe(true);
  expect(evaluateRuleDecisionGate(proposal, context()).accepted).toBe(false);
  row.gap.source = RULE_DECISION_GAP_SOURCES.OPERATOR;
  expect(evaluateRuleDecisionGate(proposal, context()).accepted).toBe(false);
  row.gap.source = RULE_DECISION_GAP_SOURCES.INDEPENDENT_THIRD_PARTY;
  row.gap.kind = RULE_DECISION_GAP_KINDS.NOT_OBSERVABLE;
  row.gap.missingInformation = "Independent auditor's private retention review";
  expect(evaluateRuleDecisionGate(proposal, context()).accepted).toBe(true);
});

// Direct API submissions and reuse must respect the same external-control boundary as Root.
it.each([
  ["backup", "backup-defined"],
  ["security-monitoring", "monitoring-alerting"],
  ["user-record-retention", "records-captured"],
  ["data-localization", "storage-in-vietnam"],
  ["system-log-retention", "system-log-effective-retention"],
  ["retention", "retention-defined"],
])(
  "requires operator investigation for %s even with complete coverage",
  (suffix, criterionId) => {
    const ctx = context();
    const assessmentRuleId = "src:check-" + suffix;
    ctx.rule!.assessmentRuleId = assessmentRuleId;
    ctx.rule!.criterionIds = new Set(["C-1", criterionId]);
    const proposal = decision(
      INSUFFICIENT_EVIDENCE,
      [met, { ...undetermined, criterionId }],
      { assessmentRuleId },
    );
    proposal.criteria[1].gap = {
      ...gap,
      source: RULE_DECISION_GAP_SOURCES.REPOSITORY,
      missingInformation: "Missing deployment setting",
    };
    expect(
      evaluateRuleDecisionGate(proposal, ctx).validationFailures,
    ).toContainEqual({
      code: FAIL.BUSINESS_FACT_REQUIRED,
      ref: criterionId,
    });
  },
);

it("requires an operator dependency for an IP failure based only on app logs", () => {
  const ctx = context();
  const assessmentRuleId = "src:check-ip-identification";
  ctx.rule!.assessmentRuleId = assessmentRuleId;
  ctx.rule!.criterionIds = new Set(["ip-captured", "C-2"]);
  const proposal = decision(
    NON_COMPLIANT,
    [{ ...unmet, criterionId: "ip-captured" }, undetermined],
    { assessmentRuleId },
  );
  expect(
    evaluateRuleDecisionGate(proposal, ctx).validationFailures,
  ).toContainEqual({
    code: FAIL.BUSINESS_FACT_REQUIRED,
    ref: "ip-captured",
  });
});
