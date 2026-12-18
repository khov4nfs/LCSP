import {
  COMPLIANCE_MONITOR_RUN_STATUSES,
  type ComplianceMonitorRunStatus,
} from "@lcsp/contracts/compliance-monitoring";

/** One entry of the monitor run ledger, as the budget needs it. */
export interface BudgetRun {
  status: ComplianceMonitorRunStatus;
  estimatedCredits: number;
  startedAt: Date;
}

/** What a monitor has spent and is running right now. */
export interface BudgetUsage {
  /** Credits estimated for runs that started in the current UTC month and are RUNNING or COMPLETED. */
  monthSpendCredits: number;
  /** Runs that are still RUNNING (any month). */
  runningRuns: number;
}

/** Statuses whose estimate counts against the monthly cap. FAILED and CANCELLED runs release their budget. */
const SPENDING_STATUSES: readonly ComplianceMonitorRunStatus[] = [
  COMPLIANCE_MONITOR_RUN_STATUSES.RUNNING,
  COMPLIANCE_MONITOR_RUN_STATUSES.COMPLETED,
];

/**
 * Business purpose: Define the budget window of a monitor: the UTC calendar month a run belongs to, so the monthly
 * credit cap resets on the first of the month regardless of the server time zone.
 * Business rules:
 * - The window starts at 00:00:00.000 UTC on the first day of the month of `now` and ends (exclusive) at the start of
 *   the next month.
 * Execution flow:
 * 1. Build the month start and the next month start from the UTC year and month.
 * Failure cases:
 * - None; every valid date has a month window, so nothing is rejected.
 * Side effects:
 * - Pure; no persistence.
 */
export function monthlyBudgetWindow(now: Date): { start: Date; end: Date } {
  return {
    start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
  };
}

/**
 * Business purpose: Total what a monitor has committed to spend this month and how many reassessments it is running, so
 * the execution policy can refuse work that would exceed the owner's cap.
 * Business rules:
 * - Only RUNNING and COMPLETED runs started inside the current UTC month count toward the monthly spend; FAILED and
 *   CANCELLED runs do not.
 * - Every RUNNING run counts toward concurrency, whatever month it started in.
 * - The ledger holds estimates made before the run, so the spend is a conservative commitment, not settled billing.
 * Execution flow:
 * 1. Compute the month window.
 * 2. Sum the estimates of spending runs inside it and count running runs.
 * Failure cases:
 * - None; an empty ledger is zero spend and zero running.
 * Side effects:
 * - Pure; the caller supplies the owner's ledger rows.
 */
export function summarizeBudgetUsage(
  runs: readonly BudgetRun[],
  now: Date,
): BudgetUsage {
  const { start, end } = monthlyBudgetWindow(now);
  let monthSpendCredits = 0;
  let runningRuns = 0;
  for (const run of runs) {
    if (run.status === COMPLIANCE_MONITOR_RUN_STATUSES.RUNNING) {
      runningRuns += 1;
    }
    const inMonth = run.startedAt >= start && run.startedAt < end;
    if (inMonth && SPENDING_STATUSES.includes(run.status)) {
      monthSpendCredits += run.estimatedCredits;
    }
  }
  return { monthSpendCredits, runningRuns };
}

/**
 * Business purpose: Turn the settled cost history of a base assessment into a credit estimate for the next
 * reassessment, so owners and the budget guard see a number before anything is spent.
 * Business rules:
 * - The estimate is the average settled credits per executed rule times the rules to execute, rounded up to whole
 *   credits so it never under-reports.
 * - Without settled usage (nothing charged, or no executed rules) there is no basis: the estimate is null, and a null
 *   estimate can never authorise automatic execution.
 * Execution flow:
 * 1. Reject missing or non-positive history.
 * 2. Multiply in integer microcredits and divide with ceiling.
 * Failure cases:
 * - Returns null instead of throwing when there is no history.
 * Side effects:
 * - Pure; no persistence.
 */
export function estimateReassessmentCredits(input: {
  settledMicrocredits: bigint;
  executedRules: number;
  rulesToExecute: number;
  microcreditsPerCredit: bigint;
}): number | null {
  if (input.settledMicrocredits <= 0n || input.executedRules <= 0) return null;
  if (input.rulesToExecute <= 0) return 0;
  const numerator = input.settledMicrocredits * BigInt(input.rulesToExecute);
  const denominator = BigInt(input.executedRules) * input.microcreditsPerCredit;
  return Number((numerator + denominator - 1n) / denominator);
}
