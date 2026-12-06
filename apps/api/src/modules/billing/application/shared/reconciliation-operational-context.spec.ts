import {
  RECONCILIATION_QUEUE_VIEWS,
  RECONCILIATION_CASE_STATES,
} from "@lcsp/contracts/billing";
import { expect, it, jest } from "@jest/globals";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { loadReconciliationOperationalContext } from "./reconciliation-operational-context.js";
it("projects persisted business names and explicit usage without turning exposure into a charge", async () => {
  const findMany = jest
    .fn<(...args: unknown[]) => Promise<unknown[]>>()
    .mockResolvedValue([
      {
        id: "pending",
        user: { displayName: "Demo Customer", email: "demo@lcsp.local" },
        assessment: { name: "Demo assessment" },
        resolvedModel: "model-a",
        maximumExposureMicrocredits: 999999999n,
        reconciliationData: {
          conflictingPayload: { reason: "missing-price", totalTokens: 1200 },
        },
        usageReceipt: null,
      },
      {
        id: "settled",
        user: null,
        assessment: null,
        resolvedModel: "model-b",
        reconciliationData: null,
        usageReceipt: { totalTokens: 2000n, debitedMicrocredits: 1234567n },
      },
    ]);
  const prisma = {
    billableInvocationAdmission: { findMany },
  } as unknown as PrismaService;
  const result = await loadReconciliationOperationalContext(prisma, [
    "pending",
    "settled",
  ]);
  expect(result.get("pending")).toMatchObject({
    customerName: "Demo Customer",
    assessmentName: "Demo assessment",
    totalTokens: "1200",
    debitedMicrocredits: null,
  });
  expect(result.get("settled")).toMatchObject({
    customerName: null,
    assessmentName: null,
    totalTokens: "2000",
    debitedMicrocredits: "1234567",
  });
  expect(findMany).toHaveBeenCalledWith(
    expect.objectContaining({ where: { id: { in: ["pending", "settled"] } } }),
  );
});

it.each(Object.values(RECONCILIATION_QUEUE_VIEWS))(
  "filters %s before counting and paginating",
  async (view) => {
    const findMany = jest
      .fn<(...args: unknown[]) => Promise<unknown[]>>()
      .mockResolvedValue([]);
    const count = jest
      .fn<(...args: unknown[]) => Promise<number>>()
      .mockResolvedValue(21);
    const prisma = {
      billableInvocationAdmission: { findMany, count },
    } as unknown as PrismaService;
    const { ListBillingReconciliationCasesHandler } =
      await import("../queries/list-billing-reconciliation-cases/list-billing-reconciliation-cases.handler.js");
    const { ListBillingReconciliationCasesQuery } =
      await import("../queries/list-billing-reconciliation-cases/list-billing-reconciliation-cases.query.js");

    const selected =
      view === RECONCILIATION_QUEUE_VIEWS.attention
        ? RECONCILIATION_QUEUE_VIEWS.attention
        : RECONCILIATION_QUEUE_VIEWS.resolved;
    const result = await new ListBillingReconciliationCasesHandler(
      prisma,
    ).execute(
      new ListBillingReconciliationCasesQuery({
        view: selected,
        page: 2,
        pageSize: 20,
      }),
    );
    const resolved = [
      RECONCILIATION_CASE_STATES.SETTLED_WITH_USAGE,
      RECONCILIATION_CASE_STATES.CONFIRMED_NO_USAGE,
      RECONCILIATION_CASE_STATES.CLOSED,
    ];
    const where = {
      reconciliationCaseId: { not: null },
      AND: [
        {
          reconciliationState:
            view === RECONCILIATION_QUEUE_VIEWS.resolved
              ? { in: resolved }
              : { notIn: resolved },
        },
      ],
    };
    expect(count).toHaveBeenCalledWith({ where });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where, skip: 20, take: 20 }),
    );
    expect(result.total).toBe(21);
  },
);
