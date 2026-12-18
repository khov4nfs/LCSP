import {
  COMPLIANCE_MONITOR_REPOSITORY_STATES,
  COMPLIANCE_MONITORING_ERROR_CODES,
  type ComplianceMonitor,
} from "@lcsp/contracts/compliance-monitoring";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";

import { toPrismaComplianceMonitorRepositoryState } from "../../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { isReassessmentBaseEligibleInTx } from "../../../../assessment/application/services/reassessment-plan.service.js";
import {
  MONITOR_INCLUDE,
  toComplianceMonitorView,
} from "../../shared/compliance-monitor.mapper.js";
import { monitoringProblem } from "../../shared/monitor-problems.js";
import { ResumeComplianceMonitorCommand } from "./resume-compliance-monitor.command.js";

@CommandHandler(ResumeComplianceMonitorCommand)
export class ResumeComplianceMonitorHandler implements ICommandHandler<ResumeComplianceMonitorCommand> {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Let a customer turn monitoring back on after a pause, whether they paused it or the system did
   * (lost access, deleted branch, exhausted budget, open circuit), once they have fixed the cause.
   * Business rules:
   * - Only the owner may resume; another owner's monitor looks missing (404).
   * - Resuming is idempotent: an enabled monitor is returned unchanged.
   * - The baseline must still be a valid reassessment base; otherwise the monitor stays paused (409).
   * - Resuming clears the pause reason and the failure counter and schedules every paused, access-lost or
   *   branch-deleted repository for an immediate check; the next check decides whether the problem is really fixed.
   * - Freshness is not rewritten here: the projection recomputes it from what the next checks observe.
   * Execution flow:
   * 1. Load the owner's monitor; return it as is when already enabled.
   * 2. Re-check that the baseline is still an eligible reassessment base.
   * 3. Enable the monitor, reset failures and re-activate its repositories, then return it.
   * Failure cases:
   * - MONITOR_NOT_FOUND (404); BASELINE_NOT_ELIGIBLE (409).
   * Side effects:
   * - Updates the monitor and its repository rows in one transaction; no provider is contacted here.
   */
  async execute(
    command: ResumeComplianceMonitorCommand,
  ): Promise<ComplianceMonitor> {
    const { ownerId, monitorId, correlationId, now } = command;
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.complianceMonitor.findFirst({
        where: { id: monitorId, ownerId },
        include: MONITOR_INCLUDE,
      });
      if (!row) {
        throw monitoringProblem(
          COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_NOT_FOUND,
          correlationId,
        );
      }
      if (row.enabled) return toComplianceMonitorView(row);

      const baseline = await tx.assessment.findFirst({
        where: { id: row.baselineAssessmentId, ownerId },
        select: {
          lifecycleState: true,
          domainCase: { select: { auditMode: true } },
        },
      });
      if (
        !baseline ||
        !(await isReassessmentBaseEligibleInTx(tx, {
          id: row.baselineAssessmentId,
          lifecycleState: baseline.lifecycleState,
          auditMode: baseline.domainCase?.auditMode,
        }))
      ) {
        throw monitoringProblem(
          COMPLIANCE_MONITORING_ERROR_CODES.BASELINE_NOT_ELIGIBLE,
          correlationId,
        );
      }

      await tx.complianceMonitor.updateMany({
        where: { id: monitorId, ownerId },
        data: { enabled: true, pausedReason: null, consecutiveFailures: 0 },
      });
      await tx.complianceMonitorRepository.updateMany({
        where: {
          monitorId,
          state: {
            in: [
              COMPLIANCE_MONITOR_REPOSITORY_STATES.PAUSED,
              COMPLIANCE_MONITOR_REPOSITORY_STATES.ACCESS_LOST,
              COMPLIANCE_MONITOR_REPOSITORY_STATES.BRANCH_DELETED,
            ].map(toPrismaComplianceMonitorRepositoryState),
          },
        },
        data: {
          state: toPrismaComplianceMonitorRepositoryState(
            COMPLIANCE_MONITOR_REPOSITORY_STATES.ACTIVE,
          ),
          nextCheckAt: now,
        },
      });
      const resumed = await tx.complianceMonitor.findFirstOrThrow({
        where: { id: monitorId, ownerId },
        include: MONITOR_INCLUDE,
      });
      return toComplianceMonitorView(resumed);
    });
  }
}
