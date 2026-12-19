import { describe, expect, it, jest } from "@jest/globals";
import { HttpException, HttpStatus } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  ASSESSMENT_DOMAIN_ERROR_CODES,
  CODE_REUSE_MODES,
  COMMIT_RELATIONS,
  REASSESSMENT_ERROR_CODES,
  REASSESSMENT_PLAN_STATUSES,
  REASSESSMENT_SELECTOR_TYPES,
  REASSESSMENT_STATUSES,
  REASSESSMENT_TRIGGER_TYPES,
  RULE_AUDIT_SCOPE_MODES,
  RULE_SET_ADMISSION_PURPOSES,
  type ReassessmentPlanPayload,
  type LegalImpact,
} from "@lcsp/contracts/assessment-domain";

import {
  canonicalJson,
  deterministicUuid,
  sha256Hex,
} from "../../domain/domain-ids.js";
import { PREPARATION_RESULTS } from "./assessment-runtime-preparation.service.js";
import { ReassessmentConfirmService } from "./reassessment-confirm.service.js";

const BASE_ID = "11111111-1111-4111-8111-111111111111";
const PLAN_ID = "44444444-4444-4444-8444-444444444444";
const KEY = "55555555-5555-4555-8555-555555555555";
const OWNER = "owner-1";
const RS_NEW = "33333333-3333-4333-8333-333333333333";
const RS_OLD = "22222222-2222-4222-8222-222222222222";
const OLD_SHA = "a".repeat(40);
const NEW_SHA = "b".repeat(40);
const NOW = new Date("2026-12-13T10:00:00.000Z");

const payload: ReassessmentPlanPayload = {
  baseAssessmentId: BASE_ID,
  triggerType: REASSESSMENT_TRIGGER_TYPES.MANUAL_CODE_AND_LEGAL_REASSESSMENT,
  executionMode: "FULL",
  purpose: RULE_SET_ADMISSION_PURPOSES.LEGAL_REASSESSMENT,
  businessContextMode: "COLLECT_AGAIN",
  repositories: [
    {
      baseRepositorySnapshotId: "snap-1",
      repositoryKey: "backend",
      repositoryId: "42",
      repositoryFullName: "acme/backend",
      sourcePathPrefix: null,
      selectorType: REASSESSMENT_SELECTOR_TYPES.BRANCH,
      requestedRevision: "develop",
      previousCommit: OLD_SHA,
      targetCommit: NEW_SHA,
      changed: true,
    },
  ],
  ruleSetVersionId: RS_NEW,
  ruleSetDigest: "digest-new",
  legalSourceVersionId: "ls-2",
  historicalLegalBasis: false,
  legalEvaluationDate: "2026-12-13",
  scopeMode: RULE_AUDIT_SCOPE_MODES.SELECTED_RULES,
  selectedRules: [{ assessmentRuleId: "R1", assessmentRuleVersion: "2" }],
  unmappedRules: [],
  versionChangedRuleCount: 1,
  contextCandidates: [],
};
const digestOf = (value: unknown) =>
  `sha256:${sha256Hex(canonicalJson(value))}`;
const PLAN_DIGEST = digestOf(payload);

const legalImpact: LegalImpact = {
  legalProjectionDigest: digestOf("legal"),
  evaluatedAt: `${payload.legalEvaluationDate}T00:00:00.000Z`,
  effectPolicyRevision: "legal-effect-v1",
  rulePlan: [],
  newRules: [],
  removedRules: [],
  reviewRules: [],
  changes: [],
  uncoveredNewProvisions: [],
};

const baseConnection = {
  id: "conn-base",
  userId: OWNER,
  provider: "GITHUB",
  authenticationMode: "GITHUB_CLI_CREDENTIAL",
  providerCredentialId: "cred-1",
  credentialVersion: 1,
  credentialAuthorizedByUserId: OWNER,
  credentialAuthorizationStatus: "ACTIVE",
  credentialValidatedAt: NOW,
  repositoryId: "42",
  repositoryName: "backend",
  repositoryFullName: "acme/backend",
  defaultBranch: "main",
  permissions: {},
};

const request = (overrides: Record<string, unknown> = {}) => ({
  planId: PLAN_ID,
  planDigest: PLAN_DIGEST,
  idempotencyKey: KEY,
  acknowledgedUnmappedRuleIds: [] as string[],
  ...overrides,
});

/** A mock that records any arguments it is called with while ignoring them. */
const mockFn = <T>(implementation: () => T) =>
  jest.fn<(...args: unknown[]) => T>(implementation);

type Lineage = {
  id: string;
  planId: string;
  planDigest: string;
  status: string;
  targetAssessmentId: string | null;
  failureCode: string | null;
};

function harness(
  options: {
    existing?: Lineage | null;
    planStatus?: string;
    planPayload?: unknown;
    planDigest?: string;
    expiresAt?: Date;
    planFound?: boolean;
    claimCount?: number;
    baseConnections?: unknown[];
    revisionError?: Error;
    submit?: () => Promise<unknown>;
    wallet?: { availableCredits: bigint } | null;
    assertProjection?: () => Promise<void>;
    seed?: () => Promise<void>;
    /** Records the shadow gate's calls; omitted means the service has no shadow gate (optional dependency). */
    shadow?: boolean;
    auditAlreadyCommitted?: boolean;
    storedChangeSet?: unknown;
    storedAnalysis?: unknown;
    deferAudit?: boolean;
  } = {},
) {
  const order: string[] = [];
  let createdDeferAudit = options.deferAudit ?? false;
  const lineageRow = {
    id: "lineage-1",
    status: REASSESSMENT_STATUSES.READY_FOR_AUDIT,
    deferAudit: createdDeferAudit,
    failureCode: null,
    targetAssessmentId: "target-1",
    baseRuleSetVersionId: RS_OLD,
    targetRuleSetVersionId: RS_NEW,
    plan: { payload: options.planPayload ?? payload },
    targetRuleSet: { ruleSetDigest: "digest-new" },
  };
  const txCalls: Array<[string, unknown]> = [];
  const record =
    (name: string, result: unknown = undefined) =>
    (arg?: unknown) => {
      txCalls.push([name, arg]);
      return Promise.resolve(result);
    };
  const tx = {
    $queryRaw: jest.fn(record("lock")),
    user: {
      findUnique: jest.fn(() =>
        Promise.resolve({ role: "CUSTOMER", accessStatus: "ACTIVE" }),
      ),
    },
    billingWallet: {
      findUnique: jest.fn(() =>
        Promise.resolve(
          options.wallet === undefined
            ? { availableCredits: 5n }
            : options.wallet,
        ),
      ),
    },
    reassessmentPlan: {
      updateMany: jest.fn((arg: unknown) => {
        txCalls.push(["claimPlan", arg]);
        return Promise.resolve({ count: options.claimCount ?? 1 });
      }),
    },
    assessment: {
      findFirst: jest.fn(() =>
        Promise.resolve({
          name: "Checkout audit",
          domainCase: {
            ruleSetVersionId: RS_OLD,
            repositorySetDigest: `sha256:${"d".repeat(64)}`,
            repositories: [
              {
                repositoryKey: "backend",
                ordinal: 0,
                connectionId: "conn-base",
                repositorySnapshotId: "snap-1",
                repositoryCommit: OLD_SHA,
                sourcePathPrefix: null,
              },
            ],
          },
        }),
      ),
    },
    repositoryConnection: {
      findMany: jest.fn(() =>
        Promise.resolve(options.baseConnections ?? [baseConnection]),
      ),
      create: jest.fn(record("cloneConnection")),
    },
    repositorySnapshot: { create: jest.fn(record("createSnapshot")) },
    assessmentReassessmentContextCandidate: {
      createMany: jest.fn(record("createContextCandidates")),
    },
    assessmentReassessment: {
      findFirst: jest.fn(() => Promise.resolve(null)),
      findMany: jest.fn(() => Promise.resolve([])),
      create: jest.fn((arg: { data?: { deferAudit?: boolean } }) => {
        createdDeferAudit = arg?.data?.deferAudit ?? false;
        txCalls.push(["createLineage", arg]);
        return Promise.resolve(undefined);
      }),
      update: jest.fn(record("lineageReady")),
    },
    assessmentRule: {
      findMany: jest.fn(() => Promise.resolve([])),
    },
    assessmentDecisionCoverage: {
      findMany: jest.fn<() => Promise<unknown[]>>(() => Promise.resolve([])),
    },
    assessmentCase: {
      findUniqueOrThrow: jest.fn(() =>
        Promise.resolve({ repositorySetDigest: `sha256:${"e".repeat(64)}` }),
      ),
    },
    repositoryChangeSet: {
      findUnique: jest.fn((..._a: unknown[]) => {
        void _a;
        return Promise.resolve(options.storedChangeSet ?? null);
      }),
    },
    codeImpactAnalysis: {
      findUnique: jest.fn((..._a: unknown[]) => {
        void _a;
        return Promise.resolve(options.storedAnalysis ?? null);
      }),
    },
  };
  const prisma = {
    $transaction: jest.fn((fn: (t: unknown) => unknown) => fn(tx)),
    assessmentRuleAuditRequest: {
      findUnique: jest.fn(() =>
        Promise.resolve(
          options.auditAlreadyCommitted ? { requestId: "audit-id" } : null,
        ),
      ),
    },
    assessmentReassessment: {
      findUnique: jest.fn(() => Promise.resolve(options.existing ?? null)),
      findFirst: jest.fn((arg: { where: { targetAssessmentId?: string } }) =>
        Promise.resolve({
          ...lineageRow,
          deferAudit: createdDeferAudit,
          targetAssessmentId:
            arg.where.targetAssessmentId ?? lineageRow.targetAssessmentId,
        }),
      ),
      findUniqueOrThrow: jest.fn((arg: { where: { id: string } }) =>
        Promise.resolve({
          ...lineageRow,
          deferAudit: createdDeferAudit,
          id: arg.where.id,
          status: options.existing?.status ?? lineageRow.status,
          failureCode: options.existing?.failureCode ?? null,
        }),
      ),
      update: jest.fn((arg: unknown) => {
        txCalls.push(["lineageUpdate", arg]);
        return Promise.resolve();
      }),
    },
    reassessmentPlan: {
      findFirst: mockFn(() =>
        Promise.resolve(
          options.planFound === false
            ? null
            : {
                id: PLAN_ID,
                baseAssessmentId: BASE_ID,
                ownerId: OWNER,
                planDigest: options.planDigest ?? PLAN_DIGEST,
                payload: options.planPayload ?? payload,
                status: options.planStatus ?? REASSESSMENT_PLAN_STATUSES.OPEN,
                expiresAt:
                  options.expiresAt ?? new Date(NOW.getTime() + 60_000),
              },
        ),
      ),
    },
    assessmentCaseRepository: {
      findMany: jest.fn(() =>
        Promise.resolve([
          { repositorySnapshotId: "snap-1", connectionId: "conn-base" },
        ]),
      ),
    },
    assessmentCase: {
      findUniqueOrThrow: jest.fn(() =>
        Promise.resolve({
          auditRequestRevision: 0,
          repositorySnapshotId: "snap-target",
          repositoryCommit: NEW_SHA,
          repositorySetDigest: `sha256:${"e".repeat(64)}`,
        }),
      ),
    },
    assessmentDecisionCoverage: {
      findMany: jest.fn<() => Promise<unknown[]>>(() => Promise.resolve([])),
    },
    assessmentRule: {
      findMany: jest.fn(() => Promise.resolve([])),
    },
  };
  const assessments = {
    saveInTx: jest.fn((..._a: unknown[]) => {
      void _a;
      order.push("saveAssessment");
      return Promise.resolve();
    }),
  };
  const lifecycle = {
    initializeInTx: jest.fn((..._a: unknown[]) => {
      void _a;
      order.push("initialize");
      return Promise.resolve();
    }),
    transitionInTx: jest.fn((..._a: unknown[]) => {
      void _a;
      order.push("preparing");
      return Promise.resolve();
    }),
  };
  const runtimePreparation = {
    createCaseInTx: jest.fn((..._a: unknown[]) => {
      void _a;
      order.push("createCase");
      return Promise.resolve({ ruleSetVersionId: RS_NEW });
    }),
    prepareInTx: jest.fn((..._a: unknown[]) => {
      void _a;
      order.push("prepare");
      return Promise.resolve({ result: PREPARATION_RESULTS.ACTIVATED });
    }),
  };
  const audits = {
    submit: mockFn(() => (options.submit ?? (() => Promise.resolve({})))()),
  };
  const revisions = {
    resolveForReassessment: jest.fn((..._a: unknown[]) => {
      void _a;
      return options.revisionError
        ? Promise.reject(options.revisionError)
        : Promise.resolve({ commitSha: NEW_SHA });
    }),
  };
  const auditWriter = {
    writeInTx: mockFn(() => Promise.resolve()),
  };
  const outbox = { enqueue: mockFn(() => Promise.resolve()) };
  const impact = {
    assertCurrentProjection: jest.fn(
      options.assertProjection ?? (async () => {}),
    ),
  };
  const reuse = {
    seed: jest.fn(async (..._args: unknown[]) => {
      void _args;
      order.push("seed");
      await options.seed?.();
    }),
  };
  const shadow = {
    recordWouldReuse: jest.fn((..._a: unknown[]) => {
      void _a;
      order.push("shadow");
      return Promise.resolve(0);
    }),
  };
  const service = new ReassessmentConfirmService(
    prisma as never,
    assessments as never,
    auditWriter as never,
    outbox as never,
    lifecycle as never,
    runtimePreparation as never,
    audits as never,
    revisions as never,
    impact as never,
    reuse as never,
    (options.shadow ? shadow : undefined) as never,
  );
  return {
    shadow,
    service,
    prisma,
    tx,
    txCalls,
    order,
    assessments,
    runtimePreparation,
    audits,
    revisions,
    auditWriter,
    outbox,
    impact,
    reuse,
  };
}

const confirm = (
  service: ReassessmentConfirmService,
  req: ReturnType<typeof request> = request(),
) =>
  service.confirm({
    baseAssessmentId: BASE_ID,
    ownerId: OWNER,
    correlationId: "cid",
    request: req,
    now: NOW,
  });

describe("ReassessmentConfirmService plan validation", () => {
  it("requires acknowledgement of unsettled legal effects before preparing a reassessment", async () => {
    const withReview = {
      ...payload,
      legalImpact: {
        ...legalImpact,
        reviewRules: [
          { assessmentRuleId: "BLOCKED", assessmentRuleVersion: "1" },
        ],
      },
    };
    const { service, prisma } = harness({
      planPayload: withReview,
      planDigest: digestOf(withReview),
    });
    await expect(
      confirm(service, request({ planDigest: digestOf(withReview) })),
    ).rejects.toMatchObject({
      status: 422,
      response: {
        problem: {
          code: REASSESSMENT_ERROR_CODES.REVIEW_RULES_NOT_ACKNOWLEDGED,
        },
      },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects changed legal projection before claiming the plan", async () => {
    const planPayload = {
      ...payload,
      legalImpact,
      executionMode: "INCREMENTAL",
    };
    const stale = new HttpException(
      { problem: { code: REASSESSMENT_ERROR_CODES.LEGAL_PROJECTION_CHANGED } },
      409,
    );
    const h = harness({
      planPayload,
      planDigest: digestOf(planPayload),
      assertProjection: () => Promise.reject(stale),
    });
    await expect(
      confirm(h.service, request({ planDigest: digestOf(planPayload) })),
    ).rejects.toBe(stale);
    expect(h.tx.reassessmentPlan.updateMany).not.toHaveBeenCalled();
    expect(h.reuse.seed).not.toHaveBeenCalled();
    expect(h.audits.submit).not.toHaveBeenCalled();
  });

  describe("pinned code change sets", () => {
    const changeSet = {
      repositoryKey: "backend",
      baseCommit: OLD_SHA,
      targetCommit: NEW_SHA,
      relation: COMMIT_RELATIONS.AHEAD,
      mergeBaseCommit: OLD_SHA,
      addedFiles: [],
      modifiedFiles: ["docs/a.md"],
      deletedFiles: [],
      renamedFiles: [],
      typeChangedFiles: [],
      changedRanges: [],
      unpatchedFiles: [],
      complete: true,
      incompleteReasons: [],
      digest: "sha256:pinned",
    };
    const withCode = (complete: boolean) => ({
      ...payload,
      executionMode: "INCREMENTAL",
      legalImpact,
      codeImpact: {
        policyRevision: "code-impact-v1",
        reuseMode: CODE_REUSE_MODES.SHADOW,
        repositories: [
          {
            repositoryKey: "backend",
            changeSetDigest: "sha256:pinned",
            complete,
            classHistogram: { NON_EXECUTABLE: 1 },
            graphImpactStatus: "NOT_REQUESTED",
            graphImpactDigest: null,
          },
        ],
        newCapabilitySignals: [],
        impactDigest: "sha256:impact",
      },
    });

    it("rejects a plan whose stored change set is missing before claiming it", async () => {
      const planPayload = withCode(true);
      const h = harness({ planPayload, planDigest: digestOf(planPayload) });
      await expect(
        confirm(h.service, request({ planDigest: digestOf(planPayload) })),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          problem: { code: REASSESSMENT_ERROR_CODES.CODE_PROJECTION_CHANGED },
        },
      });
      expect(h.tx.repositoryChangeSet.findUnique).toHaveBeenCalledWith({
        where: { digest: "sha256:pinned" },
        select: { digest: true, complete: true, payload: true },
      });
      expect(h.tx.reassessmentPlan.updateMany).not.toHaveBeenCalled();
    });

    it("rejects a plan whose stored change set was modified", async () => {
      const planPayload = withCode(true);
      const h = harness({
        planPayload,
        planDigest: digestOf(planPayload),
        storedChangeSet: {
          digest: "sha256:pinned",
          complete: true,
          payload: { ...changeSet, modifiedFiles: [], digest: "sha256:other" },
        },
      });
      await expect(
        confirm(h.service, request({ planDigest: digestOf(planPayload) })),
      ).rejects.toMatchObject({
        status: 409,
        response: {
          problem: { code: REASSESSMENT_ERROR_CODES.CODE_PROJECTION_CHANGED },
        },
      });
      expect(h.tx.reassessmentPlan.updateMany).not.toHaveBeenCalled();
    });

    describe("with a graph-narrowed plan (Stage B)", () => {
      const pinnedGraph = `sha256:${"9".repeat(64)}`;
      const withGraph = () => {
        const base = withCode(true);
        return {
          ...base,
          codeImpact: {
            ...base.codeImpact,
            repositories: base.codeImpact.repositories.map((repository) => ({
              ...repository,
              graphImpactStatus: "RESOLVED",
              graphImpactDigest: pinnedGraph,
            })),
          },
        };
      };
      const analysis = (resultDigest: string) => ({
        id: "11111111-1111-4111-8111-111111111111",
        repositoryKey: "backend",
        status: "RESOLVED",
        resultDigest,
        result: {
          status: "RESOLVED",
          affectedFiles: [],
          unresolvedFiles: [],
          truncated: false,
          digest: resultDigest,
          failureCode: null,
        },
      });
      const stored = {
        digest: "sha256:pinned",
        complete: true,
        payload: changeSet,
      };

      it("rejects with 409 before claiming the plan when the stored graph digest drifted", async () => {
        const planPayload = withGraph();
        const h = harness({
          planPayload,
          planDigest: digestOf(planPayload),
          storedChangeSet: stored,
          storedAnalysis: analysis(`sha256:${"8".repeat(64)}`),
        });
        await expect(
          confirm(h.service, request({ planDigest: digestOf(planPayload) })),
        ).rejects.toMatchObject({
          status: 409,
          response: {
            problem: {
              code: REASSESSMENT_ERROR_CODES.CODE_PROJECTION_CHANGED,
              status: 409,
            },
          },
        });
        expect(h.tx.codeImpactAnalysis.findUnique).toHaveBeenCalledWith({
          where: {
            ownerId_repositoryKey_baseCommit_targetCommit_changeSetDigest: {
              ownerId: OWNER,
              repositoryKey: "backend",
              baseCommit: OLD_SHA,
              targetCommit: NEW_SHA,
              changeSetDigest: "sha256:pinned",
            },
          },
        });
        expect(h.tx.reassessmentPlan.updateMany).not.toHaveBeenCalled();
      });

      it("proceeds when the stored graph analysis is the pinned one", async () => {
        const planPayload = withGraph();
        const h = harness({
          planPayload,
          planDigest: digestOf(planPayload),
          storedChangeSet: stored,
          storedAnalysis: analysis(pinnedGraph),
        });
        await confirm(
          h.service,
          request({ planDigest: digestOf(planPayload) }),
        );
        expect(h.tx.reassessmentPlan.updateMany).toHaveBeenCalledTimes(1);
      });
    });

    it("proceeds with an unchanged stored change set and never demands one for an incomplete set", async () => {
      for (const [complete, stored] of [
        [true, { digest: "sha256:pinned", complete: true, payload: changeSet }],
        [false, null],
      ] as const) {
        const planPayload = withCode(complete);
        const h = harness({
          planPayload,
          planDigest: digestOf(planPayload),
          storedChangeSet: stored,
        });
        await confirm(
          h.service,
          request({ planDigest: digestOf(planPayload) }),
        );
        expect(h.tx.reassessmentPlan.updateMany).toHaveBeenCalledTimes(1);
      }
    });
  });

  it("hides an unknown or foreign plan behind PLAN_NOT_FOUND", async () => {
    const { service, prisma } = harness({ planFound: false });
    await expect(confirm(service)).rejects.toMatchObject({
      response: { problem: { code: REASSESSMENT_ERROR_CODES.PLAN_NOT_FOUND } },
    });
    expect(prisma.reassessmentPlan.findFirst).toHaveBeenCalledWith({
      where: { id: PLAN_ID, baseAssessmentId: BASE_ID, ownerId: OWNER },
    });
  });

  it("rejects a digest that differs from the plan or from its own payload", async () => {
    const wrongRequest = harness();
    await expect(
      confirm(wrongRequest.service, request({ planDigest: digestOf("other") })),
    ).rejects.toMatchObject({
      response: {
        problem: { code: REASSESSMENT_ERROR_CODES.PLAN_DIGEST_MISMATCH },
      },
    });
    const tampered = harness({
      planPayload: { ...payload, ruleSetVersionId: RS_OLD },
    });
    await expect(confirm(tampered.service)).rejects.toMatchObject({
      response: {
        problem: { code: REASSESSMENT_ERROR_CODES.PLAN_DIGEST_MISMATCH },
      },
    });
  });

  it("rejects an expired plan and a plan consumed under another key", async () => {
    const expired = harness({ expiresAt: new Date(NOW.getTime() - 1) });
    await expect(confirm(expired.service)).rejects.toMatchObject({
      response: { problem: { code: REASSESSMENT_ERROR_CODES.PLAN_EXPIRED } },
    });
    const consumed = harness({
      planStatus: REASSESSMENT_PLAN_STATUSES.CONSUMED,
    });
    await expect(confirm(consumed.service)).rejects.toMatchObject({
      response: {
        problem: { code: REASSESSMENT_ERROR_CODES.IDEMPOTENCY_CONFLICT },
      },
    });
  });

  it("requires every unmapped rule to be acknowledged before anything is created", async () => {
    const withUnmapped = {
      ...payload,
      unmappedRules: [
        { assessmentRuleId: "RETIRED", assessmentRuleVersion: "1" },
      ],
    };
    const { service, prisma } = harness({
      planPayload: withUnmapped,
      planDigest: digestOf(withUnmapped),
    });
    await expect(
      confirm(service, request({ planDigest: digestOf(withUnmapped) })),
    ).rejects.toMatchObject({
      status: 422,
      response: {
        problem: {
          code: REASSESSMENT_ERROR_CODES.UNMAPPED_RULES_NOT_ACKNOWLEDGED,
        },
      },
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    const acknowledged = harness({
      planPayload: withUnmapped,
      planDigest: digestOf(withUnmapped),
    });
    await expect(
      confirm(
        acknowledged.service,
        request({
          planDigest: digestOf(withUnmapped),
          acknowledgedUnmappedRuleIds: ["RETIRED"],
        }),
      ),
    ).resolves.toMatchObject({ status: REASSESSMENT_STATUSES.AUDIT_SUBMITTED });
  });
});

describe("ReassessmentConfirmService creation", () => {
  it("re-verifies each plan commit by sha and creates nothing when one is gone", async () => {
    const failure = new HttpException(
      { problem: { code: REASSESSMENT_ERROR_CODES.REVISION_NOT_RESOLVABLE } },
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
    const { service, prisma, revisions } = harness({ revisionError: failure });
    await expect(confirm(service)).rejects.toBe(failure);
    expect(revisions.resolveForReassessment).toHaveBeenCalledWith({
      actorId: OWNER,
      assessmentId: BASE_ID,
      connectionId: "conn-base",
      selector: { commitSha: NEW_SHA },
      correlationId: "cid",
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("creates the assessment, clones the connection, pins the plan commit and starts the audit", async () => {
    const h = harness();
    await expect(confirm(h.service)).resolves.toMatchObject({
      status: REASSESSMENT_STATUSES.AUDIT_SUBMITTED,
      targetAssessmentId: "target-1",
      failureCode: null,
    });
    expect(h.assessments.saveInTx).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Checkout audit - v2",
      }),
      h.tx,
    );
    expect(h.order).toEqual([
      "saveAssessment",
      "initialize",
      "createCase",
      "preparing",
      "prepare",
    ]);
    expect(h.runtimePreparation.createCaseInTx).toHaveBeenCalledWith(
      h.tx,
      expect.any(String),
      {
        requestedRuleSetVersionId: RS_NEW,
        purpose: RULE_SET_ADMISSION_PURPOSES.LEGAL_REASSESSMENT,
        correlationId: "cid",
      },
    );
    const clone = h.tx.repositoryConnection.create.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(clone.data).toMatchObject({
      userId: OWNER,
      providerCredentialId: "cred-1",
      repositoryId: "42",
      installationId: null,
    });
    expect(clone.data.assessmentId).not.toBe(BASE_ID);
    const snapshot = h.tx.repositorySnapshot.create.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(snapshot.data).toMatchObject({
      commitSha: NEW_SHA,
      branch: "develop",
      ref: null,
      status: "READY",
      actorId: OWNER,
    });
    expect(snapshot.data.assessmentId).toBe(clone.data.assessmentId);
    expect(snapshot.data.connectionId).toBe(clone.data.id);
    const lineage = h.tx.assessmentReassessment.create.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(lineage.data).toMatchObject({
      baseAssessmentId: BASE_ID,
      planId: PLAN_ID,
      planDigest: PLAN_DIGEST,
      baseRuleSetVersionId: RS_OLD,
      targetRuleSetVersionId: RS_NEW,
      idempotencyKey: KEY,
      status: REASSESSMENT_STATUSES.PREPARING,
      historicalLegalBasis: false,
    });
    expect(
      h.prisma.assessmentReassessment.findUniqueOrThrow,
    ).toHaveBeenCalled();
    expect(h.auditWriter.writeInTx).toHaveBeenCalledTimes(2);
    expect(h.outbox.enqueue).toHaveBeenCalledTimes(1);
  });

  it("stores earlier business answers as inert hints bound to the reassessment and never as facts", async () => {
    const withContext = {
      ...payload,
      businessContextMode: "CONFIRM_PREVIOUS" as const,
      contextCandidates: [
        {
          baseFactId: "66666666-6666-4666-8666-666666666666",
          kind: "USE_CASE" as const,
          statement: "We rank applicants with a model.",
          useCaseId: "uc-1",
          question: "What does the system decide?",
        },
      ],
    };
    const h = harness({
      planPayload: withContext,
      planDigest: digestOf(withContext),
    });
    await confirm(h.service, request({ planDigest: digestOf(withContext) }));
    const call = h.tx.assessmentReassessmentContextCandidate.createMany.mock
      .calls[0][0] as { data: Array<Record<string, unknown>> };
    expect(call.data).toEqual([
      expect.objectContaining({
        baseFactId: "66666666-6666-4666-8666-666666666666",
        kind: "USE_CASE",
        statement: "We rank applicants with a model.",
        useCaseId: "uc-1",
        question: "What does the system decide?",
        targetAssessmentId: expect.any(String),
      }),
    ]);
    // Hints are written before activation but no fact table is touched by this service.
    expect(h.txCalls.map(([name]) => name)).not.toContain("createFact");
  });

  it("writes no hints when business facts are collected again", async () => {
    const h = harness();
    await confirm(h.service);
    expect(
      h.tx.assessmentReassessmentContextCandidate.createMany,
    ).not.toHaveBeenCalled();
  });

  it("only ever writes new rows: the base assessment is read, locked and nothing else", async () => {
    const h = harness();
    await confirm(h.service);
    const touched = h.txCalls.map(([name]) => name);
    expect(touched).toEqual([
      "lock",
      "claimPlan",
      "cloneConnection",
      "createSnapshot",
      "createLineage",
      "lineageReady",
      "lineageUpdate",
    ]);
    expect(
      (
        h.tx.repositoryConnection.create.mock.calls[0][0] as {
          data: { assessmentId: string };
        }
      ).data.assessmentId,
    ).not.toBe(BASE_ID);
  });

  it("fails closed when the base connection is no longer active and owned", async () => {
    const { service, assessments } = harness({ baseConnections: [] });
    await expect(confirm(service)).rejects.toMatchObject({
      response: {
        problem: { code: REASSESSMENT_ERROR_CODES.REPOSITORY_ACCESS_LOST },
      },
    });
    expect(assessments.saveInTx).not.toHaveBeenCalled();
  });

  it("rejects with payment required before creating an assessment when the wallet is empty", async () => {
    const { service, assessments } = harness({ wallet: null });
    await expect(confirm(service)).rejects.toMatchObject({ status: 402 });
    expect(assessments.saveInTx).not.toHaveBeenCalled();
  });

  it("resolves a lost plan claim as a conflict", async () => {
    const { service, assessments } = harness({ claimCount: 0 });
    await expect(confirm(service)).rejects.toMatchObject({
      response: {
        problem: { code: REASSESSMENT_ERROR_CODES.IDEMPOTENCY_CONFLICT },
      },
    });
    expect(assessments.saveInTx).not.toHaveBeenCalled();
  });

  it("converges a unique-key race to the winner's result", async () => {
    const h = harness();
    const winner: Lineage = {
      id: "lineage-1",
      planId: PLAN_ID,
      planDigest: PLAN_DIGEST,
      status: REASSESSMENT_STATUSES.AUDIT_SUBMITTED,
      targetAssessmentId: "target-1",
      failureCode: null,
    };
    h.prisma.assessmentReassessment.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(winner);
    h.prisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("dup", {
        code: "P2002",
        clientVersion: "test",
      }) as never,
    );
    await expect(confirm(h.service)).resolves.toMatchObject({
      reassessmentId: "lineage-1",
      status: REASSESSMENT_STATUSES.AUDIT_SUBMITTED,
    });
  });
});

describe("ReassessmentConfirmService audit start", () => {
  it("seeds an incremental target before atomically guarding and submitting its audit", async () => {
    const planPayload = {
      ...payload,
      legalImpact,
      executionMode: "INCREMENTAL",
    };
    const h = harness({ planPayload, planDigest: digestOf(planPayload) });
    await confirm(h.service, request({ planDigest: digestOf(planPayload) }));
    expect(h.reuse.seed.mock.invocationCallOrder[0]).toBeLessThan(
      h.audits.submit.mock.invocationCallOrder[0],
    );
    expect(h.audits.submit.mock.calls[0][4]).toEqual({
      legalEvaluationDate: payload.legalEvaluationDate,
      expectedLegalProjectionDigest: legalImpact.legalProjectionDigest,
    });
  });

  it("records the shadow verdicts of an incremental target after the plan is accepted and before seeding and the audit", async () => {
    const planPayload = {
      ...payload,
      legalImpact,
      executionMode: "INCREMENTAL",
    };
    const h = harness({
      planPayload,
      planDigest: digestOf(planPayload),
      shadow: true,
    });
    await confirm(h.service, request({ planDigest: digestOf(planPayload) }));
    expect(h.shadow.recordWouldReuse).toHaveBeenCalledTimes(1);
    expect(h.shadow.recordWouldReuse).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: OWNER, correlationId: "cid" }),
    );
    const shadowAt = h.shadow.recordWouldReuse.mock.invocationCallOrder[0];
    expect(shadowAt).toBeLessThan(h.reuse.seed.mock.invocationCallOrder[0]);
    expect(shadowAt).toBeLessThan(h.audits.submit.mock.invocationCallOrder[0]);
    // The shadow call comes after the target was created and the plan consumed.
    expect(h.order.indexOf("prepare")).toBeLessThan(h.order.indexOf("shadow"));
  });

  it("records no shadow verdicts for a full execution", async () => {
    const h = harness({ shadow: true });
    await confirm(h.service);
    expect(h.shadow.recordWouldReuse).not.toHaveBeenCalled();
    expect(h.reuse.seed).not.toHaveBeenCalled();
  });

  it("still seeds and submits when no shadow gate is installed", async () => {
    const planPayload = {
      ...payload,
      legalImpact,
      executionMode: "INCREMENTAL",
    };
    const h = harness({ planPayload, planDigest: digestOf(planPayload) });
    await confirm(h.service, request({ planDigest: digestOf(planPayload) }));
    expect(h.reuse.seed).toHaveBeenCalledTimes(1);
    expect(h.audits.submit).toHaveBeenCalledTimes(1);
  });

  it("recovers an already-admitted audit if a concurrent replay detects legal drift", async () => {
    const planPayload = {
      ...payload,
      legalImpact,
      executionMode: "INCREMENTAL",
    };
    const stale = new HttpException(
      { problem: { code: REASSESSMENT_ERROR_CODES.LEGAL_PROJECTION_CHANGED } },
      409,
    );
    const h = harness({
      planPayload,
      planDigest: digestOf(planPayload),
      auditAlreadyCommitted: true,
      seed: () => Promise.reject(stale),
    });
    await expect(
      confirm(h.service, request({ planDigest: digestOf(planPayload) })),
    ).resolves.toMatchObject({
      status: REASSESSMENT_STATUSES.AUDIT_SUBMITTED,
      failureCode: null,
    });
    expect(h.audits.submit).not.toHaveBeenCalled();
  });

  it("submits the frozen scope with a deterministic key and the new assessment's own pins", async () => {
    const h = harness();
    await confirm(h.service);
    const lineageId =
      h.prisma.assessmentReassessment.findUniqueOrThrow.mock.calls[0][0].where
        .id;
    expect(h.audits.submit).toHaveBeenCalledWith(
      "target-1",
      OWNER,
      "cid",
      {
        idempotencyKey: deterministicUuid(`reassessment:${lineageId}`),
        expectedAuditRevision: 0,
        ruleSetVersionId: RS_NEW,
        ruleSetDigest: "digest-new",
        repositorySnapshotId: "snap-target",
        repositoryCommit: NEW_SHA,
        repositorySetDigest: `sha256:${"e".repeat(64)}`,
        scopeMode: RULE_AUDIT_SCOPE_MODES.SELECTED_RULES,
        rules: payload.selectedRules,
      },
      {
        legalEvaluationDate: payload.legalEvaluationDate,
      },
    );
  });

  it("sends no rule list for a full-catalog scope", async () => {
    const full = {
      ...payload,
      scopeMode: RULE_AUDIT_SCOPE_MODES.FULL_RULE_SET,
      selectedRules: [{ assessmentRuleId: "R1", assessmentRuleVersion: "2" }],
    };
    const h = harness({ planPayload: full, planDigest: digestOf(full) });
    h.prisma.assessmentReassessment.findUniqueOrThrow.mockImplementation(
      (arg: { where: { id: string } }) =>
        Promise.resolve({
          id: arg.where.id,
          status: REASSESSMENT_STATUSES.READY_FOR_AUDIT,
          deferAudit: false,
          failureCode: null,
          targetAssessmentId: "target-1",
          baseRuleSetVersionId: RS_OLD,
          targetRuleSetVersionId: RS_NEW,
          plan: { payload: full },
          targetRuleSet: { ruleSetDigest: "digest-new" },
        }),
    );
    await confirm(h.service, request({ planDigest: digestOf(full) }));
    expect(
      (h.audits.submit.mock.calls[0][3] as { rules: unknown[] }).rules,
    ).toEqual([]);
  });

  it("keeps READY_FOR_AUDIT and rethrows a transient failure so the same confirm can resume", async () => {
    const paymentRequired = new HttpException({}, HttpStatus.PAYMENT_REQUIRED);
    const h = harness({ submit: () => Promise.reject(paymentRequired) });
    await expect(confirm(h.service)).rejects.toBe(paymentRequired);
    expect(h.txCalls.filter(([name]) => name === "lineageUpdate")).toHaveLength(
      0,
    );
  });

  it("marks the reassessment FAILED with the problem code on a permanent failure", async () => {
    const permanent = new HttpException(
      {
        problem: {
          code: ASSESSMENT_DOMAIN_ERROR_CODES.DECISION_REVISION_STALE,
        },
      },
      HttpStatus.CONFLICT,
    );
    const h = harness({ submit: () => Promise.reject(permanent) });
    await expect(confirm(h.service)).resolves.toMatchObject({
      status: REASSESSMENT_STATUSES.FAILED,
      failureCode: ASSESSMENT_DOMAIN_ERROR_CODES.DECISION_REVISION_STALE,
    });
    expect(h.prisma.assessmentReassessment.update).toHaveBeenCalledWith({
      where: { id: expect.any(String), baseAssessment: { ownerId: OWNER } },
      data: {
        status: REASSESSMENT_STATUSES.FAILED,
        failureCode: ASSESSMENT_DOMAIN_ERROR_CODES.DECISION_REVISION_STALE,
      },
    });
  });
});

describe("ReassessmentConfirmService deferred audit", () => {
  it("[RED][ASM-DEFER-01] carries over valid decisions without submitting the audit or requiring wallet balance", async () => {
    const planPayload = {
      ...payload,
      legalImpact,
      executionMode: "INCREMENTAL",
    };
    const h = harness({
      planPayload,
      planDigest: digestOf(planPayload),
      wallet: { availableCredits: 0n },
    });

    const outcome = await confirm(
      h.service,
      request({
        planDigest: digestOf(planPayload),
        runTiming: "DEFERRED",
      }),
    );

    expect(outcome).toEqual({
      reassessmentId: expect.any(String),
      targetAssessmentId: "target-1",
      status: REASSESSMENT_STATUSES.READY_FOR_AUDIT,
      failureCode: null,
    });
    expect(h.reuse.seed).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerId: OWNER,
        enforceCodeReuse: true,
      }),
    );
    expect(h.audits.submit).not.toHaveBeenCalled();
  });

  it("runDeferredAudit submits only unresolved affected rules and skips already-reused ones", async () => {
    const twoRulesPayload = {
      ...payload,
      selectedRules: [
        { assessmentRuleId: "R-REUSED", assessmentRuleVersion: "1" },
        { assessmentRuleId: "R-AFFECTED", assessmentRuleVersion: "1" },
      ],
    };
    const h = harness({
      planPayload: twoRulesPayload,
      planDigest: digestOf(twoRulesPayload),
      deferAudit: true,
    });
    h.prisma.assessmentDecisionCoverage.findMany.mockResolvedValue([
      { assessmentRuleId: "R-REUSED" } as never,
    ]);

    const outcome = await h.service.runDeferredAudit({
      targetAssessmentId: "target-1",
      ownerId: OWNER,
      correlationId: "cid",
    });

    expect(outcome.status).toBe(REASSESSMENT_STATUSES.AUDIT_SUBMITTED);
    expect(h.audits.submit).toHaveBeenCalledWith(
      "target-1",
      OWNER,
      "cid",
      expect.objectContaining({
        scopeMode: RULE_AUDIT_SCOPE_MODES.SELECTED_RULES,
        rules: [{ assessmentRuleId: "R-AFFECTED", assessmentRuleVersion: "1" }],
      }),
      expect.any(Object),
    );
  });
});

describe("ReassessmentConfirmService replay", () => {
  const existing = (overrides: Partial<Lineage> = {}): Lineage => ({
    id: "lineage-1",
    planId: PLAN_ID,
    planDigest: PLAN_DIGEST,
    status: REASSESSMENT_STATUSES.READY_FOR_AUDIT,
    targetAssessmentId: "target-1",
    failureCode: null,
    ...overrides,
  });

  it("returns the earlier outcome without creating another assessment", async () => {
    const h = harness({
      existing: existing({ status: REASSESSMENT_STATUSES.AUDIT_SUBMITTED }),
    });
    await expect(confirm(h.service)).resolves.toEqual({
      reassessmentId: "lineage-1",
      targetAssessmentId: "target-1",
      status: REASSESSMENT_STATUSES.AUDIT_SUBMITTED,
      failureCode: null,
    });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    expect(h.audits.submit).not.toHaveBeenCalled();
  });

  it("resumes an unstarted audit when the earlier confirm stopped after preparation", async () => {
    const h = harness({ existing: existing() });
    await expect(confirm(h.service)).resolves.toMatchObject({
      status: REASSESSMENT_STATUSES.AUDIT_SUBMITTED,
    });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    expect(h.audits.submit).toHaveBeenCalledTimes(1);
  });

  it("rejects the same key with a different plan", async () => {
    const h = harness({
      existing: existing({ planDigest: digestOf("another") }),
    });
    await expect(confirm(h.service)).rejects.toMatchObject({
      response: {
        problem: { code: REASSESSMENT_ERROR_CODES.IDEMPOTENCY_CONFLICT },
      },
    });
  });

  it("reports a recorded failure instead of retrying it", async () => {
    const h = harness({
      existing: existing({
        status: REASSESSMENT_STATUSES.FAILED,
        failureCode: "SOME_CODE",
      }),
    });
    await expect(confirm(h.service)).resolves.toMatchObject({
      status: REASSESSMENT_STATUSES.FAILED,
      failureCode: "SOME_CODE",
    });
    expect(h.audits.submit).not.toHaveBeenCalled();
  });
});
