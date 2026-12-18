import { MICROCREDITS_PER_CREDIT } from "@lcsp/contracts/billing";
import { Injectable } from "@nestjs/common";
import { ModelUsageRecordKind } from "@prisma/client";

import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { estimateReassessmentCredits } from "../../domain/budget-policy.js";

@Injectable()
export class ReassessmentCostEstimatorService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Tell the owner (and the budget guard) roughly how many credits a reassessment of the monitored
   * baseline will cost, from what that baseline actually cost, before anything is spent.
   * Business rules:
   * - The basis is the base assessment's own settled usage: the sum of `chargedMicrocredits` of its SETTLEMENT
   *   `ModelUsageReceipt` rows billed to the owner (`assessmentId` and `userId`), divided by the number of rules that
   *   assessment actually executed (audit items of any request that were not served from a reused decision), times the
   *   rules the new plan will execute, rounded up to whole credits. The settled total also covers discovery work, so the
   *   figure errs on the high side, which is the safe direction for a spending guard.
   * - A base without settled usage or without executed rules (never audited, or free admin-metered usage) has no basis:
   *   the estimate is null, and a null estimate can never authorise automatic execution.
   * - Only the owner's assessment is read; a foreign or missing assessment yields null.
   * Execution flow:
   * 1. Confirm the assessment belongs to the owner.
   * 2. Sum the owner's settled microcredits for it and count its executed audit items.
   * 3. Apply the pure estimate.
   * Failure cases:
   * - Returns null when there is no history; database errors propagate.
   * Side effects:
   * - Read-only; nothing is reserved, debited or written.
   */
  async estimate(input: {
    ownerId: string;
    baseAssessmentId: string;
    rulesToExecute: number;
  }): Promise<number | null> {
    const owned = await this.prisma.assessment.findFirst({
      where: { id: input.baseAssessmentId, ownerId: input.ownerId },
      select: { id: true },
    });
    if (!owned) return null;

    const [usage, executedRules] = await Promise.all([
      this.prisma.modelUsageReceipt.aggregate({
        where: {
          assessmentId: input.baseAssessmentId,
          userId: input.ownerId,
          recordKind: ModelUsageRecordKind.SETTLEMENT,
        },
        _sum: { chargedMicrocredits: true },
      }),
      this.prisma.assessmentRuleAuditItem.count({
        where: {
          reusedDecisionId: null,
          request: { assessmentId: input.baseAssessmentId },
        },
      }),
    ]);
    return estimateReassessmentCredits({
      settledMicrocredits: usage._sum.chargedMicrocredits ?? 0n,
      executedRules,
      rulesToExecute: input.rulesToExecute,
      microcreditsPerCredit: MICROCREDITS_PER_CREDIT,
    });
  }
}
