import {
  ADMISSION_STATES,
  RECONCILIATION_CASE_STATES,
  type AdmissionState,
} from "@lcsp/contracts/billing";

export const DEV_ALLOW_RESAMPLE_AFTER_SETTLE_ENV =
  "LCSP_DEV_ALLOW_RESAMPLE_AFTER_SETTLE";

/**
 * Business purpose: Let a local development run re-sample a model call whose earlier sample was paid for but discarded.
 *
 * Business rules:
 * - The Agent Runtime discards a malformed tool-call sample and re-samples the same logical operation, which
 *   production billing refuses once the first attempt is SETTLED; development may allow the re-sample.
 * - Only the explicit flag value "1" enables it, and NODE_ENV=production never does.
 * - Every other admission rule (ordinal monotonicity, unresolved attempts, wallet slot, funding) still applies.
 *
 * Execution flow:
 * 1. Read the flag and the deployment environment.
 *
 * Failure cases:
 * - Any other flag value, or production, keeps the strict one-settlement-per-operation rule.
 *
 * Side effects:
 * - None; a pure environment read.
 */
export function devAllowsResampleAfterSettle(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    env[DEV_ALLOW_RESAMPLE_AFTER_SETTLE_ENV]?.trim() === "1" &&
    env.NODE_ENV?.trim().toLowerCase() !== "production"
  );
}

const DEV_RELEASABLE_STATES: readonly AdmissionState[] = [
  ADMISSION_STATES.IN_FLIGHT,
  ADMISSION_STATES.DISPATCH_UNKNOWN,
  ADMISSION_STATES.OUTCOME_UNKNOWN,
];

interface DevReleasableAttempt {
  id: string;
  state: string;
}

interface DevReleaseTransaction {
  billableInvocationAdmission: {
    updateMany(args: {
      where: { id: { in: string[] } };
      data: {
        state: AdmissionState;
        maximumExposureMicrocredits: bigint;
        version: { increment: number };
      };
    }): Promise<unknown>;
  };
  $executeRaw(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<unknown>;
}

/**
 * Business purpose: Let a local development run re-sample a model call after an earlier attempt of the same
 * logical operation failed without a usable response, instead of holding the wallet slot until manual cleanup.
 *
 * Business rules:
 * - Production billing keeps a failed or unverifiable attempt (IN_FLIGHT, DISPATCH_UNKNOWN, OUTCOME_UNKNOWN) as
 *   exposure and refuses the next attempt; this relief applies only when the dev flag is on and NODE_ENV is not production.
 * - Only attempts of the logical operation being re-requested are released, as CONFIRMED_NO_USAGE with zero exposure,
 *   and their open reconciliation case is closed; nothing is charged to the wallet.
 * - ADMITTED attempts, SETTLED attempts, integrity reviews and other operations are never touched.
 *
 * Execution flow:
 * 1. Return the attempts unchanged when the dev flag is off or no attempt is releasable.
 * 2. Mark the releasable attempts CONFIRMED_NO_USAGE and close their open reconciliation cases.
 * 3. Return the attempt list with the released states so the caller's ordinal and slot rules see them as concluded.
 *
 * Failure cases:
 * - A database error propagates and rolls back the caller's transaction, leaving every attempt unchanged.
 *
 * Side effects:
 * - Updates admission and reconciliation-case rows inside the caller's transaction; no ledger entry, no audit event.
 */
export async function devReleaseUnresolvedAttempts<
  T extends DevReleasableAttempt,
>(
  tx: DevReleaseTransaction,
  attempts: T[],
  env: NodeJS.ProcessEnv = process.env,
  now: Date = new Date(),
): Promise<T[]> {
  if (!devAllowsResampleAfterSettle(env)) return attempts;
  const releasable = attempts.filter((attempt) =>
    (DEV_RELEASABLE_STATES as readonly string[]).includes(attempt.state),
  );
  if (releasable.length === 0) return attempts;
  const ids = releasable.map((attempt) => attempt.id);
  await tx.billableInvocationAdmission.updateMany({
    where: { id: { in: ids } },
    data: {
      state: ADMISSION_STATES.CONFIRMED_NO_USAGE,
      maximumExposureMicrocredits: 0n,
      version: { increment: 1 },
    },
  });
  // Merge only development-release metadata into the invocation-owned case; preserve its original history.
  const closed = RECONCILIATION_CASE_STATES.CONFIRMED_NO_USAGE;
  const patch = JSON.stringify({
    state: closed,
    resolvedAt: now.toISOString(),
    resolvedBy: "dev-resample-release",
    auditRationale:
      "Local development: failed attempt released so the operation can be re-sampled.",
    updatedAt: now.toISOString(),
  });
  await tx.$executeRaw`UPDATE "BillableInvocationAdmission"
    SET "reconciliationState"=${closed}::"BillingReconciliationState", "reconciliationUpdatedAt"=${now},
      "reconciliationData"="reconciliationData" || ${patch}::jsonb || jsonb_build_object('version', COALESCE(("reconciliationData"->>'version')::int,0)+1)
    WHERE id=ANY(${ids}::text[]) AND "reconciliationState"=${RECONCILIATION_CASE_STATES.OPEN}::"BillingReconciliationState"`;

  return attempts.map((attempt) =>
    ids.includes(attempt.id)
      ? { ...attempt, state: ADMISSION_STATES.CONFIRMED_NO_USAGE }
      : attempt,
  );
}
