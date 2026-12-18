import {
  COMPLIANCE_MONITOR_REPOSITORY_STATES,
  type ComplianceMonitorPauseReason,
} from "@lcsp/contracts/compliance-monitoring";
import type { Prisma } from "@prisma/client";

import {
  toPrismaComplianceMonitorPauseReason,
  toPrismaComplianceMonitorRepositoryState,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";

/**
 * Business purpose: Serialise every state change of one monitor (planning, execution, failure accounting) so two
 * workers cannot both spend against the same budget or both flip the same events.
 * Business rules:
 * - Only the owner's monitor row is locked; a foreign or missing monitor reports false.
 * Execution flow:
 * 1. Select the monitor row for the owner with a row lock until the transaction ends.
 * Failure cases:
 * - Returns false when no such monitor exists for the owner; database errors propagate.
 * Side effects:
 * - Holds a row lock on the monitor; writes nothing.
 */
export async function lockMonitor(
  tx: Prisma.TransactionClient,
  input: { ownerId: string; monitorId: string },
): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "ComplianceMonitor"
    WHERE "id" = CAST(${input.monitorId} AS uuid) AND "ownerId" = ${input.ownerId}
    FOR UPDATE
  `;
  return rows.length > 0;
}

/**
 * Business purpose: Stop a monitor for a system reason (budget exhausted, circuit open) so it cannot act again until
 * its owner fixes the cause and resumes it.
 * Business rules:
 * - The monitor is disabled with the given reason and its active repositories are paused; open change events stay as
 *   history, so the owner can still approve them by hand.
 * - Resuming is always a customer action.
 * Execution flow:
 * 1. Disable the owner's monitor with the pause reason.
 * 2. Pause its active repositories.
 * Failure cases:
 * - Database errors propagate and roll back the caller's transaction.
 * Side effects:
 * - Updates the monitor and its repository rows in the caller's transaction; the caller re-projects freshness.
 */
export async function pauseMonitor(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    monitorId: string;
    reason: ComplianceMonitorPauseReason;
  },
): Promise<void> {
  await tx.complianceMonitor.updateMany({
    where: { id: input.monitorId, ownerId: input.ownerId },
    data: {
      enabled: false,
      pausedReason: toPrismaComplianceMonitorPauseReason(input.reason),
    },
  });
  await tx.complianceMonitorRepository.updateMany({
    where: {
      monitorId: input.monitorId,
      state: toPrismaComplianceMonitorRepositoryState(
        COMPLIANCE_MONITOR_REPOSITORY_STATES.ACTIVE,
      ),
    },
    data: {
      state: toPrismaComplianceMonitorRepositoryState(
        COMPLIANCE_MONITOR_REPOSITORY_STATES.PAUSED,
      ),
    },
  });
}
