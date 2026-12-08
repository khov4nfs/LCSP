import {
  RULE_AUDIT_PROGRESS_STATES,
  RULE_AUDIT_STATUSES,
  type RuleAuditStatus,
} from "@lcsp/contracts/assessment-domain";

/** Customer-facing state of one selected-rule audit run (Figma `77` Running, `77A` Paused). */
export const AUDIT_RUN_STATES = {
  RUNNING: RULE_AUDIT_STATUSES.RUNNING,
  QUEUED: RULE_AUDIT_STATUSES.QUEUED,
  PREPARING: "PREPARING",
  PAUSED: "PAUSED",
  WAITING: "WAITING",
  ATTENTION: "ATTENTION",
  COMPLETE: "COMPLETE",
} as const;

export type AuditRunState =
  (typeof AUDIT_RUN_STATES)[keyof typeof AUDIT_RUN_STATES];

/**
 * Business purpose: Decide the single headline state the customer sees for a selected-rule audit run, so the banner never claims progress that is not happening.
 * Business rules:
 * - A run is complete only when every requested rule has a result; completeness outranks a stale paused flag.
 * - A paused assessment is reported as paused even when some rules failed: pausing keeps saved progress and resuming is the next customer action.
 * - A failed or interrupted rule outranks waiting-for-input and running, because it needs an explicit retry.
 * - The durable request status distinguishes waiting for execution from preparation before an individual investigation. Without a request status, derive waiting from the rules.
 * - No fake progress: an empty run is reported as running only because no result exists yet; the panel itself renders nothing for it.
 * Execution flow:
 * 1. Count ready, failed/interrupted, waiting and still-running rules from durable per-rule progress.
 * 2. Prioritize completed, paused and failed outcomes, then authoritative request status and per-rule fallback.
 * Failure cases:
 * - Unknown or NOT_SELECTED/STALE progress states count as neither ready nor running and fall through to RUNNING.
 * - An empty run never completes; it is reported as RUNNING.
 * Side effects:
 * - None; pure function over durable progress.
 */
export function deriveAuditRunState(
  items: readonly { progress: string }[],
  paused: boolean,
  requestStatus?: RuleAuditStatus,
): AuditRunState {
  const total = items.length;
  const ready = items.filter(
    (item) => item.progress === RULE_AUDIT_PROGRESS_STATES.RESULT_READY,
  ).length;
  if (total > 0 && ready === total) return AUDIT_RUN_STATES.COMPLETE;
  if (paused) return AUDIT_RUN_STATES.PAUSED;
  const failed = items.some(
    (item) =>
      item.progress === RULE_AUDIT_PROGRESS_STATES.FAILED ||
      item.progress === RULE_AUDIT_PROGRESS_STATES.INTERRUPTED,
  );
  if (failed || requestStatus === RULE_AUDIT_STATUSES.FAILED || requestStatus === RULE_AUDIT_STATUSES.CANCELLED) return AUDIT_RUN_STATES.ATTENTION;
  if (requestStatus === RULE_AUDIT_STATUSES.QUEUED) return AUDIT_RUN_STATES.QUEUED;
  if (requestStatus === RULE_AUDIT_STATUSES.WAITING_FOR_CUSTOMER) return AUDIT_RUN_STATES.WAITING;
  if (requestStatus === RULE_AUDIT_STATUSES.RUNNING && items.some((item) => item.progress === RULE_AUDIT_PROGRESS_STATES.QUEUED) && !items.some((item) => item.progress === RULE_AUDIT_PROGRESS_STATES.INVESTIGATING)) return AUDIT_RUN_STATES.PREPARING;
  const working = items.some(
    (item) =>
      item.progress === RULE_AUDIT_PROGRESS_STATES.QUEUED ||
      item.progress === RULE_AUDIT_PROGRESS_STATES.INVESTIGATING,
  );
  const waiting = items.some(
    (item) => item.progress === RULE_AUDIT_PROGRESS_STATES.WAITING_FOR_CUSTOMER,
  );
  if (waiting && !working) return AUDIT_RUN_STATES.WAITING;
  return AUDIT_RUN_STATES.RUNNING;
}

/**
 * Business purpose: Extract the deduplicated assessment rule IDs that failed or were interrupted so recovery actions re-run only unfinished work.
 * Business rules:
 * - Only rules in FAILED or INTERRUPTED progress states qualify for failed-only restoration.
 * - Completed (RESULT_READY), waiting, stale, or actively running rules are never included.
 * Execution flow:
 * 1. Filter supplied items to FAILED or INTERRUPTED progress.
 * 2. Return unique assessmentRuleId strings preserving their original order.
 * Failure cases:
 * - Empty inputs or runs without failures yield an empty array without fabricating targets.
 * Side effects:
 * - Pure; reads supplied progress snapshots with no persistence or network calls.
 */
export function failedRuleIdsOf(
  items: readonly { assessmentRuleId: string; progress: string }[],
): string[] {
  // Why: Restoring failed rules must isolate ONLY failed/interrupted rules so completed decisions remain untouched.
  // How: Collect unique IDs in order where durable progress is FAILED or INTERRUPTED.
  // Invariant: Never returns RESULT_READY or unrequested rule IDs.
  const seen = new Set<string>();
  const failed: string[] = [];
  for (const item of items) {
    if (
      item.progress !== RULE_AUDIT_PROGRESS_STATES.FAILED &&
      item.progress !== RULE_AUDIT_PROGRESS_STATES.INTERRUPTED
    ) {
      continue;
    }
    if (!seen.has(item.assessmentRuleId)) {
      seen.add(item.assessmentRuleId);
      failed.push(item.assessmentRuleId);
    }
  }
  return failed;
}
