import type { Prisma } from "@prisma/client";

export const ASSESSMENT_BILLING_RETENTION = Symbol(
  "ASSESSMENT_BILLING_RETENTION",
);

/** Preserve usage history during deletion without changing the shared wallet. */
export type AssessmentBillingRetentionPort = {
  /**
   * Clears the assessment link carried by retained billing records.
   *
   * @param assessmentId - Assessment being deleted.
   * @param tx - Transaction that also deletes the assessment.
   */
  detachAssessment(
    assessmentId: string,
    tx: Prisma.TransactionClient,
  ): Promise<void>;
};
