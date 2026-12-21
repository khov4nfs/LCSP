import { randomUUID } from "node:crypto";

import { describe, expect, it, jest } from "@jest/globals";
import {
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  ASSESSMENT_EVENT_ACTOR_TYPES,
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  RULE_DECISION_CRITERION_OUTCOMES,
  RULE_DECISION_REFERENCE_TYPES,
  assessmentEventSchema,
  ruleDecisionSchema,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_ARTIFACT_KINDS,
  ASSESSMENT_DECISION_SCOPE,
  ASSESSMENT_EVIDENCE_TYPES,
} from "@lcsp/contracts/assessment-domain";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import { ArtifactLifecycleState, AssessmentArtifactKind } from "@prisma/client";

import type { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import {
  buildChunkedManifest,
  type ArtifactStorageService,
} from "../../../../../platform/storage/artifact-storage.service.js";
import type { AssessmentCompletionGate } from "../../services/assessment-completion-gate.service.js";
import type { AssessmentEventAppender } from "../../services/assessment-event-appender.service.js";
import { GenerateAssessmentFinalReportCommand } from "./generate-assessment-final-report.command.js";
import { GenerateAssessmentFinalReportHandler } from "./generate-assessment-final-report.handler.js";

const IMMUTABLE_ARTIFACT_FIELDS = [
  "ruleSetVersionId",
  "repositorySnapshotId",
  "repositoryCommit",
  "repositorySetDigest",
  "caseRevision",
  "schemaVersion",
  "contentSha256",
  "sizeBytes",
  "storageRef",
  "kind",
  "reportRequestDigest",
] as const;

type ArtifactRecord = {
  artifactId: string;
  assessmentId: string;
  kind: AssessmentArtifactKind;
  lifecycleState: ArtifactLifecycleState;
  activatedAt: Date | null;
  ruleSetVersionId: string;
  repositorySnapshotId: string;
  repositoryCommit: string;
  repositorySetDigest: string | null;
  caseRevision: number;
  schemaVersion: string;
  reportRequestDigest: string | null;
  contentSha256: string | null;
  sizeBytes: number | null;
  storageRef: string | null;
};

function prismaCheckViolation(message: string): Error {
  return Object.assign(new Error(message), {
    code: "P2039",
    meta: {
      modelName: "AssessmentArtifact",
      driverAdapterError: {
        cause: { code: "23514", message },
      },
    },
  });
}

function assertTriggerInsert(data: ArtifactRecord): void {
  // Mirrors PostgreSQL trigger lcsp_assessment_artifact_guard() BEFORE INSERT.
  if (data.lifecycleState !== ArtifactLifecycleState.BUILDING) {
    throw prismaCheckViolation("artifacts start BUILDING");
  }
}

function assertTriggerUpdate(
  existing: ArtifactRecord,
  next: ArtifactRecord,
): void {
  // Mirrors PostgreSQL trigger lcsp_assessment_artifact_guard() BEFORE UPDATE.
  if (existing.lifecycleState !== next.lifecycleState) {
    const allowed =
      (existing.lifecycleState === ArtifactLifecycleState.BUILDING &&
        (next.lifecycleState === ArtifactLifecycleState.ACTIVE ||
          next.lifecycleState === ArtifactLifecycleState.INVALID)) ||
      (existing.lifecycleState === ArtifactLifecycleState.ACTIVE &&
        (next.lifecycleState === ArtifactLifecycleState.SUPERSEDED ||
          next.lifecycleState === ArtifactLifecycleState.INVALID)) ||
      (existing.lifecycleState === ArtifactLifecycleState.SUPERSEDED &&
        (next.lifecycleState === ArtifactLifecycleState.ACTIVE ||
          next.lifecycleState === ArtifactLifecycleState.INVALID));
    if (!allowed) {
      throw prismaCheckViolation(
        `illegal artifact lifecycle transition ${existing.lifecycleState} -> ${next.lifecycleState}`,
      );
    }
  }
  if (existing.lifecycleState !== ArtifactLifecycleState.BUILDING) {
    for (const field of IMMUTABLE_ARTIFACT_FIELDS) {
      if (existing[field] !== next[field]) {
        throw prismaCheckViolation("a published artifact is immutable");
      }
    }
  }
}

function buildTestHarness(
  options: {
    initialArtifact?: ArtifactRecord | null;
    evidenceId?: string;
    decisionOverrides?: Record<string, unknown>;
  } = {},
) {
  const assessmentId = randomUUID();
  const ownerId = randomUUID();
  const ruleSetId = randomUUID();
  const snapshotId = randomUUID();
  const legalSourceId = randomUUID();
  const evidenceId = options.evidenceId ?? randomUUID();
  const commitSha = "a".repeat(40);

  const decision = ruleDecisionSchema.parse({
    assessmentRuleId: "ER-1",
    assessmentRuleVersion: "v1",
    scopeId: ASSESSMENT_DECISION_SCOPE,
    ruleSetVersionId: ruleSetId,
    repositorySnapshotId: snapshotId,
    repositoryCommit: commitSha,
    caseRevision: 1,
    legalContextRefs: [{ legalContextId: "LR-1" }],
    applicability: RULE_DECISION_APPLICABILITIES.APPLICABLE,
    rationale: "The accepted evidence supports this outcome.",
    references: [
      {
        type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
        evidenceId,
      },
    ],
    criteria: [
      {
        criterionId: "C-1",
        outcome: RULE_DECISION_CRITERION_OUTCOMES.MET,
        rationale: "The cited evidence supports the criterion.",
        references: [
          {
            type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
            evidenceId,
          },
        ],
      },
    ],
    compliance: RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT,
    ...options.decisionOverrides,
  });

  const snapshot = {
    riskAssessmentPhase: null,
    caseRevision: 1,
    pins: {
      ruleSetVersionId: ruleSetId,
      repositorySnapshotId: snapshotId,
      repositoryScanJobId: "scan-1",
      repositoryCommit: commitSha,
    },
    decisions: [{ decisionId: randomUUID(), decisionRevision: 1, decision }],
    evidence: [
      {
        evidenceId,
        type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
        contentSha256: `sha256:${"b".repeat(64)}`,
        repositoryCommit: commitSha,
        source: { path: "src/retention.py", startLine: 3, endLine: 9 },
      },
    ],
    facts: [],
    legalProvenance: {},
  };

  const sourceChunk = {
    id: "chunk-1",
    legalSourceVersionId: legalSourceId,
    documentId: "DOC-1",
    locator: "article-1",
    contentSha256: `sha256:${"c".repeat(64)}`,
    legalStatus: "ACTIVE",
  };

  let persistedArtifact: ArtifactRecord | null = options.initialArtifact
    ? { ...options.initialArtifact, assessmentId }
    : null;

  const findArtifact = (where: Record<string, unknown>) => {
    if (!persistedArtifact) return null;
    if (
      typeof where.artifactId === "string" &&
      persistedArtifact.artifactId !== where.artifactId
    ) {
      return null;
    }
    const compound = where.assessmentId_kind as
      { assessmentId: string; kind: AssessmentArtifactKind } | undefined;
    if (
      compound &&
      (persistedArtifact.assessmentId !== compound.assessmentId ||
        persistedArtifact.kind !== compound.kind)
    ) {
      return null;
    }
    return { ...persistedArtifact };
  };

  const tx = {
    $queryRaw: jest.fn(() => Promise.resolve([])),
    assessment: {
      findUnique: jest.fn(() => Promise.resolve({ id: assessmentId, ownerId })),
    },
    assessmentCase: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          caseRevision: 1,
          repositorySetDigest: null,
          assessment: { ownerId },
        }),
      ),
    },
    assessmentRule: {
      count: jest.fn(() => Promise.resolve(10)),
      findMany: jest.fn(() =>
        Promise.resolve([
          {
            assessmentRuleId: "ER-1",
            assessmentRuleVersion: "v1",
            concept: "Retention",
            legalIntent: "Records are retained.",
            applicabilityGuidance: "Applies to the system.",
            criteria: [{ criterionId: "C-1", statement: "Retention exists." }],
            contract: {
              sourceChunkIds: [sourceChunk.id],
              criteria: [
                { criterionId: "C-1", statement: "Retention exists." },
              ],
            },
            legalRequirementLinks: [
              {
                legalRequirementRowId: "req-1",
                legalRequirement: {
                  legalRequirementId: "LR-1",
                  title: "Retention requirement",
                  applicabilityConditions: ["The system stores records."],
                  qualifiers: [],
                  exceptions: [],
                  ordinal: 0,
                  provenance: [
                    {
                      documentId: sourceChunk.documentId,
                      locator: sourceChunk.locator,
                      contentSha256: sourceChunk.contentSha256,
                    },
                  ],
                },
              },
            ],
          },
        ]),
      ),
    },
    legalRequirement: {
      findMany: jest.fn(() =>
        Promise.resolve([
          {
            id: "req-1",
            legalRequirementId: "LR-1",
            title: "Retention requirement",
            proposition: "Records are retained.",
            applicabilityConditions: ["The system stores records."],
            qualifiers: [],
            exceptions: [],
            nonRepositoryDuty: false,
            coverageState: "COVERED_BY_ASSESSMENT_RULES",
            provenance: [
              {
                legalSourceVersionId: legalSourceId,
                documentId: sourceChunk.documentId,
                locator: sourceChunk.locator,
                contentSha256: sourceChunk.contentSha256,
              },
            ],
          },
        ]),
      ),
    },
    legalDocumentChunk: {
      findMany: jest.fn(() => Promise.resolve([sourceChunk])),
    },
    complianceRuleSetVersion: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          id: ruleSetId,
          version: "rules-v1",
          ruleSetDigest: "d".repeat(64),
          legalSourceVersion: {
            id: legalSourceId,
            version: "source-v1",
            integrityManifestRef: null,
            documents: [
              {
                documentId: "DOC-1",
                title: "Retention legal document",
              },
            ],
          },
        }),
      ),
    },
    repositorySnapshot: {
      findUnique: jest.fn(() => Promise.resolve({ sourcePathPrefix: null })),
    },
    repositoryScanJob: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          id: "scan-1",
          assessmentId,
          snapshotId,
          status: "COMPLETED",
          blockedReason: null,
        }),
      ),
    },
    assessmentEvidence: {
      findMany: jest.fn(() =>
        Promise.resolve([
          {
            evidenceId,
            type: ASSESSMENT_EVIDENCE_TYPES.REPOSITORY_SOURCE,
            state: "ACCEPTED",
            repositoryCommit: commitSha,
            repositoryKey: null,
            contentSha256: `sha256:${"b".repeat(64)}`,
            payload: { path: "src/retention.py", startLine: 1, endLine: 2 },
          },
        ]),
      ),
    },
    assessmentCaseFact: { findMany: jest.fn(() => Promise.resolve([])) },
    assessmentRuntime: {
      findUnique: jest.fn(() =>
        Promise.resolve({ currentExecutionId: randomUUID() }),
      ),
    },
    assessmentArtifact: {
      findUnique: jest.fn((args: { where: Record<string, unknown> }) =>
        Promise.resolve(findArtifact(args.where)),
      ),
      create: jest.fn((args: { data: ArtifactRecord }) => {
        if (
          persistedArtifact &&
          persistedArtifact.assessmentId === args.data.assessmentId &&
          persistedArtifact.kind === args.data.kind
        ) {
          return Promise.reject(
            Object.assign(new Error("Unique constraint failed"), {
              code: "P2002",
            }),
          );
        }
        const record: ArtifactRecord = {
          ...args.data,
          activatedAt: args.data.activatedAt ?? null,
          repositorySetDigest: args.data.repositorySetDigest ?? null,
          reportRequestDigest: args.data.reportRequestDigest ?? null,
          contentSha256: args.data.contentSha256 ?? null,
          sizeBytes: args.data.sizeBytes ?? null,
          storageRef: args.data.storageRef ?? null,
        };
        assertTriggerInsert(record);
        persistedArtifact = record;
        return Promise.resolve({ ...persistedArtifact });
      }),
      update: jest.fn(
        (args: {
          where: Record<string, unknown>;
          data: Partial<ArtifactRecord>;
        }) => {
          const existing = findArtifact(args.where);
          if (!existing) {
            return Promise.reject(new Error("Artifact not found"));
          }
          const next: ArtifactRecord = { ...existing, ...args.data };
          assertTriggerUpdate(existing, next);
          persistedArtifact = next;
          return Promise.resolve({ ...persistedArtifact });
        },
      ),
      delete: jest.fn((args: { where: Record<string, unknown> }) => {
        const existing = findArtifact(args.where);
        if (!existing) {
          return Promise.reject(new Error("Artifact not found"));
        }
        persistedArtifact = null;
        return Promise.resolve(existing);
      }),
      upsert: jest.fn(
        (args: {
          where: Record<string, unknown>;
          create: ArtifactRecord;
          update: Partial<ArtifactRecord>;
        }) => {
          const existing = findArtifact(args.where);
          if (!existing) {
            const record: ArtifactRecord = {
              ...args.create,
              activatedAt: args.create.activatedAt ?? null,
              repositorySetDigest: args.create.repositorySetDigest ?? null,
              reportRequestDigest: args.create.reportRequestDigest ?? null,
              contentSha256: args.create.contentSha256 ?? null,
              sizeBytes: args.create.sizeBytes ?? null,
              storageRef: args.create.storageRef ?? null,
            };
            assertTriggerInsert(record);
            persistedArtifact = record;
            return Promise.resolve({ ...persistedArtifact });
          }
          const next: ArtifactRecord = { ...existing, ...args.update };
          assertTriggerUpdate(existing, next);
          persistedArtifact = next;
          return Promise.resolve({ ...persistedArtifact });
        },
      ),
    },
  };

  const prisma = {
    $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => {
      const snapshotArtifact = persistedArtifact
        ? { ...persistedArtifact }
        : null;
      try {
        return await callback(tx);
      } catch (error) {
        persistedArtifact = snapshotArtifact;
        throw error;
      }
    }),
  } as unknown as PrismaService;

  const writeImmutableArtifact = jest.fn(
    (artifactId: string, content: string) =>
      Promise.resolve(buildChunkedManifest(artifactId, content)),
  );
  const storage = {
    writeImmutableArtifact,
  } as unknown as ArtifactStorageService;

  const gate = {
    inspectInTx: jest.fn(() =>
      Promise.resolve({
        lifecycleState: "ACTIVE",
        blockers: [],
        snapshot,
      }),
    ),
  } as unknown as AssessmentCompletionGate;

  let sequenceCounter = 0;
  const threadId = randomUUID();
  const appendEvent = jest.fn<AssessmentEventAppender["appendInTx"]>(
    (_tx, input) => {
      sequenceCounter += 1;
      const eventId = input.eventId ?? randomUUID();
      // Enforce canonical ARTIFACT_CHANGED transition rules identically to AssessmentEventAppender.
      assessmentEventSchema.parse({
        eventId,
        assessmentId: input.assessmentId,
        threadId,
        sequence: sequenceCounter,
        timestamp: new Date().toISOString(),
        eventType: input.eventType,
        actorType: input.actorType,
        payload: input.payload,
        ...(input.executionId ? { executionId: input.executionId } : {}),
      });
      return Promise.resolve({
        eventId,
        sequence: sequenceCounter,
        threadId,
      });
    },
  );

  const events = {
    appendInTx: appendEvent,
  } as unknown as AssessmentEventAppender;

  const handler = new GenerateAssessmentFinalReportHandler(
    prisma,
    storage,
    gate,
    events,
  );

  return {
    assessmentId,
    ownerId,
    ruleSetId,
    snapshotId,
    commitSha,
    evidenceId,
    handler,
    writeImmutableArtifact,
    tx,
    appendEvent,
    getPersistedArtifact: () => persistedArtifact,
  };
}

describe("GenerateAssessmentFinalReportHandler", () => {
  it("inserts BUILDING before activating FINAL_REPORT so lcsp_assessment_artifact_guard allows creation", async () => {
    const harness = buildTestHarness();

    const result = await harness.handler.execute(
      new GenerateAssessmentFinalReportCommand(
        harness.assessmentId,
        harness.ownerId,
        AUTH_USER_ROLES.customer,
        randomUUID(),
      ),
    );

    expect(result.evaluatedRulesCount).toBe(1);
    expect(result.totalRulesCount).toBe(10);
    expect(result.isPartial).toBe(true);
    expect(harness.getPersistedArtifact()).toMatchObject({
      artifactId: result.artifactId,
      kind: ASSESSMENT_ARTIFACT_KINDS.FINAL_REPORT,
      lifecycleState: ArtifactLifecycleState.ACTIVE,
    });
    expect(harness.appendEvent).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      expect.objectContaining({
        eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.ARTIFACT_CHANGED,
        actorType: ASSESSMENT_EVENT_ACTOR_TYPES.API,
        payload: expect.objectContaining({
          artifactId: result.artifactId,
          fromState: null,
          toState: ArtifactLifecycleState.BUILDING,
        }),
      }),
    );
    expect(harness.appendEvent).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.objectContaining({
        eventType: AGENTIC_ASSESSMENT_EVENT_TYPES.ARTIFACT_CHANGED,
        actorType: ASSESSMENT_EVENT_ACTOR_TYPES.API,
        payload: expect.objectContaining({
          artifactId: result.artifactId,
          fromState: ArtifactLifecycleState.BUILDING,
          toState: ArtifactLifecycleState.ACTIVE,
        }),
      }),
    );
  });

  it("replaces an existing ACTIVE partial FINAL_REPORT cleanly without violating artifact immutability", async () => {
    const priorArtifactId = randomUUID();
    const harness = buildTestHarness({
      initialArtifact: {
        artifactId: priorArtifactId,
        assessmentId: "placeholder",
        kind: AssessmentArtifactKind.FINAL_REPORT,
        lifecycleState: ArtifactLifecycleState.ACTIVE,
        activatedAt: new Date("2026-12-10T00:00:00.000Z"),
        ruleSetVersionId: randomUUID(),
        repositorySnapshotId: randomUUID(),
        repositoryCommit: "b".repeat(40),
        repositorySetDigest: null,
        caseRevision: 0,
        schemaVersion: "ASSESSMENT_FINAL_REPORT_V3",
        reportRequestDigest: "old-digest",
        contentSha256: `sha256:${"0".repeat(64)}`,
        sizeBytes: 128,
        storageRef: "{}",
      },
    });

    const result = await harness.handler.execute(
      new GenerateAssessmentFinalReportCommand(
        harness.assessmentId,
        harness.ownerId,
        AUTH_USER_ROLES.customer,
        randomUUID(),
      ),
    );

    expect(result.artifactId).not.toBe(priorArtifactId);
    expect(harness.getPersistedArtifact()).toMatchObject({
      artifactId: result.artifactId,
      lifecycleState: ArtifactLifecycleState.ACTIVE,
    });
    expect(harness.appendEvent).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      expect.objectContaining({
        payload: expect.objectContaining({
          artifactId: priorArtifactId,
          fromState: ArtifactLifecycleState.ACTIVE,
          toState: ArtifactLifecycleState.SUPERSEDED,
        }),
      }),
    );
    expect(harness.appendEvent).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.objectContaining({
        payload: expect.objectContaining({
          artifactId: result.artifactId,
          fromState: null,
          toState: ArtifactLifecycleState.BUILDING,
        }),
      }),
    );
    expect(harness.appendEvent).toHaveBeenNthCalledWith(
      3,
      expect.anything(),
      expect.objectContaining({
        payload: expect.objectContaining({
          artifactId: result.artifactId,
          fromState: ArtifactLifecycleState.BUILDING,
          toState: ArtifactLifecycleState.ACTIVE,
        }),
      }),
    );
  });

  it("replaces an INVALID FINAL_REPORT cleanly without violating lifecycle transition rules", async () => {
    const priorArtifactId = randomUUID();
    const harness = buildTestHarness({
      initialArtifact: {
        artifactId: priorArtifactId,
        assessmentId: "placeholder",
        kind: AssessmentArtifactKind.FINAL_REPORT,
        lifecycleState: ArtifactLifecycleState.INVALID,
        activatedAt: new Date("2026-12-10T00:00:00.000Z"),
        ruleSetVersionId: randomUUID(),
        repositorySnapshotId: randomUUID(),
        repositoryCommit: "b".repeat(40),
        repositorySetDigest: null,
        caseRevision: 0,
        schemaVersion: "ASSESSMENT_FINAL_REPORT_V3",
        reportRequestDigest: "old-digest",
        contentSha256: `sha256:${"0".repeat(64)}`,
        sizeBytes: 128,
        storageRef: "{}",
      },
    });

    const result = await harness.handler.execute(
      new GenerateAssessmentFinalReportCommand(
        harness.assessmentId,
        harness.ownerId,
        AUTH_USER_ROLES.customer,
        randomUUID(),
      ),
    );

    expect(result.artifactId).not.toBe(priorArtifactId);
    expect(harness.getPersistedArtifact()).toMatchObject({
      artifactId: result.artifactId,
      lifecycleState: ArtifactLifecycleState.ACTIVE,
    });
    expect(harness.appendEvent).toHaveBeenCalledTimes(2);
    expect(harness.appendEvent).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      expect.objectContaining({
        payload: expect.objectContaining({
          artifactId: result.artifactId,
          fromState: null,
          toState: ArtifactLifecycleState.BUILDING,
        }),
      }),
    );
    expect(harness.appendEvent).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.objectContaining({
        payload: expect.objectContaining({
          artifactId: result.artifactId,
          fromState: ArtifactLifecycleState.BUILDING,
          toState: ArtifactLifecycleState.ACTIVE,
        }),
      }),
    );
  });

  // Why: Partial/selected-rule reports bypass submit_final_report, so GenerateAssessmentFinalReportHandler must preserve per-decision recommendations into boundedActionPlan.
  // How: Seed a NON_COMPLIANT decision carrying recommendations and assert the persisted V3 artifact emits them in both ruleDetails and boundedActionPlan.
  it("projects NON_COMPLIANT decision recommendations into boundedActionPlan instead of hardcoding empty arrays", async () => {
    const evidenceId = randomUUID();
    const dimension = {
      level: "MEDIUM" as const,
      rationale: "Unauthenticated route is shipped by default.",
      factIds: [],
      evidenceIds: [evidenceId],
    };
    const harness = buildTestHarness({
      evidenceId,
      decisionOverrides: {
        references: [
          {
            type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
            evidenceId,
          },
        ],
        criteria: [
          {
            criterionId: "C-1",
            outcome: RULE_DECISION_CRITERION_OUTCOMES.NOT_MET,
            rationale: "No authentication check protects /register.",
            references: [
              {
                type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
                evidenceId,
              },
            ],
          },
        ],
        compliance: RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT,
        riskBasis: { impact: dimension, exposure: dimension },
        recommendations: [
          "Require verified bearer authentication on /register and MCP database tools.",
        ],
      },
    });

    await harness.handler.execute(
      new GenerateAssessmentFinalReportCommand(
        harness.assessmentId,
        harness.ownerId,
        AUTH_USER_ROLES.customer,
        randomUUID(),
      ),
    );

    const writtenContent =
      harness.writeImmutableArtifact.mock.calls[0]?.[1] ?? "";
    const parsedReport = JSON.parse(writtenContent) as {
      ruleDetails: Array<{
        narrative: { recommendations: string[] };
      }>;
      boundedActionPlan: {
        totalRecommendations: number;
        items: Array<{
          actionId: string;
          assessmentRuleId: string;
          recommendationIndex: number;
          priority: string;
        }>;
      };
    };

    expect(parsedReport.ruleDetails[0]?.narrative.recommendations).toEqual([
      "Require verified bearer authentication on /register and MCP database tools.",
    ]);
    expect(parsedReport.boundedActionPlan.totalRecommendations).toBe(1);
    expect(parsedReport.boundedActionPlan.items).toEqual([
      {
        actionId: "ER-1#0",
        assessmentRuleId: "ER-1",
        ruleDetailRef: "/ruleDetails/0",
        recommendationIndex: 0,
        priority: "HIGH",
      },
    ]);
  });
});
