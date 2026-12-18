import { randomUUID } from "node:crypto";
import type { PrismaService } from "../../src/infrastructure/prisma/prisma.service.js";

type Row = Record<string, unknown>;

export interface FakeEventSeed {
  id?: string;
  kind?: string;
  state?: string;
  ownerId?: string;
  payload?: unknown;
  planSummary?: unknown;
  reassessmentId?: string | null;
  createdAt?: Date;
}

export interface FakeChangeEventSeed {
  ownerId?: string;
  monitorId?: string;
  baselineAssessmentId?: string;
  executionPolicy?: string;
  autoReassessConsentedAt?: Date | null;
  budgetPolicy?: unknown;
  enabled?: boolean;
  pausedReason?: string | null;
  consecutiveFailures?: number;
  pins?: Array<{ repositoryKey: string; repositorySnapshotId: string }>;
  events?: FakeEventSeed[];
  /** Settled usage of the base assessment (microcredits) and its executed audit items. */
  settledMicrocredits?: bigint | null;
  executedItems?: number;
  walletMicrocredits?: bigint;
  /** A reassessment that already exists under an idempotency key. */
  reassessments?: Array<{
    id: string;
    idempotencyKey: string;
    targetAssessmentId: string | null;
    status?: string;
  }>;
}

/**
 * In-memory stand-in for the Prisma calls the change-event planner, executor, budget guard, cost estimator and
 * freshness projector make. It interprets the small `where` vocabulary those services use (equality, `in`, `notIn`,
 * `gte`, `OR`) and ignores relation filters on `monitor` (the monitor is always the single seeded one, owner-checked
 * through its own rows). Touching a model it does not know throws.
 */
export function fakeChangeEventPrisma(seed: FakeChangeEventSeed = {}) {
  const ownerId = seed.ownerId ?? "owner-1";
  const monitorId = seed.monitorId ?? "11111111-1111-4111-8111-111111111111";
  const monitor: Row = {
    id: monitorId,
    ownerId,
    baselineAssessmentId: seed.baselineAssessmentId ?? "baseline-1",
    executionPolicy: seed.executionPolicy ?? "NOTIFY_ONLY",
    autoReassessConsentedAt: seed.autoReassessConsentedAt ?? null,
    budgetPolicy: seed.budgetPolicy ?? null,
    enabled: seed.enabled ?? true,
    pausedReason: seed.pausedReason ?? null,
    consecutiveFailures: seed.consecutiveFailures ?? 0,
    freshnessStatus: "CODE_OUTDATED",
    freshnessReasons: [],
    freshnessEvaluatedAt: null,
  };
  const repositories: Row[] = [
    {
      monitorId,
      repositoryKey: "api",
      state: "ACTIVE",
      lastObservedCommit: "b".repeat(40),
      baselineCommit: "a".repeat(40),
    },
  ];
  let clock = 0;
  const events: Row[] = (seed.events ?? []).map((event) => ({
    id: event.id ?? randomUUID(),
    monitorId,
    ownerId: event.ownerId ?? ownerId,
    kind: event.kind ?? "REPOSITORY_VERSION_CHANGED",
    state: event.state ?? "READY",
    dedupeKey: randomUUID(),
    payload: event.payload ?? {
      repositories: {
        api: { baseCommit: "a".repeat(40), targetCommit: "b".repeat(40) },
      },
    },
    planSummary: event.planSummary ?? null,
    reassessmentId: event.reassessmentId ?? null,
    settleAt: null,
    createdAt:
      event.createdAt ?? new Date(Date.UTC(2026, 11, 1, 0, 0, (clock += 1))),
    updatedAt: new Date(0),
  }));
  const runs: Row[] = [];
  const reassessments: Row[] = (seed.reassessments ?? []).map((row) => ({
    baseAssessmentId: monitor.baselineAssessmentId,
    status: "AUDIT_SUBMITTED",
    ...row,
  }));

  const matches = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([key, expected]) => {
      if (key === "monitor" || key === "baseAssessment") return true;
      if (key === "OR") {
        return (expected as Row[]).some((branch) => matches(row, branch));
      }
      const actual = row[key];
      if (
        expected &&
        typeof expected === "object" &&
        !(expected instanceof Date)
      ) {
        const operators = expected as Record<string, unknown>;
        if ("in" in operators) {
          return (operators.in as unknown[]).includes(actual);
        }
        if ("notIn" in operators) {
          return !(operators.notIn as unknown[]).includes(actual);
        }
        if ("gte" in operators) {
          return (actual as Date) >= (operators.gte as Date);
        }
      }
      return actual === expected;
    });

  const apply = (row: Row, data: Row) => {
    for (const [key, value] of Object.entries(data)) {
      if (value !== undefined) row[key] = value;
    }
  };

  const updateMany =
    (rows: Row[]) =>
    ({ where, data }: { where: Row; data: Row }) => {
      const found = rows.filter((row) => matches(row, where));
      for (const row of found) apply(row, data);
      return Promise.resolve({ count: found.length });
    };

  const models = {
    $queryRaw: (_strings: TemplateStringsArray, ...values: unknown[]) =>
      Promise.resolve(
        values[0] === monitor.id && values[1] === monitor.ownerId
          ? [{ id: monitor.id }]
          : [],
      ),
    complianceMonitor: {
      findFirst: ({ where }: { where: Row }) =>
        Promise.resolve(matches(monitor, where) ? monitor : null),
      updateMany: updateMany([monitor]),
    },
    complianceMonitorRepository: {
      findMany: ({ where }: { where: Row }) =>
        Promise.resolve(repositories.filter((row) => matches(row, where))),
      updateMany: updateMany(repositories),
    },
    complianceChangeEvent: {
      findFirst: ({ where }: { where: Row }) =>
        Promise.resolve(events.find((row) => matches(row, where)) ?? null),
      findMany: ({ where }: { where: Row }) =>
        Promise.resolve(
          events
            .filter((row) => matches(row, where))
            .sort(
              (a, b) =>
                (a.createdAt as Date).getTime() -
                (b.createdAt as Date).getTime(),
            ),
        ),
      findFirstOrThrow: ({ where }: { where: Row }) => {
        const found = events.find((row) => matches(row, where));
        return found
          ? Promise.resolve(found)
          : Promise.reject(new Error("not found"));
      },
      updateMany: updateMany(events),
    },
    complianceMonitorRun: {
      create: ({ data }: { data: Row }) => {
        const row = { id: randomUUID(), completedAt: null, ...data };
        runs.push(row);
        return Promise.resolve(row);
      },
      findMany: ({ where }: { where: Row }) =>
        Promise.resolve(runs.filter((row) => matches(row, where))),
      count: ({ where }: { where: Row }) =>
        Promise.resolve(runs.filter((row) => matches(row, where)).length),
    },
    assessment: {
      findFirst: ({ where }: { where: Row }) =>
        Promise.resolve(
          where.ownerId === ownerId && where.id === monitor.baselineAssessmentId
            ? {
                id: monitor.baselineAssessmentId,
                domainCase: { repositories: seed.pins ?? [] },
              }
            : null,
        ),
    },
    assessmentReassessment: {
      findFirst: ({ where }: { where: Row }) =>
        Promise.resolve(
          reassessments.find((row) => {
            if (where.id !== undefined) return row.id === where.id;
            return row.idempotencyKey === where.idempotencyKey;
          }) ?? null,
        ),
    },
    modelUsageReceipt: {
      aggregate: () =>
        Promise.resolve({
          _sum: { chargedMicrocredits: seed.settledMicrocredits ?? null },
        }),
    },
    assessmentRuleAuditItem: {
      count: () => Promise.resolve(seed.executedItems ?? 0),
    },
    user: {
      findUnique: () =>
        Promise.resolve({ role: "CUSTOMER", accessStatus: "ACTIVE" }),
    },
    billingWallet: {
      findUnique: () =>
        Promise.resolve({
          availableCredits: 0n,
          balanceMicrocredits: seed.walletMicrocredits ?? 1_000_000_000n,
          accountingUnitVersion: 2,
        }),
    },
  };
  const tx = new Proxy(models, {
    get(target, property) {
      if (property in target) return target[property as keyof typeof target];
      throw new Error(`touched unexpected model ${String(property)}`);
    },
  });
  const calls = { transactions: 0 };
  const prisma = {
    ...models,
    $transaction: (work: (client: typeof tx) => Promise<unknown>) => {
      calls.transactions += 1;
      return work(tx);
    },
  } as unknown as PrismaService;

  return {
    prisma,
    monitor,
    repositories,
    events,
    runs,
    calls,
    event: (id: string) => events.find((row) => row.id === id) as Row,
  };
}
