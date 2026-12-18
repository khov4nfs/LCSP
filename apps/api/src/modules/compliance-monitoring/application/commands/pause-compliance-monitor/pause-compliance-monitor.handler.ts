import {
  COMPLIANCE_MONITOR_PAUSE_REASONS,
  COMPLIANCE_MONITOR_REPOSITORY_STATES,
  COMPLIANCE_MONITORING_ERROR_CODES,
  type ComplianceMonitor,
} from "@lcsp/contracts/compliance-monitoring";
import { CommandHandler, type ICommandHandler } from "@nestjs/cqrs";

import {
  toPrismaComplianceMonitorPauseReason,
  toPrismaComplianceMonitorRepositoryState,
} from "../../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import {
  MONITOR_INCLUDE,
  toComplianceMonitorView,
} from "../../shared/compliance-monitor.mapper.js";
import { monitoringProblem } from "../../shared/monitor-problems.js";
import { PauseComplianceMonitorCommand } from "./pause-compliance-monitor.command.js";

@CommandHandler(PauseComplianceMonitorCommand)
export class PauseComplianceMonitorHandler implements ICommandHandler<PauseComplianceMonitorCommand> {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Let a customer stop monitoring (for example during a migration) without deleting the monitor
   * or its history.
   * Business rules:
   * - Only the owner may pause; another owner's monitor looks missing (404).
   * - Pausing is idempotent: an already paused monitor is returned unchanged and keeps its original pause reason.
   * - A user pause stops repository polling; it does not touch the baseline assessment or any open change event.
   * Execution flow:
   * 1. Load the owner's monitor.
   * 2. If it is already paused return it as is.
   * 3. Otherwise disable it with the USER reason and pause its active repositories, then return it.
   * Failure cases:
   * - MONITOR_NOT_FOUND (404).
   * Side effects:
   * - Updates the monitor and its repository rows in one transaction; nothing else changes.
   */
  async execute(
    command: PauseComplianceMonitorCommand,
  ): Promise<ComplianceMonitor> {
    const { ownerId, monitorId, correlationId } = command;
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
      if (!row.enabled) return toComplianceMonitorView(row);

      await tx.complianceMonitor.updateMany({
        where: { id: monitorId, ownerId },
        data: {
          enabled: false,
          pausedReason: toPrismaComplianceMonitorPauseReason(
            COMPLIANCE_MONITOR_PAUSE_REASONS.USER,
          ),
        },
      });
      await tx.complianceMonitorRepository.updateMany({
        where: {
          monitorId,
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
      const paused = await tx.complianceMonitor.findFirstOrThrow({
        where: { id: monitorId, ownerId },
        include: MONITOR_INCLUDE,
      });
      return toComplianceMonitorView(paused);
    });
  }
}
