import {
  COMPLIANCE_CHANGE_EVENT_KINDS,
  COMPLIANCE_CHANGE_EVENT_STATES,
  COMPLIANCE_FRESHNESS_REASONS,
  COMPLIANCE_FRESHNESS_STATUSES,
  COMPLIANCE_MONITOR_PAUSE_REASONS,
  COMPLIANCE_MONITOR_REPOSITORY_STATES,
  type ComplianceChangeEventKind,
  type ComplianceChangeEventState,
  type ComplianceFreshnessReason,
  type ComplianceFreshnessStatus,
  type ComplianceMonitorPauseReason,
  type ComplianceMonitorRepositoryState,
} from "@lcsp/contracts/compliance-monitoring";

/** What the monitor knows about the legal side of its baseline. `UNKNOWN` means legal checks could not be evaluated. */
export const LEGAL_DIVERGENCES = {
  NONE: "NONE",
  OUTDATED: "OUTDATED",
  UNKNOWN: "UNKNOWN",
} as const;
export type LegalDivergence =
  (typeof LEGAL_DIVERGENCES)[keyof typeof LEGAL_DIVERGENCES];

/** Event states that still need a decision or an outcome; settled states never keep a monitor stale. */
export const OPEN_CHANGE_EVENT_STATES: readonly ComplianceChangeEventState[] = [
  COMPLIANCE_CHANGE_EVENT_STATES.COALESCING,
  COMPLIANCE_CHANGE_EVENT_STATES.READY,
  COMPLIANCE_CHANGE_EVENT_STATES.PLANNED,
  COMPLIANCE_CHANGE_EVENT_STATES.AWAITING_APPROVAL,
  COMPLIANCE_CHANGE_EVENT_STATES.EXECUTING,
];

export interface FreshnessProjectionInput {
  monitor: {
    enabled: boolean;
    pausedReason: ComplianceMonitorPauseReason | null;
  };
  repositories: Array<{
    state: ComplianceMonitorRepositoryState;
    lastObservedCommit: string | null;
    baselineCommit: string;
  }>;
  openEvents: Array<{
    kind: ComplianceChangeEventKind;
    state: ComplianceChangeEventState;
    /** The advisory plan of this event holds unknown or unmapped rules that need a human. */
    requiresReview?: boolean;
  }>;
  runningReassessment: boolean;
  legalDivergence: LegalDivergence;
}

export interface FreshnessProjection {
  status: ComplianceFreshnessStatus;
  reasons: ComplianceFreshnessReason[];
}

const LEGAL_EVENT_KINDS: readonly ComplianceChangeEventKind[] = [
  COMPLIANCE_CHANGE_EVENT_KINDS.LEGAL_RULE_SET_ACTIVATED,
  COMPLIANCE_CHANGE_EVENT_KINDS.LEGAL_EFFECT_BECAME_APPLICABLE,
];

/** Pause reasons that mean the monitor cannot observe. A user pause is deliberate and does not count. */
const UNAVAILABLE_PAUSE_REASONS: Readonly<
  Partial<Record<ComplianceMonitorPauseReason, ComplianceFreshnessReason>>
> = {
  [COMPLIANCE_MONITOR_PAUSE_REASONS.REPOSITORY_ACCESS_LOST]:
    COMPLIANCE_FRESHNESS_REASONS.REPOSITORY_ACCESS_LOST,
  [COMPLIANCE_MONITOR_PAUSE_REASONS.CIRCUIT_OPEN]:
    COMPLIANCE_FRESHNESS_REASONS.MONITOR_CIRCUIT_OPEN,
  [COMPLIANCE_MONITOR_PAUSE_REASONS.BUDGET_EXHAUSTED]:
    COMPLIANCE_FRESHNESS_REASONS.MONITOR_BUDGET_EXHAUSTED,
  [COMPLIANCE_MONITOR_PAUSE_REASONS.BASELINE_INELIGIBLE]:
    COMPLIANCE_FRESHNESS_REASONS.BASELINE_INELIGIBLE,
};

/**
 * Business purpose: Compare an observed commit with the baseline commit so a moved branch head is recognised as a
 * code change.
 * Business rules:
 * - Commit identifiers are compared case-insensitively; a different commit means the code moved.
 * Execution flow:
 * 1. Lower-case both identifiers and compare.
 * Failure cases:
 * - None; two identifiers either match or they do not.
 * Side effects:
 * - Pure; no persistence.
 */
function sameCommit(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

/**
 * Business purpose: Tell the owner, in one status, how far the baseline assessment may be behind what the monitor
 * observes (code, law) or whether monitoring itself cannot be trusted right now.
 * Business rules:
 * - Precedence: MONITORING_UNAVAILABLE, then REASSESSMENT_RUNNING, then REVIEW_REQUIRED, then CODE_OUTDATED and/or
 *   LAW_OUTDATED (both give CODE_OUTDATED), then CURRENT. CONTEXT_EXPIRED is never produced (business facts do not
 *   expire yet).
 * - `reasons` lists every active dimension even when a higher-precedence status hides it, so nothing is silently dropped.
 * - Monitoring is unavailable when the monitor is paused for lost access, an open circuit, an exhausted budget or an
 *   ineligible baseline, when any repository lost access, or when legal state could not be evaluated. A pause by the
 *   user is deliberate and does not count.
 * - A deleted branch, or an open event whose advisory plan needs a human, requires review.
 * - CURRENT only means "no material change observed within the monitored scope"; it is never a compliance verdict.
 * - The projection reads monitoring state only; it never reads or changes an assessment, decision or report.
 * Execution flow:
 * 1. Collect the active unavailable, running, review, code and law reasons from the input.
 * 2. Pick the status by precedence and return it with every active reason (or the no-change reason for CURRENT).
 * Failure cases:
 * - None; any combination of inputs yields a status.
 * Side effects:
 * - Pure; no persistence.
 */
export function projectFreshness(
  input: FreshnessProjectionInput,
): FreshnessProjection {
  const { monitor, repositories, openEvents } = input;
  const open = openEvents.filter((event) =>
    OPEN_CHANGE_EVENT_STATES.includes(event.state),
  );

  const unavailable: ComplianceFreshnessReason[] = [];
  const pauseReason =
    monitor.pausedReason === null
      ? undefined
      : UNAVAILABLE_PAUSE_REASONS[monitor.pausedReason];
  if (pauseReason) unavailable.push(pauseReason);
  if (
    repositories.some(
      (repository) =>
        repository.state === COMPLIANCE_MONITOR_REPOSITORY_STATES.ACCESS_LOST,
    )
  ) {
    unavailable.push(COMPLIANCE_FRESHNESS_REASONS.REPOSITORY_ACCESS_LOST);
  }
  if (input.legalDivergence === LEGAL_DIVERGENCES.UNKNOWN) {
    unavailable.push(COMPLIANCE_FRESHNESS_REASONS.LEGAL_STATE_UNKNOWN);
  }

  const running = input.runningReassessment;

  const review: ComplianceFreshnessReason[] = [];
  if (open.some((event) => event.requiresReview === true)) {
    review.push(COMPLIANCE_FRESHNESS_REASONS.PLAN_REQUIRES_REVIEW);
  }
  if (
    monitor.pausedReason === COMPLIANCE_MONITOR_PAUSE_REASONS.BRANCH_DELETED ||
    repositories.some(
      (repository) =>
        repository.state ===
        COMPLIANCE_MONITOR_REPOSITORY_STATES.BRANCH_DELETED,
    )
  ) {
    review.push(COMPLIANCE_FRESHNESS_REASONS.BRANCH_DELETED);
  }

  const codeOutdated =
    open.some(
      (event) =>
        event.kind === COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED,
    ) ||
    repositories.some(
      (repository) =>
        repository.lastObservedCommit !== null &&
        !sameCommit(repository.lastObservedCommit, repository.baselineCommit),
    );
  const lawOutdated =
    input.legalDivergence === LEGAL_DIVERGENCES.OUTDATED ||
    open.some((event) => LEGAL_EVENT_KINDS.includes(event.kind));

  const reasons: ComplianceFreshnessReason[] = [...unavailable];
  if (running)
    reasons.push(COMPLIANCE_FRESHNESS_REASONS.REASSESSMENT_IN_PROGRESS);
  reasons.push(...review);
  if (codeOutdated) {
    reasons.push(COMPLIANCE_FRESHNESS_REASONS.REPOSITORY_CODE_CHANGED);
  }
  if (lawOutdated)
    reasons.push(COMPLIANCE_FRESHNESS_REASONS.LEGAL_RULES_CHANGED);

  let status: ComplianceFreshnessStatus;
  if (unavailable.length > 0) {
    status = COMPLIANCE_FRESHNESS_STATUSES.MONITORING_UNAVAILABLE;
  } else if (running) {
    status = COMPLIANCE_FRESHNESS_STATUSES.REASSESSMENT_RUNNING;
  } else if (review.length > 0) {
    status = COMPLIANCE_FRESHNESS_STATUSES.REVIEW_REQUIRED;
  } else if (codeOutdated) {
    status = COMPLIANCE_FRESHNESS_STATUSES.CODE_OUTDATED;
  } else if (lawOutdated) {
    status = COMPLIANCE_FRESHNESS_STATUSES.LAW_OUTDATED;
  } else {
    return {
      status: COMPLIANCE_FRESHNESS_STATUSES.CURRENT,
      reasons: [COMPLIANCE_FRESHNESS_REASONS.NO_MATERIAL_CHANGE_OBSERVED],
    };
  }
  return { status, reasons: [...new Set(reasons)] };
}
