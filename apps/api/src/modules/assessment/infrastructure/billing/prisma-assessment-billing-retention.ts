// Shared storage keeps observations separate from financial settlement authority.
import {
  ADMISSION_STATES,
  MODEL_USAGE_RECORD_KINDS,
} from "@lcsp/contracts/billing";
import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { AssessmentBillingRetentionPort } from "../../application/ports/billing/assessment-billing-retention.port.js";

/** Retain usage history without assessment allocations or wallet movement. */
@Injectable()
export class PrismaAssessmentBillingRetention implements AssessmentBillingRetentionPort {
  /**
   * Business purpose: Retain billing history while deleting its assessment.
   * Business rules:
   * - Shared-wallet funds do not belong to an assessment; deletion never credits its wallet.
   * - Unconsumed assessment admissions cannot retain provider execution authority after detachment.
   * - Consumed and settled admissions remain available to accounting and reconciliation.
   * Execution flow:
   * 1. Close admitted but unconsumed provider authority after the assessment lease is revoked.
   * 2. Detach billing admissions and usage telemetry in the caller's deletion transaction.
   * Failure cases:
   * - Persistence errors roll back the enclosing assessment deletion.
   * Side effects:
   * - Updates assessment links and unconsumed admission state; no wallet or ledger mutation.
   */
  async detachAssessment(
    assessmentId: string,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    // A detached ADMITTED row would no longer reach the assessment lease check in consume.
    await tx.billableInvocationAdmission.updateMany({
      where: { assessmentId, state: ADMISSION_STATES.ADMITTED },
      data: {
        state: ADMISSION_STATES.CONFIRMED_NO_USAGE,
        maximumExposureMicrocredits: 0n,
        version: { increment: 1 },
      },
    });
    // Keep provider outcomes and settlement lineage while releasing the restrictive foreign key.
    await tx.billableInvocationAdmission.updateMany({
      where: { assessmentId },
      data: { assessmentId: null },
    });
    // Settlement receipts stay immutable; assessment-linked observations are separate telemetry.
    await tx.modelUsageReceipt.updateMany({
      where: { recordKind: MODEL_USAGE_RECORD_KINDS.TELEMETRY, assessmentId },
      data: { assessmentId: null },
    });
  }
}
