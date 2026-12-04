import { describe, expect, it, jest } from "@jest/globals";
import { UsageAnalyticsReader } from "./usage-analytics.reader.js";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { MODEL_USAGE_RECORD_KINDS } from "@lcsp/contracts/billing";

describe("Customer usage settled charges", () => {
  it.each([123456789n, 0n, null])(
    "reads owner-scoped settlement debit %s without treating missing settlement as zero",
    async (debit) => {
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
      const tx = { $queryRaw: query, modelUsageReceipt: { findMany } };
      const prisma = {
        $transaction: (action: (value: typeof tx) => unknown) =>
          Promise.resolve(action(tx)),
      };
      const report = await new UsageAnalyticsReader(
        prisma as unknown as PrismaService,
      ).read({ userId: "owner", page: 1, pageSize: 25 });
      expect(report.items[0]).toHaveProperty(
        "debitedMicrocredits",
        debit?.toString() ?? null,
      );
      expect(findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            recordKind: MODEL_USAGE_RECORD_KINDS.SETTLEMENT,
            admission: { userId: "owner" },
            invocationId: { in: ["call"] },
          }),
        }),
      );
    },
  );
});
