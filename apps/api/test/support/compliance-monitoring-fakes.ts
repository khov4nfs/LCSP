import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../../src/infrastructure/prisma/prisma.service.js";

type Row = Record<string, unknown> & {
  id: string;
  ownerId: string;
  updatedAt: Date;
  repositories: Array<Record<string, unknown>>;
};

export interface FakeBaseline {
  id: string;
  ownerId: string;
  lifecycleState: string | null;
  repositories: Array<{
    repositoryKey: string;
    connectionId: string;
    repositoryFullName: string;
    repositoryCommit: string;
    branch: string | null;
  }>;
}

/**
 * Minimal in-memory stand-in for the Prisma calls the monitoring handlers make. It honours the owner predicate,
 * compare-and-set on `updatedAt` and the child repository rows, so handler behaviour can be tested without a database.
 */
export function fakeMonitoringPrisma(baselines: FakeBaseline[]) {
  const monitors = new Map<string, Row>();
  const events: Array<Record<string, unknown>> = [];
  let clock = Date.parse("2026-12-18T00:00:00.000Z");
  const tick = () => new Date((clock += 1000));

  const matches = (
    row: Record<string, unknown>,
    where: Record<string, unknown>,
  ) =>
    Object.entries(where).every(([key, expected]) => {
      const actual = row[key];
      if (expected instanceof Date) {
        return (
          actual instanceof Date && actual.getTime() === expected.getTime()
        );
      }
      if (expected && typeof expected === "object" && "in" in expected) {
        return (expected.in as unknown[]).includes(actual);
      }
      return actual === expected;
    });

  const complianceMonitor = {
    findFirst: ({ where }: { where: Record<string, unknown> }) =>
      Promise.resolve(
        [...monitors.values()].find((row) => matches(row, where)) ?? null,
      ),
    findFirstOrThrow: async ({ where }: { where: Record<string, unknown> }) => {
      const row = await complianceMonitor.findFirst({ where });
      if (!row) throw new Error("not found");
      return row;
    },
    create: ({ data }: { data: Record<string, unknown> }) => {
      const now = tick();
      const { repositories, ...rest } = data as {
        repositories: { create: Array<Record<string, unknown>> };
      } & Record<string, unknown>;
      const row: Row = {
        id: randomUUID(),
        enabled: true,
        monitorGitChanges: true,
        monitorLegalChanges: true,
        pausedReason: null,
        consecutiveFailures: 0,
        createdAt: now,
        updatedAt: now,
        ...rest,
        budgetPolicy:
          rest.budgetPolicy === Prisma.DbNull ? null : rest.budgetPolicy,
        autoReassessConsentedAt: rest.autoReassessConsentedAt ?? null,
        repositories: repositories.create.map((repository) => ({
          lastObservedCommit: null,
          lastObservedAt: null,
          state: "ACTIVE",
          ...repository,
        })),
      } as unknown as Row;
      monitors.set(row.id, row);
      return Promise.resolve(row);
    },
    updateMany: ({
      where,
      data,
    }: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => {
      const found = [...monitors.values()].filter((row) => matches(row, where));
      for (const row of found) {
        for (const [key, value] of Object.entries(data)) {
          row[key] = value === Prisma.DbNull ? null : value;
        }
        row.updatedAt = tick();
      }
      return Promise.resolve({ count: found.length });
    },
    findMany: ({
      where,
      skip = 0,
      take = 100,
    }: {
      where: Record<string, unknown>;
      skip?: number;
      take?: number;
    }) =>
      Promise.resolve(
        [...monitors.values()]
          .filter((row) => matches(row, where))
          .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
          .slice(skip, skip + take),
      ),
    count: ({ where }: { where: Record<string, unknown> }) =>
      Promise.resolve(
        [...monitors.values()].filter((row) => matches(row, where)).length,
      ),
  };

  const complianceMonitorRepository = {
    findMany: ({
      where,
    }: {
      where: { monitorId: string } & Record<string, unknown>;
    }) => {
      const { monitorId, ...rest } = where;
      return Promise.resolve(
        (monitors.get(monitorId)?.repositories ?? []).filter((repository) =>
          matches(repository, rest),
        ),
      );
    },
    updateMany: ({
      where,
      data,
    }: {
      where: { monitorId: string } & Record<string, unknown>;
      data: Record<string, unknown>;
    }) => {
      const { monitorId, ...rest } = where;
      const row = monitors.get(monitorId);
      const found = (row?.repositories ?? []).filter((repository) =>
        matches(repository, rest),
      );
      for (const repository of found) Object.assign(repository, data);
      return Promise.resolve({ count: found.length });
    },
  };

  const complianceChangeEvent = {
    findMany: ({
      where,
      skip = 0,
      take = 100,
    }: {
      where: Record<string, unknown>;
      skip?: number;
      take?: number;
    }) =>
      Promise.resolve(
        events.filter((row) => matches(row, where)).slice(skip, skip + take),
      ),
    count: ({ where }: { where: Record<string, unknown> }) =>
      Promise.resolve(events.filter((row) => matches(row, where)).length),
  };

  const tx = {
    $queryRaw: () => Promise.resolve([]),
    assessment: {
      findFirst: ({ where }: { where: { id: string; ownerId: string } }) => {
        const baseline = baselines.find(
          (candidate) =>
            candidate.id === where.id && candidate.ownerId === where.ownerId,
        );
        return Promise.resolve(
          baseline
            ? {
                lifecycleState: baseline.lifecycleState,
                domainCase: {
                  auditMode: null,
                  repositories: baseline.repositories.map((pin) => ({
                    ...pin,
                    snapshot: { branch: pin.branch },
                  })),
                },
              }
            : null,
        );
      },
    },
    assessmentRuleAuditRequest: { findFirst: () => Promise.resolve(null) },
    complianceMonitor,
    complianceMonitorRepository,
    complianceChangeEvent,
    complianceMonitorRun: { count: () => Promise.resolve(0) },
  };
  const prisma = {
    ...tx,
    $transaction: (work: unknown) =>
      typeof work === "function"
        ? (work as (client: typeof tx) => Promise<unknown>)(tx)
        : Promise.all(work as Array<Promise<unknown>>),
  } as unknown as PrismaService;
  return {
    prisma,
    monitors,
    events,
    /** Overwrites the stored lifecycle state of a baseline (to simulate it becoming ineligible). */
    setLifecycle: (id: string, lifecycleState: string | null) => {
      const baseline = baselines.find((candidate) => candidate.id === id);
      if (baseline) baseline.lifecycleState = lifecycleState;
    },
  };
}
