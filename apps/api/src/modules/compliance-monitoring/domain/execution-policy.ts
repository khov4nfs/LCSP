import {
  COMPLIANCE_CHANGE_EVENT_KINDS,
  COMPLIANCE_EXECUTION_POLICIES,
  type BudgetPolicy,
  type ComplianceChangeEventKind,
  type ComplianceExecutionPolicy,
} from "@lcsp/contracts/compliance-monitoring";

/** What the monitor does with a planned change. */
export const EXECUTION_DECISIONS = {
  /** Tell the owner only; the event becomes PLANNED. */
  NOTIFY: "NOTIFY",
  /** Tell the owner and wait for an explicit approval; the event becomes AWAITING_APPROVAL. */
  AWAIT_APPROVAL: "AWAIT_APPROVAL",
  /** Start the reassessment now under the owner's recorded consent and budget. */
  AUTO_EXECUTE: "AUTO_EXECUTE",
  /** Stop the monitor: automatic spending would exceed the monthly cap (BUDGET_EXHAUSTED). */
  PAUSE: "PAUSE",
} as const;
export type ExecutionDecision =
  (typeof EXECUTION_DECISIONS)[keyof typeof EXECUTION_DECISIONS];

export interface PolicyMonitor {
  executionPolicy: ComplianceExecutionPolicy;
  /** Set server-side from an explicit opt-in; null means the owner never consented to automatic reassessment. */
  autoReassessConsentedAt: Date | null;
  budgetPolicy: BudgetPolicy | null;
}

export interface PolicyEvent {
  kind: ComplianceChangeEventKind;
}

export interface PolicyPlan {
  /** Null when there is no settled usage to extrapolate from. */
  estimatedCredits: number | null;
  /** Review-required or unmapped rules need a human; they are never executed automatically. */
  hasReviewOrUnmappedRules: boolean;
}

export interface PolicyBudgetState {
  monthSpendCredits: number;
  runningRuns: number;
  circuitOpen: boolean;
  /** The owner's wallet passes the shared spendable-balance gate. */
  walletSpendable: boolean;
}

/** Event kinds a monitor may ever reassess on its own. Reserved or manual kinds always wait for a person. */
const AUTO_EXECUTABLE_KINDS: readonly ComplianceChangeEventKind[] = [
  COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED,
  COMPLIANCE_CHANGE_EVENT_KINDS.LEGAL_RULE_SET_ACTIVATED,
  COMPLIANCE_CHANGE_EVENT_KINDS.LEGAL_EFFECT_BECAME_APPLICABLE,
];

/**
 * Business purpose: Decide, for one planned change, whether the monitor only tells the owner, waits for approval,
 * starts the reassessment itself, or stops because automatic spending would break the owner's budget. Nothing is ever
 * spent unless every safeguard below holds.
 * Business rules:
 * - NOTIFY_ONLY notifies; REQUIRE_APPROVAL waits for approval.
 * - AUTO_REASSESS executes only with recorded consent and a monthly cap, for an automatically reassessable event kind,
 *   a plan without review-required or unmapped rules, a closed circuit, a known estimate, month spend plus estimate
 *   within the cap, fewer running reassessments than the concurrency limit, and a spendable wallet. Without opt-in it
 *   never executes.
 * - Anything that merely needs a person (no consent, review rules, open circuit, unknown estimate, concurrency, empty
 *   wallet) downgrades to approval; only exceeding the monthly cap pauses the monitor (BUDGET_EXHAUSTED).
 * - Review/unmapped rules are checked before the budget, so a plan a human must settle is never reported as a budget
 *   problem.
 * Execution flow:
 * 1. Answer by policy for NOTIFY_ONLY and REQUIRE_APPROVAL.
 * 2. For AUTO_REASSESS apply the consent, event-kind, review and circuit guards (each downgrades to approval).
 * 3. Pause when the month's spend already reached the cap or the estimate would exceed it; downgrade on an unknown
 *    estimate, full concurrency or an empty wallet; otherwise execute.
 * Failure cases:
 * - None thrown; every rejection is a decision other than AUTO_EXECUTE.
 * Side effects:
 * - Pure; the caller persists the outcome (event state, monitor pause, run ledger).
 */
export function decide(
  monitor: PolicyMonitor,
  event: PolicyEvent,
  plan: PolicyPlan,
  budgetState: PolicyBudgetState,
): ExecutionDecision {
  if (monitor.executionPolicy === COMPLIANCE_EXECUTION_POLICIES.NOTIFY_ONLY) {
    return EXECUTION_DECISIONS.NOTIFY;
  }
  if (monitor.executionPolicy !== COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS) {
    return EXECUTION_DECISIONS.AWAIT_APPROVAL;
  }

  const budget = monitor.budgetPolicy;
  if (
    monitor.autoReassessConsentedAt === null ||
    budget === null ||
    !AUTO_EXECUTABLE_KINDS.includes(event.kind) ||
    plan.hasReviewOrUnmappedRules ||
    budgetState.circuitOpen
  ) {
    return EXECUTION_DECISIONS.AWAIT_APPROVAL;
  }

  const cap = budget.monthlyCreditCap;
  if (budgetState.monthSpendCredits >= cap) return EXECUTION_DECISIONS.PAUSE;
  if (plan.estimatedCredits === null) return EXECUTION_DECISIONS.AWAIT_APPROVAL;
  if (budgetState.monthSpendCredits + plan.estimatedCredits > cap) {
    return EXECUTION_DECISIONS.PAUSE;
  }
  if (budgetState.runningRuns >= budget.maxConcurrentReassessments) {
    return EXECUTION_DECISIONS.AWAIT_APPROVAL;
  }
  if (!budgetState.walletSpendable) return EXECUTION_DECISIONS.AWAIT_APPROVAL;
  return EXECUTION_DECISIONS.AUTO_EXECUTE;
}
