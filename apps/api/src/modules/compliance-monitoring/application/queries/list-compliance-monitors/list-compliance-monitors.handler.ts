import type { ComplianceMonitorList } from "@lcsp/contracts/compliance-monitoring";
import { QueryHandler, type IQueryHandler } from "@nestjs/cqrs";

import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import {
  MONITOR_INCLUDE,
  toComplianceMonitorView,
} from "../../shared/compliance-monitor.mapper.js";
import { ListComplianceMonitorsQuery } from "./list-compliance-monitors.query.js";

@QueryHandler(ListComplianceMonitorsQuery)
export class ListComplianceMonitorsHandler implements IQueryHandler<ListComplianceMonitorsQuery> {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Let a customer see every monitor they own (for example per baseline assessment) with its freshness.
   * Business rules:
   * - The owner predicate is always part of the query, so another owner's monitors are never returned or counted.
   * - Newest changes first, with a stable tie-break, bounded by the validated page size.
   * Execution flow:
   * 1. Build the owner-scoped filter.
   * 2. Read one page and the total in one transaction.
   * 3. Map to the contract.
   * Failure cases:
   * - None for an empty result; a database failure aborts the read.
   * Side effects:
   * - Read-only; nothing is written.
   */
  async execute(
    query: ListComplianceMonitorsQuery,
  ): Promise<ComplianceMonitorList> {
    const { ownerId, filter } = query;
    const where = {
      ownerId,
      ...(filter.baselineAssessmentId === undefined
        ? {}
        : { baselineAssessmentId: filter.baselineAssessmentId }),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.complianceMonitor.findMany({
        where,
        include: MONITOR_INCLUDE,
        orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
        take: filter.limit,
        skip: filter.offset,
      }),
      this.prisma.complianceMonitor.count({ where }),
    ]);
    return {
      items: rows.map(toComplianceMonitorView),
      total,
      limit: filter.limit,
      offset: filter.offset,
    };
  }
}
