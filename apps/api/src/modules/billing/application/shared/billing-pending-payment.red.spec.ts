import { describe, expect, it, jest } from "@jest/globals";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { ListBillingReconciliationHandler } from "../queries/list-billing-reconciliation/list-billing-reconciliation.handler.js";
import { ListBillingReconciliationQuery } from "../queries/list-billing-reconciliation/list-billing-reconciliation.query.js";
import { GetBillingReconciliationHandler } from "../queries/get-billing-reconciliation/get-billing-reconciliation.handler.js";
import { GetBillingReconciliationQuery } from "../queries/get-billing-reconciliation/get-billing-reconciliation.query.js";

describe("pending callback isolation", () => {
  it("excludes callbacks awaiting worker reconciliation from Admin lists and totals", async () => {
    // Why: pending ingress shares the table but is not yet an Admin decision.
    const findMany = jest
      .fn<(...args: unknown[]) => Promise<unknown[]>>()
      .mockResolvedValue([]);
    const count = jest
      .fn<(...args: unknown[]) => Promise<number>>()
      .mockResolvedValue(0);
    const prisma = {
      paymentTransaction: { findMany, count },
    } as unknown as PrismaService;
    await new ListBillingReconciliationHandler(prisma).execute(
      new ListBillingReconciliationQuery(),
    );
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ processingComplete: true }),
      }),
    );
    expect(count).toHaveBeenCalledWith({
      where: expect.objectContaining({ processingComplete: true }),
    });
  });
  it("does not expose pending callbacks as reconciliation details", async () => {
    // How: omitting the completion predicate exposes the pending fixture.
    const lookup = jest
      .fn<
        (args: { where: { processingComplete?: boolean } }) => Promise<unknown>
      >()
      .mockImplementation(({ where }) =>
        Promise.resolve(
          where.processingComplete
            ? null
            : { id: "pending", amountMinorUnits: 100n },
        ),
      );
    const prisma = {
      paymentTransaction: { findUnique: lookup, findFirst: lookup },
    } as unknown as PrismaService;
    await expect(
      new GetBillingReconciliationHandler(prisma).execute(
        new GetBillingReconciliationQuery("pending"),
      ),
    ).rejects.toThrow("PAYMENT_NOT_FOUND");
    expect(lookup).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "pending", processingComplete: true },
      }),
    );
  });
});
