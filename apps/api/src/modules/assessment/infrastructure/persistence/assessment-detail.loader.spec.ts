// Keep owner scoping and telemetry-only totals after storage consolidation.
import { MODEL_USAGE_RECORD_KINDS } from "@lcsp/contracts/billing";
import { expect, it, jest } from "@jest/globals";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  ASSESSMENT_AUDIT_MODES,
  ASSESSMENT_FACT_AUTHORITIES,
} from "@lcsp/contracts/assessment-domain";
import { AssessmentDetailLoader } from "./assessment-detail.loader.js";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";

const assessmentId = "22222222-2222-4222-8222-222222222222";
const input = {
  assessmentId,
  sessionUserId: "owner",
  subjectRole: AUTH_USER_ROLES.customer,
  correlationId: "test",
};
function fixture() {
  const row = {
    id: assessmentId,
    name: "Synthetic assessment",
    ownerId: input.sessionUserId,
    lifecycleState: null,
    lifecycleRevision: null,
    blockerReason: null,
    blockerReference: null,
    runtime: null,
    domainCase: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const aggregate = jest.fn<() => Promise<unknown>>().mockResolvedValue({
    _sum: { inputTokens: 200001n, outputTokens: 41n, totalTokens: 200042n },
    _count: {
      id: 201,
      inputTokens: 201,
      outputTokens: 201,
      totalTokens: 201,
    },
  });
  const findUnique = jest
    .fn<(...args: unknown[]) => Promise<typeof row>>()
    .mockResolvedValue(row);
  const findMany = jest
    .fn<(...args: unknown[]) => Promise<(typeof row)[]>>()
    .mockResolvedValue([row]);
  const count = jest
    .fn<(...args: unknown[]) => Promise<number>>()
    .mockResolvedValue(1);
  const tx = {
    assessment: { findUnique, findMany, count },
    complianceRuleSetVersion: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          id: "33333333-3333-4333-8333-333333333333",
          ruleSetKey: "VN_AI_LAW",
          version: "1.0.0",
          versionNumber: 1,
          status: "ACTIVE",
          ruleSetDigest: "sha256:" + "a".repeat(64),
          legalSourceVersion: { version: "2025-01-01" },
          _count: { rules: 1, assessmentRules: 1 },
          rules: [
            {
              assessmentRuleId: "RULE-1",
              assessmentRuleVersion: "1.0.0",
              concept: "Risk management for high-risk AI",
              contentDigest: "sha256:" + "b".repeat(64),
            },
          ],
        }),
      ),
    },
    assessmentRule: {
      findMany: jest.fn(() =>
        Promise.resolve([
          {
            assessmentRuleId: "RULE-1",
            assessmentRuleVersion: "1.0.0",
            concept: "Risk management for high-risk AI",
            contentDigest: "sha256:" + "b".repeat(64),
          },
        ]),
      ),
    },
    modelUsageReceipt: { aggregate },
  };
  const loader = new AssessmentDetailLoader({
    $transaction: (work: (tx: unknown) => unknown) => Promise.resolve(work(tx)),
  } as unknown as PrismaService);
  return {
    loader,
    row,
    aggregate,
    findUnique,
    findMany,
    count,
  };
}
it("returns all invocation totals without depending on bounded event history", async () => {
  const { loader, aggregate } = fixture();
  expect((await loader.load(input)).usage).toEqual({
    invocationCount: 201,
    inputTokens: 200001,
    outputTokens: 41,
    totalTokens: 200042,
    partial: false,
  });
  expect(aggregate.mock.calls[0]).toEqual([
    expect.objectContaining({
      where: {
        recordKind: MODEL_USAGE_RECORD_KINDS.TELEMETRY,
        assessmentId,
        userId: input.sessionUserId,
      },
    }),
  ]);
});
it("omits missing provider counters and marks incomplete totals", async () => {
  const { loader, aggregate } = fixture();
  aggregate.mockResolvedValue({
    _sum: { inputTokens: 5n, outputTokens: null, totalTokens: null },
    _count: { id: 2, inputTokens: 1, outputTokens: 0, totalTokens: 0 },
  });
  expect((await loader.load(input)).usage).toEqual({
    invocationCount: 2,
    inputTokens: 5,
    partial: true,
  });
});
it("does not read usage for a foreign assessment", async () => {
  const { loader, row, aggregate } = fixture();
  row.ownerId = "foreign-owner";
  await expect(loader.load(input)).rejects.toThrow();
  expect(aggregate).not.toHaveBeenCalled();
});

it("[RED][ASM-OWNER-02] scopes the first detail query by assessment and owner", async () => {
  const { loader, findUnique } = fixture();

  await loader.load(input);

  // BOLA prevention belongs in the database predicate itself; a later owner
  // comparison cannot replace an owner-scoped initial read.
  expect(findUnique).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: assessmentId, ownerId: input.sessionUserId },
    }),
  );
});

it("[RED][ASM-ADMIN-01] lists metadata for ADMIN without owner impersonation", async () => {
  const { loader, row, findMany } = fixture();

  const result = await loader.list({
    sessionUserId: "support-admin",
    subjectRole: AUTH_USER_ROLES.admin,
    page: 1,
    pageSize: 20,
    correlationId: "admin-metadata-list",
  });

  // ADMIN is metadata-only, but it must receive the administrative metadata
  // projection rather than a fabricated empty customer-owned collection.
  expect(result).toEqual({
    assessments: [
      {
        assessment_id: assessmentId,
        owner_id: input.sessionUserId,
        name: "Synthetic assessment",
        lifecycle_state: null,
        execution_state: null,
        created_at: row.createdAt.toISOString(),
        updated_at: row.updatedAt.toISOString(),
      },
    ],
    total: 1,
    page: 1,
    page_size: 20,
    correlationId: "admin-metadata-list",
  });
  expect(findMany).toHaveBeenCalledWith({
    where: {},
    select: {
      id: true,
      ownerId: true,
      name: true,
      lifecycleState: true,
      runtime: { select: { executionState: true } },
      createdAt: true,
      updatedAt: true,
    },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    skip: 0,
    take: 20,
  });
});

// Reassessment grouping: each reassessment is a separate Assessment row, so the customer list
// must expose the lineage (root, parent, version) for the UI to nest versions under one assessment.
it("[RED][ASM-VERSIONS-01] projects root, parent and version for reassessment chains", async () => {
  const { loader, row, findMany } = fixture();
  const rootId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const midId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const leafId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const soloId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  // The page deliberately omits the root/mid rows: lineage must come from the edge table,
  // not from whatever happens to be on the current page.
  findMany.mockResolvedValue([
    { ...row, id: leafId },
    { ...row, id: soloId },
  ]);
  const edgeFindMany = jest
    .fn<(...args: unknown[]) => Promise<unknown[]>>()
    .mockResolvedValue([
      {
        baseAssessmentId: rootId,
        targetAssessmentId: midId,
        createdAt: new Date("2026-01-02T00:00:00Z"),
      },
      {
        baseAssessmentId: midId,
        targetAssessmentId: leafId,
        createdAt: new Date("2026-01-03T00:00:00Z"),
      },
    ]);
  const prisma = {
    $transaction: (work: (tx: unknown) => unknown) =>
      Promise.resolve(
        work({
          assessment: { findMany, count: jest.fn(() => Promise.resolve(2)) },
          assessmentReassessment: { findMany: edgeFindMany },
        }),
      ),
  } as unknown as PrismaService;

  const result = await new AssessmentDetailLoader(prisma).list({
    sessionUserId: input.sessionUserId,
    subjectRole: AUTH_USER_ROLES.customer,
    page: 1,
    pageSize: 20,
    correlationId: "versions",
  });

  const items = (result as { assessments: Record<string, unknown>[] })
    .assessments;
  expect(items[0]).toEqual(
    expect.objectContaining({
      assessment_id: leafId,
      root_assessment_id: rootId,
      parent_assessment_id: midId,
      version_number: 3,
    }),
  );
  expect(items[1]).toEqual(
    expect.objectContaining({
      assessment_id: soloId,
      root_assessment_id: soloId,
      parent_assessment_id: null,
      version_number: 1,
    }),
  );
  // BOLA: both ends of every edge must belong to the caller.
  expect(edgeFindMany).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        baseAssessment: { ownerId: input.sessionUserId },
        targetAssessment: { ownerId: input.sessionUserId },
      }),
    }),
  );
});

it("[RED][ASM-ADMIN-02] returns only safe assessment metadata to ADMIN", async () => {
  const { loader, row, findUnique, aggregate } = fixture();

  const result = await loader.load({
    assessmentId,
    sessionUserId: "support-admin",
    subjectRole: AUTH_USER_ROLES.admin,
    correlationId: "admin-metadata-detail",
  });

  expect(result).toEqual({
    assessment_id: assessmentId,
    owner_id: input.sessionUserId,
    name: "Synthetic assessment",
    lifecycle_state: null,
    execution_state: null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
    correlationId: "admin-metadata-detail",
  });
  expect(findUnique).toHaveBeenCalledWith({
    where: { id: assessmentId },
    select: {
      id: true,
      ownerId: true,
      name: true,
      lifecycleState: true,
      runtime: { select: { executionState: true } },
      createdAt: true,
      updatedAt: true,
    },
  });
  expect(aggregate).not.toHaveBeenCalled();
  expect(result).not.toHaveProperty("case");
  expect(result).not.toHaveProperty("runtime");
  expect(result).not.toHaveProperty("usage");
});

it("preserves original decision rationales and factual answers", async () => {
  const { loader, row } = fixture();
  const decisionData = {
    assessmentRuleId: "RULE-SEC-01",
    assessmentRuleVersion: "v1",
    scopeId: "GLOBAL_SCOPE",
    ruleSetVersionId: "44444444-4444-4444-8444-444444444444",
    repositorySnapshotId: "55555555-5555-4555-8555-555555555555",
    repositoryCommit: "a".repeat(40),
    caseRevision: 1,
    legalContextRefs: [{ legalContextId: "LC-1" }],
    applicability: "APPLICABLE",
    rationale: "All access controls are properly implemented in the service.",
    compliance: "COMPLIANT",
    references: [
      {
        type: "CONFIRMED_FACT",
        factId: "77777777-7777-4777-8777-777777777777",
        caseRevision: 1,
      },
    ],
    criteria: [
      {
        criterionId: "CRIT-AUTH-01",
        outcome: "MET",
        rationale: "Token authentication satisfies requirement.",
        references: [
          {
            type: "CONFIRMED_FACT",
            factId: "77777777-7777-4777-8777-777777777777",
            caseRevision: 1,
          },
        ],
      },
    ],
  };

  row.domainCase = {
    caseRevision: 1,
    auditRequestRevision: 0,
    auditMode: ASSESSMENT_AUDIT_MODES.LEGACY_FULL,
    ruleSetVersionId: null,
    repositorySnapshotId: null,
    repositoryScanJobId: null,
    repositoryCommit: null,
    coverage: [
      {
        assessmentRuleId: "RULE-SEC-01",
        assessmentRuleVersion: "v1",
        resolutionState: "RESOLVED",
        currentDecisionId: "66666666-6666-4666-8666-666666666666",
        decisionRevision: 1,
        currentDecision: {
          decisionId: "66666666-6666-4666-8666-666666666666",
          assessmentId,
          assessmentRuleId: "RULE-SEC-01",
          scopeId: "GLOBAL_SCOPE",
          decisionRevision: 1,
          state: "ACCEPTED",
          decision: decisionData,
          createdAt: new Date(),
        },
      },
    ],
    facts: [
      {
        factId: "77777777-7777-4777-8777-777777777777",
        assessmentId,
        caseRevision: 1,
        kind: "FACT",
        authority: ASSESSMENT_FACT_AUTHORITIES.EVIDENCE_CITED,
        state: "ACCEPTED",
        statement:
          "Data retention policy is enforced across all customer records.",
        evidenceLinks: [{ evidenceId: "88888888-8888-4888-8888-888888888888" }],
        createdAt: new Date(),
      },
      {
        factId: "99999999-9999-4999-8999-999999999999",
        assessmentId,
        caseRevision: 1,
        kind: "FACT",
        authority: ASSESSMENT_FACT_AUTHORITIES.HUMAN_PROVIDED,
        state: "ACCEPTED",
        statement:
          "Deployment region: whether production is EU-hosted: Singapore",
        evidenceLinks: [{ evidenceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }],
        createdAt: new Date(),
      },
      {
        factId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        assessmentId,
        caseRevision: 1,
        kind: "FACT",
        authority: ASSESSMENT_FACT_AUTHORITIES.HUMAN_PROVIDED,
        state: "ACCEPTED",
        statement: "Legacy unlinked fact: custom user answer",
        evidenceLinks: [],
        createdAt: new Date(),
      },
      {
        factId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        assessmentId,
        caseRevision: 1,
        kind: "FACT",
        authority: ASSESSMENT_FACT_AUTHORITIES.HUMAN_PROVIDED,
        state: "ACCEPTED",
        statement: "Corrupt statement does not match prefix: user answer",
        evidenceLinks: [],
        createdAt: new Date(),
      },
      {
        factId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        assessmentId,
        caseRevision: 1,
        kind: "FACT",
        authority: ASSESSMENT_FACT_AUTHORITIES.HUMAN_PROVIDED,
        state: "ACCEPTED",
        statement: "Disaster recovery location: Tokyo",
        evidenceLinks: [],
        createdAt: new Date(),
      },
      {
        factId: "11111111-1111-4111-8111-111111111111",
        assessmentId,
        caseRevision: 1,
        kind: "FACT",
        authority: ASSESSMENT_FACT_AUTHORITIES.HUMAN_PROVIDED,
        state: "ACCEPTED",
        statement: "Backup retention period: 30 days",
        evidenceLinks: [],
        createdAt: new Date(),
      },
      {
        factId: "22222222-2222-4222-8222-222222222222",
        assessmentId,
        caseRevision: 1,
        kind: "FACT",
        authority: ASSESSMENT_FACT_AUTHORITIES.HUMAN_PROVIDED,
        state: "ACCEPTED",
        statement: "Encryption at rest: AES-256",
        evidenceLinks: [],
        createdAt: new Date(),
      },
    ],
    humanRequests: [
      {
        requestId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        resolvedFactId: "99999999-9999-4999-8999-999999999999",
        unresolvedFact: "Deployment region: whether production is EU-hosted",
        answers: [
          {
            idempotencyKey: "12345678",
            requestDigest:
              "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            actorId: "test-user-id",
            answeredAt: new Date().toISOString(),
            caseRevision: 1,
            requestRevision: 1,
            doesNotKnow: false,
            answer: "Singapore",
          },
        ],
      },
      {
        requestId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        resolvedFactId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        unresolvedFact: "Expected prefix that statement does not match",
        answers: [],
      },
      {
        requestId: "33333333-3333-4333-8333-333333333333",
        resolvedFactId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        unresolvedFact: "Disaster recovery location",
        answers: [],
      },
      {
        requestId: "44444444-4444-4444-8444-444444444444",
        resolvedFactId: "11111111-1111-4111-8111-111111111111",
        unresolvedFact: "Backup retention period",
        answers: [
          {
            doesNotKnow: true,
            answer: null,
          },
        ],
      },
      {
        requestId: "55555555-5555-4555-8555-555555555555",
        resolvedFactId: "22222222-2222-4222-8222-222222222222",
        unresolvedFact: "Encryption at rest",
        answers: [
          {
            doesNotKnow: false,
            answer: 12345,
          },
        ],
      },
    ],
    artifacts: [],
  } as never;

  const resultEn = await loader.load(input);
  const decisionEn = resultEn.case?.decisions[0]?.decision;
  expect(decisionEn?.rationale).toBe(
    "All access controls are properly implemented in the service.",
  );
  expect(decisionEn?.criteria[0]?.rationale).toBe(
    "Token authentication satisfies requirement.",
  );
  const factEn = resultEn.case?.facts[0];
  expect(factEn?.statement).toBe(
    "Data retention policy is enforced across all customer records.",
  );
  const humanFactEn = resultEn.case?.facts[1];
  expect(humanFactEn?.statement).toBe(
    "Deployment region: whether production is EU-hosted: Singapore",
  );
  const legacyFactEn = resultEn.case?.facts[2];
  expect(legacyFactEn?.statement).toBe(
    "Legacy unlinked fact: custom user answer",
  );
  const corruptFactEn = resultEn.case?.facts[3];
  expect(corruptFactEn?.statement).toBe(
    "Corrupt statement does not match prefix: user answer",
  );
  const emptyAnswersFactEn = resultEn.case?.facts[4];
  expect(emptyAnswersFactEn?.statement).toBe(
    "Disaster recovery location: Tokyo",
  );
  const doesNotKnowFactEn = resultEn.case?.facts[5];
  expect(doesNotKnowFactEn?.statement).toBe("Backup retention period: 30 days");
  const malformedAnswerFactEn = resultEn.case?.facts[6];
  expect(malformedAnswerFactEn?.statement).toBe("Encryption at rest: AES-256");

  // Canonical persisted fact rows remain unchanged
  const storedFacts = (
    row.domainCase as unknown as { facts: Array<{ statement: string }> }
  ).facts;
  expect(storedFacts[0]?.statement).toBe(
    "Data retention policy is enforced across all customer records.",
  );
  expect(storedFacts[1]?.statement).toBe(
    "Deployment region: whether production is EU-hosted: Singapore",
  );
  expect(storedFacts[2]?.statement).toBe(
    "Legacy unlinked fact: custom user answer",
  );
  expect(storedFacts[3]?.statement).toBe(
    "Corrupt statement does not match prefix: user answer",
  );
  expect(storedFacts[4]?.statement).toBe("Disaster recovery location: Tokyo");
  expect(storedFacts[5]?.statement).toBe("Backup retention period: 30 days");
  expect(storedFacts[6]?.statement).toBe("Encryption at rest: AES-256");
});

it("returns original pinned rule concepts without translation records", async () => {
  const { loader, row } = fixture();
  (row as Record<string, unknown>).domainCase = {
    caseRevision: 1,
    auditRequestRevision: 1,
    auditMode: ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED,
    ruleSetVersionId: "33333333-3333-4333-8333-333333333333",
    repositorySnapshotId: "44444444-4444-4444-8444-444444444444",
    repositoryScanJobId: "55555555-5555-4555-8555-555555555555",
    repositoryCommit: "a".repeat(40),
    facts: [],
    artifacts: [],
    humanRequests: [],
    coverage: [
      {
        assessmentRuleId: "RULE-1",
        assessmentRuleVersion: "1.0.0",
        resolutionState: "PENDING",
        decisionRevision: 0,
        currentDecisionId: null,
        currentDecision: null,
      },
    ],
    ruleSetVersion: {
      id: "rule-set-version-1",
      ruleSetKey: "VN_AI_LAW",
      versionNumber: 1,
      status: "ACTIVE",
      ruleSetDigest: "sha256:" + "a".repeat(64),
      rules: [
        {
          assessmentRuleId: "RULE-1",
          assessmentRuleVersion: "1.0.0",
          concept: "Risk management for high-risk AI",
          contentDigest: "sha256:" + "b".repeat(64),
          summary: null,
          legalReferences: [],
          qualifiers: [],
          investigationGoals: [],
        },
      ],
    },
  };
  const result = await loader.load(input);
  expect(result.case?.coverage[0]?.concept).toBe(
    "Risk management for high-risk AI",
  );
});
