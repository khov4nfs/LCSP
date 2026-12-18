import { describe, expect, it } from "@jest/globals";
import { HttpException, HttpStatus } from "@nestjs/common";

import { fakeChangeEventPrisma } from "../../../../../test/support/compliance-change-event-fakes.js";
import { MonitorBudgetGuardService } from "./monitor-budget-guard.service.js";

const NOW = new Date("2026-12-18T10:00:00.000Z");
const OPTIONS = {
  enabled: true,
  pollIntervalMs: 900_000,
  settleMs: 600_000,
  batchSize: 20,
  failureThreshold: 5,
};

function stateOf(
  fake: ReturnType<typeof fakeChangeEventPrisma>,
  consecutiveFailures = 0,
) {
  return new MonitorBudgetGuardService(OPTIONS).budgetState(
    fake.prisma as never,
    {
      ownerId: "owner-1",
      monitorId: fake.monitor.id as string,
      consecutiveFailures,
      correlationId: "cid",
      now: NOW,
    },
  );
}

const run = (status: string, estimatedCredits: number, startedAt: string) => ({
  id: crypto.randomUUID(),
  monitorId: "11111111-1111-4111-8111-111111111111",
  status,
  estimatedCredits,
  startedAt: new Date(startedAt),
});

describe("MonitorBudgetGuardService", () => {
  it("totals this UTC month's RUNNING and COMPLETED runs and counts running ones", async () => {
    const fake = fakeChangeEventPrisma();
    fake.runs.push(
      run("RUNNING", 10, "2026-12-02T00:00:00.000Z"),
      run("COMPLETED", 20, "2026-12-03T00:00:00.000Z"),
      run("FAILED", 99, "2026-12-04T00:00:00.000Z"),
      run("COMPLETED", 500, "2026-11-30T23:59:59.000Z"),
    );
    await expect(stateOf(fake)).resolves.toEqual({
      monthSpendCredits: 30,
      runningRuns: 1,
      circuitOpen: false,
      walletSpendable: true,
    });
  });

  it("opens the circuit at the configured threshold", async () => {
    const fake = fakeChangeEventPrisma();
    await expect(stateOf(fake, 4)).resolves.toMatchObject({
      circuitOpen: false,
    });
    await expect(stateOf(fake, 5)).resolves.toMatchObject({
      circuitOpen: true,
    });
  });

  it("reports an empty wallet as not spendable instead of throwing", async () => {
    const fake = fakeChangeEventPrisma({ walletMicrocredits: 0n });
    await expect(stateOf(fake)).resolves.toMatchObject({
      walletSpendable: false,
    });
  });

  it("propagates unexpected billing failures", async () => {
    const fake = fakeChangeEventPrisma();
    const failing = {
      ...fake.prisma,
      billingWallet: {
        findUnique: () =>
          Promise.reject(
            new HttpException("down", HttpStatus.INTERNAL_SERVER_ERROR),
          ),
      },
    };
    await expect(
      new MonitorBudgetGuardService(OPTIONS).budgetState(failing as never, {
        ownerId: "owner-1",
        monitorId: fake.monitor.id as string,
        consecutiveFailures: 0,
        correlationId: "cid",
        now: NOW,
      }),
    ).rejects.toMatchObject({ status: HttpStatus.INTERNAL_SERVER_ERROR });
  });

  it("treats a stored budget that violates the contract as absent", async () => {
    const fake = fakeChangeEventPrisma({
      executionPolicy: "AUTO_REASSESS",
      autoReassessConsentedAt: NOW,
      budgetPolicy: { monthlyCreditCap: -5 },
    });
    const monitor = await new MonitorBudgetGuardService(OPTIONS).loadMonitor(
      fake.prisma as never,
      { ownerId: "owner-1", monitorId: fake.monitor.id as string },
    );
    expect(monitor?.budgetPolicy).toBeNull();
  });
});
