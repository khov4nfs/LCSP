import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { Logger } from "@nestjs/common";

import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type { ChangeEventPlannerService } from "../../application/services/change-event-planner.service.js";
import type {
  ClaimedRepository,
  RepositoryHeadObserverService,
} from "../../application/services/repository-head-observer.service.js";
import type { ComplianceMonitoringOptions } from "../../config/compliance-monitoring.config.js";
import { MonitorPollRunner } from "./monitor-poll.runner.js";

const NOW = new Date("2026-12-18T10:00:00.000Z");

// Expected failures are logged by the runner; keep the test output clean.
beforeAll(() => {
  jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
});
afterAll(() => {
  jest.restoreAllMocks();
});

const claim = (repositoryKey: string): ClaimedRepository => ({
  monitorId: "11111111-1111-4111-8111-111111111111",
  ownerId: "owner-1",
  baselineAssessmentId: "assessment-1",
  repositoryKey,
  connectionId: "connection-1",
  repositoryFullName: "acme/api",
  branch: "main",
  baselineCommit: "a".repeat(40),
});

function build(
  claims: ClaimedRepository[],
  options: Partial<ComplianceMonitoringOptions> = {},
) {
  const queryRaw = jest.fn<() => Promise<unknown[]>>();
  queryRaw.mockResolvedValue([]);
  const transaction = jest.fn<() => Promise<ClaimedRepository[]>>();
  transaction.mockResolvedValue(claims);
  // The claim runs inside a short transaction whose result is the claimed rows.
  const findReady = jest.fn<() => Promise<Array<{ id: string }>>>();
  findReady.mockResolvedValue([]);
  const prisma = {
    $queryRaw: queryRaw,
    $transaction: transaction,
    complianceChangeEvent: { findMany: findReady },
  } as unknown as PrismaService;
  const plan = jest.fn<(eventId: string, now?: Date) => Promise<unknown>>();
  plan.mockResolvedValue({ outcome: "NOTIFIED" });
  const observe =
    jest.fn<(claim: ClaimedRepository, now?: Date) => Promise<string>>();
  observe.mockResolvedValue("OK");
  const runner = new MonitorPollRunner(
    prisma,
    { observe } as unknown as RepositoryHeadObserverService,
    {
      enabled: true,
      pollIntervalMs: 900_000,
      settleMs: 600_000,
      batchSize: 20,
      failureThreshold: 5,
      ...options,
    },
    { plan } as unknown as ChangeEventPlannerService,
    // Repository poll tests keep run reconciliation independent of the fake repository claims.
    { reconcile: jest.fn() } as never,
    { sweep: jest.fn() } as never,
  );
  return { runner, observe, prisma, queryRaw, plan, findReady };
}

describe("MonitorPollRunner", () => {
  it("does not start a timer unless monitoring is enabled", () => {
    const setIntervalSpy = jest.spyOn(globalThis, "setInterval");
    try {
      const { runner } = build([], { enabled: false });
      runner.onModuleInit();
      expect(setIntervalSpy).not.toHaveBeenCalled();
      runner.onModuleDestroy();
    } finally {
      setIntervalSpy.mockRestore();
    }
  });

  it("starts an unref'd timer when enabled and stops it on destroy", () => {
    jest.useFakeTimers();
    try {
      const { runner } = build([]);
      runner.onModuleInit();
      expect(jest.getTimerCount()).toBe(1);
      runner.onModuleDestroy();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it("observes every claimed repository and reports what it did", async () => {
    const { runner, observe } = build([claim("api"), claim("web")]);

    const summary = await runner.runOnce(NOW);

    expect(summary).toEqual({
      claimed: 2,
      observed: 2,
      failed: 0,
      promoted: 0,
      planned: 0,
    });
    expect(
      observe.mock.calls.map(([repository]) => repository.repositoryKey),
    ).toEqual(["api", "web"]);
    expect(observe.mock.calls.every(([, now]) => now === NOW)).toBe(true);
  });

  it("keeps going when one observation fails", async () => {
    const { runner, observe } = build([claim("api"), claim("web")]);
    observe.mockRejectedValueOnce(new Error("database down"));

    const summary = await runner.runOnce(NOW);

    expect(summary).toEqual({
      claimed: 2,
      observed: 1,
      failed: 1,
      promoted: 0,
      planned: 0,
    });
    expect(observe).toHaveBeenCalledTimes(2);
  });

  it("never runs two cycles at once in one process", async () => {
    const { runner, observe } = build([claim("api")]);
    let release: () => void = () => undefined;
    observe.mockImplementationOnce(
      () => new Promise<string>((resolve) => (release = () => resolve("OK"))),
    );

    const first = runner.runOnce(NOW);
    await new Promise((resolve) => setImmediate(resolve));
    await expect(runner.runOnce(NOW)).resolves.toBeNull();
    release();
    await expect(first).resolves.toMatchObject({ observed: 1 });
  });

  it("returns null and stays usable when the claim itself fails", async () => {
    const { runner, prisma } = build([claim("api")]);
    (
      prisma.$transaction as unknown as jest.Mock<() => Promise<never>>
    ).mockRejectedValueOnce(new Error("connection reset"));
    await expect(runner.runOnce(NOW)).resolves.toBeNull();
    await expect(runner.runOnce(NOW)).resolves.toMatchObject({ claimed: 1 });
  });

  it("promotes settled events through a single statement", async () => {
    const { runner, queryRaw } = build([]);
    queryRaw.mockResolvedValueOnce([{ id: "e1" }, { id: "e2" }]);

    const summary = await runner.runOnce(NOW);

    expect(summary?.promoted).toBe(2);
  });

  it("hands READY events of enabled monitors to the planner and never starts a reassessment itself", async () => {
    const { runner, plan, findReady, prisma } = build([]);
    findReady.mockResolvedValueOnce([{ id: "e1" }, { id: "e2" }]);

    const summary = await runner.runOnce(NOW);

    expect(summary?.planned).toBe(2);
    expect(plan.mock.calls).toEqual([
      ["e1", NOW],
      ["e2", NOW],
    ]);
    const query = findReady.mock.calls[0] as unknown as [
      { where: Record<string, unknown>; take: number },
    ];
    expect(query[0].where).toMatchObject({
      state: "READY",
      monitor: { enabled: true, pausedReason: null },
    });
    expect(query[0].take).toBe(20);
    // The runner itself only reads events; every state change and spend decision belongs to the planner.
    expect(Object.keys(prisma).sort()).toEqual([
      "$queryRaw",
      "$transaction",
      "complianceChangeEvent",
    ]);
  });

  it("keeps planning the other events when one plan fails", async () => {
    const { runner, plan, findReady } = build([]);
    findReady.mockResolvedValueOnce([{ id: "e1" }, { id: "e2" }]);
    plan.mockRejectedValueOnce(new Error("provider down"));

    const summary = await runner.runOnce(NOW);

    expect(summary?.planned).toBe(1);
    expect(plan).toHaveBeenCalledTimes(2);
  });
});
