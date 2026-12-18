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
import {
  CODE_CHANGE_CLASSES,
  CODE_IMPACT_POLICY_REVISION,
  CODE_REUSE_MODES,
  CODE_RULE_VERDICTS,
  COMMIT_RELATIONS,
  GRAPH_IMPACT_STATUSES,
  type CodeReuseMode,
  type CodeRuleVerdict,
  type RepositoryChangeSet,
} from "@lcsp/contracts/assessment-domain";
import { deterministicUuid, sha256Hex } from "../../domain/domain-ids.js";
import { projectReassessmentLaw } from "../../domain/reassessment-planner.js";
import {
  assessmentEvidenceId,
  sourceEvidenceRecord,
} from "../commands/accept-assessment-evidence/evidence-identity.js";

const baseDecisionId = randomUUID();
const baseEvidenceId = randomUUID();
const repositoryCommit = "a".repeat(40);
const TARGET_COMMIT = "c".repeat(40);
const TARGET_CONNECTION = randomUUID();
const EXCERPT = `sha256:${"1".repeat(64)}`;
// Only comment lines were added above the cited excerpt between the two commits.
const CHANGE_SET: RepositoryChangeSet = {
  repositoryKey: "repo",
  baseCommit: repositoryCommit,
  targetCommit: TARGET_COMMIT,
  relation: COMMIT_RELATIONS.AHEAD,
  mergeBaseCommit: repositoryCommit,
  addedFiles: [],
  modifiedFiles: ["src/index.ts"],
  deletedFiles: [],
  renamedFiles: [],
  typeChangedFiles: [],
  changedRanges: [
    {
      path: "src/index.ts",
      oldStart: 0,
      oldLines: 0,
      newStart: 1,
      newLines: 3,
    },
  ],
  unpatchedFiles: [],
  complete: true,
  incompleteReasons: [],
  digest: `sha256:${"9".repeat(64)}`,
};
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

const GRAPH_DIGEST = `sha256:${"9".repeat(64)}`;
const GRAPH_DRIFTED = `sha256:${"8".repeat(64)}`;

function seedFixture(
  input: {
    gateReject?: boolean;
    factDependency?: boolean;
    codeChanged?: boolean;
    skipRule?: boolean;
    drift?: boolean;
    codeReuse?: {
      mode: CodeReuseMode;
      verdict: CodeRuleVerdict;
      rebindFails?: boolean;
      changeSetMissing?: boolean;
      coverageScope?: string;
      /** Pin a RESOLVED graph analysis; DRIFTED makes the stored row's digest differ from the pinned one. */
      graph?: "INTACT" | "DRIFTED";
    };
  } = {},
) {
  const code = input.codeReuse;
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
  const targetCommit = code ? TARGET_COMMIT : repositoryCommit;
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
    repositoryCommit: targetCommit,
    repositorySetDigest: `sha256:${"b".repeat(64)}`,
    repositories: [
      {
        repositoryKey,
        repositoryCommit: targetCommit,
        repositorySnapshotId: targetSnapshot,
        ...(code
          ? {
              connectionId: TARGET_CONNECTION,
              repositoryFullName: "acme/repo",
              sourcePathPrefix: null,
            }
          : {}),
      },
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
        targetCommit:
          input.codeChanged || code ? TARGET_COMMIT : repositoryCommit,
        changed: (input.codeChanged ?? false) || !!code,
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
            : code &&
                (code.verdict === CODE_RULE_VERDICTS.IMPACTED ||
                  code.verdict === CODE_RULE_VERDICTS.UNKNOWN)
              ? REASSESSMENT_RULE_ACTIONS.REINVESTIGATE
              : entry.action,
          ...(code
            ? {
                codeVerdict: code.verdict,
                rebindRequired:
                  code.verdict === CODE_RULE_VERDICTS.REBIND_REQUIRED,
                codeReasons: [],
              }
            : {}),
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
    ...(code
      ? {
          codeImpact: {
            policyRevision: CODE_IMPACT_POLICY_REVISION,
            reuseMode: code.mode,
            repositories: [
              {
                repositoryKey,
                changeSetDigest: CHANGE_SET.digest,
                complete: true,
                classHistogram: { [CODE_CHANGE_CLASSES.COSMETIC]: 1 },
                ...(code.graph
                  ? {
                      graphImpactStatus: GRAPH_IMPACT_STATUSES.RESOLVED,
                      graphImpactDigest: GRAPH_DIGEST,
                    }
                  : {
                      graphImpactStatus: GRAPH_IMPACT_STATUSES.NOT_REQUESTED,
                      graphImpactDigest: null,
                    }),
              },
            ],
            newCapabilitySignals: [],
            impactDigest: `sha256:${"e".repeat(64)}`,
          },
        }
      : {}),
  };
  const sourceEvidence = {
    ...baseDecision.evidenceDependencies[0].evidence,
    ...(code ? { contentSha256: EXCERPT } : {}),
    type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
    payload: { path: "src/index.ts", startLine: 1, endLine: 10 },
  };
  const sourceCoverage = {
    ...sourceEvidence,
    evidenceId: coverageEvidence,
    type: ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE,
    payload: {
      scopes: [
        { kind: "SOURCE_DIRECTORY", path: code?.coverageScope ?? "src/" },
      ],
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
    assessmentDecisionReuseReceipt: tx.assessmentDecisionReuseReceipt,
    assessmentDecisionCoverage: tx.assessmentDecisionCoverage,
    assessmentRuleAuditItem: tx.assessmentRuleAuditItem,
    repositoryChangeSet: {
      findUnique: () =>
        code?.changeSetMissing
          ? null
          : { digest: CHANGE_SET.digest, complete: true, payload: CHANGE_SET },
    },
    codeImpactAnalysis: {
      findUnique: () => {
        const stored = code?.graph === "DRIFTED" ? GRAPH_DRIFTED : GRAPH_DIGEST;
        return {
          id: randomUUID(),
          repositoryKey,
          status: GRAPH_IMPACT_STATUSES.RESOLVED,
          resultDigest: stored,
          result: {
            status: GRAPH_IMPACT_STATUSES.RESOLVED,
            affectedFiles: [],
            unresolvedFiles: [],
            truncated: false,
            digest: stored,
            failureCode: null,
          },
        };
      },
    },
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
  const revalidate = jest.fn(
    (request: {
      manifest: {
        positiveEvidence: Array<{
          path: string;
          startLine: number;
          endLine: number;
        }>;
      };
    }) =>
      Promise.resolve(
        code?.rebindFails
          ? { ok: false, failure: FAILURE.EVIDENCE_REBIND_FAILED }
          : {
              ok: true,
              rebound: request.manifest.positiveEvidence.map((item) => ({
                ok: true,
                path: item.path,
                startLine: item.startLine + 3,
                endLine: item.endLine + 3,
                moved: true,
              })),
            },
      ),
  );
  const service = new ReassessmentDecisionReuseService(
    prisma as never,
    support as never,
    { appendInTx: () => undefined } as never,
    { writeInTx: () => undefined } as never,
    { build: () => manifests } as never,
    { revalidate } as never,
  );
  const baseChecksum = () =>
    sha256Hex(
      JSON.stringify([baseDecision, decision, sourceEvidence, sourceCoverage]),
    );
  return {
    revalidate,
    baseChecksum,
    targetId,
    coverageEvidence,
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

describe("ReassessmentDecisionReuseService seeding across a code change", () => {
  const enforced = {
    mode: CODE_REUSE_MODES.ENFORCED,
    verdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
    coverageScope: "docs/",
  };

  it("rebinds moved source evidence onto the target commit and records an accepted, traceable reuse", async () => {
    const fixture = seedFixture({ codeReuse: enforced });
    const original = fixture.baseChecksum();
    await fixture.service.seed(fixture.seedInput);

    expect(fixture.revalidate).toHaveBeenCalledTimes(1);
    expect(fixture.revalidate).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerId: fixture.seedInput.ownerId,
        connectionId: TARGET_CONNECTION,
        repositoryFullName: "acme/repo",
        targetCommit: TARGET_COMMIT,
        sourcePathPrefix: null,
        renameMap: new Map(),
        manifest: expect.objectContaining({
          manifestIncomplete: false,
          // Only the source excerpt is rebound; coverage is never sent to the file reader.
          positiveEvidence: [
            {
              repositoryKey: "repo",
              path: "src/index.ts",
              startLine: 1,
              endLine: 10,
              excerptSha256: EXCERPT,
            },
          ],
          searchCoverage: [],
        }),
      }),
    );

    const rebound = sourceEvidenceRecord({
      path: "src/index.ts",
      startLine: 4,
      endLine: 13,
      excerptSha256: EXCERPT,
    });
    const reboundId = assessmentEvidenceId({
      assessmentId: fixture.targetId,
      repositoryKey: "repo",
      repositoryCommit: TARGET_COMMIT,
      identity: rebound.identity,
      repositoryCount: 1,
    });
    const coverageId = deterministicUuid(
      `${fixture.targetId}:${fixture.coverageEvidence}`,
    );
    expect(fixture.evidence.get(reboundId)).toMatchObject({
      assessmentId: fixture.targetId,
      type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
      repositoryKey: "repo",
      repositoryCommit: TARGET_COMMIT,
      contentSha256: EXCERPT,
      payload: rebound.payload,
    });
    expect(fixture.evidence.get(coverageId)).toMatchObject({
      type: ASSESSMENT_EVIDENCE_TYPES.SEARCH_COVERAGE,
      repositoryCommit: TARGET_COMMIT,
    });
    expect(fixture.evidence.size).toBe(2);

    expect(fixture.decisions).toEqual([
      expect.objectContaining({
        derivedFromDecisionId: baseDecisionId,
        executionMethod: DECISION_EXECUTION_METHODS.REVALIDATED_REUSE,
        validationReceiptId: expect.any(String),
        decision: expect.objectContaining({
          repositoryCommit: TARGET_COMMIT,
          references: expect.arrayContaining([
            {
              type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
              evidenceId: reboundId,
            },
            {
              type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
              evidenceId: coverageId,
            },
          ]),
        }),
      }),
    ]);
    expect(fixture.receipts).toEqual([
      expect.objectContaining({
        outcome: DECISION_REUSE_OUTCOMES.ACCEPTED,
        targetDecisionId: expect.any(String),
        checks: expect.arrayContaining([
          { code: FAILURE.CODE_IMPACTED, passed: true },
          { code: FAILURE.EVIDENCE_REBIND_FAILED, passed: true },
          { code: FAILURE.COVERAGE_SCOPE_CHANGED, passed: true },
          {
            evidenceRebinding: [
              {
                baseEvidenceId,
                targetEvidenceId: reboundId,
                path: "src/index.ts",
                startLine: 4,
                endLine: 13,
              },
            ],
          },
        ]),
      }),
    ]);
    expect(fixture.baseChecksum()).toBe(original);
  });

  it("carries a decision when the graph analysis the plan pinned is still the stored one (ENFORCED)", async () => {
    const fixture = seedFixture({
      codeReuse: { ...enforced, graph: "INTACT" },
    });
    await fixture.service.seed(fixture.seedInput);
    expect(fixture.revalidate).toHaveBeenCalledTimes(1);
    expect(fixture.receipts).toEqual([
      expect.objectContaining({ outcome: DECISION_REUSE_OUTCOMES.ACCEPTED }),
    ]);
  });

  it("falls through to Root with an EVIDENCE_REBIND_FAILED receipt when the excerpt cannot be proven", async () => {
    const fixture = seedFixture({
      codeReuse: { ...enforced, rebindFails: true },
    });
    await fixture.service.seed(fixture.seedInput);
    expect(fixture.revalidate).toHaveBeenCalledTimes(1);
    expect(fixture.decisions).toHaveLength(0);
    expect(fixture.evidence.size).toBe(0);
    expect(fixture.receipts).toEqual([
      expect.objectContaining({
        outcome: DECISION_REUSE_OUTCOMES.REJECTED,
        failureCodes: [FAILURE.EVIDENCE_REBIND_FAILED],
      }),
    ]);
  });

  it("requires the rebound decision to pass the decision gate", async () => {
    const fixture = seedFixture({ codeReuse: enforced, gateReject: true });
    await fixture.service.seed(fixture.seedInput);
    expect(fixture.decisions).toHaveLength(0);
    expect(fixture.evidence.size).toBe(0);
    expect(fixture.receipts).toEqual([
      expect.objectContaining({
        outcome: DECISION_REUSE_OUTCOMES.REJECTED,
        failureCodes: [FAILURE.GATE_REJECTED],
      }),
    ]);
  });

  it.each([
    [
      "the SHADOW mode pinned in the plan",
      { ...enforced, mode: CODE_REUSE_MODES.SHADOW },
      FAILURE.CODE_CHANGED,
    ],
    [
      // Stage B: a RESOLVED graph narrowed the rule to CLEAN; SHADOW records it but execution stays FULL for code.
      "a graph-narrowed CLEAN verdict under the SHADOW mode pinned in the plan",
      {
        ...enforced,
        mode: CODE_REUSE_MODES.SHADOW,
        verdict: CODE_RULE_VERDICTS.CLEAN,
      },
      FAILURE.CODE_CHANGED,
    ],
    [
      "a pinned change set that is no longer stored",
      { ...enforced, changeSetMissing: true },
      FAILURE.CODE_IMPACT_UNKNOWN,
    ],
    [
      "a pinned graph analysis whose stored digest drifted",
      { ...enforced, graph: "DRIFTED" as const },
      FAILURE.CODE_IMPACT_UNKNOWN,
    ],
    [
      "coverage whose scope contains the changed file",
      { ...enforced, coverageScope: "src/" },
      FAILURE.COVERAGE_SCOPE_CHANGED,
    ],
  ] as const)(
    "rejects without reading files for %s",
    async (_label, codeReuse, reason) => {
      const fixture = seedFixture({ codeReuse });
      await fixture.service.seed(fixture.seedInput);
      expect(fixture.revalidate).not.toHaveBeenCalled();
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

  it("leaves an IMPACTED rule untouched for Root", async () => {
    const fixture = seedFixture({
      codeReuse: { ...enforced, verdict: CODE_RULE_VERDICTS.IMPACTED },
    });
    await fixture.service.seed(fixture.seedInput);
    expect(fixture.revalidate).not.toHaveBeenCalled();
    expect(fixture.receipts).toHaveLength(0);
    expect(fixture.evidence.size).toBe(0);
  });

  it("estimates a rebind-required rule as provisionally reusable only in ENFORCED", async () => {
    const coverage = {
      findMany: () =>
        Promise.resolve([
          {
            currentDecision: {
              ...baseDecision,
              auditRequestId: "audit",
              factDependencies: [],
              decision: {
                assessmentRuleId: legal.assessmentRuleId,
                assessmentRuleVersion: "1",
                scopeId: ASSESSMENT_DECISION_SCOPE,
                ruleSetVersionId: randomUUID(),
                repositorySnapshotId: randomUUID(),
                repositoryCommit,
                caseRevision: 0,
                applicability: RULE_DECISION_APPLICABILITIES.APPLICABLE,
                compliance: RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT,
                legalContextRefs: [{ legalContextId: "LR-1" }],
                rationale: "The source verifies this obligation.",
                references: [
                  {
                    type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
                    evidenceId: baseEvidenceId,
                  },
                ],
                criteria: [
                  {
                    criterionId: "C-1",
                    outcome: RULE_DECISION_CRITERION_OUTCOMES.MET,
                    rationale: "Source evidence supports the result.",
                    references: [
                      {
                        type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
                        evidenceId: baseEvidenceId,
                      },
                    ],
                  },
                ],
              },
              evidenceDependencies: [
                {
                  evidenceId: baseEvidenceId,
                  evidence: {
                    ...baseDecision.evidenceDependencies[0].evidence,
                    contentSha256: EXCERPT,
                    type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
                    payload: {
                      path: "src/index.ts",
                      startLine: 1,
                      endLine: 10,
                    },
                  },
                },
              ],
            },
          },
        ]),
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
      effectiveDate: "2026-12-14",
      effectPolicyRevision: "policy-1",
      semanticClosureDigest: "semantic",
      effectiveContentDigest: "content",
      incomingRelationsDigest: "incoming",
      ruleContentDigest: "rule",
      incompleteReasons: [],
    };
    const db = {
      assessmentDecisionCoverage: coverage,
      assessmentRuleAuditItem: {
        findMany: () => [
          {
            requestId: "audit",
            assessmentRuleId: legal.assessmentRuleId,
            assessmentRuleVersion: "1",
            reusedDecisionId: null,
            legalDependencyManifest: manifest,
            legalDependencyDigest: manifest.dependencyDigest,
          },
        ],
        findFirst: () => null,
      },
    };
    const service = new ReassessmentDecisionReuseService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const selection = (reuseMode: CodeReuseMode) => ({
      baseAssessmentId: "base",
      ownerId: "owner",
      reuseMode,
      rulePlan: [{ ...entry, codeVerdict: CODE_RULE_VERDICTS.REBIND_REQUIRED }],
      repositories: [
        {
          repositoryKey: "repo",
          changed: true,
          previousCommit: repositoryCommit,
          targetCommit: TARGET_COMMIT,
          changedPaths: ["src/index.ts"],
        },
      ],
    });
    await expect(
      service.estimate(db as never, selection(CODE_REUSE_MODES.ENFORCED)),
    ).resolves.toBe(1);
    await expect(
      service.estimate(db as never, selection(CODE_REUSE_MODES.SHADOW)),
    ).resolves.toBe(0);
  });
});

describe("ReassessmentDecisionReuseService SHADOW dry run", () => {
  const shadow = {
    mode: CODE_REUSE_MODES.SHADOW,
    verdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
    coverageScope: "docs/",
  };

  it("reports a rebind-required rule that would pass the ENFORCED checks and records nothing", async () => {
    const fixture = seedFixture({ codeReuse: shadow });
    const original = fixture.baseChecksum();

    await expect(
      fixture.service.dryRunCodeReuse(fixture.seedInput),
    ).resolves.toEqual([
      {
        assessmentRuleId: legal.assessmentRuleId,
        codeVerdict: CODE_RULE_VERDICTS.REBIND_REQUIRED,
        legalAction: REASSESSMENT_RULE_ACTIONS.REVALIDATE,
        baseDecisionId,
      },
    ]);

    // Nothing is carried: no decision, evidence clone, receipt or file read.
    expect(fixture.decisions).toHaveLength(0);
    expect(fixture.evidence.size).toBe(0);
    expect(fixture.receipts).toHaveLength(0);
    expect(fixture.revalidate).not.toHaveBeenCalled();
    expect(fixture.baseChecksum()).toBe(original);
  });

  it("reports a clean rule as well", async () => {
    const fixture = seedFixture({
      codeReuse: { ...shadow, verdict: CODE_RULE_VERDICTS.CLEAN },
    });
    await expect(
      fixture.service.dryRunCodeReuse(fixture.seedInput),
    ).resolves.toEqual([
      expect.objectContaining({ codeVerdict: CODE_RULE_VERDICTS.CLEAN }),
    ]);
  });

  it.each([
    [
      "an IMPACTED verdict",
      { ...shadow, verdict: CODE_RULE_VERDICTS.IMPACTED },
    ],
    ["an UNKNOWN verdict", { ...shadow, verdict: CODE_RULE_VERDICTS.UNKNOWN }],
    [
      "coverage that contains the changed file",
      { ...shadow, coverageScope: "src/" },
    ],
    [
      "a pinned change set that is no longer stored",
      { ...shadow, changeSetMissing: true },
    ],
    [
      "a pinned graph analysis whose digest drifted",
      { ...shadow, graph: "DRIFTED" as const },
    ],
    [
      "the ENFORCED mode (nothing to evaluate in shadow)",
      { ...shadow, mode: CODE_REUSE_MODES.ENFORCED },
    ],
    ["the OFF mode", { ...shadow, mode: CODE_REUSE_MODES.OFF }],
  ] as const)("reports nothing for %s", async (_label, codeReuse) => {
    const fixture = seedFixture({ codeReuse });
    await expect(
      fixture.service.dryRunCodeReuse(fixture.seedInput),
    ).resolves.toEqual([]);
    expect(fixture.receipts).toHaveLength(0);
    expect(fixture.decisions).toHaveLength(0);
  });

  it("reports nothing when no repository changed", async () => {
    const fixture = seedFixture();
    await expect(
      fixture.service.dryRunCodeReuse(fixture.seedInput),
    ).resolves.toEqual([]);
  });
});
