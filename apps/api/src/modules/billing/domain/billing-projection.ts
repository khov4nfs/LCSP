export type BillingProjection = {
  ledgerBalance: bigint;
  reservedBalance: bigint;
  availableBalance: bigint;
};

/**
 * Business purpose: Calculate spendable whole credits from the wallet ledger.
 * Business rules:
 * - No per-assessment holds exist after reservation retirement.
 * Execution flow: 1. Sum signed credit deltas. 2. Return total as available balance.
 * Failure cases:
 * - Pure BigInt arithmetic; no external failures.
 * Side effects:
 * - Pure projection with no persistence.
 */
export function calculateBillingProjection(
  ledgerDeltas: readonly bigint[],
): BillingProjection {
  // Preserve the API projection shape while reporting no allocation balance.
  const ledgerBalance = ledgerDeltas.reduce((sum, delta) => sum + delta, 0n);
  return {
    ledgerBalance,
    reservedBalance: 0n,
    availableBalance: ledgerBalance,
  };
}
