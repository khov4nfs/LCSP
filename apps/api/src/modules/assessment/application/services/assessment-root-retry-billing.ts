import {
  ADMISSION_STATES,
  RECONCILIATION_CASE_STATES,
} from "@lcsp/contracts/billing";
import type { Prisma } from "@prisma/client";

/**
 * Business purpose: Block continuation while a Root execution has unresolved paid work.
 * Business rules:
 * - Match the assessment and execution, including unresolved reconciliation.
 * Execution flow: 1. Look for one unsettled admission or reconciliation case.
 * Failure cases:
 * - An unresolved attempt blocks replay; lookup errors fail closed.
 * Side effects:
 * - Read-only billing query inside the caller's transaction.
 */
export function findUnresolvedRootInvocation(
  tx: Prisma.TransactionClient,
  assessmentId: string,
  runId: string,
) {
  return tx.billableInvocationAdmission.findFirst({
    where: unresolvedRootInvocationWhere(assessmentId, runId),
    select: { id: true },
  });
}

/**
 * Business purpose: Apply the same financial fence to automatic and operator retry.
 * Business rules:
 * - Include all admissions that still expose unsettled provider work or reconciliation.
 * Execution flow: 1. Scope the predicate to the assessment and source execution.
 * Failure cases:
 * - Additional unresolved states block override eligibility at the caller.
 * Side effects:
 * - Builds a read-only predicate.
 */
export function unresolvedRootInvocationWhere(
  assessmentId: string,
  runId: string,
): Prisma.BillableInvocationAdmissionWhereInput {
  return {
    assessmentId,
    runId,
    OR: [
      {
        state: {
          in: [
            ADMISSION_STATES.ADMITTED,
            ADMISSION_STATES.IN_FLIGHT,
            ADMISSION_STATES.OUTCOME_UNKNOWN,
            ADMISSION_STATES.DISPATCH_UNKNOWN,
            ADMISSION_STATES.USAGE_PENDING,
            ADMISSION_STATES.PRICING_PENDING,
            ADMISSION_STATES.BILLING_INTEGRITY_REVIEW,
          ],
        },
      },
      {
        reconciliationState: {
          in: [
            RECONCILIATION_CASE_STATES.OPEN,
            RECONCILIATION_CASE_STATES.EVIDENCE_PENDING,
            RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW,
            RECONCILIATION_CASE_STATES.ESCALATED,
          ],
        },
      },
    ],
  };
}
