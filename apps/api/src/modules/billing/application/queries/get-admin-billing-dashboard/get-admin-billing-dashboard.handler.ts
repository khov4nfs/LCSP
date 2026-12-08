import { QueryHandler } from "@nestjs/cqrs";
import type { IQueryHandler } from "@nestjs/cqrs";
import {
  BILLING_ADMIN_GATEWAYS,
  BILLING_ADMIN_ATTENTION_STATUSES,
  BILLING_ORDER_STATUSES,
  PAYMENT_RECONCILIATION_STATUSES,
} from "@lcsp/contracts/billing";
import type { BillingAdminDashboard } from "@lcsp/contracts/billing";
import type { BillingAdminDashboardQuery } from "@lcsp/contracts/billing";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../../../../infrastructure/prisma/prisma.service.js";
import { GetBillingAdminDashboardQuery } from "./get-admin-billing-dashboard.query.js";
import {
  BILLING_ADMIN_PAYMENT_RELATIONS,
  toBillingAdminPaymentRow,
} from "./billing-admin-payment.mapper.js";

import {
  billingAdminPeriodStart,
  billingAdminSearchWhere,
  billingAdminPaymentStatusWhere,
} from "../../shared/billing-admin-window.js";

@QueryHandler(GetBillingAdminDashboardQuery)
export class GetBillingAdminDashboardHandler implements IQueryHandler<GetBillingAdminDashboardQuery> {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Business purpose: Provide administrators with reconciled billing metrics and paginated payment activity.
   *
   * Business rules:
   * - Settled revenue includes only credited orders in the requested time period.
   * - The selected-period revenue trend groups UTC business days independently of the database session timezone.
   * - Payment filters affect the list; payment health uses the full received cohort and excludes duplicate callbacks from attempts.
   *
   * Execution flow:
   * 1. Determine period boundaries and the selected UTC calendar days.
   * 2. Aggregate credited orders, reconciliation counts and UTC daily settlements.
   * 3. Query the filtered payment page and return a canonical administrative dashboard.
   *
   * Failure cases:
   * - Database failures abort the report rather than returning misleading zero totals.
   *
   * Side effects:
   * - None: this query performs read-only billing and payment reporting.
   */
  async execute(
    query: GetBillingAdminDashboardQuery,
  ): Promise<BillingAdminDashboard> {
    const input: BillingAdminDashboardQuery = query.input;
    const now = query.now ?? new Date();
    // One UTC calendar window owns all report sections; list-only filters do not rewrite KPI totals.
    const from = billingAdminPeriodStart(now, input.period);
    const paymentWhere: Prisma.PaymentTransactionWhereInput = {
      // Pending callbacks belong to worker processing, not completed payment reports.
      processingComplete: true,
      ...billingAdminSearchWhere(input.search),
      receivedAt: { gte: from, lte: now },
      reconciliationStatus: billingAdminPaymentStatusWhere(input.status),
      ...(input.gateway !== BILLING_ADMIN_GATEWAYS.all
        ? { provider: input.gateway }
        : {}),
    };

    const [topUps, health, settledTopUpTrend, items, totalCount] =
      await Promise.all([
        this.prisma.billingOrder.aggregate({
          where: {
            status: BILLING_ORDER_STATUSES.CREDITED,
            creditedAt: { gte: from, lte: now },
          },
          _sum: { amountMinorUnits: true },
        }),
        this.getPaymentHealth(from, now),
        this.getSettledTopUpTrend(from, now),
        this.prisma.paymentTransaction.findMany({
          where: paymentWhere,
          include: BILLING_ADMIN_PAYMENT_RELATIONS,
          orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
          skip: (input.page - 1) * input.pageSize,
          take: input.pageSize,
        }),
        this.prisma.paymentTransaction.count({ where: paymentWhere }),
      ]);

    return {
      period: input.period,
      periodFrom: from.toISOString(),
      periodTo: now.toISOString(),
      summary: {
        settledTopUpVnd: (topUps._sum.amountMinorUnits ?? 0n).toString(),
        ...health,
        settledTopUpTrend,
      },
      items: items.map(toBillingAdminPaymentRow),
      page: input.page,
      pageSize: input.pageSize,
      totalCount,
    };
  }

  /**
   * Business purpose: Describe the health and unresolved money of the received-payment cohort in one report period.
   * Business rules:
   * - Only completed processing participates; duplicates are excluded from success attempts.
   * - A success must be MATCHED and linked to a CREDITED order; unresolved money is the amount actually received.
   * - Compute numerator and denominator in one SQL snapshot so concurrent ingress cannot produce a rate above 100 percent.
   * Execution flow:
   * 1. Aggregate the canonical statuses and linked order state within the selected UTC received-time window.
   * 2. Validate count precision and serialize the received-money subtotal without floating-point conversion.
   * Failure cases:
   * - Database failure, missing aggregate evidence or unsafe counts reject the report rather than inventing zeros.
   * Side effects:
   * - Read-only aggregation; no wallet, order or payment mutations.
   */
  private async getPaymentHealth(from: Date, through: Date) {
    const pending = Prisma.join([...BILLING_ADMIN_ATTENTION_STATUSES]);
    const [row] = await this.prisma.$queryRaw<
      Array<{
        pendingCount: bigint;
        pendingAmountVnd: bigint;
        duplicateCount: bigint;
        successfulCount: bigint;
        processedCount: bigint;
      }>
    >`
      SELECT
        COUNT(*) FILTER (WHERE p."reconciliationStatus"::text IN (${pending})) AS "pendingCount",
        COALESCE(SUM(p."amountMinorUnits") FILTER (WHERE p."reconciliationStatus"::text IN (${pending})), 0)::bigint AS "pendingAmountVnd",
        COUNT(*) FILTER (WHERE p."reconciliationStatus"::text = ${PAYMENT_RECONCILIATION_STATUSES.DUPLICATE}) AS "duplicateCount",
        COUNT(*) FILTER (WHERE p."reconciliationStatus"::text = ${PAYMENT_RECONCILIATION_STATUSES.MATCHED} AND o."status"::text = ${BILLING_ORDER_STATUSES.CREDITED}) AS "successfulCount",
        COUNT(*) FILTER (WHERE p."reconciliationStatus"::text <> ${PAYMENT_RECONCILIATION_STATUSES.DUPLICATE}) AS "processedCount"
      FROM "PaymentTransaction" p
      LEFT JOIN "BillingOrder" o ON o."id" = p."billingOrderId"
      WHERE p."processingComplete" = true AND p."receivedAt" >= ${from} AND p."receivedAt" <= ${through}
    `;
    if (
      !row ||
      ![
        row.pendingCount,
        row.duplicateCount,
        row.successfulCount,
        row.processedCount,
      ].every(
        (value) => Number.isSafeInteger(Number(value)) && value >= BigInt(0),
      )
    )
      throw new Error("Billing payment summary unavailable");
    return {
      pendingReconciliationCount: Number(row.pendingCount),
      pendingReconciliationAmountVnd: row.pendingAmountVnd.toString(),
      duplicatePaymentCount: Number(row.duplicateCount),
      successfulPaymentCount: Number(row.successfulCount),
      processedPaymentCount: Number(row.processedCount),
    };
  }

  /**
   * Business purpose: Report credited payment totals for the selected UTC calendar days.
   *
   * Business rules:
   * - Prisma stores creditedAt as UTC values in a PostgreSQL timestamp-without-time-zone column.
   * - A date cast must not reinterpret those UTC values using the database session timezone.
   * - Every day in the selected window must be present, including days with no settlements.
   *
   * Execution flow:
   * 1. Group completed credit orders by the calendar date already stored in UTC.
   * 2. Read ISO YYYY-MM-DD text directly to avoid driver timestamp/timezone conversion.
   * 3. Zero-fill absent days and project daily minor-unit amounts as decimal strings.
   *
   * Failure cases:
   * - Database query failures reject the dashboard query instead of producing false zero totals.
   *
   * Side effects:
   * - None: reads credited billing orders without writing business state.
   */
  private async getSettledTopUpTrend(from: Date, through: Date) {
    const rows = await this.prisma.$queryRaw<
      Array<{ day: string; amountMinorUnits: bigint }>
    >`
      -- creditedAt is a UTC-valued timestamp WITHOUT time zone. Applying
      -- AT TIME ZONE here changes the day according to the PostgreSQL
      -- session timezone (and the driver may reinterpret that timestamp).
      SELECT ("creditedAt"::date)::text AS "day",
        COALESCE(SUM("amountMinorUnits"), 0)::bigint AS "amountMinorUnits"
      FROM "BillingOrder"
      WHERE "status" = ${BILLING_ORDER_STATUSES.CREDITED}::"BillingOrderStatus"
        AND "creditedAt" >= ${from}
        AND "creditedAt" <= ${through}
      GROUP BY 1
      ORDER BY 1
    `;
    const byDay = new Map(rows.map((row) => [row.day, row.amountMinorUnits]));

    // Zero-fill every included date; the end is the server clock, not the next midnight.
    const count =
      Math.floor(
        (Date.UTC(
          through.getUTCFullYear(),
          through.getUTCMonth(),
          through.getUTCDate(),
        ) -
          from.getTime()) /
          86_400_000,
      ) + 1;
    return Array.from({ length: count }, (_, index) => {
      const day = new Date(from);
      day.setUTCDate(day.getUTCDate() + index);
      const key = day.toISOString().slice(0, 10);
      return { day: key, amountVnd: (byDay.get(key) ?? 0n).toString() };
    });
  }
}
