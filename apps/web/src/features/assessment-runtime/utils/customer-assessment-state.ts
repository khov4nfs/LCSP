import {
  AGENT_EXECUTION_STATES,
  ASSESSMENT_LIFECYCLE_STATES,
  type AssessmentLifecycle,
} from "@lcsp/contracts/assessment";
import type { AssessmentRuntime } from "@lcsp/contracts/evidence";
import type { AssessmentDetail } from "@lcsp/contracts/assessment-domain";
import { ASSESSMENT_AUDIT_MODES } from "@lcsp/contracts/assessment-domain";
import {
  CUSTOMER_ASSESSMENT_STATES,
  type CustomerAssessmentState,
} from "../config/customer-assessment-states";

/**
 * Business purpose: Present one customer-facing Assessment state from its canonical lifecycle
 * and execution, including runs that fail while the Assessment remains active.
 *
 * Business rules:
 * - An ACTIVE Assessment with a FAILED execution displays failure.
 * - Customer-selected cases with no dispatched or continuing request display selection readiness.
 * - An active interrupted execution can be awaiting automatic continuation. An explicit pause still displays paused.
 *
 * Execution flow:
 * 1. Return unavailable when the lifecycle is absent.
 * 2. Resolve failed or paused executions within an active Assessment.
 * 3. Map the remaining lifecycle states to their customer-facing states.
 *
 * Failure cases:
 * - Missing lifecycle data displays unavailable.
 * - A failed active execution must not display working or leave the interaction bar spinning.
 *
 * Side effects:
 * - Pure projection; does not change persisted state or initiate a retry.
 */
export function customerAssessmentState(
  lifecycle: AssessmentLifecycle | null,
  runtime: AssessmentRuntime | null,
  assessmentCase?: AssessmentDetail["case"],
): CustomerAssessmentState {
  if (!lifecycle) return CUSTOMER_ASSESSMENT_STATES.UNAVAILABLE;
  switch (lifecycle.state) {
    case ASSESSMENT_LIFECYCLE_STATES.CREATED:
    case ASSESSMENT_LIFECYCLE_STATES.PREPARING:
      return CUSTOMER_ASSESSMENT_STATES.PREPARING;
    case ASSESSMENT_LIFECYCLE_STATES.ACTIVE:
      if (
        assessmentCase?.auditMode ===
          ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED &&
        ((assessmentCase.auditRequestRevision === 0 &&
          runtime?.executionState === AGENT_EXECUTION_STATES.QUEUED) ||
          runtime?.executionState === AGENT_EXECUTION_STATES.SUCCEEDED)
      )
        return CUSTOMER_ASSESSMENT_STATES.SELECTING;
      if (runtime?.executionState === AGENT_EXECUTION_STATES.FAILED) {
        return CUSTOMER_ASSESSMENT_STATES.FAILED;
      }
      // An active checkpoint interruption can have a continuation queued.
      return runtime?.executionState === AGENT_EXECUTION_STATES.PAUSED
        ? CUSTOMER_ASSESSMENT_STATES.PAUSED
        : CUSTOMER_ASSESSMENT_STATES.WORKING;
    case ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN:
    case ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_REQUIRED_INPUT:
      return CUSTOMER_ASSESSMENT_STATES.WAITING;
    case ASSESSMENT_LIFECYCLE_STATES.PAUSED:
      return CUSTOMER_ASSESSMENT_STATES.PAUSED;
    case ASSESSMENT_LIFECYCLE_STATES.FINALIZING:
      return CUSTOMER_ASSESSMENT_STATES.FINALIZING;
    case ASSESSMENT_LIFECYCLE_STATES.COMPLETE:
      return CUSTOMER_ASSESSMENT_STATES.COMPLETE;
    case ASSESSMENT_LIFECYCLE_STATES.BLOCKED:
      return CUSTOMER_ASSESSMENT_STATES.BLOCKED;
    case ASSESSMENT_LIFECYCLE_STATES.FAILED:
      return CUSTOMER_ASSESSMENT_STATES.FAILED;
    case ASSESSMENT_LIFECYCLE_STATES.CANCELLED:
      return CUSTOMER_ASSESSMENT_STATES.CANCELLED;
  }
}

/**
 * Business purpose: Determine whether the Root agent or rule audit is actively executing right now.
 * Business rules:
 * - Only active and finalizing lifecycles can be executing.
 * - Customer-selected cases prior to rule submission or between completed batches are not running.
 * - Paused, failed, interrupted or stopped executions never leave a running spinner behind.
 * Execution flow:
 * 1. Return false when lifecycle or runtime is absent.
 * 2. Return false for customer-selected mode without an active audit request in flight.
 * 3. Return true only when execution state is queued or running under active/finalizing lifecycle.
 * Failure cases:
 * - Missing or terminal states return false.
 * Side effects:
 * - Pure predicate; no mutations or side effects.
 */
export function isRuntimeRunning(
  lifecycle: AssessmentLifecycle | null,
  runtime: AssessmentRuntime | null,
  assessmentCase?: AssessmentDetail["case"],
): boolean {
  if (!lifecycle || !runtime) return false;
  // Rationale: In CUSTOMER_SELECTED mode, prevent UI from indicating active execution while customer is still selecting rules or after batch success.
  // Mechanism: Check auditMode and suppress running state when auditRequestRevision is 0 with QUEUED state, or when SUCCEEDED.
  // Invariant: Preserves accurate execution state projection without false-positive animated spinners.
  if (
    assessmentCase?.auditMode === ASSESSMENT_AUDIT_MODES.CUSTOMER_SELECTED &&
    ((assessmentCase.auditRequestRevision === 0 &&
      runtime.executionState === AGENT_EXECUTION_STATES.QUEUED) ||
      runtime.executionState === AGENT_EXECUTION_STATES.SUCCEEDED)
  ) {
    return false;
  }
  const executing =
    runtime.executionState === AGENT_EXECUTION_STATES.RUNNING ||
    runtime.executionState === AGENT_EXECUTION_STATES.QUEUED;
  return (
    executing &&
    (lifecycle.state === ASSESSMENT_LIFECYCLE_STATES.ACTIVE ||
      lifecycle.state === ASSESSMENT_LIFECYCLE_STATES.FINALIZING)
  );
}
