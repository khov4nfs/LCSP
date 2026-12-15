import { describe, expect, it } from "@jest/globals";
import { randomUUID } from "node:crypto";
import {
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_BASIS_FINDINGS,
  RULE_DECISION_BASIS_KINDS,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
  RULE_DECISION_REFERENCE_TYPES,
  ruleDecisionSchema,
  type RuleDecision,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DECISION_RECORD_STATES,
  ASSESSMENT_RECORD_STATES,
  DECISION_REUSE_FAILURE_CODES as FAIL,
  LEGAL_DEPENDENCY_COMPLETENESS as COMPLETE,
} from "@lcsp/contracts/assessment-domain";
import {
  rebindDecision,
  validateDecisionReuse,
  type ReuseCandidate,
} from "./decision-reuse.js";

const assessmentRuleId = "AR-1";
const evidenceId = randomUUID();
const targetEvidenceId = randomUUID();
const repositoryCommit = "a".repeat(40);
const evidenceRef = {
  type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
  evidenceId,
};
const decision: RuleDecision = {
  assessmentRuleId,
  assessmentRuleVersion: "1",
  scopeId: "scope-1",
  ruleSetVersionId: randomUUID(),
  repositorySnapshotId: randomUUID(),
  repositoryCommit,
  caseRevision: 1,
  applicability: RULE_DECISION_APPLICABILITIES.APPLICABLE,
  compliance: RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT,
  legalContextRefs: [{ legalContextId: "LR-1" }],
  rationale: "The source verifies the obligation.",
  references: [evidenceRef],
  criteria: [
    {
      criterionId: "C-1",
      outcome: RULE_DECISION_CRITERION_OUTCOMES.MET,
      rationale: "Source evidence supports this result.",
      references: [evidenceRef],
    },
  ],
  applicabilityBasis: [
    {
      legalRequirementId: "LR-1",
      kind: RULE_DECISION_BASIS_KINDS.APPLICABILITY_CONDITION,
      index: 0,
      finding: RULE_DECISION_BASIS_FINDINGS.ESTABLISHED,
      rationale: "Repository evidence supports applicability.",
      references: [evidenceRef],
    },
  ],
};
const pins = {
  ruleSetVersionId: randomUUID(),
  repositorySnapshotId: randomUUID(),
  repositoryCommit,
  caseRevision: 2,
  assessmentRuleVersion: "2",
  evidenceIdMap: new Map([[evidenceId, targetEvidenceId]]),
  legalContextIds: new Set(["LR-1"]),
};

function candidate(): ReuseCandidate {
  const manifest = {
    assessmentRuleId,
    completeness: COMPLETE.COMPLETE,
    dependencyDigest: "digest",
  };
  return {
    baseDecision: {
      decisionId: randomUUID(),
      state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
      assessmentRuleVersion: decision.assessmentRuleVersion,
      dependencyGraphComplete: true,
      decision,
      evidenceDependencyIds: [evidenceId],
      factDependencyIds: [],
    },
    baseManifest: manifest,
    targetManifest: manifest,
    planDependencyDigest: "digest",
    repositories: [
      {
        repositoryKey: "repo",
        changed: false,
        previousCommit: repositoryCommit,
        targetCommit: repositoryCommit,
      },
    ],
    baseEvidence: [
      {
        evidenceId,
        state: ASSESSMENT_RECORD_STATES.ACCEPTED,
        repositoryKey: "repo",
        repositoryCommit,
        contentSha256: "digest",
      },
    ],
  };
}

describe("validateDecisionReuse", () => {
  it("allows an accepted evidence-only decision using identical law and code", () => {
    expect(validateDecisionReuse(candidate())).toMatchObject({ ok: true });
  });

  const cases = [
    [
      FAIL.BASE_DECISION_NOT_ACCEPTED,
      (c: ReuseCandidate) => {
        c.baseDecision.state = ASSESSMENT_DECISION_RECORD_STATES.SUPERSEDED;
      },
    ],
    [
      FAIL.DEPENDENCY_GRAPH_INCOMPLETE,
      (c: ReuseCandidate) => {
        c.baseDecision.dependencyGraphComplete = false;
      },
    ],
    [
      FAIL.BASE_MANIFEST_MISSING,
      (c: ReuseCandidate) => {
        c.baseManifest = null;
      },
    ],
    [
      FAIL.LEGAL_DEPENDENCY_CHANGED,
      (c: ReuseCandidate) => {
        c.baseManifest = { ...c.targetManifest, dependencyDigest: "old-law" };
      },
    ],
    [
      FAIL.LEGAL_MANIFEST_INCOMPLETE,
      (c: ReuseCandidate) => {
        c.baseManifest = {
          ...c.targetManifest,
          completeness: COMPLETE.INCOMPLETE,
        };
      },
    ],
    [
      FAIL.PLAN_DIGEST_MISMATCH,
      (c: ReuseCandidate) => {
        c.planDependencyDigest = "old-plan";
      },
    ],
    [
      FAIL.CODE_CHANGED,
      (c: ReuseCandidate) => {
        c.repositories[0].changed = true;
      },
    ],
    [
      FAIL.FACT_DEPENDENCY_PRESENT,
      (c: ReuseCandidate) => {
        c.baseDecision.factDependencyIds = [randomUUID()];
      },
    ],
    [
      FAIL.EVIDENCE_NOT_ACCEPTED,
      (c: ReuseCandidate) => {
        c.baseEvidence = [];
      },
    ],
    [
      FAIL.EVIDENCE_PIN_UNCHANGED_REQUIRED,
      (c: ReuseCandidate) => {
        c.baseEvidence[0].repositoryCommit = "b".repeat(40);
      },
    ],
    [
      FAIL.DEPENDENCY_GRAPH_INCOMPLETE,
      (c: ReuseCandidate) => {
        c.baseDecision.evidenceDependencyIds = [];
      },
    ],
  ] as const;
  it.each(cases)("records %s when its prerequisite fails", (reason, change) => {
    const input = candidate();
    change(input);
    expect(validateDecisionReuse(input)).toMatchObject({
      ok: false,
      failures: expect.arrayContaining([reason]),
    });
  });
});

describe("rebindDecision", () => {
  it("binds every evidence reference and legal business id while preserving the decision's outcome", () => {
    const rebound = rebindDecision(decision, pins);
    expect(rebound).toMatchObject({
      ok: true,
      decision: {
        ...decision,
        ruleSetVersionId: pins.ruleSetVersionId,
        repositorySnapshotId: pins.repositorySnapshotId,
        caseRevision: pins.caseRevision,
        assessmentRuleVersion: pins.assessmentRuleVersion,
        references: [{ ...evidenceRef, evidenceId: targetEvidenceId }],
        criteria: [
          {
            ...decision.criteria[0],
            references: [{ ...evidenceRef, evidenceId: targetEvidenceId }],
          },
        ],
        applicabilityBasis: [
          {
            ...decision.applicabilityBasis?.[0],
            references: [{ ...evidenceRef, evidenceId: targetEvidenceId }],
          },
        ],
      },
    });
    expect(
      rebound.ok && ruleDecisionSchema.safeParse(rebound.decision).success,
    ).toBe(true);
  });

  it.each([
    { evidenceIdMap: new Map<string, string>() },
    { legalContextIds: new Set<string>() },
  ])("fails closed when a target reference does not exist", (override) => {
    expect(rebindDecision(decision, { ...pins, ...override })).toEqual({
      ok: false,
      failure: FAIL.REBIND_REFERENCE_MISSING,
    });
  });
});
