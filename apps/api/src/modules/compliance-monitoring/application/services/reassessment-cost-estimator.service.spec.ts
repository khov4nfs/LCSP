/**
 * Query contract of the reassessment cost estimator (confirmed against `schema.prisma`, brief step 1):
 *
 * - Settled spend of the base assessment: `ModelUsageReceipt` rows with `assessmentId = base`, `userId = owner`
 *   (tenant filter) and `recordKind = SETTLEMENT`; the amount is `chargedMicrocredits` (1 credit =
 *   `MICROCREDITS_PER_CREDIT` = 1_000_000 microcredits). The receipt carries `assessmentId` directly, so no join through
 *   `CreditLedgerEntry` is needed; ledger rows only record wallet movements and have no assessment reference.
 * - Executed rules of the base: `AssessmentRuleAuditItem` rows of any `AssessmentRuleAuditRequest` of that assessment
 *   whose `reusedDecisionId` is null (a reused decision costs nothing).
 * - Estimate = ceil(settledMicrocredits / executedRules * rulesToExecute / 1_000_000). No settled usage or no executed
 *   rule => null (and a null estimate forbids automatic execution).
 * - The assessment must belong to the owner (`Assessment.ownerId`), otherwise the estimate is null.
 */
import { describe, expect, it, jest } from "@jest/globals";

import { fakeChangeEventPrisma } from "../../../../../test/support/compliance-change-event-fakes.js";
import { ReassessmentCostEstimatorService } from "./reassessment-cost-estimator.service.js";

const OWNER = "owner-1";
const BASE = "baseline-1";

describe("ReassessmentCostEstimatorService", () => {
  it("averages settled credits per executed rule and scales by the rules to execute", async () => {
    const { prisma } = fakeChangeEventPrisma({
      settledMicrocredits: 40_000_000n,
      executedItems: 8,
    });
    const estimator = new ReassessmentCostEstimatorService(prisma);

    // 40 credits over 8 rules = 5 per rule; 3 rules = 15.
    await expect(
      estimator.estimate({
        ownerId: OWNER,
        baseAssessmentId: BASE,
        rulesToExecute: 3,
      }),
    ).resolves.toBe(15);
  });

  it("is null when the base has no settled usage", async () => {
    const { prisma } = fakeChangeEventPrisma({
      settledMicrocredits: null,
      executedItems: 8,
    });
    await expect(
      new ReassessmentCostEstimatorService(prisma).estimate({
        ownerId: OWNER,
        baseAssessmentId: BASE,
        rulesToExecute: 3,
      }),
    ).resolves.toBeNull();
  });

  it("is null when the base executed no rule", async () => {
    const { prisma } = fakeChangeEventPrisma({
      settledMicrocredits: 40_000_000n,
      executedItems: 0,
    });
    await expect(
      new ReassessmentCostEstimatorService(prisma).estimate({
        ownerId: OWNER,
        baseAssessmentId: BASE,
        rulesToExecute: 3,
      }),
    ).resolves.toBeNull();
  });

  it("is null for another owner's assessment and reads no usage for it", async () => {
    const fake = fakeChangeEventPrisma({
      settledMicrocredits: 40_000_000n,
      executedItems: 8,
    });
    const aggregate = jest.spyOn(fake.prisma.modelUsageReceipt, "aggregate");
    await expect(
      new ReassessmentCostEstimatorService(fake.prisma).estimate({
        ownerId: "owner-2",
        baseAssessmentId: BASE,
        rulesToExecute: 3,
      }),
    ).resolves.toBeNull();
    expect(aggregate).not.toHaveBeenCalled();
  });

  it("reads only the owner's SETTLEMENT receipts of the base assessment and its executed items", async () => {
    const fake = fakeChangeEventPrisma({
      settledMicrocredits: 1_000_000n,
      executedItems: 1,
    });
    const aggregate = jest.spyOn(fake.prisma.modelUsageReceipt, "aggregate");
    const count = jest.spyOn(fake.prisma.assessmentRuleAuditItem, "count");
    await new ReassessmentCostEstimatorService(fake.prisma).estimate({
      ownerId: OWNER,
      baseAssessmentId: BASE,
      rulesToExecute: 1,
    });
    expect(aggregate).toHaveBeenCalledWith({
      where: {
        assessmentId: BASE,
        userId: OWNER,
        recordKind: "SETTLEMENT",
      },
      _sum: { chargedMicrocredits: true },
    });
    expect(count).toHaveBeenCalledWith({
      where: { reusedDecisionId: null, request: { assessmentId: BASE } },
    });
  });
});
