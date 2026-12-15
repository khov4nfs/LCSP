import { describe, expect, it, jest } from "@jest/globals";
import { randomUUID } from "node:crypto";
import {
  ASSESSMENT_DECISION_RECORD_STATES,
  ASSESSMENT_DECISION_SCOPE,
  ASSESSMENT_RECORD_STATES,
  DECISION_REUSE_FAILURE_CODES as FAILURE,
  LEGAL_DEPENDENCY_COMPLETENESS,
  REASSESSMENT_RULE_ACTIONS,
} from "@lcsp/contracts/assessment-domain";
import { ReassessmentDecisionReuseService } from "./reassessment-decision-reuse.service.js";
import {
  DECISION_RESOLUTION_STATES,
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
  RULE_DECISION_REFERENCE_TYPES,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_EVIDENCE_TYPES,
  DECISION_EXECUTION_METHODS,
  DECISION_REUSE_OUTCOMES,
  REASSESSMENT_BUSINESS_CONTEXT_MODES,
  REASSESSMENT_EXECUTION_MODES,
  REASSESSMENT_SELECTOR_TYPES,
  REASSESSMENT_TRIGGER_TYPES,
  RULE_AUDIT_SCOPE_MODES,
  RULE_SET_ADMISSION_PURPOSES,
  type LegalDependencyManifest,
  type ReassessmentPlanPayload,
} from "@lcsp/contracts/assessment-domain";
import { deterministicUuid } from "../../domain/domain-ids.js";
import { projectReassessmentLaw } from "../../domain/reassessment-planner.js";

const baseDecisionId = randomUUID();
const baseEvidenceId = randomUUID();
const repositoryCommit = "a".repeat(40);
const legal = {
  assessmentRuleId: "rule-1",
  completeness: LEGAL_DEPENDENCY_COMPLETENESS.COMPLETE,
  dependencyDigest: "digest-1",
};
const entry = {
  assessmentRuleId: legal.assessmentRuleId,
  action: REASSESSMENT_RULE_ACTIONS.REVALIDATE,
  baseDecisionId,
  targetDependencyDigest: legal.dependencyDigest,
};
const baseDecision = {
  decisionId: baseDecisionId,
  assessmentRuleId: legal.assessmentRuleId,
  assessmentRuleVersion: "1",
  auditRequestId: null,
  state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
  dependencyGraphComplete: true,
  decision: {},
  evidenceDependencies: [
    {
      evidenceId: baseEvidenceId,
      evidence: {
        evidenceId: baseEvidenceId,
        state: ASSESSMENT_RECORD_STATES.ACCEPTED,
        repositoryCommit,
        repositoryKey: "repo",
        contentSha256: "digest",
      },
    },
  ],
  factDependencies: [{ factId: randomUUID() }],
};

describe("ReassessmentDecisionReuseService eligibility", () => {
  it("ignores planner actions that need fresh investigation when estimating", async () => {
    const findMany = jest.fn();
    const service = new ReassessmentDecisionReuseService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      service.estimate({ assessmentDecisionCoverage: { findMany } } as never, {
        baseAssessmentId: "base",
        ownerId: "owner",
        rulePlan: [{ ...entry, action: REASSESSMENT_RULE_ACTIONS.REEVALUATE }],
        repositories: [],
      }),
    ).resolves.toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });

  it("cannot count a fact-dependent or malformed historical decision as reusable", async () => {
    const findMany = jest.fn(() =>
      Promise.resolve([{ currentDecision: baseDecision }]),
    );
    const findFirst = jest.fn(() => Promise.resolve(null));
    const service = new ReassessmentDecisionReuseService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await expect(
      service.estimate(
        {
          assessmentDecisionCoverage: { findMany },
          assessmentRuleAuditItem: { findMany: () => [], findFirst },
        } as never,
        {
          baseAssessmentId: "base",
          ownerId: "owner",
          rulePlan: [entry],
          repositories: [
            {
              repositoryKey: "repo",
              changed: false,
              previousCommit: repositoryCommit,
              targetCommit: repositoryCommit,
            },
          ],
        },
      ),
    ).resolves.toBe(0);
    expect(findMany).toHaveBeenCalledTimes(1);
  });
});

function seedFixture(
  input: {
    gateReject?: boolean;
    factDependency?: boolean;
    codeChanged?: boolean;
    skipRule?: boolean;
    drift?: boolean;
  } = {},
) {
  const auditId = randomUUID();
  const reassessmentId = randomUUID();
  const baseRuleSet = randomUUID();
  const targetRuleSet = randomUUID();
  const baseSnapshot = randomUUID();
  const targetSnapshot = randomUUID();
  const baseId = randomUUID();
  const targetId = randomUUID();
  const ownerId = "owner";
  const repositoryKey = "repo";
  const applicableRuleVersion = "1";
  const evaluationDay = "2026-12-14";
  const time = new Date(`${evaluationDay}T00:00:00.000Z`);
  const targetSourceEvidenceId = deterministicUuid(
    `${targetId}:${baseEvidenceId}`,
  );
  const coverageEvidence = randomUUID();
  const sourceRef = {
    type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
    evidenceId: baseEvidenceId,
  };
  const coverageRef = { ...sourceRef, evidenceId: coverageEvidence };
  const decision = {
    assessmentRuleId: legal.assessmentRuleId,
    assessmentRuleVersion: applicableRuleVersion,
    scopeId: ASSESSMENT_DECISION_SCOPE,
    ruleSetVersionId: baseRuleSet,
    repositorySnapshotId: baseSnapshot,
    repositoryCommit,
    caseRevision: 0,
    applicability: RULE_DECISION_APPLICABILITIES.APPLICABLE,
    compliance: RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT,
    legalContextRefs: [{ legalContextId: "LR-1" }],
    rationale: "The source verifies this obligation.",
    references: [sourceRef, coverageRef],
    criteria: [
      {
        criterionId: "C-1",
        outcome: RULE_DECISION_CRITERION_OUTCOMES.MET,
        rationale: "Source evidence supports the result.",
        references: [sourceRef],
      },
    ],
  };
  const pins = {
    repositorySetRecorded: true,
    caseRevision: 0,
    ruleSetVersionId: targetRuleSet,
    repositorySnapshotId: targetSnapshot,
    repositoryCommit,
    repositorySetDigest: `sha256:${"b".repeat(64)}`,
    repositories: [
      { repositoryKey, repositoryCommit, repositorySnapshotId: targetSnapshot },
    ],
  };
  const manifest: LegalDependencyManifest = {
    ...legal,
    primaryProvisions: [],
    definitions: [],
    exceptions: [],
    exceptionTextDigests: [],
    applicabilityConditions: [],
    semanticClaimIds: [],
    effectDependencies: [],
    incomingRelations: [],
    effectiveDate: evaluationDay,
    effectPolicyRevision: "policy-1",
    semanticClosureDigest: "semantic",
    effectiveContentDigest: "content",
    incomingRelationsDigest: "incoming",
    ruleContentDigest: "rule",
    incompleteReasons: [],
  };
  const ruleIdentity = {
    assessmentRuleId: legal.assessmentRuleId,
    assessmentRuleVersion: applicableRuleVersion,
  };
  const manifests = new Map([[manifest.assessmentRuleId, manifest]]);
  const payload: ReassessmentPlanPayload = {
    baseAssessmentId: baseId,
    triggerType: REASSESSMENT_TRIGGER_TYPES.MANUAL_LEGAL_REASSESSMENT,
    executionMode: REASSESSMENT_EXECUTION_MODES.INCREMENTAL,
    purpose: RULE_SET_ADMISSION_PURPOSES.LEGAL_REASSESSMENT,
    businessContextMode: REASSESSMENT_BUSINESS_CONTEXT_MODES.COLLECT_AGAIN,
    repositories: [
      {
        baseRepositorySnapshotId: baseSnapshot,
        repositoryKey,
        repositoryId: "42",
        repositoryFullName: "acme/repo",
        sourcePathPrefix: null,
        selectorType: REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT,
        requestedRevision: "main",
        previousCommit: repositoryCommit,
        targetCommit: input.codeChanged ? "c".repeat(40) : repositoryCommit,
        changed: input.codeChanged ?? false,
      },
    ],
    ruleSetVersionId: targetRuleSet,
    ruleSetDigest: "digest-new",
    legalSourceVersionId: "ls-2",
    historicalLegalBasis: false,
    legalEvaluationDate: evaluationDay,
    scopeMode: RULE_AUDIT_SCOPE_MODES.SELECTED_RULES,
    selectedRules: [ruleIdentity],
    unmappedRules: [],
    versionChangedRuleCount: 0,
    contextCandidates: [],
    legalImpact: {
      legalProjectionDigest: input.drift
        ? `sha256:${"d".repeat(64)}`
        : projectReassessmentLaw(time, manifests),
      effectPolicyRevision: manifest.effectPolicyRevision,
      evaluatedAt: time.toISOString(),
      rulePlan: [
        {
          ...entry,
          action: input.skipRule
            ? REASSESSMENT_RULE_ACTIONS.REEVALUATE
            : entry.action,
          reasons: [],
          changedComponents: [],
          needsHumanReview: false,
        },
      ],
      newRules: [],
      removedRules: [],
      reviewRules: [],
      changes: [],
      uncoveredNewProvisions: [],
    },
  };
  const sourceEvidence = {
    ...baseDecision.evidenceDependencies[0].evidence,
    type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
    payload: { path: "src/index.ts", startLine: 1, endLine: 10 },
  };
  const sourceCoverage = {
    ...sourceEvidence,
    evidenceId: coverageEvidence,
    type: ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE,
    payload: {
      scopes: [{ kind: "SOURCE_DIRECTORY", path: "src/" }],
      queries: [
        { tool: "rg", query: "bypass", resultCount: 0, truncated: false },
      ],
      inspectedEntryPoints: ["src/index.ts"],
      knownGaps: [],
      directSourceFallbacks: [],
    },
  };
  const evidence = new Map<
    string,
    typeof sourceEvidence | typeof sourceCoverage
  >();
  const receipts: Array<{
    outcome: string;
    failureCodes?: string[];
    targetDecisionId?: string;
  }> = [];
  const decisions: Array<{
    decision: unknown;
    derivedFromDecisionId?: string;
    executionMethod?: string;
    validationReceiptId?: string;
  }> = [];
  const lineage = {
    baseAssessmentId: baseId,
    targetAssessmentId: targetId,
    targetRuleSetVersionId: targetRuleSet,
    plan: { payload },
  };
  const tx = {
    $queryRaw: () => [{ owned: 1 }],
    assessmentReassessment: { findFirst: () => lineage },
    assessmentDecisionReuseReceipt: {
      findUnique: () => receipts.at(0),
      create: ({ data }: { data: (typeof receipts)[number] }) =>
        receipts.push(data),
    },
    assessmentDecisionCoverage: {
      findMany: () => [
        {
          currentDecision: {
            ...baseDecision,
            auditRequestId: auditId,
            decision,
            factDependencies: input.factDependency
              ? baseDecision.factDependencies
              : [],
            evidenceDependencies: [sourceEvidence, sourceCoverage].map(
              (row) => ({ evidenceId: row.evidenceId, evidence: row }),
            ),
          },
        },
      ],
      findFirst: () => ({
        currentDecisionId: null,
        decisionRevision: 0,
        resolutionState: DECISION_RESOLUTION_STATES.PENDING,
      }),
    },
    assessmentRuleAuditItem: {
      findMany: () => [
        {
          ...ruleIdentity,
          requestId: auditId,
          reusedDecisionId: null,
          legalDependencyManifest: manifest,
          legalDependencyDigest: manifest.dependencyDigest,
        },
      ],
    },
    assessmentEvidence: {
      upsert: ({
        create,
      }: {
        create: typeof sourceEvidence | typeof sourceCoverage;
      }) => {
        evidence.set(create.evidenceId, create);
        return create;
      },
    },
    assessmentRuleDecision: {
      findFirst: () => null,
      create: ({ data }: { data: (typeof decisions)[number] }) =>
        decisions.push(data),
    },
    assessmentDecisionEvidenceDependency: { createMany: () => undefined },
    assessmentDecisionTrace: { create: () => undefined },
  };
  const prisma = {
    assessmentReassessment: tx.assessmentReassessment,
    $transaction: async <Result>(
      work: (client: typeof tx) => Promise<Result>,
    ) => {
      const priorEvidence = new Map(evidence);
      const priorDecisionCount = decisions.length;
      const priorReceiptCount = receipts.length;
      try {
        return await work(tx);
      } catch (error) {
        evidence.clear();
        for (const [id, row] of priorEvidence) evidence.set(id, row);
        decisions.length = priorDecisionCount;
        receipts.length = priorReceiptCount;
        throw error;
      }
    },
  };
  const support = {
    lockCase: () => undefined,
    loadPins: () => pins,
    buildValidationContext: () => ({
      caseRevision: 0,
      pins,
      rule: {
        assessmentRuleId: legal.assessmentRuleId,
        assessmentRuleVersion: applicableRuleVersion,
        criterionIds: new Set(["C-1"]),
        legalContextIds: new Set(["LR-1"]),
        declaredElements: new Map(),
      },
      evidence: input.gateReject ? new Map() : evidence,
      facts: new Map(),
    }),
    advanceCoverageToResolved: jest.fn(() => undefined),
  };
  const service = new ReassessmentDecisionReuseService(
    prisma as never,
    support as never,
    { appendInTx: () => undefined } as never,
    { writeInTx: () => undefined } as never,
    { build: () => manifests } as never,
  );
  return {
    service,
    seedInput: { reassessmentId, ownerId, correlationId: "test" },
    receipts,
    evidence,
    decisions,
    targetSourceEvidenceId,
    support,
    targetRuleSet,
    targetSnapshot,
  };
}

describe("ReassessmentDecisionReuseService seeding", () => {
  it("records validated target lineage and clones only once on replay", async () => {
    const fixture = seedFixture();
    await fixture.service.seed(fixture.seedInput);
    await fixture.service.seed(fixture.seedInput);
    expect(fixture.receipts).toEqual([
      expect.objectContaining({
        outcome: DECISION_REUSE_OUTCOMES.ACCEPTED,
        targetDecisionId: expect.any(String),
      }),
    ]);
    expect(fixture.decisions).toEqual([
      expect.objectContaining({
        derivedFromDecisionId: baseDecisionId,
        executionMethod: DECISION_EXECUTION_METHODS.REVALIDATED_REUSE,
        validationReceiptId: expect.any(String),
        decision: expect.objectContaining({
          ruleSetVersionId: fixture.targetRuleSet,
          repositorySnapshotId: fixture.targetSnapshot,
          references: expect.arrayContaining([
            {
              type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
              evidenceId: fixture.targetSourceEvidenceId,
            },
          ]),
        }),
      }),
    ]);
    expect(fixture.support.advanceCoverageToResolved).toHaveBeenCalledTimes(1);
    expect(fixture.evidence.size).toBe(2);
  });

  it.each([
    [{ gateReject: true }, FAILURE.GATE_REJECTED],
    [{ factDependency: true }, FAILURE.FACT_DEPENDENCY_PRESENT],
    [{ codeChanged: true }, FAILURE.CODE_CHANGED],
  ] as const)(
    "writes only a rejection receipt for %j",
    async (flags, reason) => {
      const fixture = seedFixture(flags);
      await fixture.service.seed(fixture.seedInput);
      expect(fixture.decisions).toHaveLength(0);
      expect(fixture.evidence.size).toBe(0);
      expect(fixture.receipts).toEqual([
        expect.objectContaining({
          outcome: DECISION_REUSE_OUTCOMES.REJECTED,
          failureCodes: expect.arrayContaining([reason]),
        }),
      ]);
    },
  );

  it("leaves execution actions and changed projections without receipts", async () => {
    const fresh = seedFixture({ skipRule: true });
    await fresh.service.seed(fresh.seedInput);
    expect(fresh.receipts).toHaveLength(0);
    const stale = seedFixture({ drift: true });
    await expect(stale.service.seed(stale.seedInput)).rejects.toMatchObject({
      status: 409,
    });
    expect(stale.receipts).toHaveLength(0);
  });
});
