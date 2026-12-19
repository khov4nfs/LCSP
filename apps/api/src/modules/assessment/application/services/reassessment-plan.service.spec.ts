import { describe, expect, it, jest } from "@jest/globals";
import {
  ASSESSMENT_ERROR_CODES,
  ASSESSMENT_LIFECYCLE_STATES,
} from "@lcsp/contracts/assessment";
import {
  CODE_CHANGE_CLASSES,
  CODE_REUSE_MODES,
  CODE_RULE_VERDICTS,
  COMMIT_RELATIONS,
  REASSESSMENT_ERROR_CODES,
  REASSESSMENT_LEGAL_VERSION_TYPES,
  REASSESSMENT_SCOPE_TYPES,
  REASSESSMENT_SELECTOR_TYPES,
  REASSESSMENT_TRIGGER_TYPES,
  RULE_AUDIT_SCOPE_MODES,
  RULE_SET_ADMISSION_PURPOSES,
  RULE_SET_REJECTION_REASONS,
  reassessmentPlanPayloadSchema,
  type CodeChangeClass,
  type DecisionTechnicalManifest,
  type ReassessmentPreviewRequest,
} from "@lcsp/contracts/assessment-domain";
import { ArtifactLifecycleState } from "@prisma/client";

import {
  analyzeCodeImpact,
  buildCodeImpactBlock,
} from "../../domain/code-impact.js";
import { canonicalJson, sha256Hex } from "../../domain/domain-ids.js";
import { ReassessmentPlanService } from "./reassessment-plan.service.js";

const BASE_ID = "11111111-1111-4111-8111-111111111111";
const OWNER = "owner-1";
const OLD_SHA = "a".repeat(40);
const NEW_SHA = "b".repeat(40);
const RS_OLD = "22222222-2222-4222-8222-222222222222";
const RS_NEW = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2026-12-13T10:00:00.000Z");
// Captured from the implementation before code impact was added (commit d652f75ac); must never change.
const FULL_BASELINE_DIGEST =
  "sha256:396859aa5ad6148551e9d37c1b3f791d9a552d19bf3d6929313121d58d10098c";
const FULL_CODE_AND_LEGAL_BASELINE_DIGEST =
  "sha256:1b59c23f897eef1e74f5274996514e428f15f0577a9e88ee9ca962fa7400b390";

const pin = {
  repositoryKey: "backend",
  ordinal: 0,
  connectionId: "conn-1",
  repositoryId: "42",
  repositoryFullName: "acme/backend",
  repositorySnapshotId: "snap-1",
  repositoryCommit: OLD_SHA,
  sourcePathPrefix: null,
};

const oldCatalog = [
  { assessmentRuleId: "R1", assessmentRuleVersion: "1", ordinal: 0 },
  { assessmentRuleId: "R2", assessmentRuleVersion: "1", ordinal: 1 },
];

function request(
  overrides: Partial<ReassessmentPreviewRequest> = {},
): ReassessmentPreviewRequest {
  return {
    repositories: [
      {
        baseRepositorySnapshotId: "snap-1",
        selector: { type: REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT },
      },
    ],
    legalVersion: { type: REASSESSMENT_LEGAL_VERSION_TYPES.SAME_RULE_SET },
    scope: {
      type: REASSESSMENT_SCOPE_TYPES.PREVIOUS_SELECTED_RULES,
      rules: [],
    },
    businessContextMode: "COLLECT_AGAIN",
    executionMode: "FULL",
    ...overrides,
  };
}

type Options = {
  base?: Record<string, unknown> | null;
  pins?: Array<typeof pin>;
  previousRules?: Array<{
    assessmentRuleId: string;
    assessmentRuleVersion: string;
  }>;
  latestRequest?: boolean;
  admission?: unknown;
  targetCatalog?: Array<{
    assessmentRuleId: string;
    assessmentRuleVersion: string;
    ordinal: number;
  }>;
  resolved?: { commitSha: string } | Error;
  facts?: unknown[];
  reuseMode?: (typeof CODE_REUSE_MODES)[keyof typeof CODE_REUSE_MODES];
  codeFiles?: Array<[string, CodeChangeClass]>;
  decidedCoverage?: Array<{
    assessmentRuleId: string;
    assessmentRuleVersion: string;
  }>;
};

function harness(options: Options = {}) {
  const base =
    options.base === undefined
      ? {
          id: BASE_ID,
          ownerId: OWNER,
          lifecycleState: ASSESSMENT_LIFECYCLE_STATES.COMPLETE,
          domainCase: {
            ruleSetVersionId: RS_OLD,
            repositorySetDigest: `sha256:${"d".repeat(64)}`,
            repositories: options.pins ?? [pin],
          },
        }
      : options.base;
  const planCreate = jest.fn((args: { data: Record<string, unknown> }) =>
    Promise.resolve({ ...args.data, createdAt: NOW }),
  );
  const tx = {
    assessment: {
      findFirst: jest.fn((..._args: unknown[]) => {
        void _args;
        return Promise.resolve(base);
      }),
    },
    assessmentRuleAuditRequest: {
      findFirst: jest.fn(() =>
        Promise.resolve(
          options.latestRequest === false
            ? null
            : { rules: options.previousRules ?? oldCatalog },
        ),
      ),
    },
    assessmentDecisionCoverage: {
      findMany: jest.fn(() => Promise.resolve(options.decidedCoverage ?? [])),
    },
    assessmentRule: {
      findMany: jest.fn(() =>
        Promise.resolve(options.targetCatalog ?? oldCatalog),
      ),
    },
    assessmentCaseFact: {
      findMany: jest.fn((..._a: unknown[]) => {
        void _a;
        return Promise.resolve(options.facts ?? []);
      }),
    },
    reassessmentPlan: { create: planCreate },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: unknown) => unknown) => fn(tx)),
  };
  const admitInTx = jest.fn((..._args: unknown[]) => {
    void _args;
    return Promise.resolve(
      options.admission ?? {
        admitted: true,
        ruleSetVersionId: RS_OLD,
        legalSourceVersionId: "ls-1",
        ruleSetDigest: "digest-old",
        lifecycleState: ArtifactLifecycleState.ACTIVE,
        historical: false,
      },
    );
  });
  const resolveForReassessment = jest.fn((..._args: unknown[]) => {
    void _args;
    const resolved = options.resolved ?? { commitSha: NEW_SHA };
    return resolved instanceof Error
      ? Promise.reject(resolved)
      : Promise.resolve({ ...resolved, requestedRevision: "x" });
  });
  const compute = jest.fn(
    (
      _db: unknown,
      args: {
        selectedRules: Array<{
          assessmentRuleId: string;
          assessmentRuleVersion: string;
        }>;
        evaluatedAt: Date;
      },
    ) =>
      Promise.resolve({
        selectedRules: args.selectedRules,
        legalImpact: {
          legalProjectionDigest: "sha256:legal",
          evaluatedAt: args.evaluatedAt.toISOString(),
          effectPolicyRevision: "legal-effect-v1",
          rulePlan: [],
          newRules: [],
          removedRules: [],
          reviewRules: [] as typeof args.selectedRules,
          changes: [],
          uncoveredNewProvisions: [],
        },
      }),
  );
  const estimate = jest.fn((..._args: unknown[]) => {
    void _args;
    return Promise.resolve(1);
  });
  const collected = {
    repositories: [
      {
        repositoryKey: "backend",
        changeSet: {
          repositoryKey: "backend",
          baseCommit: OLD_SHA,
          targetCommit: NEW_SHA,
          relation: COMMIT_RELATIONS.AHEAD,
          mergeBaseCommit: OLD_SHA,
          addedFiles: [],
          modifiedFiles: (options.codeFiles ?? []).map(([path]) => path),
          deletedFiles: [],
          renamedFiles: [],
          typeChangedFiles: [],
          changedRanges: [],
          unpatchedFiles: [],
          complete: true,
          incompleteReasons: [],
          digest: "sha256:set-backend",
        },
        files: (options.codeFiles ?? []).map(([path, changeClass]) => ({
          path,
          changeClass,
          reasons: [],
        })),
        graph: null,
      },
    ],
    assessmentRepositoryCount: 1,
  };
  const reuseMode = jest.fn(() => options.reuseMode ?? CODE_REUSE_MODES.SHADOW);
  const collect = jest.fn((..._args: unknown[]) => {
    void _args;
    return Promise.resolve(collected);
  });
  const analyzeInTx = jest.fn(
    (
      _tx: unknown,
      args: {
        ruleIds: readonly string[];
        reuseMode: (typeof CODE_REUSE_MODES)[keyof typeof CODE_REUSE_MODES];
      },
    ) => {
      const analysis = analyzeCodeImpact({
        repositories: collected.repositories,
        manifests: new Map(
          args.ruleIds.map((ruleId) => [ruleId, citing(ruleId, "docs/a.md")]),
        ),
        selectedRuleIds: [...args.ruleIds],
      });
      return Promise.resolve({
        codeImpact: buildCodeImpactBlock(analysis, args.reuseMode),
        verdicts: new Map(
          analysis.verdicts.map((entry) => [entry.assessmentRuleId, entry]),
        ),
      });
    },
  );
  const service = new ReassessmentPlanService(
    prisma as never,
    { admitInTx } as never,
    { resolveForReassessment } as never,
    { compute } as never,
    { estimate } as never,
    { reuseMode, collect, analyzeInTx } as never,
  );
  return {
    service,
    admitInTx,
    resolveForReassessment,
    planCreate,
    tx,
    compute,
    estimate,
    collect,
    analyzeInTx,
  };
}

/** A base decision manifest that cites one repository document. */
function citing(ruleId: string, path: string): DecisionTechnicalManifest {
  return {
    assessmentRuleId: ruleId,
    decisionId: `decision-${ruleId}`,
    repositoryCommits: { backend: OLD_SHA },
    positiveEvidence: [
      {
        repositoryKey: "backend",
        path,
        startLine: 0,
        endLine: 0,
        excerptSha256: "sha256:x",
      },
    ],
    searchCoverage: [],
    businessFactIds: [],
    manifestIncomplete: false,
    digest: `digest-${ruleId}`,
  };
}

const preview = (
  service: ReassessmentPlanService,
  body: ReassessmentPreviewRequest = request(),
  extra: { persist?: boolean; monitored?: boolean } = {},
) =>
  service.preview({
    baseAssessmentId: BASE_ID,
    ownerId: OWNER,
    correlationId: "cid",
    request: body,
    now: NOW,
    ...extra,
  });

/** An incremental request that moves the only repository to a new commit. */
const changedIncremental = () =>
  request({
    executionMode: "INCREMENTAL",
    repositories: [
      {
        baseRepositorySnapshotId: "snap-1",
        selector: {
          type: REASSESSMENT_SELECTOR_TYPES.BRANCH,
          branch: "develop",
        },
      },
    ],
  });

const code = (error: unknown) =>
  (error as { response?: { problem?: { code?: string } } }).response?.problem
    ?.code;

describe("ReassessmentPlanService.preview", () => {
  it("pins the UTC day for incremental plans and reports conditional reuse", async () => {
    const { service, compute, estimate } = harness();
    const response = await preview(
      service,
      request({ executionMode: "INCREMENTAL" }),
    );
    expect(response.plan.legalImpact?.evaluatedAt).toBe(
      "2026-12-13T00:00:00.000Z",
    );
    expect(response.estimatedRulesToExecute).toBe(
      response.selectedRuleCount - 1,
    );
    expect(response.reuseEstimateProvisional).toBe(true);
    expect(compute).toHaveBeenCalledTimes(1);
    expect(estimate).toHaveBeenCalledTimes(1);
  });

  it("hides a base that is missing or owned by someone else behind the same not-found problem", async () => {
    const { service, tx } = harness({ base: null });
    await expect(preview(service)).rejects.toMatchObject({
      response: { problem: { code: ASSESSMENT_ERROR_CODES.notFound } },
    });
    expect(tx.assessment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: BASE_ID, ownerId: OWNER },
      }),
    );
  });

  it("offers earlier human-provided answers as hints with provenance for CONFIRM_PREVIOUS", async () => {
    const { service, tx } = harness({
      facts: [
        {
          factId: "66666666-6666-4666-8666-666666666666",
          kind: "USE_CASE",
          statement: "We rank applicants with a model.",
          discoveryInterviewAcceptances: [
            { useCaseId: "uc-1", question: "What does the system decide?" },
          ],
        },
        {
          factId: "77777777-7777-4777-8777-777777777777",
          kind: "FACT",
          statement: "Data stays in the EU.",
          discoveryInterviewAcceptances: [],
        },
      ],
    });
    const response = await preview(
      service,
      request({ businessContextMode: "CONFIRM_PREVIOUS" }),
    );
    expect(response.plan.contextCandidates).toEqual([
      {
        baseFactId: "66666666-6666-4666-8666-666666666666",
        kind: "USE_CASE",
        statement: "We rank applicants with a model.",
        useCaseId: "uc-1",
        question: "What does the system decide?",
      },
      {
        baseFactId: "77777777-7777-4777-8777-777777777777",
        kind: "FACT",
        statement: "Data stays in the EU.",
        useCaseId: null,
        question: null,
      },
    ]);
    expect(tx.assessmentCaseFact.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          assessmentId: BASE_ID,
          authority: "HUMAN_PROVIDED",
          state: "ACCEPTED",
        },
      }),
    );
    // The offered answers are part of what the customer confirms, so they are covered by the digest.
    expect(response.planDigest).toBe(
      `sha256:${sha256Hex(canonicalJson(response.plan))}`,
    );
  });

  it("offers nothing and reads no facts when business facts are collected again", async () => {
    const { service, tx } = harness({ facts: [{ factId: "x" }] });
    const response = await preview(service);
    expect(response.plan.contextCandidates).toEqual([]);
    expect(tx.assessmentCaseFact.findMany).not.toHaveBeenCalled();
  });

  it("treats a base without human-provided answers as having nothing to confirm", async () => {
    const { service } = harness({ facts: [] });
    const response = await preview(
      service,
      request({ businessContextMode: "CONFIRM_PREVIOUS" }),
    );
    expect(response.plan.contextCandidates).toEqual([]);
  });

  it("requires a finished base with a pinned case", async () => {
    for (const lifecycleState of [
      ASSESSMENT_LIFECYCLE_STATES.PREPARING,
      ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
      ASSESSMENT_LIFECYCLE_STATES.FINALIZING,
    ]) {
      const { service } = harness({
        base: {
          id: BASE_ID,
          ownerId: OWNER,
          lifecycleState,
          domainCase: { ruleSetVersionId: RS_OLD, repositories: [pin] },
        },
      });
      await expect(preview(service)).rejects.toMatchObject({
        response: {
          problem: { code: REASSESSMENT_ERROR_CODES.BASE_NOT_ELIGIBLE },
        },
      });
    }
    const unpinned = harness({
      base: {
        id: BASE_ID,
        ownerId: OWNER,
        lifecycleState: ASSESSMENT_LIFECYCLE_STATES.COMPLETE,
        domainCase: { ruleSetVersionId: null, repositories: [] },
      },
    });
    await expect(preview(unpinned.service)).rejects.toMatchObject({
      response: {
        problem: { code: REASSESSMENT_ERROR_CODES.BASE_NOT_ELIGIBLE },
      },
    });
  });

  it("requires the request to cover every base repository exactly once", async () => {
    const { service } = harness();
    await expect(
      preview(
        service,
        request({
          repositories: [
            {
              baseRepositorySnapshotId: "not-a-pin",
              selector: { type: REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT },
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({ status: 422 });
    const two = harness({
      pins: [
        pin,
        {
          ...pin,
          repositoryKey: "web",
          ordinal: 1,
          repositorySnapshotId: "snap-2",
        },
      ],
    });
    await expect(preview(two.service)).rejects.toMatchObject({ status: 422 });
  });

  it("keeps the same commit without calling the provider and reports an unchanged rerun", async () => {
    const { service, resolveForReassessment } = harness();
    const response = await preview(service);
    expect(resolveForReassessment).not.toHaveBeenCalled();
    expect(response.plan.repositories[0]).toMatchObject({
      previousCommit: OLD_SHA,
      targetCommit: OLD_SHA,
      changed: false,
      selectorType: REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT,
    });
    expect(response.plan.triggerType).toBe(
      REASSESSMENT_TRIGGER_TYPES.MANUAL_RERUN,
    );
    expect(response.plan.purpose).toBe(
      RULE_SET_ADMISSION_PURPOSES.CURRENT_ASSESSMENT,
    );
    expect(response.plan.ruleSetVersionId).toBe(RS_OLD);
    expect(response.plan.historicalLegalBasis).toBe(false);
  });

  it("resolves a branch through the base connection and marks the repository changed", async () => {
    const { service, resolveForReassessment } = harness();
    const response = await preview(
      service,
      request({
        repositories: [
          {
            baseRepositorySnapshotId: "snap-1",
            selector: {
              type: REASSESSMENT_SELECTOR_TYPES.BRANCH,
              branch: "develop",
            },
          },
        ],
      }),
    );
    expect(resolveForReassessment).toHaveBeenCalledWith({
      actorId: OWNER,
      assessmentId: BASE_ID,
      connectionId: "conn-1",
      selector: { branch: "develop" },
      correlationId: "cid",
    });
    expect(response.plan.repositories[0]).toMatchObject({
      targetCommit: NEW_SHA,
      changed: true,
    });
    expect(response.plan.triggerType).toBe(
      REASSESSMENT_TRIGGER_TYPES.MANUAL_CODE_REASSESSMENT,
    );
    expect(response.plan.purpose).toBe(
      RULE_SET_ADMISSION_PURPOSES.CODE_REASSESSMENT,
    );
  });

  it("records the MONITORED trigger only when monitoring proposed the plan", async () => {
    const branchRequest = request({
      repositories: [
        {
          baseRepositorySnapshotId: "snap-1",
          selector: {
            type: REASSESSMENT_SELECTOR_TYPES.BRANCH,
            branch: "develop",
          },
        },
      ],
    });
    const monitored = await preview(harness().service, branchRequest, {
      monitored: true,
    });
    expect(monitored.plan.triggerType).toBe(
      REASSESSMENT_TRIGGER_TYPES.MONITORED_CODE_REASSESSMENT,
    );
    const manual = await preview(harness().service, branchRequest);
    expect(manual.plan.triggerType).toBe(
      REASSESSMENT_TRIGGER_TYPES.MANUAL_CODE_REASSESSMENT,
    );
  });

  it("does not persist a plan when the revision cannot be resolved", async () => {
    const failure = Object.assign(new Error("nope"), { status: 422 });
    const { service, planCreate } = harness({ resolved: failure });
    await expect(
      preview(
        service,
        request({
          repositories: [
            {
              baseRepositorySnapshotId: "snap-1",
              selector: { type: REASSESSMENT_SELECTOR_TYPES.REF, ref: "v9" },
            },
          ],
        }),
      ),
    ).rejects.toBe(failure);
    expect(planCreate).not.toHaveBeenCalled();
  });

  it("resolves LATEST_APPROVED through admission without an id and detects a legal change", async () => {
    const { service, admitInTx } = harness({
      admission: {
        admitted: true,
        ruleSetVersionId: RS_NEW,
        legalSourceVersionId: "ls-2",
        ruleSetDigest: "digest-new",
        lifecycleState: ArtifactLifecycleState.ACTIVE,
        historical: false,
      },
    });
    const response = await preview(
      service,
      request({
        legalVersion: {
          type: REASSESSMENT_LEGAL_VERSION_TYPES.LATEST_APPROVED,
        },
      }),
    );
    expect(admitInTx).toHaveBeenCalledWith(expect.anything(), {
      purpose: RULE_SET_ADMISSION_PURPOSES.LEGAL_REASSESSMENT,
    });
    expect(response.plan.ruleSetVersionId).toBe(RS_NEW);
    expect(response.plan.triggerType).toBe(
      REASSESSMENT_TRIGGER_TYPES.MANUAL_LEGAL_REASSESSMENT,
    );
  });

  it("derives a combined trigger and flags a historical legal basis", async () => {
    const { service } = harness({
      admission: {
        admitted: true,
        ruleSetVersionId: RS_NEW,
        legalSourceVersionId: "ls-2",
        ruleSetDigest: "digest-new",
        lifecycleState: ArtifactLifecycleState.SUPERSEDED,
        historical: true,
      },
    });
    const response = await preview(
      service,
      request({
        repositories: [
          {
            baseRepositorySnapshotId: "snap-1",
            selector: {
              type: REASSESSMENT_SELECTOR_TYPES.COMMIT,
              commitSha: NEW_SHA,
            },
          },
        ],
        legalVersion: {
          type: REASSESSMENT_LEGAL_VERSION_TYPES.SPECIFIC_RULE_SET,
          ruleSetVersionId: RS_NEW,
        },
      }),
    );
    expect(response.plan.triggerType).toBe(
      REASSESSMENT_TRIGGER_TYPES.MANUAL_CODE_AND_LEGAL_REASSESSMENT,
    );
    expect(response.plan.purpose).toBe(
      RULE_SET_ADMISSION_PURPOSES.LEGAL_REASSESSMENT,
    );
    expect(response.plan.historicalLegalBasis).toBe(true);
  });

  it("uses a historical-replay purpose when nothing changed but the pinned rule set is no longer current", async () => {
    const { service, admitInTx } = harness({
      admission: {
        admitted: true,
        ruleSetVersionId: RS_OLD,
        legalSourceVersionId: "ls-1",
        ruleSetDigest: "digest-old",
        lifecycleState: ArtifactLifecycleState.SUPERSEDED,
        historical: true,
      },
    });
    const response = await preview(service);
    expect(admitInTx).toHaveBeenCalledWith(expect.anything(), {
      requestedRuleSetVersionId: RS_OLD,
      purpose: RULE_SET_ADMISSION_PURPOSES.HISTORICAL_REPLAY,
    });
    expect(response.plan.purpose).toBe(
      RULE_SET_ADMISSION_PURPOSES.HISTORICAL_REPLAY,
    );
    expect(response.plan.historicalLegalBasis).toBe(true);
  });

  it("rejects a rule set that policy does not admit and names the reason", async () => {
    const { service, planCreate } = harness({
      admission: {
        admitted: false,
        reason: RULE_SET_REJECTION_REASONS.NOT_PASSED,
      },
    });
    const error = await preview(service).catch((e: unknown) => e);
    expect(code(error)).toBe(REASSESSMENT_ERROR_CODES.RULE_SET_NOT_ADMITTED);
    expect((error as { status: number }).status).toBe(422);
    expect(planCreate).not.toHaveBeenCalled();
  });

  it("maps previously selected rules onto the target catalog and surfaces unmapped ones", async () => {
    const { service } = harness({
      previousRules: [
        { assessmentRuleId: "R1", assessmentRuleVersion: "1" },
        { assessmentRuleId: "RETIRED", assessmentRuleVersion: "3" },
      ],
      targetCatalog: [
        { assessmentRuleId: "R1", assessmentRuleVersion: "2", ordinal: 0 },
      ],
    });
    const response = await preview(service);
    expect(response.plan.scopeMode).toBe(RULE_AUDIT_SCOPE_MODES.SELECTED_RULES);
    expect(response.plan.selectedRules).toEqual([
      { assessmentRuleId: "R1", assessmentRuleVersion: "2" },
    ]);
    expect(response.plan.unmappedRules).toEqual([
      { assessmentRuleId: "RETIRED", assessmentRuleVersion: "3" },
    ]);
    expect(response.plan.versionChangedRuleCount).toBe(1);
    expect(response.selectedRuleCount).toBe(1);
    expect(response.estimatedRulesToExecute).toBe(1);
  });

  it("rejects an empty selected scope and a base that never ran an audit", async () => {
    const none = harness({ latestRequest: false });
    await expect(preview(none.service)).rejects.toMatchObject({
      response: {
        problem: { code: REASSESSMENT_ERROR_CODES.BASE_NOT_ELIGIBLE },
      },
    });
    const empty = harness({
      previousRules: [
        { assessmentRuleId: "RETIRED", assessmentRuleVersion: "1" },
      ],
      targetCatalog: [
        { assessmentRuleId: "R1", assessmentRuleVersion: "1", ordinal: 0 },
      ],
    });
    await expect(preview(empty.service)).rejects.toMatchObject({ status: 422 });
  });

  it("keeps the FULL payload of a code-unchanged assessment byte-for-byte as before code impact existed", async () => {
    const { service } = harness();
    const response = await preview(service);
    expect(response.plan).toEqual({
      baseAssessmentId: BASE_ID,
      triggerType: REASSESSMENT_TRIGGER_TYPES.MANUAL_RERUN,
      executionMode: "FULL",
      purpose: RULE_SET_ADMISSION_PURPOSES.CURRENT_ASSESSMENT,
      businessContextMode: "COLLECT_AGAIN",
      repositories: [
        {
          baseRepositorySnapshotId: "snap-1",
          repositoryKey: "backend",
          repositoryId: "42",
          repositoryFullName: "acme/backend",
          sourcePathPrefix: null,
          selectorType: REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT,
          requestedRevision: OLD_SHA,
          previousCommit: OLD_SHA,
          targetCommit: OLD_SHA,
          changed: false,
        },
      ],
      ruleSetVersionId: RS_OLD,
      ruleSetDigest: "digest-old",
      legalSourceVersionId: "ls-1",
      historicalLegalBasis: false,
      legalEvaluationDate: "2026-12-13",
      scopeMode: RULE_AUDIT_SCOPE_MODES.SELECTED_RULES,
      selectedRules: [
        { assessmentRuleId: "R1", assessmentRuleVersion: "1" },
        { assessmentRuleId: "R2", assessmentRuleVersion: "1" },
      ],
      unmappedRules: [],
      versionChangedRuleCount: 0,
      contextCandidates: [],
    });
    // Digest captured from the pre-code-impact implementation.
    expect(response.planDigest).toBe(FULL_BASELINE_DIGEST);
    expect(response.estimatedRulesToExecute).toBe(2);
  });

  it("keeps the FULL payload of a code-and-legal change byte-for-byte as before code impact existed", async () => {
    const { service } = harness({
      admission: {
        admitted: true,
        ruleSetVersionId: RS_NEW,
        legalSourceVersionId: "ls-2",
        ruleSetDigest: "digest-new",
        lifecycleState: ArtifactLifecycleState.ACTIVE,
        historical: false,
      },
    });
    const response = await preview(
      service,
      request({
        repositories: [
          {
            baseRepositorySnapshotId: "snap-1",
            selector: {
              type: REASSESSMENT_SELECTOR_TYPES.BRANCH,
              branch: "develop",
            },
          },
        ],
        legalVersion: {
          type: REASSESSMENT_LEGAL_VERSION_TYPES.LATEST_APPROVED,
        },
      }),
    );
    expect(response.plan).not.toHaveProperty("codeImpact");
    expect(response.planDigest).toBe(FULL_CODE_AND_LEGAL_BASELINE_DIGEST);
  });

  it("persists exactly the returned payload under a digest that covers it, valid for 30 minutes", async () => {
    const { service, planCreate } = harness();
    const response = await preview(service);
    expect(reassessmentPlanPayloadSchema.safeParse(response.plan).success).toBe(
      true,
    );
    expect(response.plan.legalEvaluationDate).toBe("2026-12-13");
    expect(response.planDigest).toBe(
      `sha256:${sha256Hex(canonicalJson(response.plan))}`,
    );
    const data = planCreate.mock.calls[0][0].data;
    expect(data).toMatchObject({
      id: response.planId,
      baseAssessmentId: BASE_ID,
      ownerId: OWNER,
      planDigest: response.planDigest,
      payload: response.plan,
    });
    expect(new Date(response.expiresAt).getTime()).toBe(
      NOW.getTime() + 30 * 60 * 1000,
    );
    const again = await preview(harness().service);
    expect(again.planDigest).toBe(response.planDigest);
  });
});

describe("ReassessmentPlanService.preview code impact", () => {
  it("never asks for a change set when no repository changed", async () => {
    const h = harness();
    const response = await preview(
      h.service,
      request({ executionMode: "INCREMENTAL" }),
    );
    expect(h.collect).not.toHaveBeenCalled();
    expect(h.analyzeInTx).not.toHaveBeenCalled();
    expect(h.compute.mock.calls[0]?.[1]).toMatchObject({
      code: { codeChanged: false, verdicts: null },
    });
    expect(response.plan).not.toHaveProperty("codeImpact");
  });

  it("skips analysis in OFF and keeps changed code a bare reuse obstacle", async () => {
    const h = harness({ reuseMode: CODE_REUSE_MODES.OFF });
    const response = await preview(h.service, changedIncremental());
    expect(h.collect).not.toHaveBeenCalled();
    expect(h.compute.mock.calls[0]?.[1]).toMatchObject({
      code: { codeChanged: true, verdicts: null },
    });
    expect(response.plan).not.toHaveProperty("codeImpact");
    expect(response.estimatedRulesToExecute).toBe(response.selectedRuleCount);
  });

  it("never analyses code for a FULL execution", async () => {
    const h = harness();
    await preview(
      h.service,
      request({
        repositories: changedIncremental().repositories,
      }),
    );
    expect(h.collect).not.toHaveBeenCalled();
  });

  it("records verdicts in SHADOW without counting code reuse", async () => {
    const h = harness({
      codeFiles: [["docs/changelog.md", CODE_CHANGE_CLASSES.NON_EXECUTABLE]],
    });
    const response = await preview(h.service, changedIncremental());
    expect(h.collect).toHaveBeenCalledWith({
      ownerId: OWNER,
      // Graph requests are attributed to the base assessment being reassessed.
      baseAssessmentId: BASE_ID,
      correlationId: "cid",
      // Every repository of the base assessment counts for the graph policy, not only the changed ones (R9).
      assessmentRepositoryCount: 1,
      repositories: [
        {
          repositoryKey: "backend",
          connectionId: "conn-1",
          repositoryFullName: "acme/backend",
          sourcePathPrefix: null,
          previousCommit: OLD_SHA,
          targetCommit: NEW_SHA,
        },
      ],
    });
    expect(h.analyzeInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        baseAssessmentId: BASE_ID,
        ownerId: OWNER,
        baseRuleSetVersionId: RS_OLD,
        ruleIds: ["R1", "R2"],
        reuseMode: CODE_REUSE_MODES.SHADOW,
      }),
    );
    const code = h.compute.mock.calls[0]?.[1] as unknown as {
      code: {
        codeChanged: boolean;
        verdicts: Map<string, { verdict: string }>;
      };
    };
    expect(code.code.codeChanged).toBe(true);
    expect(code.code.verdicts.get("R1")?.verdict).toBe(
      CODE_RULE_VERDICTS.CLEAN,
    );
    expect(response.plan.codeImpact).toMatchObject({
      reuseMode: CODE_REUSE_MODES.SHADOW,
      repositories: [
        { repositoryKey: "backend", changeSetDigest: "sha256:set-backend" },
      ],
    });
    expect(h.estimate).not.toHaveBeenCalled();
    expect(response.estimatedRulesToExecute).toBe(response.selectedRuleCount);
  });

  it("counts code reuse only when ENFORCED", async () => {
    const h = harness({
      reuseMode: CODE_REUSE_MODES.ENFORCED,
      codeFiles: [["docs/changelog.md", CODE_CHANGE_CLASSES.NON_EXECUTABLE]],
    });
    const response = await preview(h.service, changedIncremental());
    expect(h.estimate).toHaveBeenCalledTimes(1);
    // The estimate validates against the pinned mode and the stored change set's touched paths.
    expect(h.estimate.mock.calls[0]?.[1]).toMatchObject({
      reuseMode: CODE_REUSE_MODES.ENFORCED,
      repositories: [
        expect.objectContaining({
          repositoryKey: "backend",
          changed: true,
          changedPaths: ["docs/changelog.md"],
        }),
      ],
    });
    expect(response.plan.codeImpact?.reuseMode).toBe(CODE_REUSE_MODES.ENFORCED);
    expect(response.estimatedRulesToExecute).toBe(
      response.selectedRuleCount - 1,
    );
  });

  it("changes the plan digest when a verdict changes", async () => {
    const clean = await preview(
      harness({
        codeFiles: [["docs/changelog.md", CODE_CHANGE_CLASSES.NON_EXECUTABLE]],
      }).service,
      changedIncremental(),
    );
    const touched = await preview(
      harness({
        codeFiles: [["docs/a.md", CODE_CHANGE_CLASSES.NON_EXECUTABLE]],
      }).service,
      changedIncremental(),
    );
    expect(touched.plan.codeImpact?.impactDigest).not.toBe(
      clean.plan.codeImpact?.impactDigest,
    );
    expect(touched.planDigest).not.toBe(clean.planDigest);
    expect(clean.planDigest).toBe(
      `sha256:${sha256Hex(canonicalJson(clean.plan))}`,
    );
  });

  it("returns an advisory preview without storing a plan when persist is false", async () => {
    const h = harness({
      codeFiles: [["docs/changelog.md", CODE_CHANGE_CLASSES.NON_EXECUTABLE]],
    });
    const response = await preview(h.service, changedIncremental(), {
      persist: false,
    });
    expect(h.planCreate).not.toHaveBeenCalled();
    expect(response.plan.codeImpact).toBeDefined();
    expect(response.planDigest).toBe(
      `sha256:${sha256Hex(canonicalJson(response.plan))}`,
    );
  });

  it("includes all decided rules across earlier audit runs when scope is PREVIOUS_SELECTED_RULES", async () => {
    const h = harness({
      previousRules: [{ assessmentRuleId: "R2", assessmentRuleVersion: "1" }],
      decidedCoverage: [
        { assessmentRuleId: "R1", assessmentRuleVersion: "1" },
        { assessmentRuleId: "R2", assessmentRuleVersion: "1" },
      ],
    });
    const response = await preview(h.service, request());
    expect(
      response.plan.selectedRules.map((rule) => rule.assessmentRuleId),
    ).toEqual(["R1", "R2"]);
  });
});
