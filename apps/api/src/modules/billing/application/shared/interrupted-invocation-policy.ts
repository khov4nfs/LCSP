import {
  ADMISSION_STATES,
  RECONCILIATION_CASE_STATES,
  type AdmissionState,
} from "@lcsp/contracts/billing";

// Financial uncertainty survives independently of physical concurrency; genuine integrity holds remain blocking.
export const PHYSICAL_SLOT_STATES: AdmissionState[] = [
  ADMISSION_STATES.ADMITTED,
  ADMISSION_STATES.IN_FLIGHT,
  ADMISSION_STATES.BILLING_INTEGRITY_REVIEW,
];
type Attempt = {
  state: string;
  reconciliationState?: string | null;
  settlementFingerprint?: string | null;
  attemptOrdinal: number;
  runId: string;
  executionLeaseToken: string | null;
};
/**
 * Business purpose: Permit an explicit assessment Resume after a previous execution was interrupted.
 * Business rules:
 * - The caller must already hold a validated replacement execution lease; live, completed and integrity-held attempts cannot be superseded. Financial evidence on prior attempts stays intact.
 * Execution flow: 1. Require assessment authority. 2. Reject blocking attempts. 3. Require a different lease for every uncertain attempt. 4. Allocate the next physical ordinal for an interrupted or durably confirmed no-usage attempt.
 * Failure cases:
 * - Return null when ordinary monotonic/no-redispatch rules must apply.
 * Side effects:
 * - Pure decision; no receipt, debit, response publication or history mutation.
 */
export function resumedAttemptOrdinal(
  attempts: Attempt[],
  context: {
    assessmentId?: string;
    runId: string;
    executionLeaseToken?: string;
  },
): number | null {
  if (!context.assessmentId || !context.executionLeaseToken || !attempts.length)
    return null;
  // A replacement worker starts at ordinal one. A provider settlement fingerprint
  // proves direct no-usage settlement; an admission cancellation has no receipt.
  const interrupted = attempts.filter(
    (a) =>
      a.state === ADMISSION_STATES.OUTCOME_UNKNOWN ||
      a.state === ADMISSION_STATES.DISPATCH_UNKNOWN ||
      (a.state === ADMISSION_STATES.CONFIRMED_NO_USAGE &&
        (a.reconciliationState ===
          RECONCILIATION_CASE_STATES.CONFIRMED_NO_USAGE ||
          Boolean(a.settlementFingerprint))),
  );
  if (
    !interrupted.length ||
    attempts.some(
      (a) =>
        PHYSICAL_SLOT_STATES.includes(a.state as AdmissionState) ||
        a.reconciliationState === RECONCILIATION_CASE_STATES.INTEGRITY_REVIEW ||
        a.state === ADMISSION_STATES.SETTLED ||
        a.state === ADMISSION_STATES.PRICING_PENDING ||
        a.state === ADMISSION_STATES.USAGE_PENDING,
    )
  )
    return null;
  // A callback failure within the current execution is not customer authorization to retry the provider.
  if (
    interrupted.some(
      (a) =>
        !a.executionLeaseToken ||
        a.executionLeaseToken === context.executionLeaseToken,
    )
  )
    return null;
  return Math.max(...attempts.map((a) => a.attemptOrdinal)) + 1;
}
