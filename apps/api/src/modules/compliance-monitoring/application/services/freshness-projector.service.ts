import {
  COMPLIANCE_CHANGE_EVENT_STATES,
  COMPLIANCE_MONITOR_RUN_STATUSES,
  type ComplianceFreshnessReason,
  type ComplianceFreshnessStatus,
} from "@lcsp/contracts/compliance-monitoring";
import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import {
  fromPrismaComplianceChangeEventKind,
  fromPrismaComplianceChangeEventState,
  fromPrismaComplianceMonitorPauseReason,
  fromPrismaComplianceMonitorRepositoryState,
  toPrismaComplianceChangeEventState,
  toPrismaComplianceFreshnessStatus,
  toPrismaComplianceMonitorRunStatus,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import {
  LEGAL_DIVERGENCES,
  OPEN_CHANGE_EVENT_STATES,
  projectFreshness,
} from "../../domain/freshness-projection.js";

/**
 * The only tables the projector may touch. Narrowing the client type keeps assessments, decisions and reports out of
 * reach at compile time, not just by convention.
 */
export type FreshnessProjectionClient = Pick<
  Prisma.TransactionClient,
  "complianceMonitor"
> &
  Pick<Prisma.TransactionClient, "complianceMonitorRepository"> &
  Pick<Prisma.TransactionClient, "complianceChangeEvent"> &
  Pick<Prisma.TransactionClient, "complianceMonitorRun">;

export interface FreshnessProjectionResult {
  status: ComplianceFreshnessStatus;
  reasons: ComplianceFreshnessReason[];
}

/**
 * Business purpose: Decide whether an event's advisory plan holds rules only a human can settle, so the owner is told
 * to review instead of being shown a plain "outdated" status.
 * Business rules:
 * - Only an explicit `hasReviewOrUnmappedRules: true` written by the change-event planner counts; a missing or
 *   malformed summary never raises a review request on its own.
 * Execution flow:
 * 1. Check that the summary is an object, then read its review flag.
 * Failure cases:
 * - None; any other shape means no review is required.
 * Side effects:
 * - Pure; no persistence.
 */
function planNeedsReview(planSummary: unknown): boolean {
  return (
    typeof planSummary === "object" &&
    planSummary !== null &&
    (planSummary as Record<string, unknown>).hasReviewOrUnmappedRules === true
  );
}

@Injectable()
export class FreshnessProjectorService {
  /**
   * Business purpose: Keep the monitor's stored freshness in step with what monitoring has observed, so the owner
   * sees "code outdated", "review required" or "monitoring unavailable" without the baseline assessment changing.
   * Business rules:
   * - Freshness lives on the monitor only; the baseline assessment, its decisions and its report are never read or
   *   written (the client type exposes monitoring tables only).
   * - Only the owner's monitor is projected; a missing or foreign monitor is ignored.
   * - Legal divergence follows open legal change events. An enabled legal scope with an unverifiable audit basis
   *   keeps monitoring unavailable across repository polls.
   * - A reassessment counts as running while the monitor has an executing event or a running ledger entry.
   * - CURRENT means "no material change observed", never "compliant".
   * Execution flow:
   * 1. Load the owner's monitor, its repositories, its open events and its running ledger entries.
   * 2. Run the pure projection.
   * 3. Store status, reasons and evaluation time on the monitor and return them.
   * Failure cases:
   * - Returns null when the monitor does not exist for that owner; persistence errors propagate so the caller's
   *   transaction rolls back together with the state change that triggered the projection.
   * Side effects:
   * - Updates `freshnessStatus`, `freshnessReasons` and `freshnessEvaluatedAt` of one monitor row inside the caller's
   *   transaction; nothing else is written.
   */
  async project(
    tx: FreshnessProjectionClient,
    input: { ownerId: string; monitorId: string; now: Date },
  ): Promise<FreshnessProjectionResult | null> {
    const { ownerId, monitorId, now } = input;
    const monitor = await tx.complianceMonitor.findFirst({
      where: { id: monitorId, ownerId },
      select: {
        enabled: true,
        pausedReason: true,
        legalBaselineUnverifiable: true,
        monitorLegalChanges: true,
      },
    });
    if (!monitor) return null;

    const [repositories, events, runningRuns] = await Promise.all([
      tx.complianceMonitorRepository.findMany({
        where: { monitorId },
        select: {
          state: true,
          lastObservedCommit: true,
          baselineCommit: true,
        },
      }),
      tx.complianceChangeEvent.findMany({
        where: {
          monitorId,
          ownerId,
          state: {
            in: OPEN_CHANGE_EVENT_STATES.map(
              toPrismaComplianceChangeEventState,
            ),
          },
        },
        select: { kind: true, state: true, planSummary: true },
      }),
      tx.complianceMonitorRun.count({
        where: {
          monitorId,
          status: toPrismaComplianceMonitorRunStatus(
            COMPLIANCE_MONITOR_RUN_STATUSES.RUNNING,
          ),
        },
      }),
    ]);

    const openEvents = events.map((event) => ({
      kind: fromPrismaComplianceChangeEventKind(event.kind),
      state: fromPrismaComplianceChangeEventState(event.state),
      requiresReview: planNeedsReview(event.planSummary),
    }));
    const projection = projectFreshness({
      monitor: {
        enabled: monitor.enabled,
        pausedReason:
          monitor.pausedReason === null
            ? null
            : fromPrismaComplianceMonitorPauseReason(monitor.pausedReason),
      },
      repositories: repositories.map((repository) => ({
        state: fromPrismaComplianceMonitorRepositoryState(repository.state),
        lastObservedCommit: repository.lastObservedCommit,
        baselineCommit: repository.baselineCommit,
      })),
      openEvents,
      runningReassessment:
        runningRuns > 0 ||
        openEvents.some(
          (event) => event.state === COMPLIANCE_CHANGE_EVENT_STATES.EXECUTING,
        ),
      legalDivergence: LEGAL_DIVERGENCES.NONE,
      legalBaselineUnverifiable:
        monitor.monitorLegalChanges && monitor.legalBaselineUnverifiable,
    });

    await tx.complianceMonitor.updateMany({
      where: { id: monitorId, ownerId },
      data: {
        freshnessStatus: toPrismaComplianceFreshnessStatus(projection.status),
        freshnessReasons: projection.reasons,
        freshnessEvaluatedAt: now,
      },
    });
    return projection;
  }
}
