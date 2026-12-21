import { describe, expect, it, jest } from "@jest/globals";
import { UsageAnalyticsReader } from "./usage-analytics.reader.js";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import {
  USAGE_METADATA_SOURCES,
  USAGE_INFERRED_FEATURES,
  MODEL_USAGE_RECORD_KINDS,
  MODEL_USAGE_OPERATIONAL_WARNINGS,
} from "@lcsp/contracts/billing";

describe("Customer usage settled charges", () => {
  it.each(
    [123456789n, 0n, null].flatMap((debit) => [
      { debit, userId: "owner" },
      { debit, userId: undefined },
    ]),
  )(
    "reads settlement debit $debit for user filter $userId without inventing zero",
    async ({ debit, userId }) => {
      const query = jest.fn<() => Promise<unknown[]>>().mockResolvedValue([]);
      const findMany = jest
        .fn<(input: unknown) => Promise<unknown[]>>()
        .mockResolvedValueOnce([
          {
            telemetryEventId: "event",
            observedInvocationId: "call",
            provider: "custom",
            model: "custom-model",
            attemptStatus: null,
            referenceCostSnapshot: null,
            occurredAt: new Date("2026-12-04T00:00:00Z"),
            observedChargeMicrocredits: 999999n,
          },
        ])
        .mockResolvedValueOnce(
          debit === null
            ? []
            : [{ invocationId: "call", debitedMicrocredits: debit }],
        );
      const tx = {
        $queryRaw: query,
        modelUsageReceipt: { findMany },
        user: {
          findMany: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
        },
      };
      const prisma = {
        $transaction: (action: (value: typeof tx) => unknown) =>
          Promise.resolve(action(tx)),
      };
      const report = await new UsageAnalyticsReader(
        prisma as unknown as PrismaService,
      ).read({ userId, page: 1, pageSize: 25 });
      expect(report.items[0]).toHaveProperty(
        "debitedMicrocredits",
        debit?.toString() ?? null,
      );
      expect(findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            recordKind: MODEL_USAGE_RECORD_KINDS.SETTLEMENT,
            ...(userId ? { admission: { userId } } : {}),
            invocationId: { in: ["call"] },
          }),
        }),
      );
    },
  );
});

describe("Admin chart aggregates", () => {
  it("aggregates users, hourly trends and settled credits across the filtered period before pagination", async () => {
    const query = jest
      .fn<(input: unknown) => Promise<unknown[]>>()
      .mockResolvedValue([]);
    const tx = {
      $queryRaw: query,
      modelUsageReceipt: {
        findMany: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
      },
    };
    const prisma = {
      $transaction: (action: (value: typeof tx) => unknown) =>
        Promise.resolve(action(tx)),
    };
    await new UsageAnalyticsReader(prisma as unknown as PrismaService).read({
      page: 2,
      pageSize: 20,
    });
    const sql = query.mock.calls[0][0] as {
      strings: string[];
      values: unknown[];
    };
    expect(sql.strings.join(" ")).toContain("debitedMicrocredits");
    expect(sql.strings.join(" ")).toContain('person."displayName"');
    expect(sql.strings.join(" ")).toContain('AS "displayName"');
    expect(sql.strings.join(" ")).toContain('LEFT JOIN "User"');
    expect(sql.values).toContain("USER");
    expect(sql.values).toContain("HOUR");
    expect(sql.strings.join(" ")).not.toContain("LIMIT");
  });
});

describe("Admin email search", () => {
  it("binds normalized email in both aggregate/page queries and retains the authenticated owner predicate", async () => {
    const query = jest
      .fn<(input: unknown) => Promise<unknown[]>>()
      .mockResolvedValue([]);
    const tx = {
      $queryRaw: query,
      modelUsageReceipt: {
        findMany: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
      },
      user: {
        findMany: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
      },
    };
    const prisma = {
      $transaction: (action: (value: typeof tx) => unknown) =>
        Promise.resolve(action(tx)),
    };
    await new UsageAnalyticsReader(prisma as unknown as PrismaService).read({
      userId: "owner",
      userEmail: "QA-1@example.com",
      userEmailDomain: "workspace.example",
      page: 1,
      pageSize: 20,
    });
    expect(query).toHaveBeenCalledTimes(2);
    for (const call of query.mock.calls) {
      const sql = call[0] as { strings: string[]; values: unknown[] };
      expect(sql.strings.join(" ")).toContain("lower(person.email)");
      expect(sql.values).toContain("qa-1@example.com");
      expect(sql.values).toContain("owner");
      expect(sql.values).toContain("workspace.example");
      expect(sql.strings.join(" ")).toContain("split_part(lower(person.email)");
      expect(sql.strings.join(" ")).not.toContain("qa-1@example.com");
    }
  });
});

describe("Historical usage evidence", () => {
  it("recovers only physical invocation timing with matching run/assessment and identifies inferred feature counts", async () => {
    const query = jest
      .fn<(input: unknown) => Promise<unknown[]>>()
      .mockResolvedValue([]);
    const tx = {
      $queryRaw: query,
      modelUsageReceipt: {
        findMany: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
      },
      user: {
        findMany: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
      },
    };
    const prisma = {
      $transaction: (action: (value: typeof tx) => unknown) =>
        Promise.resolve(action(tx)),
    };
    await new UsageAnalyticsReader(prisma as unknown as PrismaService).read({
      page: 1,
      pageSize: 20,
    });
    const sql = (query.mock.calls[0][0] as { strings: string[] }).strings.join(
      " ",
    );
    expect(sql).toContain("settlement_invocation_id");
    expect(sql).toContain('e."runId" = u."runId"');
    expect(sql).toContain("IS NOT DISTINCT FROM");
    expect(sql).toContain("inferredFeatureInvocations");
    expect(sql).toContain("count(DISTINCT");
  });
});

it("projects evidence provenance without inventing a settlement charge", async () => {
  const query = jest
    .fn<(input: unknown) => Promise<unknown[]>>()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([
      {
        id: "row",
        durationMs: 1200,
        operationType: USAGE_INFERRED_FEATURES.assessment,
        durationSource: USAGE_METADATA_SOURCES.runtime,
        operationTypeSource: USAGE_METADATA_SOURCES.inferred,
      },
    ]);
  const findMany = jest
    .fn<(input: unknown) => Promise<unknown[]>>()
    .mockResolvedValueOnce([
      {
        id: "row",
        telemetryEventId: "event",
        observedInvocationId: "call",
        userId: null,
        runId: "run",
        assessmentId: "assessment",
        agentRole: "assessment-root",
        provider: "custom",
        model: "custom-model",
        attemptStatus: null,
        failureClass: null,
        referenceCostSnapshot: null,
        occurredAt: new Date("2026-12-04T00:00:00Z"),
        observedChargeMicrocredits: 999999n,
      },
    ])
    .mockResolvedValueOnce([]);
  const tx = {
    $queryRaw: query,
    modelUsageReceipt: { findMany },
    user: {
      findMany: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
    },
  };
  const prisma = {
    $transaction: (action: (value: typeof tx) => unknown) =>
      Promise.resolve(action(tx)),
  };
  const report = await new UsageAnalyticsReader(
    prisma as unknown as PrismaService,
  ).read({ page: 1, pageSize: 20 });
  expect(report.items[0]).toMatchObject({
    durationMs: 1200,
    durationSource: USAGE_METADATA_SOURCES.runtime,
    operationType: USAGE_INFERRED_FEATURES.assessment,
    operationTypeSource: USAGE_METADATA_SOURCES.inferred,
    debitedMicrocredits: null,
  });
});

it("projects operational warnings from immutable admission and exact financial receipt without changing a completed attempt", async () => {
  const findMany = jest
    .fn<() => Promise<unknown[]>>()
    .mockResolvedValueOnce([
      {
        telemetryEventId: "event",
        observedInvocationId: "call",
        provider: "custom",
        model: "model",
        attemptStatus: "COMPLETED",
        referenceCostSnapshot: null,
        occurredAt: new Date("2026-12-06T00:00:00Z"),
      },
    ])
    .mockResolvedValueOnce([
      {
        invocationId: "call",
        debitedMicrocredits: 200n,
        calculatedMicrocredits: 200n,
        outputTokens: 100n,
        finishReason: "max_tokens",
        providerCompletionState: "COMPLETED",
        admission: {
          initialExposureMicrocredits: 100n,
          appliedMaxOutputTokens: 100,
        },
      },
    ]);
  const tx = {
    $queryRaw: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
    modelUsageReceipt: { findMany },
    user: {
      findMany: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
    },
  };
  const prisma = {
    $transaction: (action: (value: typeof tx) => unknown) =>
      Promise.resolve(action(tx)),
  };
  const report = await new UsageAnalyticsReader(
    prisma as unknown as PrismaService,
  ).read({ page: 1, pageSize: 20 });
  expect(report.items[0].operationalWarnings).toEqual([
    MODEL_USAGE_OPERATIONAL_WARNINGS.costAboveEstimate,
    MODEL_USAGE_OPERATIONAL_WARNINGS.outputLimitReached,
  ]);
  expect(report.items[0].attemptStatus).toBe("COMPLETED");
  expect(report.items[0].expectedCostMicrocredits).toBe("100");
  expect(report.items[0].calculatedMicrocredits).toBe("200");
  expect(report.items[0].debitedMicrocredits).toBe("200");
});

it("configures a 15s interactive transaction timeout for remote DB analytics reads", async () => {
  const tx = {
    $queryRaw: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
    modelUsageReceipt: {
      findMany: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
    },
    user: {
      findMany: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
    },
  };
  const $transaction = jest.fn(
    (action: (value: typeof tx) => unknown, _options?: unknown) =>
      Promise.resolve(action(tx)),
  );
  await new UsageAnalyticsReader({
    $transaction,
  } as unknown as PrismaService).read({
    page: 1,
    pageSize: 20,
  });
  expect($transaction).toHaveBeenCalledWith(
    expect.any(Function),
    expect.objectContaining({ timeout: 15_000 }),
  );
});

it("emits literal partial-index predicate and non-null invocation guard for AssessmentRuntimeEvent lateral join", async () => {
  // Why: PostgreSQL cannot match a partial expression index when the WHERE constant is a bind parameter ($n).
  // How: Assert the generated SQL contains the literal MODEL_CALL_COMPLETED predicate and observedInvocationId guard.
  const query = jest
    .fn<(input: unknown) => Promise<unknown[]>>()
    .mockResolvedValue([]);
  const tx = {
    $queryRaw: query,
    modelUsageReceipt: {
      findMany: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
    },
    user: {
      findMany: jest.fn<() => Promise<unknown[]>>().mockResolvedValue([]),
    },
  };
  await new UsageAnalyticsReader({
    $transaction: (action: (value: typeof tx) => unknown) =>
      Promise.resolve(action(tx)),
  } as unknown as PrismaService).read({
    page: 1,
    pageSize: 20,
  });

  const sqlArg = query.mock.calls[0]?.[0] as
    | { strings?: readonly string[] }
    | undefined;
  const rawSql = (sqlArg?.strings ?? []).join("?");
  expect(rawSql).toContain(
    `e."outputSummaryJson"->'agentStreamEvent'->>'eventType' = 'MODEL_CALL_COMPLETED'`,
  );
  expect(rawSql).toContain(`u."observedInvocationId" IS NOT NULL`);
});
