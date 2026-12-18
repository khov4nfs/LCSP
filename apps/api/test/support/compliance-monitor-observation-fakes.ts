import { randomUUID } from "node:crypto";
import type { PrismaService } from "../../src/infrastructure/prisma/prisma.service.js";

type Row = Record<string, unknown>;

export interface FakeMonitorSeed {
  id: string;
  ownerId: string;
  enabled?: boolean;
  monitorGitChanges?: boolean;
  pausedReason?: string | null;
  consecutiveFailures?: number;
  repositories: Array<{
    repositoryKey: string;
    baselineCommit: string;
    branch?: string;
    lastObservedCommit?: string | null;
  }>;
}

/**
 * In-memory stand-in for the Prisma calls the head observer and the freshness projector make. Only the monitoring
 * tables exist: touching any other model (an assessment, a decision, a report) throws, which is how tests prove the
 * observer never starts or changes a reassessment. It also enforces the two database guarantees the observer relies
 * on: a unique dedupe key per monitor and one open repository-change event per monitor.
 */
export function fakeObservationPrisma(seed: FakeMonitorSeed) {
  const monitor: Row = {
    id: seed.id,
    ownerId: seed.ownerId,
    enabled: seed.enabled ?? true,
    monitorGitChanges: seed.monitorGitChanges ?? true,
    pausedReason: seed.pausedReason ?? null,
    consecutiveFailures: seed.consecutiveFailures ?? 0,
    freshnessStatus: "CURRENT",
    freshnessReasons: ["NO_MATERIAL_CHANGE_OBSERVED"],
    freshnessEvaluatedAt: null,
  };
  const repositories: Row[] = seed.repositories.map((repository) => ({
    monitorId: seed.id,
    state: "ACTIVE",
    branch: "main",
    lastObservedCommit: null,
    lastObservedAt: null,
    nextCheckAt: new Date(0),
    branchMissCount: 0,
    ...repository,
  }));
  const events: Row[] = [];
  const OPEN = ["COALESCING", "READY", "AWAITING_APPROVAL"];

  const matches = (row: Row, where: Row): boolean =>
    Object.entries(where).every(([key, expected]) => {
      const actual = row[key];
      if (expected && typeof expected === "object" && "in" in expected) {
        return (expected.in as unknown[]).includes(actual);
      }
      return actual === expected;
    });

  const apply = (row: Row, data: Row) => {
    for (const [key, value] of Object.entries(data)) {
      if (value === undefined) continue;
      if (
        value &&
        typeof value === "object" &&
        "increment" in value &&
        typeof value.increment === "number"
      ) {
        row[key] = (row[key] as number) + value.increment;
      } else {
        row[key] = value;
      }
    }
  };

  const guardEvents = () => {
    const keys = events.map((event) =>
      JSON.stringify([event.monitorId, event.dedupeKey]),
    );
    if (new Set(keys).size !== keys.length) {
      throw new Error("unique violation: (monitorId, dedupeKey)");
    }
    const open = events.filter(
      (event) =>
        event.kind === "REPOSITORY_VERSION_CHANGED" &&
        OPEN.includes(event.state as string),
    );
    if (open.length > 1) {
      throw new Error("unique violation: one open event per monitor and kind");
    }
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
      updateMany: ({ where, data }: { where: Row; data: Row }) => {
        if (!matches(monitor, where)) return Promise.resolve({ count: 0 });
        apply(monitor, data);
        return Promise.resolve({ count: 1 });
      },
    },
    complianceMonitorRepository: {
      findFirst: ({ where }: { where: Row }) =>
        Promise.resolve(
          repositories.find((row) => matches(row, where)) ?? null,
        ),
      findMany: ({ where }: { where: Row }) =>
        Promise.resolve(repositories.filter((row) => matches(row, where))),
      updateMany: ({ where, data }: { where: Row; data: Row }) => {
        const found = repositories.filter((row) => matches(row, where));
        for (const row of found) apply(row, data);
        return Promise.resolve({ count: found.length });
      },
    },
    complianceChangeEvent: {
      findFirst: ({ where }: { where: Row }) =>
        Promise.resolve(events.find((row) => matches(row, where)) ?? null),
      findMany: ({ where }: { where: Row }) =>
        Promise.resolve(events.filter((row) => matches(row, where))),
      create: ({ data }: { data: Row }) => {
        const row: Row = {
          id: randomUUID(),
          planSummary: null,
          settleAt: null,
          ...data,
        };
        events.push(row);
        try {
          guardEvents();
        } catch (error) {
          events.pop();
          throw error;
        }
        return Promise.resolve(row);
      },
      updateMany: ({ where, data }: { where: Row; data: Row }) => {
        const found = events.filter((row) => matches(row, where));
        for (const row of found) apply(row, data);
        guardEvents();
        return Promise.resolve({ count: found.length });
      },
    },
    complianceMonitorRun: { count: () => Promise.resolve(0) },
  };
  const tx = new Proxy(models, {
    get(target, property) {
      if (property in target) return target[property as keyof typeof target];
      throw new Error(`observer touched ${String(property)}`);
    },
  });
  const prisma = {
    $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx),
  } as unknown as PrismaService;

  return {
    prisma,
    monitor,
    repositories,
    events,
    repository: (key: string) =>
      repositories.find((row) => row.repositoryKey === key) as Row,
  };
}
