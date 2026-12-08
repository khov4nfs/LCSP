import { loadReconciliationOperationalContext } from "../../shared/reconciliation-operational-context.js";
import { reconciliationFromAdmission } from "../../../infrastructure/persistence/admission-reconciliation.store.js";
/**
 * Rationale ("Why"): Enables Admin queue visualization of unresolved or in-review reconciliation cases.
 * Mechanism ("How"): Reads indexed reconciliation state and metadata directly from BillableInvocationAdmission.
 * Invariants & Constraints: Read-only query; strictly maps Prisma rows to canonical contract schemas.
 */

import { type IQueryHandler, QueryHandler } from "@nestjs/cqrs";
import { Injectable } from "@nestjs/common";
import {
  RECONCILIATION_QUEUE_VIEWS,
  RECONCILIATION_CASE_STATES,
  type BillingReconciliationCaseItem,
} from "@lcsp/contracts/billing";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { ListBillingReconciliationCasesQuery } from "./list-billing-reconciliation-cases.query.js";

@Injectable()
@QueryHandler(ListBillingReconciliationCasesQuery)
export class ListBillingReconciliationCasesHandler implements IQueryHandler<
  ListBillingReconciliationCasesQuery,
  {
    items: BillingReconciliationCaseItem[];
    total: number;
    page: number;
    pageSize: number;
  }
> {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Retrieve a paginated list of BillingReconciliationCase records for Admin review.
   *
   * Business rules:
   * - Caller must be an authenticated administrator.
   * - Supports server-side attention/resolved grouping, state and provider filters.
   * - Default page is 1, default pageSize is 20 (max 100).
   * - Results are ordered by reconciliation update time descending with admission ID as a stable tie-breaker.
   *
   * Execution flow:
   * 1. Build Prisma where clause based on optional state and provider filters.
   * 2. Query total count matching filter.
   * 3. Query bounded admission rows and project their stored reconciliation metadata.
   * 4. Map records to canonical BillingReconciliationCaseItem contracts.
   * 5. Return paginated result envelope.
   *
   * Failure cases:
   * - Throws if database query fails.
   *
   * Side effects:
   * - Pure read query; no database state mutations.
   */
  async execute(query: ListBillingReconciliationCasesQuery): Promise<{
    items: BillingReconciliationCaseItem[];
    total: number;
    page: number;
    pageSize: number;
  }> {
    const { state, provider, view, page = 1, pageSize = 20 } = query.query;

    const where: Record<string, unknown> = {
      reconciliationCaseId: { not: null },
    };
    // Apply queue grouping before count and pagination; never filter only the visible page in the browser.
    const resolved = [
      RECONCILIATION_CASE_STATES.SETTLED_WITH_USAGE,
      RECONCILIATION_CASE_STATES.CONFIRMED_NO_USAGE,
      RECONCILIATION_CASE_STATES.CLOSED,
    ];
    if (view)
      where.AND = [
        {
          reconciliationState:
            view === RECONCILIATION_QUEUE_VIEWS.resolved
              ? { in: resolved }
              : { notIn: resolved },
        },
      ];
    if (state) {
      where.reconciliationState = state;
    }
    if (provider) {
      where.resolvedProvider = provider;
    }

    const skip = (page - 1) * pageSize;
    const take = pageSize;

    const [total, records] = await Promise.all([
      this.prisma.billableInvocationAdmission.count({ where }),
      this.prisma.billableInvocationAdmission.findMany({
        where,
        skip,
        take,
        orderBy: [{ reconciliationUpdatedAt: "desc" }, { id: "asc" }],
      }),
    ]);

    const contexts = await loadReconciliationOperationalContext(
      this.prisma,
      records.map((row) => row.id),
    );
    const cases = records
      .map(reconciliationFromAdmission)
      .filter((r) => r !== null);
    const items: BillingReconciliationCaseItem[] = cases.map((r) => ({
      operational: contexts.get(r.admissionId),
      caseId: r.caseId,
      invocationId: r.invocationId,
      admissionId: r.admissionId,
      state: r.state,
      provider: r.provider,
      providerCorrelationId: r.providerCorrelationId,
      providerLogArtifactId: r.providerLogArtifactId,
      coverageStart: r.coverageStart?.toISOString() ?? null,
      coverageEnd: r.coverageEnd?.toISOString() ?? null,
      resolvedAt: r.resolvedAt?.toISOString() ?? null,
      resolvedBy: r.resolvedBy,
      auditRationale: r.auditRationale,
      conflictDetectedAt: r.conflictDetectedAt?.toISOString() ?? null,
      hasConflictingPayload: r.conflictingPayload !== null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      admission: {
        walletId: r.admission.walletId,
        userId: r.admission.userId,
        maximumExposureMicrocredits:
          r.admission.maximumExposureMicrocredits.toString(),
        state: r.admission.state,
        admittedAt: r.admission.admittedAt.toISOString(),
        consumedAt: r.admission.consumedAt?.toISOString() ?? null,
        expiresAt: r.admission.expiresAt.toISOString(),
      },
    }));

    return { items, total, page, pageSize };
  }
}
