import {
  COMPLIANCE_MONITORING_ERROR_CODES,
  type ComplianceChangeEventList,
} from "@lcsp/contracts/compliance-monitoring";
import { QueryHandler, type IQueryHandler } from "@nestjs/cqrs";

import { toPrismaComplianceChangeEventState } from "../../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { toChangeEventView } from "../../shared/compliance-monitor.mapper.js";
import { monitoringProblem } from "../../shared/monitor-problems.js";
import { ListChangeEventsQuery } from "./list-change-events.query.js";

@QueryHandler(ListChangeEventsQuery)
export class ListChangeEventsHandler implements IQueryHandler<ListChangeEventsQuery> {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Show a customer what a monitor has observed (code and legal changes) and where each change stands,
   * so they can review, approve or dismiss it later.
   * Business rules:
   * - Owner-only: the monitor must belong to the caller, otherwise it looks missing (404); events are also filtered
   *   by the caller as owner, so no other tenant's event can appear.
   * - Newest first with a stable tie-break; an optional state filter narrows the page.
   * - Plan summaries are advisory candidates, never a guarantee about a later reassessment.
   * Execution flow:
   * 1. Confirm the monitor belongs to the caller.
   * 2. Read one owner-scoped page of events and the total.
   * 3. Map to the contract shape.
   * Failure cases:
   * - MONITOR_NOT_FOUND (404) for a missing or foreign monitor.
   * Side effects:
   * - Read-only; nothing is written.
   */
  async execute(
    query: ListChangeEventsQuery,
  ): Promise<ComplianceChangeEventList> {
    const { ownerId, monitorId, filter, correlationId } = query;
    const monitor = await this.prisma.complianceMonitor.findFirst({
      where: { id: monitorId, ownerId },
      select: { id: true },
    });
    if (!monitor) {
      throw monitoringProblem(
        COMPLIANCE_MONITORING_ERROR_CODES.MONITOR_NOT_FOUND,
        correlationId,
      );
    }
    const where = {
      monitorId,
      ownerId,
      ...(filter.state === undefined
        ? {}
        : { state: toPrismaComplianceChangeEventState(filter.state) }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.complianceChangeEvent.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: filter.limit,
        skip: filter.offset,
      }),
      this.prisma.complianceChangeEvent.count({ where }),
    ]);
    return {
      items: rows.map(toChangeEventView),
      total,
      limit: filter.limit,
      offset: filter.offset,
    };
  }
}
