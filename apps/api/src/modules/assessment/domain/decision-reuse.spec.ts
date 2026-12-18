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
  ASSESSMENT_EVIDENCE_TYPES,
  ASSESSMENT_RECORD_STATES,
  CODE_REUSE_MODES,
  CODE_RULE_VERDICTS,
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

describe("validateDecisionReuse across a code change", () => {
  const targetCommit = "c".repeat(40);
  const excerpt = `sha256:${"1".repeat(64)}`;
  const coverageId = randomUUID();
  const coveragePayload = (path: string) => ({
    scopes: [{ kind: "SOURCE_DIRECTORY", path }],
    queries: [
      { tool: "rg", query: "bypass", resultCount: 0, truncated: false },
    ],
    inspectedEntryPoints: [],
    knownGaps: [],
    directSourceFallbacks: [],
  });

  function changed(): ReuseCandidate {
    const base = candidate();
    return {
      ...base,
      reuseMode: CODE_REUSE_MODES.ENFORCED,
      codeVerdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
      repositories: [
        {
          repositoryKey: "repo",
          changed: true,
          previousCommit: repositoryCommit,
          targetCommit,
          changedPaths: ["src/index.ts"],
        },
      ],
      baseEvidence: [
        {
          ...base.baseEvidence[0],
          contentSha256: excerpt,
          type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
          payload: { path: "src/index.ts", startLine: 1, endLine: 8 },
        },
      ],
      evidenceRebinding: [
        {
          baseEvidenceId: evidenceId,
          path: "src/index.ts",
          startLine: 4,
          endLine: 11,
        },
      ],
    };
  }

  function withCoverage(c: ReuseCandidate, scope: string): ReuseCandidate {
    c.baseDecision.evidenceDependencyIds = [evidenceId, coverageId];
    c.baseDecision.decision = {
      ...decision,
      references: [
        ...decision.references,
        { ...evidenceRef, evidenceId: coverageId },
      ],
    };
    c.baseEvidence.push({
      evidenceId: coverageId,
      state: ASSESSMENT_RECORD_STATES.ACCEPTED,
      repositoryKey: "repo",
      repositoryCommit,
      contentSha256: `sha256:${"2".repeat(64)}`,
      type: ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE,
      payload: coveragePayload(scope),
    });
    return c;
  }

  it.each([CODE_RULE_VERDICTS.REBIND_REQUIRED, CODE_RULE_VERDICTS.CLEAN])(
    "accepts a %s rule in ENFORCED mode when every changed-pin evidence is rebound",
    (verdict) => {
      const input = changed();
      input.codeVerdict = verdict;
      const result = validateDecisionReuse(input);
      expect(result).toMatchObject({ ok: true });
      expect(result.checks).toEqual(
        expect.arrayContaining([
          { code: FAIL.CODE_CHANGED, passed: true },
          { code: FAIL.CODE_IMPACTED, passed: true },
          { code: FAIL.CODE_IMPACT_UNKNOWN, passed: true },
          { code: FAIL.EVIDENCE_REBIND_FAILED, passed: true },
          { code: FAIL.COVERAGE_SCOPE_CHANGED, passed: true },
        ]),
      );
    },
  );

  const rejected = [
    [
      "SHADOW never reuses changed code",
      FAIL.CODE_CHANGED,
      (c: ReuseCandidate) => {
        c.reuseMode = CODE_REUSE_MODES.SHADOW;
      },
    ],
    [
      "OFF never reuses changed code",
      FAIL.CODE_CHANGED,
      (c: ReuseCandidate) => {
        c.reuseMode = CODE_REUSE_MODES.OFF;
      },
    ],
    [
      "a plan without a pinned mode never reuses changed code",
      FAIL.CODE_CHANGED,
      (c: ReuseCandidate) => {
        delete c.reuseMode;
      },
    ],
    [
      "an IMPACTED verdict",
      FAIL.CODE_IMPACTED,
      (c: ReuseCandidate) => {
        c.codeVerdict = CODE_RULE_VERDICTS.IMPACTED;
      },
    ],
    [
      "an UNKNOWN verdict",
      FAIL.CODE_IMPACT_UNKNOWN,
      (c: ReuseCandidate) => {
        c.codeVerdict = CODE_RULE_VERDICTS.UNKNOWN;
      },
    ],
    [
      "a missing verdict",
      FAIL.CODE_IMPACT_UNKNOWN,
      (c: ReuseCandidate) => {
        c.codeVerdict = null;
      },
    ],
    [
      "an unproven (incomplete or unreadable) change set",
      FAIL.CODE_IMPACT_UNKNOWN,
      (c: ReuseCandidate) => {
        c.repositories = [{ ...c.repositories[0], changedPaths: null }];
      },
    ],
    [
      "evidence without a rebinding entry",
      FAIL.EVIDENCE_REBIND_FAILED,
      (c: ReuseCandidate) => {
        c.evidenceRebinding = [];
      },
    ],
    [
      "a rebinding that was never attempted",
      FAIL.EVIDENCE_REBIND_FAILED,
      (c: ReuseCandidate) => {
        c.evidenceRebinding = null;
      },
    ],
    [
      "document evidence on a changed pin",
      FAIL.EVIDENCE_REBIND_FAILED,
      (c: ReuseCandidate) => {
        c.baseEvidence[0].type = ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT;
      },
    ],
    [
      "evidence of another commit than the changed pin's previous commit",
      FAIL.EVIDENCE_PIN_UNCHANGED_REQUIRED,
      (c: ReuseCandidate) => {
        c.baseEvidence[0].repositoryCommit = "d".repeat(40);
      },
    ],
    [
      "coverage whose scope contains a changed file",
      FAIL.COVERAGE_SCOPE_CHANGED,
      (c: ReuseCandidate) => {
        withCoverage(c, "src/");
      },
    ],
    [
      "a fact dependency (Phase 3)",
      FAIL.FACT_DEPENDENCY_PRESENT,
      (c: ReuseCandidate) => {
        c.baseDecision.factDependencyIds = [randomUUID()];
      },
    ],
    [
      "unaccepted evidence (Phase 3)",
      FAIL.EVIDENCE_NOT_ACCEPTED,
      (c: ReuseCandidate) => {
        c.baseEvidence[0].state = ASSESSMENT_RECORD_STATES.INVALIDATED;
      },
    ],
    [
      "an incomplete dependency graph (Phase 3)",
      FAIL.DEPENDENCY_GRAPH_INCOMPLETE,
      (c: ReuseCandidate) => {
        c.baseDecision.dependencyGraphComplete = false;
      },
    ],
    [
      "a changed legal digest (Phase 3)",
      FAIL.LEGAL_DEPENDENCY_CHANGED,
      (c: ReuseCandidate) => {
        c.baseManifest = { ...c.targetManifest, dependencyDigest: "old-law" };
      },
    ],
    [
      "a plan digest mismatch (Phase 3)",
      FAIL.PLAN_DIGEST_MISMATCH,
      (c: ReuseCandidate) => {
        c.planDependencyDigest = "old-plan";
      },
    ],
  ] as const;
  it.each(rejected)("rejects %s", (_label, reason, change) => {
    const input = changed();
    change(input);
    expect(validateDecisionReuse(input)).toMatchObject({
      ok: false,
      failures: expect.arrayContaining([reason]),
    });
  });

  it("clones coverage untouched by every changed file without a rebinding entry", () => {
    expect(
      validateDecisionReuse(withCoverage(changed(), "docs/")),
    ).toMatchObject({
      ok: true,
    });
  });

  it("counts source evidence as rebindable only when the caller defers rebinding (estimate)", () => {
    const input = changed();
    input.evidenceRebinding = null;
    expect(
      validateDecisionReuse(input, { rebindingProvisional: true }),
    ).toMatchObject({ ok: true });
    input.baseEvidence[0].type = ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_DOCUMENT;
    expect(
      validateDecisionReuse(input, { rebindingProvisional: true }),
    ).toMatchObject({ ok: false, failures: [FAIL.EVIDENCE_REBIND_FAILED] });
  });

  it("keeps the historical check list when no repository changed", () => {
    const input = candidate();
    input.reuseMode = CODE_REUSE_MODES.ENFORCED;
    input.codeVerdict = CODE_RULE_VERDICTS.IMPACTED;
    expect(validateDecisionReuse(input).checks.map(({ code }) => code)).toEqual(
      [
        FAIL.BASE_DECISION_NOT_ACCEPTED,
        FAIL.DEPENDENCY_GRAPH_INCOMPLETE,
        FAIL.BASE_MANIFEST_MISSING,
        FAIL.LEGAL_MANIFEST_INCOMPLETE,
        FAIL.LEGAL_DEPENDENCY_CHANGED,
        FAIL.PLAN_DIGEST_MISMATCH,
        FAIL.CODE_CHANGED,
        FAIL.FACT_DEPENDENCY_PRESENT,
        FAIL.EVIDENCE_NOT_ACCEPTED,
        FAIL.EVIDENCE_PIN_UNCHANGED_REQUIRED,
      ],
    );
    expect(validateDecisionReuse(input)).toMatchObject({ ok: true });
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
