import {
  AGENT_EXECUTION_STATES,
  ASSESSMENT_LIFECYCLE_STATES,
  type AgentExecutionState,
  type AssessmentLifecycleState,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_RUNTIME_CONTROL_STATES,
  type AssessmentRuntimeControlResult,
} from "@lcsp/contracts/evidence";

/**
 * Canonical UI phase projected from authoritative backend lifecycle, execution,
 * and runtime-control acknowledgement states.
 */
export const RUNTIME_CONTROL_PHASES = {
  NONE: "IDLE",
  // Action stays visible but disabled while execution state or run id is still syncing.
  SYNCING: "SYNCING",
  RUNNING: ASSESSMENT_RUNTIME_CONTROL_STATES.running,
  PAUSING: ASSESSMENT_RUNTIME_CONTROL_STATES.stopRequested,
  PAUSED: ASSESSMENT_RUNTIME_CONTROL_STATES.stopped,
  RESUMING: ASSESSMENT_RUNTIME_CONTROL_STATES.resumeRequested,
  WAITING_FOR_HUMAN: ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN,
  COMPLETED: ASSESSMENT_RUNTIME_CONTROL_STATES.completed,
} as const;

export type RuntimeControlPhase =
  (typeof RUNTIME_CONTROL_PHASES)[keyof typeof RUNTIME_CONTROL_PHASES];

export const RUNTIME_CONTROL_BUTTON_ACTIONS = {
  PAUSE: "PAUSE",
  RESUME: "RESUME",
} as const;

export type RuntimeControlButtonAction =
  (typeof RUNTIME_CONTROL_BUTTON_ACTIONS)[keyof typeof RUNTIME_CONTROL_BUTTON_ACTIONS];

export type AssessmentRuntimeControlProjectionInput = {
  lifecycleState?: AssessmentLifecycleState | null;
  executionState?: AgentExecutionState | null;
  targetRunId?: string | null;
  controlResult?: AssessmentRuntimeControlResult | null;
  hasOpenHumanRequest?: boolean;
  isStopPending?: boolean;
  isResumePending?: boolean;
};

export type AssessmentRuntimeControlProjection = {
  phase: RuntimeControlPhase;
  action: RuntimeControlButtonAction | null;
  disabled: boolean;
  targetRunId: string | undefined;
  canPause: boolean;
  canResume: boolean;
};

/**
 * Business purpose:
 * Project one authoritative Pause/Resume control state across the assessment workspace,
 * selected-rule progress panel, and live conversation/output surfaces.
 *
 * Business rules:
 * - Maps directly to backend lifecycle, execution, and runtime-control acknowledgement states
 *   rather than maintaining a parallel client-side state machine.
 * - Completed, failed, and cancelled runs never expose Pause or Resume.
 * - Material HITL waits (`WAITING_FOR_HUMAN` or an open human request) require answering the
 *   question and never allow bypassing via Resume.
 * - Pending acknowledgements (`STOP_REQUESTED`, `RESUME_REQUESTED`) or in-flight mutations
 *   render disabled transitional labels (`Pausing…`, `Resuming…`) fenced to `targetRunId`.
 *
 * Execution flow:
 * 1. Check terminal lifecycle/execution states -> return `COMPLETED` with no action.
 * 2. Check material HITL wait -> return `WAITING_FOR_HUMAN` with no action.
 * 3. Resolve the run id from `targetRunId`, falling back to the control poll's run id.
 * 4. If lifecycle is active -> always expose `PAUSE`: `PAUSING` (stop requested/pending), `RUNNING` (enabled, running with a run id),
 *    otherwise `SYNCING` (visible but disabled for queued/interrupted/run-id-pending states).
 * 5. If lifecycle is paused -> always expose `RESUME`: `RESUMING` (resume requested/pending), `PAUSED` (enabled, paused or
 *    interrupted with a run id), otherwise `SYNCING` (visible but disabled).
 * 6. Otherwise return `NONE`.
 *
 * Failure cases:
 * - Missing or mismatched `targetRunId` prevents stale control polls from enabling invalid actions.
 *
 * Side effects:
 * - Pure projection function; performs no mutations or network calls.
 */
export function projectAssessmentRuntimeControl(
  input: AssessmentRuntimeControlProjectionInput,
): AssessmentRuntimeControlProjection {
  const {
    lifecycleState,
    executionState,
    targetRunId,
    controlResult,
    hasOpenHumanRequest = false,
    isStopPending = false,
    isResumePending = false,
  } = input;

  const normalizedRunId = targetRunId ?? undefined;

  // Terminal states never expose Pause or Resume so completed/failed runs cannot be re-triggered.
  if (
    lifecycleState === ASSESSMENT_LIFECYCLE_STATES.COMPLETE ||
    lifecycleState === ASSESSMENT_LIFECYCLE_STATES.FAILED ||
    lifecycleState === ASSESSMENT_LIFECYCLE_STATES.CANCELLED ||
    executionState === AGENT_EXECUTION_STATES.SUCCEEDED ||
    executionState === AGENT_EXECUTION_STATES.FAILED ||
    executionState === AGENT_EXECUTION_STATES.CANCELLED ||
    controlResult?.state === ASSESSMENT_RUNTIME_CONTROL_STATES.completed
  ) {
    return {
      phase: RUNTIME_CONTROL_PHASES.COMPLETED,
      action: null,
      disabled: true,
      targetRunId: normalizedRunId,
      canPause: false,
      canResume: false,
    };
  }

  // Material HITL wait must be answered via the question form, never bypassed by Resume.
  if (
    lifecycleState === ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN ||
    hasOpenHumanRequest
  ) {
    return {
      phase: RUNTIME_CONTROL_PHASES.WAITING_FOR_HUMAN,
      action: null,
      disabled: true,
      targetRunId: normalizedRunId,
      canPause: false,
      canResume: false,
    };
  }

  // The control poll names the run the server owns, so it fills in when the assessment detail
  // has not yet (or no longer) published `currentExecutionId`; the detail id still wins when present.
  const runId = normalizedRunId ?? controlResult?.targetRunId;

  // Fence control poll state to the active execution generation to ignore stale run responses.
  const controlMatchesRun =
    runId !== undefined && controlResult?.targetRunId === runId;

  if (lifecycleState === ASSESSMENT_LIFECYCLE_STATES.ACTIVE) {
    const pausing =
      isStopPending ||
      (controlMatchesRun &&
        controlResult?.state ===
          ASSESSMENT_RUNTIME_CONTROL_STATES.stopRequested);
    const stoppable =
      executionState === AGENT_EXECUTION_STATES.RUNNING && runId !== undefined;
    // Stop stays visible while the run is queued, interrupted, or its run id is still syncing; it is
    // only disabled, because the server accepts Stop solely for a RUNNING turn with a known run id.
    return {
      phase: pausing
        ? RUNTIME_CONTROL_PHASES.PAUSING
        : stoppable
          ? RUNTIME_CONTROL_PHASES.RUNNING
          : RUNTIME_CONTROL_PHASES.SYNCING,
      action: RUNTIME_CONTROL_BUTTON_ACTIONS.PAUSE,
      disabled: pausing || !stoppable,
      targetRunId: runId,
      canPause: !pausing && stoppable,
      canResume: false,
    };
  }

  if (lifecycleState === ASSESSMENT_LIFECYCLE_STATES.PAUSED) {
    const resuming =
      isResumePending ||
      (controlMatchesRun &&
        controlResult?.state ===
          ASSESSMENT_RUNTIME_CONTROL_STATES.resumeRequested);
    const resumable =
      (executionState === AGENT_EXECUTION_STATES.PAUSED ||
        executionState === AGENT_EXECUTION_STATES.INTERRUPTED) &&
      runId !== undefined;
    // Resume stays visible for every paused assessment; it is disabled while the execution record
    // or run id is still catching up so the customer sees the pause is real and recoverable.
    return {
      phase: resuming
        ? RUNTIME_CONTROL_PHASES.RESUMING
        : resumable
          ? RUNTIME_CONTROL_PHASES.PAUSED
          : RUNTIME_CONTROL_PHASES.SYNCING,
      action: RUNTIME_CONTROL_BUTTON_ACTIONS.RESUME,
      disabled: resuming || !resumable,
      targetRunId: runId,
      canPause: false,
      canResume: !resuming && resumable,
    };
  }

  return {
    phase: RUNTIME_CONTROL_PHASES.NONE,
    action: null,
    disabled: true,
    targetRunId: normalizedRunId,
    canPause: false,
    canResume: false,
  };
}
