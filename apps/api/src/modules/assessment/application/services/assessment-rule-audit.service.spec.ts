import { randomUUID } from "node:crypto";
import { jest } from "@jest/globals";
import {
  AGENT_EXECUTION_STATES,
  ASSESSMENT_LIFECYCLE_STATES,
  DECISION_RESOLUTION_STATES,
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_REFERENCE_TYPES,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DECISION_SCOPE,
  ASSESSMENT_AUDIT_MODES,
  ASSESSMENT_DECISION_RECORD_STATES,
  LEGAL_DEPENDENCY_COMPLETENESS,
  type LegalDependencyManifest,
  RULE_AUDIT_DISPATCH_STATES,
  RULE_AUDIT_EXPORT_KINDS,
  RULE_AUDIT_EXPORT_SCHEMA_VERSION,
  RULE_AUDIT_PROGRESS_STATES,
  RULE_AUDIT_SCOPE_MODES,
  RULE_AUDIT_STATUSES,
  ruleAuditExportSchema,
  type SubmitRuleAudit,
} from "@lcsp/contracts/assessment-domain";
import { ADMISSION_STATES, BILLING_ERROR_CODES } from "@lcsp/contracts/billing";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import type { AssessmentCaseSupport } from "../../infrastructure/persistence/assessment-case-support.service.js";
import type { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import type { LegalDependencyManifestService } from "../../../compliance-rule-set/application/services/legal-dependency-manifest.service.js";
import { canonicalJson, sha256Hex } from "../../domain/domain-ids.js";
import { AssessmentRuleAuditService } from "./assessment-rule-audit.service.js";

const ASSESSMENT = randomUUID();
const OWNER = randomUUID();
const RULE_SET = randomUUID();
const SNAPSHOT = randomUUID();
const COMMIT = "a".repeat(40);
const REQUEST = randomUUID();
const DECISION = randomUUID();
const rules = Array.from({ length: 20 }, (_, index) => ({
  assessmentRuleId: `Rule-${index + 1}`,
  assessmentRuleVersion: "v1",
}));

function noOpAuditWriter(): AuditWriterService {
  return {
    write: jest.fn<AuditWriterService["write"]>().mockResolvedValue(undefined),
  } as unknown as AuditWriterService;
}

function submission(ruleIds: string[]): SubmitRuleAudit {
  return {
    idempotencyKey: randomUUID(),
    expectedAuditRevision: 0,
    ruleSetVersionId: RULE_SET,
    ruleSetDigest: "digest",
    repositorySnapshotId: SNAPSHOT,
    repositoryCommit: COMMIT,
    scopeMode: RULE_AUDIT_SCOPE_MODES.SELECTED_RULES,
    rules: rules.filter((rule) => ruleIds.includes(rule.assessmentRuleId)),
  };
}

function submitFixture(manifests?: LegalDependencyManifestService) {
  const created = jest
    .fn<(input: unknown) => Promise<unknown>>()
    .mockResolvedValue({});
  const coverageCreated = jest
    .fn<(input: unknown) => Promise<unknown>>()
    .mockResolvedValue({ count: 1 });
  const enqueued = jest
    .fn<(input: unknown, tx: unknown) => Promise<string>>()
    .mockResolvedValue("outbox-id");
  const requestFind = jest
    .fn<(input: unknown) => Promise<unknown>>()
    .mockResolvedValue(null);
  const tx = {
    $queryRaw: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([1]),
    assessment: {
      findUnique: jest.fn<() => Promise<unknown>>().mockResolvedValue({
        id: ASSESSMENT,
        ownerId: OWNER,
        lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
        domainCase: {
          assessmentId: ASSESSMENT,
          auditMode: ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED,
          auditRequestRevision: 0,
          caseRevision: 0,
          ruleSetVersionId: RULE_SET,
          repositorySnapshotId: SNAPSHOT,
          repositoryCommit: COMMIT,
        },
      }),
    },
    complianceRuleSetVersion: {
      findUnique: jest.fn<() => Promise<unknown>>().mockResolvedValue({
        id: RULE_SET,
        ruleSetDigest: "digest",
      }),
    },
    assessmentDiscoveryRun: {
      findFirst: jest.fn<() => Promise<unknown>>().mockResolvedValue(null),
      updateMany: jest
        .fn<(input: unknown) => Promise<unknown>>()
        .mockResolvedValue({ count: 0 }),
    },
    assessmentRuleAuditRequest: {
      findUnique: requestFind,
      findFirst: jest.fn<() => Promise<unknown>>().mockResolvedValue(null),
      create: created,
      update: jest.fn<() => Promise<unknown>>().mockResolvedValue({}),
    },
    assessmentRule: {
      findMany: jest.fn<() => Promise<unknown>>().mockResolvedValue(rules),
    },
    // An admitted catalog has approved membership for every exact rule version.
    ruleCatalogGroupMembership: {
      findMany: jest.fn<() => Promise<unknown>>().mockResolvedValue(rules),
    },
    assessmentRuntime: {
      findUniqueOrThrow: jest.fn<() => Promise<unknown>>().mockResolvedValue({
        leaseToken: null,
        executionState: AGENT_EXECUTION_STATES.QUEUED,
      }),
      update: jest.fn<() => Promise<unknown>>().mockResolvedValue({}),
    },
    assessmentDecisionCoverage: {
      updateMany: jest
        .fn<(input: unknown) => Promise<unknown>>()
        .mockResolvedValue({ count: 1 }),
      findMany: jest.fn<() => Promise<unknown>>().mockResolvedValue([]),
      createMany: coverageCreated,
    },
    assessmentCase: {
      update: jest.fn<() => Promise<unknown>>().mockResolvedValue({}),
    },
    outboxMessage: {
      upsert: jest.fn<() => Promise<unknown>>().mockResolvedValue({}),
    },
    user: {
      findUnique: jest.fn<() => Promise<unknown>>().mockResolvedValue({
        role: "CUSTOMER",
        accessStatus: "ACTIVE",
      }),
    },
    assessmentRuntimeTurn: {
      findFirst: jest
        .fn<(input: unknown) => Promise<unknown>>()
        .mockResolvedValue(null),
    },
    billableInvocationAdmission: {
      findFirst: jest
        .fn<(input: unknown) => Promise<unknown>>()
        .mockResolvedValue(null),
    },
    billingWallet: {
      findUnique: jest.fn<() => Promise<unknown>>().mockResolvedValue({
        availableCredits: 100n,
        balanceMicrocredits: 100_000_000n,
        accountingUnitVersion: 1,
      }),
    },
  };
  const prisma = {
    $transaction: (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
    assessment: { findFirst: () => Promise.resolve({ id: ASSESSMENT }) },
  };
  const service = new AssessmentRuleAuditService(
    prisma as unknown as PrismaService,
    { enqueue: enqueued } as unknown as OutboxRepository,
    {} as AssessmentCaseSupport,
    noOpAuditWriter(),
    manifests,
  );
  jest
    .spyOn(service, "request")
    .mockImplementation(
      (_assessment, _owner, _correlation, requestId) =>
        Promise.resolve({ requestId }) as never,
    );
  return { service, tx, created, coverageCreated, enqueued, requestFind };
}

it("freezes the selected rule's legal state and pinned UTC evaluation day", async () => {
  const manifest: LegalDependencyManifest = {
    assessmentRuleId: "Rule-3",
    primaryProvisions: [],
    definitions: [],
    exceptions: [],
    exceptionTextDigests: [],
    applicabilityConditions: [],
    semanticClaimIds: [],
    effectDependencies: [],
    incomingRelations: [],
    effectiveDate: "2026-12-14",
    effectPolicyRevision: "v1",
    semanticClosureDigest: "closure",
    effectiveContentDigest: "words",
    incomingRelationsDigest: "links",
    ruleContentDigest: "rule",
    dependencyDigest: "pinned",
    completeness: LEGAL_DEPENDENCY_COMPLETENESS.COMPLETE,
    incompleteReasons: [],
  };
  const build = jest
    .fn<LegalDependencyManifestService["build"]>()
    .mockResolvedValue(new Map([["Rule-3", manifest]]));
  const f = submitFixture({
    build,
  } as unknown as LegalDependencyManifestService);
  await f.service.submit(
    ASSESSMENT,
    OWNER,
    randomUUID(),
    submission(["Rule-3"]),
    { legalEvaluationDate: "2026-12-14" },
  );

  expect(build).toHaveBeenCalledWith(expect.anything(), {
    ruleSetVersionId: RULE_SET,
    evaluatedAt: new Date("2026-12-14T00:00:00.000Z"),
    ruleIds: ["Rule-3"],
  });
  expect(f.created.mock.calls[0]?.[0]).toMatchObject({
    data: {
      legalEvaluationAt: new Date("2026-12-14T00:00:00.000Z"),
      rules: {
        create: [
          {
            legalDependencyDigest: "pinned",
            legalDependencyManifest: manifest,
          },
        ],
      },
    },
  });
});

it("still starts an ordinary audit when the legal manifest cannot be read", async () => {
  const build = jest
    .fn<LegalDependencyManifestService["build"]>()
    .mockRejectedValue(new Error("lookup unavailable"));
  const f = submitFixture({
    build,
  } as unknown as LegalDependencyManifestService);
  await f.service.submit(
    ASSESSMENT,
    OWNER,
    randomUUID(),
    submission(["Rule-3"]),
  );

  expect(build).toHaveBeenCalled();
  const created = f.created.mock.calls[0]?.[0] as {
    data: {
      legalEvaluationAt: Date;
      rules: { create: { legalDependencyDigest: string | null }[] };
    };
  };
  expect(created.data.legalEvaluationAt).toBeInstanceOf(Date);
  expect(created.data.rules.create[0]?.legalDependencyDigest).toBeNull();
  expect(f.enqueued).toHaveBeenCalledTimes(1);
});

it("freezes only Rule 3 from a 20-rule catalog and dispatches Root once", async () => {
  const f = submitFixture();
  const result = await f.service.submit(
    ASSESSMENT,
    OWNER,
    randomUUID(),
    submission(["Rule-3"]),
  );

  expect(result.requestId).toBeDefined();
  const created = f.created.mock.calls[0][0] as {
    data: { rules: { create: typeof rules } };
  };
  const coverage = f.coverageCreated.mock.calls[0][0] as {
    data: typeof rules;
  };
  expect(
    created.data.rules.create.map((rule) => rule.assessmentRuleId),
  ).toEqual(["Rule-3"]);
  expect(coverage.data.map((rule) => rule.assessmentRuleId)).toEqual([
    "Rule-3",
  ]);
  expect(f.enqueued).toHaveBeenCalledTimes(1);
});

it("accepts a selection while the rule grouping is still awaiting review", async () => {
  const f = submitFixture();
  f.tx.ruleCatalogGroupMembership.findMany.mockResolvedValue([]);
  const result = await f.service.submit(
    ASSESSMENT,
    OWNER,
    randomUUID(),
    submission(["Rule-3"]),
  );

  expect(result.requestId).toBeDefined();
  expect(f.enqueued).toHaveBeenCalledTimes(1);
});

it("rejects duplicate, foreign and stale selections before any dispatch", async () => {
  for (const body of [
    { ...submission(["Rule-3"]), rules: [rules[2], rules[2]] },
    {
      ...submission(["Rule-3"]),
      rules: [{ assessmentRuleId: "foreign", assessmentRuleVersion: "v1" }],
    },
    { ...submission(["Rule-3"]), expectedAuditRevision: 1 },
  ]) {
    const f = submitFixture();
    await expect(
      f.service.submit(ASSESSMENT, OWNER, randomUUID(), body),
    ).rejects.toThrow();
    expect(f.created).not.toHaveBeenCalled();
    expect(f.enqueued).not.toHaveBeenCalled();
  }
});

it("replays the same selection key without duplicate rows or Root work", async () => {
  const f = submitFixture();
  const body = submission(["Rule-3", "Rule-9"]);
  const first = await f.service.submit(ASSESSMENT, OWNER, randomUUID(), body);
  const data = (
    f.created.mock.calls[0][0] as { data: { requestDigest: string } }
  ).data;
  f.requestFind.mockResolvedValue({
    requestId: first.requestId,
    requestDigest: data.requestDigest,
  });

  await f.service.submit(ASSESSMENT, OWNER, randomUUID(), body);

  expect(f.created).toHaveBeenCalledTimes(1);
  expect(f.coverageCreated).toHaveBeenCalledTimes(1);
  expect(f.enqueued).toHaveBeenCalledTimes(1);
});

type ExportWinner = {
  exportId: string;
  requestId: string;
  contentSha256: string;
  createdAt: Date;
};

function exportRaceFixture(error: Error, winner: ExportWinner | null) {
  const findFirst = jest
    .fn<(input: unknown) => Promise<ExportWinner | null>>()
    .mockResolvedValue(winner);
  const transaction = jest.fn<() => Promise<never>>().mockRejectedValue(error);
  const service = new AssessmentRuleAuditService(
    {
      $transaction: transaction,
      assessmentRuleAuditExport: { findFirst },
    } as unknown as PrismaService,
    {} as OutboxRepository,
    {} as AssessmentCaseSupport,
    noOpAuditWriter(),
  );
  return { service, findFirst, transaction };
}

function exportP2002(targetOrCause: unknown, nested = false): Error {
  // Cover both compatibility `meta.target` and Prisma 7 driver-adapter shapes
  // without constructing a real database error in the fast service test.
  return Object.assign(new Error("unique constraint"), {
    code: "P2002",
    meta: nested
      ? { driverAdapterError: { cause: targetOrCause } }
      : { target: targetOrCause },
  });
}

it("[RED][ASM-EXPORT-01] replays the winning export after an exact-key P2002 race", async () => {
  const exportId = randomUUID();
  const createdAt = new Date("2026-11-22T00:00:00.000Z");
  const contentSha256 = "a".repeat(64);
  const winner = { exportId, requestId: REQUEST, contentSha256, createdAt };
  const uniqueRace = Object.assign(new Error("unique constraint"), {
    code: "P2002",
    meta: { target: ["requestId", "idempotencyKey"] },
  });
  const findFirst = jest
    .fn<() => Promise<typeof winner | null>>()
    .mockResolvedValue(winner);
  const service = new AssessmentRuleAuditService(
    {
      $transaction: () => Promise.reject(uniqueRace),
      assessmentRuleAuditExport: { findFirst },
    } as unknown as PrismaService,
    {} as OutboxRepository,
    {} as AssessmentCaseSupport,
    noOpAuditWriter(),
  );

  // A concurrent request may win after the initial lookup. The loser must
  // reload the exact composite key and return the durable winner as a replay.
  await expect(
    service.createExport(
      ASSESSMENT,
      OWNER,
      randomUUID(),
      REQUEST,
      "same-export-key",
    ),
  ).resolves.toEqual({
    exportId,
    requestId: REQUEST,
    contentSha256,
    createdAt: createdAt.toISOString(),
  });
  expect(findFirst).toHaveBeenCalledWith({
    where: {
      assessmentId: ASSESSMENT,
      requestId: REQUEST,
      idempotencyKey: "same-export-key",
      request: {
        assessmentId: ASSESSMENT,
        assessmentCase: { assessment: { ownerId: OWNER } },
      },
    },
    select: {
      exportId: true,
      requestId: true,
      contentSha256: true,
      createdAt: true,
    },
  });
});

it.each([
  {
    label: "generated constraint name",
    error: exportP2002(
      "AssessmentRuleAuditExport_requestId_idempotencyKey_key",
    ),
  },
  {
    label: "schema-qualified generated constraint name",
    error: exportP2002(
      '"public"."AssessmentRuleAuditExport_requestId_idempotencyKey_key"',
    ),
  },
  {
    label: "Prisma 7 driver adapter fields",
    error: exportP2002(
      {
        kind: "UniqueConstraintViolation",
        constraint: { fields: ["requestId", "idempotencyKey"] },
      },
      true,
    ),
  },
  {
    label: "quoted Prisma 7 driver adapter fields",
    error: exportP2002(
      {
        kind: "UniqueConstraintViolation",
        constraint: { fields: ['"requestId"', '"idempotencyKey"'] },
      },
      true,
    ),
  },
])("[RED][ASM-EXPORT-01] reloads the winner for $label", async ({ error }) => {
  const winner = {
    exportId: randomUUID(),
    requestId: REQUEST,
    contentSha256: "b".repeat(64),
    createdAt: new Date("2026-11-22T01:00:00.000Z"),
  };
  const f = exportRaceFixture(error, winner);

  await expect(
    f.service.createExport(
      ASSESSMENT,
      OWNER,
      randomUUID(),
      REQUEST,
      "same-export-key",
    ),
  ).resolves.toEqual({
    ...winner,
    createdAt: winner.createdAt.toISOString(),
  });
  expect(f.transaction).toHaveBeenCalledTimes(1);
  expect(f.findFirst).toHaveBeenCalledWith({
    where: {
      assessmentId: ASSESSMENT,
      requestId: REQUEST,
      idempotencyKey: "same-export-key",
      request: {
        assessmentId: ASSESSMENT,
        assessmentCase: { assessment: { ownerId: OWNER } },
      },
    },
    select: {
      exportId: true,
      requestId: true,
      contentSha256: true,
      createdAt: true,
    },
  });
});

it.each([
  ["different array target", exportP2002(["exportId"])],
  [
    "array target with extra field",
    exportP2002(["requestId", "idempotencyKey", "exportId"]),
  ],
  [
    "array target with duplicate field",
    exportP2002(["requestId", "requestId"]),
  ],
  [
    "different string constraint",
    exportP2002("AssessmentRuleAuditExport_pkey"),
  ],
  [
    "unbalanced quoted constraint",
    exportP2002(
      '"public.AssessmentRuleAuditExport_requestId_idempotencyKey_key',
    ),
  ],
  [
    "foreign-schema lookalike constraint",
    exportP2002(
      '"other"."AssessmentRuleAuditExport_requestId_idempotencyKey_key"',
    ),
  ],
  [
    "different driver-adapter fields",
    exportP2002(
      {
        kind: "UniqueConstraintViolation",
        constraint: { fields: ["exportId"] },
      },
      true,
    ),
  ],
  [
    "non-string driver-adapter field",
    exportP2002(
      {
        kind: "UniqueConstraintViolation",
        constraint: { fields: ["requestId", 42] },
      },
      true,
    ),
  ],
  [
    "different driver-adapter violation kind",
    exportP2002(
      {
        kind: "ForeignKeyConstraintViolation",
        constraint: { fields: ["requestId", "idempotencyKey"] },
      },
      true,
    ),
  ],
  [
    "malformed driver-adapter constraint",
    exportP2002(
      { kind: "UniqueConstraintViolation", constraint: "unknown" },
      true,
    ),
  ],
  ["missing target", exportP2002(undefined)],
  ["non-P2002", Object.assign(new Error("write conflict"), { code: "P2034" })],
])("preserves %s without replay", async (_label, error) => {
  const f = exportRaceFixture(error, null);

  await expect(
    f.service.createExport(
      ASSESSMENT,
      OWNER,
      randomUUID(),
      REQUEST,
      "same-export-key",
    ),
  ).rejects.toBe(error);
  expect(f.transaction).toHaveBeenCalledTimes(1);
  expect(f.findFirst).not.toHaveBeenCalled();
});

it("rethrows the exact P2002 when its committed winner cannot be reloaded", async () => {
  const error = exportP2002(["requestId", "idempotencyKey"]);
  const f = exportRaceFixture(error, null);

  await expect(
    f.service.createExport(
      ASSESSMENT,
      OWNER,
      randomUUID(),
      REQUEST,
      "same-export-key",
    ),
  ).rejects.toBe(error);
  expect(f.transaction).toHaveBeenCalledTimes(1);
  expect(f.findFirst).toHaveBeenCalledTimes(1);
});

it("reloads a race winner through an owner-scoped metadata allowlist", async () => {
  const winner = {
    exportId: randomUUID(),
    requestId: REQUEST,
    contentSha256: "c".repeat(64),
    createdAt: new Date("2026-11-22T02:00:00.000Z"),
  };
  const error = exportP2002(["requestId", "idempotencyKey"]);
  const findFirst = jest
    .fn<() => Promise<typeof winner>>()
    .mockResolvedValue(winner);
  const service = new AssessmentRuleAuditService(
    {
      $transaction: jest.fn<() => Promise<never>>().mockRejectedValue(error),
      assessmentRuleAuditExport: { findFirst },
    } as unknown as PrismaService,
    {} as OutboxRepository,
    {} as AssessmentCaseSupport,
    noOpAuditWriter(),
  );

  await service.createExport(
    ASSESSMENT,
    OWNER,
    randomUUID(),
    REQUEST,
    "same-export-key",
  );

  // Recovery is a fresh database boundary: bind every caller-owned identity and
  // select metadata only so the immutable evidence JSON never enters memory.
  expect(findFirst).toHaveBeenCalledWith({
    where: {
      assessmentId: ASSESSMENT,
      requestId: REQUEST,
      idempotencyKey: "same-export-key",
      request: {
        assessmentId: ASSESSMENT,
        assessmentCase: { assessment: { ownerId: OWNER } },
      },
    },
    select: {
      exportId: true,
      requestId: true,
      contentSha256: true,
      createdAt: true,
    },
  });
});

it.each([false, true])(
  "returns safe export bytes only after durable audit (available=%s)",
  async (auditAvailable) => {
    const exportId = randomUUID();
    const evidenceId = randomUUID();
    const content = ruleAuditExportSchema.parse({
      schemaVersion: RULE_AUDIT_EXPORT_SCHEMA_VERSION,
      kind: RULE_AUDIT_EXPORT_KINDS.PARTIAL_SELECTED_RULE_AUDIT,
      exportId,
      requestId: REQUEST,
      assessmentId: ASSESSMENT,
      ruleSetVersionId: RULE_SET,
      ruleSetDigest: "digest",
      repositorySnapshotId: SNAPSHOT,
      repositoryCommit: COMMIT,
      requestRevision: 1,
      requestedRuleIds: ["Rule-1"],
      includedRuleIds: ["Rule-1"],
      notRequestedRuleCount: 19,
      exportedAt: "2026-11-23T00:00:00.000Z",
      results: [
        {
          assessmentRuleId: "Rule-1",
          assessmentRuleVersion: "v1",
          decisionId: DECISION,
          decisionRevision: 1,
          decision: {
            assessmentRuleId: "Rule-1",
            assessmentRuleVersion: "v1",
            scopeId: ASSESSMENT_DECISION_SCOPE,
            ruleSetVersionId: RULE_SET,
            repositorySnapshotId: SNAPSHOT,
            repositoryCommit: COMMIT,
            caseRevision: 1,
            legalContextRefs: [{ legalContextId: "LR-1" }],
            applicability: RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE,
            rationale: "Contact reviewer@example.com at +1-202-555-0147.",
            references: [
              {
                type: RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE,
                evidenceId,
              },
            ],
            criteria: [],
            compliance: null,
          },
          evidence: [],
          legalBasis: {
            concept: "Retention",
            legalIntent: "Records must be retained.",
            legalRequirements: [],
          },
        },
      ],
    });
    const write = jest.fn<AuditWriterService["write"]>();
    if (auditAvailable) write.mockResolvedValue(undefined);
    else write.mockRejectedValue(new Error("private audit database error"));
    const findFirst = jest.fn<() => Promise<unknown>>().mockResolvedValue({
      exportId,
      assessmentId: ASSESSMENT,
      requestId: REQUEST,
      content,
      contentSha256: sha256Hex(canonicalJson(content)),
      request: {
        assessmentCase: { assessment: { ownerId: OWNER } },
      },
    });
    const ServiceWithAudit = AssessmentRuleAuditService as unknown as new (
      prisma: PrismaService,
      outbox: OutboxRepository,
      support: AssessmentCaseSupport,
      auditWriter: AuditWriterService,
    ) => AssessmentRuleAuditService;
    const service = new ServiceWithAudit(
      {
        assessmentRuleAuditExport: {
          findFirst,
        },
      } as unknown as PrismaService,
      {} as OutboxRepository,
      {} as AssessmentCaseSupport,
      { write } as unknown as AuditWriterService,
    );

    if (auditAvailable) {
      // The stored checksum remains authoritative; the response checksum covers the redacted copy.
      const result = await service.downloadExport(
        ASSESSMENT,
        OWNER,
        "corr-download",
        REQUEST,
        exportId,
      );
      expect(result.content.toString("utf8")).not.toContain(
        "reviewer@example.com",
      );
      expect(result.content.toString("utf8")).not.toContain("+1-202-555-0147");
      expect(result.contentSha256).toBe(
        sha256Hex(result.content.toString("utf8")),
      );
      expect(result.sourceArtifactSha256).toBe(
        sha256Hex(canonicalJson(content)),
      );
      return;
    }
    const failure = (await service
      .downloadExport(ASSESSMENT, OWNER, "corr-download", REQUEST, exportId)
      .catch((error: unknown) => error)) as {
      getResponse(): unknown;
      getStatus(): number;
    };

    expect(failure.getStatus()).toBe(503);
    expect(JSON.stringify(failure.getResponse())).not.toContain(
      "private audit database error",
    );
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          exportId,
          assessmentId: ASSESSMENT,
          requestId: REQUEST,
          request: {
            assessmentCase: { assessment: { ownerId: OWNER } },
          },
        },
      }),
    );
  },
);

it.each([false, true])(
  "versions a later rule request with forceFresh=%s",
  async (forceFresh) => {
    const f = submitFixture();
    f.tx.assessment.findUnique.mockResolvedValue({
      id: ASSESSMENT,
      ownerId: OWNER,
      lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
      domainCase: {
        assessmentId: ASSESSMENT,
        auditMode: ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED,
        auditRequestRevision: 1,
        caseRevision: 0,
        ruleSetVersionId: RULE_SET,
        repositorySnapshotId: SNAPSHOT,
        repositoryCommit: COMMIT,
      },
    });
    f.tx.assessmentRuleAuditRequest.findFirst.mockResolvedValue({
      status: RULE_AUDIT_STATUSES.COMPLETED,
    });
    f.tx.assessmentDecisionCoverage.findMany.mockResolvedValue([
      {
        assessmentRuleId: "Rule-3",
        assessmentRuleVersion: "v1",
        resolutionState: DECISION_RESOLUTION_STATES.RESOLVED,
        currentDecision: {
          decisionId: DECISION,
          state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
          caseRevision: 0,
          repositoryCommit: COMMIT,
          ruleSetVersionId: RULE_SET,
        },
      },
    ]);
    const body = {
      ...submission(["Rule-3", "Rule-9"]),
      expectedAuditRevision: 1,
      ...(forceFresh ? { forceFresh: true as const } : {}),
    };

    await f.service.submit(ASSESSMENT, OWNER, randomUUID(), body);

    const created = f.created.mock.calls[0][0] as {
      data: {
        requestRevision: number;
        rules: {
          create: Array<{
            assessmentRuleId: string;
            reusedDecisionId: string | null;
          }>;
        };
      };
    };
    expect(created.data.requestRevision).toBe(2);
    expect(
      created.data.rules.create.map((rule) => [
        rule.assessmentRuleId,
        rule.reusedDecisionId,
      ]),
    ).toEqual(
      forceFresh
        ? [
            ["Rule-3", null],
            ["Rule-9", null],
          ]
        : [
            ["Rule-3", DECISION],
            ["Rule-9", null],
          ],
    );
    if (forceFresh) {
      expect(f.tx.assessmentDecisionCoverage.updateMany).toHaveBeenCalledWith({
        where: {
          assessmentId: ASSESSMENT,
          assessmentRuleId: { in: ["Rule-3", "Rule-9"] },
          resolutionState: DECISION_RESOLUTION_STATES.RESOLVED,
        },
        data: { resolutionState: DECISION_RESOLUTION_STATES.INVALIDATED },
      });
    }
    expect(f.enqueued).toHaveBeenCalledTimes(1);
  },
);

it("rejects fresh intent for the full rule set", async () => {
  const body = {
    ...submission([]),
    scopeMode: RULE_AUDIT_SCOPE_MODES.FULL_RULE_SET,
  };
  const f = submitFixture();
  await expect(
    f.service.submit(ASSESSMENT, OWNER, randomUUID(), {
      ...body,
      forceFresh: true,
    }),
  ).rejects.toMatchObject({ status: 422 });
  expect(f.created).not.toHaveBeenCalled();
  expect(f.enqueued).not.toHaveBeenCalled();
});

/** A fixture whose assessment already holds revision 1 and whose latest request has `status`. */
function afterEarlierRequest(status: string) {
  const f = submitFixture();
  f.tx.assessment.findUnique.mockResolvedValue({
    id: ASSESSMENT,
    ownerId: OWNER,
    lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
    domainCase: {
      assessmentId: ASSESSMENT,
      auditMode: ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED,
      auditRequestRevision: 1,
      caseRevision: 0,
      ruleSetVersionId: RULE_SET,
      repositorySnapshotId: SNAPSHOT,
      repositoryCommit: COMMIT,
    },
  });
  f.tx.assessmentRuleAuditRequest.findFirst.mockResolvedValue({ status });
  return f;
}

it.each([RULE_AUDIT_STATUSES.FAILED, RULE_AUDIT_STATUSES.CANCELLED])(
  "starts a new scope after an abandoned %s request without retrying it",
  async (status) => {
    const f = afterEarlierRequest(status);
    f.tx.assessmentRuntime.findUniqueOrThrow.mockResolvedValue({
      leaseToken: null,
      executionState: AGENT_EXECUTION_STATES.FAILED,
    });

    await f.service.submit(ASSESSMENT, OWNER, randomUUID(), {
      ...submission(["Rule-9"]),
      expectedAuditRevision: 1,
    });

    const created = f.created.mock.calls[0][0] as {
      data: { requestRevision: number };
    };
    // The new revision supersedes the failed request, which retry then refuses.
    expect(created.data.requestRevision).toBe(2);
    expect(f.tx.assessmentRuleAuditRequest.update).not.toHaveBeenCalled();
    const runtimeUpdate = f.tx.assessmentRuntime.update.mock
      .calls[0] as unknown as
      [{ data: { executionState: string } }] | undefined;
    expect(runtimeUpdate?.[0].data.executionState).toBe(
      AGENT_EXECUTION_STATES.QUEUED,
    );
    expect(f.enqueued).toHaveBeenCalledTimes(1);
  },
);

it.each([
  RULE_AUDIT_STATUSES.QUEUED,
  RULE_AUDIT_STATUSES.RUNNING,
  RULE_AUDIT_STATUSES.WAITING_FOR_CUSTOMER,
  RULE_AUDIT_STATUSES.INTERRUPTED,
])("rejects a new scope while the latest request is %s", async (status) => {
  const f = afterEarlierRequest(status);

  await expect(
    f.service.submit(ASSESSMENT, OWNER, randomUUID(), {
      ...submission(["Rule-9"]),
      expectedAuditRevision: 1,
    }),
  ).rejects.toThrow();
  expect(f.created).not.toHaveBeenCalled();
  expect(f.enqueued).not.toHaveBeenCalled();
});

it("retries a failed frozen request once without clearing its execution checkpoint", async () => {
  const f = submitFixture();
  const key = randomUUID();
  f.tx.assessment.findUnique.mockResolvedValue({
    id: ASSESSMENT,
    ownerId: OWNER,
    lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
    domainCase: {
      assessmentId: ASSESSMENT,
      auditMode: ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED,
      auditRequestRevision: 1,
      caseRevision: 0,
      ruleSetVersionId: RULE_SET,
      repositorySnapshotId: SNAPSHOT,
      repositoryCommit: COMMIT,
    },
  });
  f.requestFind.mockResolvedValue({
    requestId: REQUEST,
    assessmentId: ASSESSMENT,
    requestRevision: 1,
    status: RULE_AUDIT_STATUSES.FAILED,
    lastRetryKey: null,
    ruleSetVersionId: RULE_SET,
    ruleSetDigest: "digest",
    repositorySnapshotId: SNAPSHOT,
    repositoryCommit: COMMIT,
  });
  const checkpointId = randomUUID();
  f.tx.assessmentRuntime.findUniqueOrThrow.mockResolvedValue({
    leaseToken: null,
    executionState: AGENT_EXECUTION_STATES.FAILED,
    currentAuditRequestId: REQUEST,
    checkpointId,
    currentExecutionId: REQUEST,
  });

  const admission = f.tx.billableInvocationAdmission.findFirst;
  admission.mockResolvedValueOnce({ id: randomUUID() });
  await expect(
    f.service.retry(ASSESSMENT, OWNER, randomUUID(), REQUEST, key),
  ).rejects.toMatchObject({ status: 409 });
  expect(admission).toHaveBeenCalledWith(
    expect.objectContaining({
      where: expect.objectContaining({
        assessmentId: ASSESSMENT,
        runId: REQUEST,
        OR: expect.arrayContaining([
          {
            state: {
              in: expect.arrayContaining([ADMISSION_STATES.OUTCOME_UNKNOWN]),
            },
          },
        ]),
      }),
    }),
  );
  expect(f.tx.assessmentRuleAuditRequest.update).not.toHaveBeenCalled();
  expect(f.enqueued).not.toHaveBeenCalled();

  // Once finance clears the invocation, a missing turn binding still blocks dispatch.
  const reconciled = { id: randomUUID() };
  admission.mockResolvedValueOnce(null).mockResolvedValueOnce(reconciled);
  await expect(
    f.service.retry(ASSESSMENT, OWNER, randomUUID(), REQUEST, key),
  ).rejects.toMatchObject({ status: 409 });
  expect(f.enqueued).not.toHaveBeenCalled();

  admission.mockResolvedValueOnce(null).mockResolvedValueOnce(reconciled);
  f.tx.assessmentRuntimeTurn.findFirst.mockResolvedValueOnce({ id: REQUEST });
  await f.service.retry(ASSESSMENT, OWNER, randomUUID(), REQUEST, key);

  expect(f.tx.assessmentRuleAuditRequest.update).toHaveBeenCalledTimes(1);
  expect(f.tx.assessmentRuntime.update).not.toHaveBeenCalled();
  expect(f.enqueued).toHaveBeenCalledTimes(1);
  f.requestFind.mockResolvedValue({
    requestId: REQUEST,
    assessmentId: ASSESSMENT,
    requestRevision: 1,
    status: RULE_AUDIT_STATUSES.QUEUED,
    lastRetryKey: key,
  });
  await f.service.retry(ASSESSMENT, OWNER, randomUUID(), REQUEST, key);
  expect(f.enqueued).toHaveBeenCalledTimes(1);
});

it("shows Rule 3 ready while Rule 9 investigates or awaits a customer answer", async () => {
  let waiting = false;
  let pending = false;
  const row = {
    requestId: REQUEST,
    assessmentId: ASSESSMENT,
    requestRevision: 1,
    scopeMode: RULE_AUDIT_SCOPE_MODES.SELECTED_RULES,
    status: RULE_AUDIT_STATUSES.RUNNING as string,
    ruleSetVersionId: RULE_SET,
    ruleSetDigest: "digest",
    repositorySnapshotId: SNAPSHOT,
    repositoryCommit: COMMIT,
    requestedAt: new Date(),
    completedAt: null,
    assessmentCase: { assessment: { ownerId: OWNER } },
    rules: [
      { ...rules[2], ordinal: 0, reusedDecisionId: null },
      { ...rules[8], ordinal: 1, reusedDecisionId: null },
    ],
  };
  const command = {
    status: "PENDING",
    payload: { auditRequestId: REQUEST },
    rootAdmissionRequest: {
      deliveredAt: null as Date | null,
      completedAt: null as Date | null,
      slots: [] as { runId: string }[],
    },
  };
  const prisma = {
    outboxMessage: { findFirst: () => Promise.resolve(command) },
    assessmentRuleAuditRequest: {
      findUnique: () => Promise.resolve(row),
    },
    assessmentRule: { count: () => Promise.resolve(20) },
    assessmentDecisionCoverage: {
      findMany: () =>
        Promise.resolve([
          {
            assessmentRuleId: "Rule-3",
            resolutionState: DECISION_RESOLUTION_STATES.RESOLVED,
            currentDecisionId: DECISION,
            currentDecision: {
              state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
            },
          },
          {
            assessmentRuleId: "Rule-9",
            resolutionState: pending
              ? DECISION_RESOLUTION_STATES.PENDING
              : waiting
                ? DECISION_RESOLUTION_STATES.WAITING_FOR_INPUT
                : DECISION_RESOLUTION_STATES.INVESTIGATING,
            currentDecisionId: null,
            currentDecision: null,
          },
        ]),
    },
    assessmentHumanRequest: {
      findMany: () =>
        Promise.resolve(waiting ? [{ assessmentRuleId: "Rule-9" }] : []),
    },
    assessmentRuleAuditItem: {
      findMany: () => Promise.resolve(row.rules),
    },
    assessmentRuleDecision: {
      // The request's own decisions are looked up by auditRequestId; the verdict held before the request has none.
      findMany: (args: { where: { auditRequestId?: string } }) =>
        Promise.resolve(
          args.where.auditRequestId
            ? [
                {
                  assessmentRuleId: "Rule-3",
                  decisionId: DECISION,
                  state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
                },
              ]
            : [{ assessmentRuleId: "Rule-3", compliance: "NON_COMPLIANT" }],
        ),
    },
  };
  const service = new AssessmentRuleAuditService(
    prisma as unknown as PrismaService,
    {} as OutboxRepository,
    {} as AssessmentCaseSupport,
    noOpAuditWriter(),
  );

  const first = await service.request(ASSESSMENT, OWNER, randomUUID(), REQUEST);
  expect([first.ready, first.requested, first.notRequested]).toEqual([
    1, 2, 18,
  ]);
  expect(first.rules.map((rule) => rule.progress)).toEqual([
    RULE_AUDIT_PROGRESS_STATES.RESULT_READY,
    RULE_AUDIT_PROGRESS_STATES.INVESTIGATING,
  ]);
  // Figma 77: each rule reports the verdict it held before this request (none for Rule-9).
  expect(first.rules.map((rule) => rule.previousCompliance)).toEqual([
    "NON_COMPLIANT",
    null,
  ]);
  waiting = true;
  const second = await service.request(
    ASSESSMENT,
    OWNER,
    randomUUID(),
    REQUEST,
  );
  expect(second.rules.map((rule) => rule.progress)).toEqual([
    RULE_AUDIT_PROGRESS_STATES.RESULT_READY,
    RULE_AUDIT_PROGRESS_STATES.WAITING_FOR_CUSTOMER,
  ]);
  expect(second.rules[0]?.decisionId).toBe(DECISION);
  waiting = false;
  pending = true;
  row.status = RULE_AUDIT_STATUSES.QUEUED;
  const phases = [
    ["PENDING", null, [], RULE_AUDIT_DISPATCH_STATES.WAITING_FOR_DISPATCH],
    ["PUBLISHED", null, [], RULE_AUDIT_DISPATCH_STATES.WAITING_FOR_WORKER],
    [
      "PUBLISHED",
      new Date(),
      [],
      RULE_AUDIT_DISPATCH_STATES.WAITING_FOR_CAPACITY,
    ],
    [
      "PUBLISHED",
      new Date(),
      [{ runId: randomUUID() }],
      RULE_AUDIT_DISPATCH_STATES.STARTING,
    ],
    ["DLQ", null, [], RULE_AUDIT_DISPATCH_STATES.BLOCKED],
  ] as const;
  for (const [status, deliveredAt, slots, expected] of phases) {
    command.status = status;
    command.rootAdmissionRequest.deliveredAt = deliveredAt;
    command.rootAdmissionRequest.slots = [...slots];
    const projection = await service.request(
      ASSESSMENT,
      OWNER,
      randomUUID(),
      REQUEST,
    );
    expect(projection.dispatchState).toBe(expected);
    expect(projection.rules.map((rule) => rule.progress)).toEqual([
      RULE_AUDIT_PROGRESS_STATES.RESULT_READY,
      RULE_AUDIT_PROGRESS_STATES.QUEUED,
    ]);
  }
  command.payload.auditRequestId = randomUUID();
  expect(
    (await service.request(ASSESSMENT, OWNER, randomUUID(), REQUEST))
      .dispatchState,
  ).toBe(RULE_AUDIT_DISPATCH_STATES.UNAVAILABLE);
  row.status = RULE_AUDIT_STATUSES.RUNNING;
  // The runtime is executing the request, so the unresolved rule is being investigated before any decision is saved.
  const running = await service.request(
    ASSESSMENT,
    OWNER,
    randomUUID(),
    REQUEST,
  );
  expect(running.rules.map((rule) => rule.progress)).toEqual([
    RULE_AUDIT_PROGRESS_STATES.RESULT_READY,
    RULE_AUDIT_PROGRESS_STATES.INVESTIGATING,
  ]);
  row.rules.pop();
  const laterScope = await service.request(
    ASSESSMENT,
    OWNER,
    randomUUID(),
    REQUEST,
  );
  expect([
    laterScope.requested,
    laterScope.notRequested,
    laterScope.totalPinned,
  ]).toEqual([1, 19, 20]);
});

it("[RED] preserves FAILED catalog progress for an unresolved rule from a prior failed request after another rule finishes later", async () => {
  const tx = {
    $queryRaw: () => Promise.resolve([]),
    assessment: {
      findUnique: () =>
        Promise.resolve({
          id: ASSESSMENT,
          ownerId: OWNER,
          lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
          domainCase: {
            assessmentId: ASSESSMENT,
            auditMode: ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED,
            auditRequestRevision: 2,
            caseRevision: 0,
            ruleSetVersionId: RULE_SET,
            repositorySnapshotId: SNAPSHOT,
            repositoryCommit: COMMIT,
          },
          repositoryPin: null,
          ruleSetPin: null,
        }),
    },
    complianceRuleSetVersion: {
      findUnique: () =>
        Promise.resolve({
          id: RULE_SET,
          ruleSetDigest: "digest",
        }),
    },
    assessmentRule: {
      count: () => Promise.resolve(3),
      findMany: () =>
        Promise.resolve([
          {
            assessmentRuleId: "Rule-1",
            assessmentRuleVersion: "v1",
            concept: "Rule 1",
            legalIntent: "Intent 1",
            contract: null,
            legalRequirementLinks: [],
          },
          {
            assessmentRuleId: "Rule-2",
            assessmentRuleVersion: "v1",
            concept: "Rule 2",
            legalIntent: "Intent 2",
            contract: null,
            legalRequirementLinks: [],
          },
          {
            assessmentRuleId: "Rule-3",
            assessmentRuleVersion: "v1",
            concept: "Rule 3",
            legalIntent: "Intent 3",
            contract: null,
            legalRequirementLinks: [],
          },
        ]),
    },
    assessmentRuleAuditItem: {
      findMany: () =>
        Promise.resolve([
          {
            assessmentRuleId: "Rule-1",
            request: { status: RULE_AUDIT_STATUSES.FAILED, requestRevision: 1 },
          },
          {
            assessmentRuleId: "Rule-2",
            request: { status: RULE_AUDIT_STATUSES.FAILED, requestRevision: 1 },
          },
          {
            assessmentRuleId: "Rule-3",
            request: {
              status: RULE_AUDIT_STATUSES.COMPLETED,
              requestRevision: 2,
            },
          },
        ]),
    },
    assessmentDecisionCoverage: {
      findMany: () =>
        Promise.resolve([
          {
            assessmentRuleId: "Rule-1",
            resolutionState: DECISION_RESOLUTION_STATES.RESOLVED,
            currentDecisionId: DECISION,
            currentDecision: {
              state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
              compliance: "COMPLIANT",
              decision: null,
            },
          },
          {
            assessmentRuleId: "Rule-2",
            resolutionState: DECISION_RESOLUTION_STATES.PENDING,
            currentDecisionId: null,
            currentDecision: null,
          },
          {
            assessmentRuleId: "Rule-3",
            resolutionState: DECISION_RESOLUTION_STATES.RESOLVED,
            currentDecisionId: randomUUID(),
            currentDecision: {
              state: ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
              compliance: "COMPLIANT",
              decision: null,
            },
          },
        ]),
    },
    assessmentHumanRequest: {
      findMany: () => Promise.resolve([]),
    },
    assessmentRuleAuditRequest: {
      findFirst: () =>
        Promise.resolve({
          requestId: randomUUID(),
          status: RULE_AUDIT_STATUSES.COMPLETED,
          rules: [{ assessmentRuleId: "Rule-3" }],
        }),
    },
    ruleCatalogGroupMembership: {
      findMany: () => Promise.resolve([]),
    },
  };
  const service = new AssessmentRuleAuditService(
    { $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) } as never,
    { enqueue: jest.fn() } as never,
    {
      loadPins: jest.fn(),
    } as never,
    { record: jest.fn() } as never,
  );
  const view = await service.catalog(ASSESSMENT, OWNER, randomUUID(), 0, 10);
  const byId = new Map(view.rules.map((r) => [r.assessmentRuleId, r.progress]));
  expect(byId.get("Rule-1")).toBe(RULE_AUDIT_PROGRESS_STATES.RESULT_READY);
  expect(byId.get("Rule-2")).toBe(RULE_AUDIT_PROGRESS_STATES.FAILED);
  expect(byId.get("Rule-3")).toBe(RULE_AUDIT_PROGRESS_STATES.RESULT_READY);
});

it("rejects selected-rule audit submit with 402 PAYMENT_REQUIRED when customer wallet has zero spendable balance", async () => {
  const f = submitFixture();
  f.tx.billingWallet.findUnique.mockResolvedValue({
    availableCredits: 0n,
    balanceMicrocredits: 0n,
    accountingUnitVersion: 1,
  });

  await expect(
    f.service.submit(ASSESSMENT, OWNER, randomUUID(), submission(["Rule-3"])),
  ).rejects.toMatchObject({
    status: 402,
    response: { problem: { code: BILLING_ERROR_CODES.paymentRequired } },
  });
  expect(f.created).not.toHaveBeenCalled();
  expect(f.enqueued).not.toHaveBeenCalled();
});

it("accepts verified pinned provenance citations with parentContexts when validating ruleAuditCatalogSchema in catalog()", async () => {
  const docRowId = randomUUID();
  const legalSourceVersionId = randomUUID();
  const content = "a) Có hợp đồng chuyển dữ liệu xuyên biên giới.";
  const contentSha256 = `sha256:${sha256Hex(content)}`;
  const tx = {
    $queryRaw: () => Promise.resolve([]),
    assessment: {
      findUnique: () =>
        Promise.resolve({
          id: ASSESSMENT,
          ownerId: OWNER,
          lifecycleState: ASSESSMENT_LIFECYCLE_STATES.ACTIVE,
          domainCase: {
            assessmentId: ASSESSMENT,
            auditMode: ASSESSMENT_AUDIT_MODES.LEGACY_FULL,
            auditRequestRevision: 0,
            caseRevision: 0,
            ruleSetVersionId: RULE_SET,
            repositorySnapshotId: SNAPSHOT,
            repositoryCommit: COMMIT,
          },
          repositoryPin: null,
          ruleSetPin: null,
        }),
    },
    complianceRuleSetVersion: {
      findUnique: () =>
        Promise.resolve({
          id: RULE_SET,
          ruleSetDigest: "digest",
        }),
    },
    assessmentRule: {
      count: () => Promise.resolve(1),
      findMany: () =>
        Promise.resolve([
          {
            assessmentRuleId: "Rule-Provenance",
            assessmentRuleVersion: "v1",
            concept: "Cross-border contract",
            legalIntent: "Intent",
            contract: null,
            legalRequirementLinks: [
              {
                legalRequirement: {
                  legalRequirementId: "LR-1",
                  title: "Contract requirement",
                  qualifiers: [],
                  provenance: [
                    {
                      legalSourceVersionId,
                      documentId: "91-2025-QH15",
                      locator: "art-20::cl-6::pt-a",
                      contentSha256,
                      chunk: {
                        legalSourceVersionId,
                        documentId: "91-2025-QH15",
                        locator: "art-20::cl-6::pt-a",
                        content,
                        contentSha256,
                        hierarchy: {
                          articleTitle: "Điều 20. Chuyển dữ liệu",
                          clauseLeadIn: "6. Điều kiện chuyển dữ liệu:",
                        },
                        sourceDocument: {
                          id: docRowId,
                          legalSourceVersionId,
                          documentId: "91-2025-QH15",
                          title: "Luật Bảo vệ dữ liệu cá nhân",
                          sourceUrl: null,
                          sourceSha256: null,
                          sourceEffectStatus: "EFFECTIVE",
                          effectiveDate: new Date("2026-01-01T00:00:00Z"),
                          originalFileName: "91.pdf",
                          blobSha256: "b".repeat(64),
                        },
                      },
                    },
                  ],
                },
              },
            ],
          },
        ]),
    },
    assessmentRuleAuditItem: { findMany: () => Promise.resolve([]) },
    assessmentDecisionCoverage: { findMany: () => Promise.resolve([]) },
    assessmentHumanRequest: { findMany: () => Promise.resolve([]) },
    assessmentRuleAuditRequest: { findFirst: () => Promise.resolve(null) },
    ruleCatalogGroupMembership: { findMany: () => Promise.resolve([]) },
  };
  const service = new AssessmentRuleAuditService(
    { $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) } as never,
    { enqueue: jest.fn() } as never,
    { loadPins: jest.fn() } as never,
    { record: jest.fn() } as never,
  );

  const view = await service.catalog(ASSESSMENT, OWNER, randomUUID(), 0, 10);
  expect(view.rules[0]?.legalRequirements[0]?.sources[0]).toMatchObject({
    locator: "art-20::cl-6::pt-a",
    provenanceVerified: true,
    rawContent: content,
    parentContexts: [
      { locator: "art-20", content: "Điều 20. Chuyển dữ liệu" },
      { locator: "art-20::cl-6", content: "6. Điều kiện chuyển dữ liệu:" },
    ],
  });
});
