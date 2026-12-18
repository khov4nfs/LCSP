import {
  COMPLIANCE_MONITORING_ERROR_CODES,
  type ComplianceMonitor,
} from "@lcsp/contracts/compliance-monitoring";
import { QueryHandler, type IQueryHandler } from "@nestjs/cqrs";

import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import {
  MONITOR_INCLUDE,
  toComplianceMonitorView,
} from "../../shared/compliance-monitor.mapper.js";
import { monitoringProblem } from "../../shared/monitor-problems.js";
import { GetComplianceMonitorQuery } from "./get-compliance-monitor.query.js";

@QueryHandler(GetComplianceMonitorQuery)
export class GetComplianceMonitorHandler implements IQueryHandler<GetComplianceMonitorQuery> {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Show a customer one monitor with its current freshness, policy and monitored repositories.
   * Business rules:
   * - Owner-only: another owner's monitor is indistinguishable from a missing one (404).
   * - Freshness `CURRENT` means no material change observed in the monitored scope, never a compliance verdict.
   * Execution flow:
   * 1. Read the monitor by id and owner.
   * 2. Return it in the contract shape.
   * Failure cases:
   * - MONITOR_NOT_FOUND (404) for a missing or foreign monitor.
   * Side effects:
   * - Read-only; nothing is written and no provider is contacted.
   */
  async execute(query: GetComplianceMonitorQuery): Promise<ComplianceMonitor> {
    const row = await this.prisma.complianceMonitor.findFirst({
      where: { id: query.monitorId, ownerId: query.ownerId },
      include: MONITOR_INCLUDE,
    });
    if (!row) {
      throw monitoringProblem(
        COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_NOT_FOUND,
        query.correlationId,
      );
    }
    return toComplianceMonitorView(row);
  }
}
