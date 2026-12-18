import { BILLING_ERROR_CODES } from "@lcsp/contracts/billing";
import {
  COMPLIANCE_MONITOR_RUN_STATUSES,
  budgetPolicySchema,
  type ComplianceMonitorPauseReason,
} from "@lcsp/contracts/compliance-monitoring";
import { Inject, Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import {
  fromPrismaComplianceExecutionPolicy,
  fromPrismaComplianceMonitorPauseReason,
  fromPrismaComplianceMonitorRunStatus,
  toPrismaComplianceMonitorRunStatus,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { assertOwnerHasSpendableBillingBalanceInTx } from "../../../../platform/billing/spendable-balance.js";
import {
  COMPLIANCE_MONITORING_OPTIONS,
  type ComplianceMonitoringOptions,
} from "../../config/compliance-monitoring.config.js";
import {
  monthlyBudgetWindow,
  summarizeBudgetUsage,
} from "../../domain/budget-policy.js";
import { isCircuitOpen } from "../../domain/circuit-breaker.js";
import type {
  PolicyBudgetState,
  PolicyMonitor,
} from "../../domain/execution-policy.js";
import { problemCodeOf } from "../shared/problem-code.js";

/** The monitor as stored, reduced to what the guard and the execution policy read. */
export interface GuardedMonitor extends PolicyMonitor {
  id: string;
  ownerId: string;
  consecutiveFailures: number;
  enabled: boolean;
  pausedReason: ComplianceMonitorPauseReason | null;
  baselineAssessmentId: string;
}

type Db = Pick<Prisma.TransactionClient, "complianceMonitor"> &
  Pick<Prisma.TransactionClient, "complianceMonitorRun"> &
  Pick<Prisma.TransactionClient, "user"> &
  Pick<Prisma.TransactionClient, "billingWallet">;

@Injectable()
export class MonitorBudgetGuardService {
  constructor(
    @Inject(COMPLIANCE_MONITORING_OPTIONS)
    private readonly options: ComplianceMonitoringOptions,
  ) {}

  /**
   * Business purpose: Read the monitor as the execution policy needs it, so every automatic decision is made from the
   * monitor's stored consent, policy, budget and failure count rather than from a caller's claim.
   * Business rules:
   * - Only the owner's monitor is read; a foreign or missing monitor yields null.
   * - A stored budget that does not satisfy the budget contract is treated as absent, so it can never authorise spend.
   * Execution flow:
   * 1. Read the owner's monitor.
   * 2. Translate stored enums and parse the budget.
   * Failure cases:
   * - Returns null when there is no such monitor; database errors propagate.
   * Side effects:
   * - Read-only: reads one monitor row of the owner; nothing is written.
   */
  async loadMonitor(
    db: Pick<Db, "complianceMonitor">,
    input: { ownerId: string; monitorId: string },
  ): Promise<GuardedMonitor | null> {
    const row = await db.complianceMonitor.findFirst({
      where: { id: input.monitorId, ownerId: input.ownerId },
    });
    if (!row) return null;
    const budget =
      row.budgetPolicy === null
        ? null
        : budgetPolicySchema.safeParse(row.budgetPolicy);
    return {
      id: row.id,
      ownerId: row.ownerId,
      executionPolicy: fromPrismaComplianceExecutionPolicy(row.executionPolicy),
      autoReassessConsentedAt: row.autoReassessConsentedAt,
      budgetPolicy: budget?.success ? budget.data : null,
      consecutiveFailures: row.consecutiveFailures,
      enabled: row.enabled,
      pausedReason:
        row.pausedReason === null
          ? null
          : fromPrismaComplianceMonitorPauseReason(row.pausedReason),
      baselineAssessmentId: row.baselineAssessmentId,
    };
  }

  /**
   * Business purpose: Gather the facts the execution policy needs before a monitor may spend the owner's credits: what
   * this month already committed, how many reassessments are running, whether the circuit is open and whether the
   * wallet can pay.
   * Business rules:
   * - Spend and concurrency come from the monitor's own run ledger (RUNNING and COMPLETED estimates inside the UTC
   *   calendar month count; running runs count whatever month they started in), filtered by monitor and owner.
   * - The wallet must pass the shared spendable-balance gate; only its "payment required" refusal means "not
   *   spendable", every other failure propagates.
   * - The circuit is open once consecutive failures reach the configured threshold.
   * - Nothing is reserved here: funds are still reserved by the per-invocation admission when the run executes.
   * Execution flow:
   * 1. Read the monitor's runs for the month window and any still running.
   * 2. Total them with the pure budget summary.
   * 3. Check the wallet and the circuit.
   * Failure cases:
   * - Database errors and unexpected billing errors propagate.
   * Side effects:
   * - Read-only; no wallet or ledger change.
   */
  async budgetState(
    db: Db,
    input: {
      ownerId: string;
      monitorId: string;
      consecutiveFailures: number;
      correlationId: string;
      now: Date;
    },
  ): Promise<PolicyBudgetState> {
    const { start } = monthlyBudgetWindow(input.now);
    const runs = await db.complianceMonitorRun.findMany({
      where: {
        monitorId: input.monitorId,
        monitor: { ownerId: input.ownerId },
        OR: [
          {
            status: toPrismaComplianceMonitorRunStatus(
              COMPLIANCE_MONITOR_RUN_STATUSES.RUNNING,
            ),
          },
          { startedAt: { gte: start } },
        ],
      },
      select: { status: true, estimatedCredits: true, startedAt: true },
    });
    const usage = summarizeBudgetUsage(
      runs.map((run) => ({
        status: fromPrismaComplianceMonitorRunStatus(run.status),
        estimatedCredits: run.estimatedCredits,
        startedAt: run.startedAt,
      })),
      input.now,
    );
    return {
      monthSpendCredits: usage.monthSpendCredits,
      runningRuns: usage.runningRuns,
      circuitOpen: isCircuitOpen(
        input.consecutiveFailures,
        this.options.failureThreshold,
      ),
      walletSpendable: await this.walletSpendable(db, input),
    };
  }

  /**
   * Business purpose: Answer "can this owner's wallet pay for new work" without throwing, so an empty wallet downgrades
   * an automatic run to an approval request instead of failing the poll.
   * Business rules:
   * - Reuses the shared spendable-balance gate (administrators bypass it, customers need a positive balance).
   * - Only the 402 payment-required refusal means "not spendable"; any other error is a real failure and propagates.
   * Execution flow:
   * 1. Run the gate; true when it passes, false on payment required.
   * Failure cases:
   * - Non-payment errors are rethrown.
   * Side effects:
   * - Read-only wallet lookup.
   */
  private async walletSpendable(
    db: Db,
    input: { ownerId: string; correlationId: string },
  ): Promise<boolean> {
    try {
      await assertOwnerHasSpendableBillingBalanceInTx(
        db as Prisma.TransactionClient,
        { ownerId: input.ownerId, correlationId: input.correlationId },
      );
      return true;
    } catch (error: unknown) {
      if (problemCodeOf(error) === BILLING_ERROR_CODES.paymentRequired) {
        return false;
      }
      throw error;
    }
  }
}
