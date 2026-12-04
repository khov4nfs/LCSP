// Shared storage keeps observations separate from financial settlement authority.
import { MODEL_USAGE_RECORD_KINDS } from "@lcsp/contracts/billing";
import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { AssessmentBillingRetentionPort } from "../../application/ports/billing/assessment-billing-retention.port.js";

/** Retain usage history without assessment allocations or wallet movement. */
@Injectable()
export class PrismaAssessmentBillingRetention implements AssessmentBillingRetentionPort {
  /**
   * Business purpose: Keep usage history when an assessment is deleted.
   * Business rules:
   * - Shared-wallet funds do not belong to an assessment; deletion never credits its wallet.
   * Execution flow: 1. Clear this assessment's usage links inside the caller's deletion transaction.
   * Failure cases:
   * - Persistence errors roll back the enclosing assessment deletion.
   * Side effects:
   * - Updates usage foreign keys only; no wallet or ledger mutation.
   */
  async detachAssessment(
    assessmentId: string,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    // Reservation history was migrated to wallets; there are no assessment holds to release.
    await tx.modelUsageReceipt.updateMany({
      where: { recordKind: MODEL_USAGE_RECORD_KINDS.TELEMETRY, assessmentId },
      data: { assessmentId: null },
    });
  }
}
