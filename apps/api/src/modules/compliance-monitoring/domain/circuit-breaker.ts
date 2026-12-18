/** Default number of consecutive failures that open a monitor's circuit (config `complianceMonitoring.failureThreshold`). */
export const DEFAULT_FAILURE_THRESHOLD = 5;

/**
 * Business purpose: Decide whether a monitor has failed often enough in a row that it must stop acting on its own,
 * so a persistent provider or billing problem cannot burn money or hammer a repository forever.
 * Business rules:
 * - The circuit is open once consecutive failures reach the threshold (not before); a threshold below one is invalid
 *   and treated as the default.
 * - Opening is only a decision here; resuming is always a customer action and the counter is reset by a success.
 * Execution flow:
 * 1. Normalise the threshold.
 * 2. Compare the consecutive failure count with it.
 * Failure cases:
 * - None; invalid inputs degrade to the default threshold.
 * Side effects:
 * - Pure; no persistence.
 */
export function isCircuitOpen(
  consecutiveFailures: number,
  failureThreshold: number = DEFAULT_FAILURE_THRESHOLD,
): boolean {
  const threshold =
    Number.isInteger(failureThreshold) && failureThreshold >= 1
      ? failureThreshold
      : DEFAULT_FAILURE_THRESHOLD;
  return consecutiveFailures >= threshold;
}

/**
 * Business purpose: Count one more failed monitor operation and say whether that failure opens the circuit.
 * Business rules:
 * - A failure only ever raises the counter by one; the circuit opens exactly when the new count reaches the threshold.
 * Execution flow:
 * 1. Increment the failure count.
 * 2. Evaluate the circuit for the new count.
 * Failure cases:
 * - None; a failure is only ever counted, never rejected.
 * Side effects:
 * - Pure; the caller persists the new count and the pause.
 */
export function recordFailure(
  consecutiveFailures: number,
  failureThreshold: number = DEFAULT_FAILURE_THRESHOLD,
): { consecutiveFailures: number; open: boolean } {
  const next = consecutiveFailures + 1;
  return {
    consecutiveFailures: next,
    open: isCircuitOpen(next, failureThreshold),
  };
}

/**
 * Business purpose: Forget earlier failures after a successful monitor operation so only an unbroken run of failures
 * can open the circuit.
 * Business rules:
 * - Any success resets the counter to zero.
 * Execution flow:
 * 1. Return zero as the new consecutive failure count.
 * Failure cases:
 * - None; a success cannot be rejected and nothing can fail here.
 * Side effects:
 * - Pure; the caller persists the reset.
 */
export function recordSuccess(): number {
  return 0;
}
