import { describe, it, expect, jest } from "@jest/globals";
import {
  BILLING_ADMIN_PERIODS,
  BILLING_ADMIN_GATEWAYS,
  BILLING_ADMIN_PAYMENT_FILTERS,
} from "@lcsp/contracts/billing";
import type { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { GetBillingAdminDashboardHandler } from "./get-admin-billing-dashboard.handler.js";
import { GetBillingAdminDashboardQuery } from "./get-admin-billing-dashboard.query.js";

describe("Billing dashboard reporting period", () => {
  for (const [period, days, start] of [
    [BILLING_ADMIN_PERIODS.mtd, 6, "2026-12-01"],
    [BILLING_ADMIN_PERIODS.d7, 7, "2026-11-30"],
    [BILLING_ADMIN_PERIODS.d30, 30, "2026-11-07"],
    [BILLING_ADMIN_PERIODS.d90, 90, "2026-09-08"],
  ] as const) {
    it(`uses the same UTC calendar window for ${period} totals, payments and trend`, async () => {
      const aggregate = jest
        .fn<() => Promise<unknown>>()
        .mockResolvedValue({ _sum: { amountMinorUnits: 100n } });
      const findMany = jest
        .fn<() => Promise<unknown[]>>()
        .mockResolvedValue([]);
      const queryRaw = jest
        .fn<(...args: unknown[]) => Promise<unknown[]>>()
        .mockImplementation((strings) =>
          Promise.resolve(
            String(strings).includes("PaymentTransaction")
              ? [
                  {
                    pendingCount: 0n,
                    pendingAmountVnd: 0n,
                    duplicateCount: 0n,
                    successfulCount: 0n,
                    processedCount: 0n,
                  },
                ]
              : [{ day: "2026-12-06", amountMinorUnits: 100n }],
          ),
        );
      const prisma = {
        billingOrder: { aggregate },
        paymentTransaction: { count: () => Promise.resolve(0), findMany },
        $queryRaw: queryRaw,
      } as unknown as PrismaService;
      const result = await new GetBillingAdminDashboardHandler(prisma).execute(
        new GetBillingAdminDashboardQuery(
          {
            period,
            status: BILLING_ADMIN_PAYMENT_FILTERS.all,
            gateway: BILLING_ADMIN_GATEWAYS.all,
            page: 1,
            pageSize: 20,
          },
          new Date("2026-12-06T15:00:00Z"),
        ),
      );
      expect(result.summary.settledTopUpTrend).toHaveLength(days);
      expect(result.summary.settledTopUpTrend[0].day).toBe(start);
      expect(aggregate.mock.calls[0]).toEqual([
        expect.objectContaining({
          where: expect.objectContaining({
            creditedAt: {
              gte: new Date(`${start}T00:00:00Z`),
              lte: new Date("2026-12-06T15:00:00Z"),
            },
          }),
        }),
      ]);
    });
  }
});

it("reports pending received money and a successful/processed cohort independent of list filters", async () => {
  const prisma = {
    billingOrder: {
      aggregate: () => Promise.resolve({ _sum: { amountMinorUnits: 900n } }),
    },
    paymentTransaction: {
      count: () => Promise.resolve(0),
      findMany: () => Promise.resolve([]),
    },
    $queryRaw: (strings: TemplateStringsArray) =>
      Promise.resolve(
        String(strings).includes("PaymentTransaction")
          ? [
              {
                pendingCount: 3n,
                pendingAmountVnd: 750000n,
                duplicateCount: 2n,
                successfulCount: 4n,
                processedCount: 10n,
              },
            ]
          : [{ day: "2026-12-06", amountMinorUnits: 900n }],
      ),
  } as unknown as PrismaService;
  const result = await new GetBillingAdminDashboardHandler(prisma).execute(
    new GetBillingAdminDashboardQuery(
      {
        period: BILLING_ADMIN_PERIODS.mtd,
        status: BILLING_ADMIN_PAYMENT_FILTERS.needsAttention,
        gateway: BILLING_ADMIN_GATEWAYS.sepay,
        page: 1,
        pageSize: 20,
      },
      new Date("2026-12-06T15:00:00Z"),
    ),
  );
  expect(result.summary).toMatchObject({
    pendingReconciliationCount: 3,
    pendingReconciliationAmountVnd: "750000",
    successfulPaymentCount: 4,
    processedPaymentCount: 10,
  });
});
