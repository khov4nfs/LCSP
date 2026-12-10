import {
  AGENT_EXECUTION_STATES,
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  ARTIFACT_LIFECYCLE_STATES,
  ASSESSMENT_ACTIVITY_OUTCOMES,
  ASSESSMENT_LIFECYCLE_STATES,
  DECISION_RESOLUTION_STATES,
  HUMAN_RESOLUTION_REQUEST_STATUSES,
  RULE_DECISION_APPLICABILITIES,
  RULE_DECISION_COMPLIANCE_OUTCOMES,
  isRuntimeFailureReason,
  type AssessmentEvent,
  type RuntimeFailureReason,
} from "@lcsp/contracts/assessment";
import {
  ASSESSMENT_DECISION_RECORD_STATES,
  ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS,
} from "@lcsp/contracts/assessment-domain";
import {
  OPENING_LABEL_KEYS,
  WORK_STEP_CATALOG,
} from "../config/work-step-catalog";
import {
  CONVERSATION_NOTICE_KINDS,
  CONVERSATION_TURN_KINDS,
  WORK_STEP_KINDS,
  WORK_STEP_PHASES,
  WORK_STEP_STATUSES,
  type ConversationInput,
  type ConversationNoticeKind,
  type ConversationProjection,
  type DecisionTurn,
  type ConversationTurn,
  type TechnicalEvent,
  type UsageTotals,
  type WorkStep,
  type WorkStepKind,
  type WorkTurn,
} from "../types/conversation.types";
import { addUsage, sumTurnUsage, takeUsage } from "./conversation-usage";
import { isRuntimeRunning } from "./customer-assessment-state";
import { selectedAnswerLabel } from "./structured-answer-mode";

type StepAccumulator = {
  kind: WorkStepKind;
  started: number;
  done: number;
  single: number;
  usage: UsageTotals | null;
  touched: number;
};

type WorkBuilder = {
  firstSequence: number;
  startedAt: string;
  lastAt: string;
  steps: Map<WorkStepKind, StepAccumulator>;
  technical: TechnicalEvent[];
  touchCounter: number;
  lastKind: WorkStepKind | null;
};

const ROOT_STARTED = ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS.ROOT_STARTED;

function stepOf(label: string | null) {
  return (
    (label ? WORK_STEP_CATALOG[label] : undefined) ?? {
      kind: WORK_STEP_KINDS.OTHER,
      phase: WORK_STEP_PHASES.SINGLE,
    }
  );
}

/**
 * Business purpose: Preserve event trace identity and the API-localized authored activity summary.
 * Business rules:
 * - Label keys and execution/tool correlation remain canonical; this projection never translates event data.
 * Execution flow:
 * 1. Copy structural event fields, the optional activity summary and the bounded activity detail into the work disclosure.
 * Failure cases:
 * - Non-activity events have no authored summary; invalid events are rejected by the API contract.
 * Side effects:
 * - Pure projection; persisted events and accepted facts remain unchanged.
 */
function technicalOf(
  event: AssessmentEvent,
  invocation: { invocationId: string; usage: UsageTotals } | null,
): TechnicalEvent {
  return {
    eventId: event.eventId,
    sequence: event.sequence,
    timestamp: event.timestamp,
    eventType: event.eventType,
    actorType: event.actorType,
    labelKey:
      event.eventType === AGENTIC_ASSESSMENT_EVENT_TYPES.ACTIVITY_RECORDED
        ? event.payload.labelKey
        : null,
    executionId: event.executionId ?? null,
    taskId: event.taskId ?? null,
    toolCallId: event.toolCallId ?? null,
    invocationId: invocation?.invocationId ?? null,
    usage: invocation?.usage ?? null,
    summary:
      event.eventType === AGENTIC_ASSESSMENT_EVENT_TYPES.ACTIVITY_RECORDED
        ? (event.payload.summary ?? null)
        : null,
    detail:
      event.eventType === AGENTIC_ASSESSMENT_EVENT_TYPES.ACTIVITY_RECORDED
        ? (event.payload.detail ?? null)
        : null,
    // Rule id of a rule-investigation event; the concept is attached later from case coverage.
    assessmentRuleId:
      event.eventType === AGENTIC_ASSESSMENT_EVENT_TYPES.ACTIVITY_RECORDED
        ? (event.payload.assessmentRuleId ?? null)
        : null,
  };
}

function finishWork(
  builder: WorkBuilder,
  endedAt: string,
  running: boolean,
): WorkTurn {
  const accumulators = [...builder.steps.values()].sort(
    (left, right) => left.touched - right.touched,
  );
  const steps: WorkStep[] = accumulators.map((step) => ({
    kind: step.kind,
    count: step.single + Math.max(step.started, step.done),
    status:
      running && step.kind === builder.lastKind
        ? WORK_STEP_STATUSES.ACTIVE
        : WORK_STEP_STATUSES.DONE,
    usage: step.usage,
  }));
  const end = Math.max(Date.parse(endedAt), Date.parse(builder.lastAt));
  return {
    kind: CONVERSATION_TURN_KINDS.WORK,
    id: `work:${builder.firstSequence}`,
    sequence: builder.firstSequence,
    at: builder.startedAt,
    endedAt: new Date(end).toISOString(),
    durationMs: Math.max(0, end - Date.parse(builder.startedAt)),
    running,
    steps,
    usage: sumTurnUsage(steps),
    technical: builder.technical,
  };
}

/**
 * Business purpose: Let the work disclosure name each investigated rule by its customer-visible concept instead of an internal id.
 *
 * Business rules:
 * - Only events that carry a rule id are annotated; a rule id missing from case coverage gets no concept so the UI uses generic wording.
 * - The concept comes from the accepted case coverage, never from event text.
 *
 * Execution flow:
 * 1. Visit every work turn's technical events.
 * 2. Set the concept of each event that names a rule from the coverage lookup.
 *
 * Failure cases:
 * - A rule id absent from case coverage resolves to a null concept; nothing throws.
 *
 * Side effects:
 * - Updates only the freshly built projection objects passed in; no persisted state changes.
 */
function attachRuleConcepts(
  turns: readonly ConversationTurn[],
  concepts: ReadonlyMap<string, string | null>,
): void {
  for (const turn of turns) {
    if (turn.kind !== CONVERSATION_TURN_KINDS.WORK) continue;
    for (const event of turn.technical) {
      if (event.assessmentRuleId)
        event.ruleConcept = concepts.get(event.assessmentRuleId) ?? null;
    }
  }
}

/**
 * Business purpose:
 * Project canonical assessment state into an ordered, coherent timeline of conversation turns.
 *
 * Business rules:
 * - Deterministic: given identical inputs, produces identical turns without reading the system clock.
 * - Collapses consecutive activities into aggregated work turns.
 * - Respects strict ordering: questions appear before answers, and work turns pause during human interrupts.
 * - A succeeded run adds a completion marker; consecutive failed runs merge into one notice with their count and latest bounded reason.
 * - A failed-run notice followed by a later completion is marked superseded.
 *
 * Execution flow:
 * 1. Normalize events and determine active runtime state.
 * 2. Initialize work tracking and sort pending human answers.
 * 3. Process events chronologically, flushing answers and creating question, work, notice, and decision turns.
 * 4. Append opening, completion, and outstanding question turns as needed.
 * 5. Project current findings from accepted decisions in coverage, even when their events are outside the timeline window.
 *
 * Failure cases:
 * - Missing or malformed events are handled gracefully via fallback turns.
 * - Stale or out-of-order events do not corrupt chronological display.
 *
 * Side effects:
 * - Pure projection function; produces no mutations, network calls, or side effects.
 */
export function projectConversation(
  input: ConversationInput,
): ConversationProjection {
  const { detail } = input;
  const events = normalizeEvents(input.events);
  const lifecycle = detail?.lifecycle ?? null;
  const runtime = detail?.runtime ?? null;
  // Pass detail?.case so customer-selected audit mode can properly gate pre-submission queued state.
  const running = isRuntimeRunning(lifecycle, runtime, detail?.case);
  const decisions = new Map(
    (detail?.case?.decisions ?? []).map((record) => [
      record.decisionId,
      record,
    ]),
  );
  const concepts = new Map(
    (detail?.case?.coverage ?? []).map((row) => [
      row.assessmentRuleId,
      row.concept,
    ]),
  );
  const requests = new Map(
    input.requests.map((request) => [request.requestId, request]),
  );
  const pendingAnswers = input.requests
    .flatMap((request) =>
      request.answers.map((answer, index) => ({
        requestId: request.requestId,
        index,
        answeredAt: answer.answeredAt,
        doesNotKnow: answer.doesNotKnow,
        answer: answer.answer,
      })),
    )
    .sort(
      (left, right) =>
        left.answeredAt.localeCompare(right.answeredAt) ||
        left.index - right.index,
    );

  const turns: ConversationTurn[] = [];
  const seenInvocations = new Set<string>();
  const state: { work: WorkBuilder | null } = { work: null };
  let completionEmitted = false;
  let lastSequence = 0;

  const started =
    lifecycle !== null &&
    lifecycle.state !== ASSESSMENT_LIFECYCLE_STATES.CREATED &&
    lifecycle.state !== ASSESSMENT_LIFECYCLE_STATES.PREPARING;
  if (started) {
    turns.push({
      kind: CONVERSATION_TURN_KINDS.OPENING,
      id: "opening",
      sequence: 0,
      at: events[0]?.timestamp ?? detail?.created_at ?? "",
      repositoryFullName: input.repository?.fullName ?? null,
      commit:
        input.repository?.commit ?? detail?.case?.repositoryCommit ?? null,
      repositories: (input.repositories ?? []).map((repository) => ({
        fullName: repository.fullName,
        commit: repository.commit,
      })),
      ruleSetVersion: detail?.case?.ruleSet?.version ?? null,
    });
  }

  const closeWork = (endedAt: string) => {
    if (!state.work) return;
    turns.push(finishWork(state.work, endedAt, false));
    state.work = null;
  };
  /**
   * Business purpose:
   * Record a lifecycle or execution event (pause, resume, block, failure, completion) as a single notice turn in the customer-visible timeline, with a bounded customer-safe failure reason when a run failed.
   *
   * Business rules:
   * - Any in-progress work block is closed first at the event time, so a notice always follows the work of the run it ends and never appears above it.
   * - Only truly consecutive notices of the same kind never repeat: a repeated failure folds into the previous notice, which counts the failed runs and keeps the latest failure reason; any other repeated kind is dropped. Work between two notices makes them distinct.
   * - Only bounded RuntimeFailureReason values and blocker reasons are carried; no raw error text enters the timeline.
   *
   * Execution flow:
   * 1. Close the active work block, if any, at the event timestamp.
   * 2. Compare the new notice with the last turn; when it is the same notice kind, fold or ignore it and stop.
   * 3. Append a NOTICE turn identified by the event sequence, with a failed-run count of one for failures and no supersession.
   *
   * Failure cases:
   * - A duplicate of the immediately preceding notice is silently absorbed instead of producing a second turn; no error is raised.
   *
   * Side effects:
   * - Mutates the local turns list and the work state of the projection being built; no persistence, network or notifications.
   */
  const pushNotice = (
    notice: ConversationNoticeKind,
    event: AssessmentEvent,
    blockerReason: string | null = null,
    failureReason: RuntimeFailureReason | null = null,
  ) => {
    // Close open work first so the notice follows it and only truly consecutive notices merge.
    closeWork(event.timestamp);
    const previous = turns.at(-1);
    if (
      previous?.kind === CONVERSATION_TURN_KINDS.NOTICE &&
      previous.notice === notice
    ) {
      // Consecutive failed runs read as one notice that counts them and keeps the latest reason.
      if (notice === CONVERSATION_NOTICE_KINDS.FAILED) {
        previous.failedRuns += 1;
        if (failureReason) previous.failureReason = failureReason;
      }
      return;
    }
    turns.push({
      kind: CONVERSATION_TURN_KINDS.NOTICE,
      id: `notice:${event.sequence}`,
      sequence: event.sequence,
      at: event.timestamp,
      notice,
      blockerReason,
      failureReason,
      failedRuns: notice === CONVERSATION_NOTICE_KINDS.FAILED ? 1 : 0,
      superseded: false,
    });
  };
  /**
   * Business purpose:
   * Drain pending customer answers into chronological conversation turns up to a given timestamp.
   *
   * Business rules:
   * - An answer turn must never precede its corresponding question turn.
   * - Resolves matching choice label from request options to support typed human answers.
   *
   * Execution flow:
   * 1. Check if pending answer has a corresponding rendered question turn.
   * 2. Close active work up to answer timestamp.
   * 3. Resolve matching choice label from request metadata.
   * 4. Append ANSWER turn to turns array.
   *
   * Failure cases:
   * - If question turn is not yet in conversation, defers flushing until question appears.
   *
   * Side effects:
   * - Mutates local turns and pendingAnswers arrays; no external state modified.
   */
  const flushAnswers = (until: string | null) => {
    while (
      pendingAnswers.length > 0 &&
      (until === null || pendingAnswers[0]!.answeredAt <= until)
    ) {
      const answer = pendingAnswers.shift()!;
      if (
        !turns.some(
          (turn) =>
            turn.kind === CONVERSATION_TURN_KINDS.QUESTION &&
            turn.request.requestId === answer.requestId,
        )
      ) {
        // The question turn appears with its OPEN event; an answer never precedes it.
        pendingAnswers.unshift(answer);
        return;
      }
      closeWork(answer.answeredAt);
      const matchingRequest = input.requests.find(
        (request) => request.requestId === answer.requestId,
      );
      // Use frozen labels for all selected IDs, including multiple answers.
      const selectedLabel = selectedAnswerLabel(
        matchingRequest,
        answer.doesNotKnow ? null : answer.answer,
      );
      turns.push({
        kind: CONVERSATION_TURN_KINDS.ANSWER,
        id: `answer:${answer.requestId}:${answer.index}`,
        sequence: lastSequence,
        at: answer.answeredAt,
        requestId: answer.requestId,
        answer: answer.doesNotKnow ? null : answer.answer,
        selectedLabel,
        doesNotKnow: answer.doesNotKnow,
      });
    }
  };

  let waitingForInput = false;
  for (const event of events) {
    flushAnswers(event.timestamp);
    lastSequence = event.sequence;
    switch (event.eventType) {
      case AGENTIC_ASSESSMENT_EVENT_TYPES.ACTIVITY_RECORDED: {
        const label = event.payload.labelKey;
        if (OPENING_LABEL_KEYS.has(label) || label === ROOT_STARTED) break;
        const invocation = takeUsage(event, seenInvocations);
        const step = stepOf(label);
        if (!state.work) {
          state.work = {
            firstSequence: event.sequence,
            startedAt: event.timestamp,
            lastAt: event.timestamp,
            steps: new Map(),
            technical: [],
            touchCounter: 0,
            lastKind: null,
          };
        }
        const builder: WorkBuilder = state.work;
        builder.lastAt = event.timestamp;
        // A failed tool call is real activity the customer should see, but it is not inspected
        // evidence: list it in the technical details without counting it toward a step.
        if (
          event.payload.detail?.outcome === ASSESSMENT_ACTIVITY_OUTCOMES.FAILED
        ) {
          builder.technical.push(technicalOf(event, invocation));
          break;
        }
        builder.touchCounter += 1;
        builder.lastKind = step.kind;
        const accumulator = builder.steps.get(step.kind) ?? {
          kind: step.kind,
          started: 0,
          done: 0,
          single: 0,
          usage: null,
          touched: 0,
        };
        if (accumulator.touched === 0)
          accumulator.touched = builder.touchCounter;
        if (step.phase === WORK_STEP_PHASES.START) accumulator.started += 1;
        else if (step.phase === WORK_STEP_PHASES.DONE) accumulator.done += 1;
        else accumulator.single += 1;
        if (invocation)
          accumulator.usage = addUsage(accumulator.usage, invocation.usage);
        builder.steps.set(step.kind, accumulator);
        builder.technical.push(technicalOf(event, invocation));
        break;
      }
      case AGENTIC_ASSESSMENT_EVENT_TYPES.EVIDENCE_ACCEPTED: {
        // Evidence is technical detail of the surrounding work, never a turn of its own.
        const invocation = takeUsage(event, seenInvocations);
        state.work?.technical.push(technicalOf(event, invocation));
        break;
      }
      case AGENTIC_ASSESSMENT_EVENT_TYPES.EXECUTION_STATE_CHANGED: {
        const { fromState, toState } = event.payload;
        if (
          toState === AGENT_EXECUTION_STATES.PAUSED ||
          toState === AGENT_EXECUTION_STATES.INTERRUPTED
        ) {
          closeWork(event.timestamp);
          if (!waitingForInput)
            pushNotice(CONVERSATION_NOTICE_KINDS.PAUSED, event);
        } else if (
          toState === AGENT_EXECUTION_STATES.RUNNING &&
          (fromState === AGENT_EXECUTION_STATES.PAUSED ||
            fromState === AGENT_EXECUTION_STATES.INTERRUPTED)
        )
          pushNotice(CONVERSATION_NOTICE_KINDS.RESUMED, event);
        else if (toState === AGENT_EXECUTION_STATES.FAILED)
          pushNotice(
            CONVERSATION_NOTICE_KINDS.FAILED,
            event,
            null,
            isRuntimeFailureReason(event.payload.reason)
              ? event.payload.reason
              : null,
          );
        else if (toState === AGENT_EXECUTION_STATES.SUCCEEDED)
          pushNotice(CONVERSATION_NOTICE_KINDS.COMPLETED, event);
        break;
      }
      case AGENTIC_ASSESSMENT_EVENT_TYPES.ASSESSMENT_LIFECYCLE_CHANGED: {
        const change = event.payload;
        waitingForInput =
          change.toState === ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN ||
          change.toState ===
            ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_REQUIRED_INPUT;
        if (change.toState === ASSESSMENT_LIFECYCLE_STATES.BLOCKED)
          pushNotice(
            CONVERSATION_NOTICE_KINDS.BLOCKED,
            event,
            change.blocker.reason,
          );
        else if (change.toState === ASSESSMENT_LIFECYCLE_STATES.FINALIZING)
          pushNotice(CONVERSATION_NOTICE_KINDS.FINALIZING, event);
        else if (change.toState === ASSESSMENT_LIFECYCLE_STATES.FAILED)
          pushNotice(CONVERSATION_NOTICE_KINDS.FAILED, event);
        else if (change.toState === ASSESSMENT_LIFECYCLE_STATES.CANCELLED) {
          closeWork(event.timestamp);
          pushNotice(CONVERSATION_NOTICE_KINDS.CANCELLED, event);
        }
        else if (
          change.toState === ASSESSMENT_LIFECYCLE_STATES.COMPLETE &&
          !completionEmitted
        ) {
          closeWork(event.timestamp);
          turns.push(completionTurn(input, event.sequence, event.timestamp));
          completionEmitted = true;
        }
        break;
      }
      case AGENTIC_ASSESSMENT_EVENT_TYPES.HUMAN_RESOLUTION_CHANGED: {
        const { requestId, toStatus } = event.payload;
        const request = requests.get(requestId);
        if (
          toStatus === HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN &&
          request &&
          !turns.some(
            (turn) =>
              turn.kind === CONVERSATION_TURN_KINDS.QUESTION &&
              turn.request.requestId === requestId,
          )
        ) {
          closeWork(event.timestamp);
          turns.push({
            kind: CONVERSATION_TURN_KINDS.QUESTION,
            id: `question:${requestId}`,
            sequence: event.sequence,
            at: event.timestamp,
            request,
            open: request.status === HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
          });
        }
        break;
      }
      case AGENTIC_ASSESSMENT_EVENT_TYPES.DECISION_ACCEPTED: {
        const record = decisions.get(event.payload.decisionId);
        const invocation = takeUsage(event, seenInvocations);
        void invocation;
        if (
          record &&
          record.decision.applicability ===
            RULE_DECISION_APPLICABILITIES.APPLICABLE
        ) {
          closeWork(event.timestamp);
          turns.push({
            kind: CONVERSATION_TURN_KINDS.DECISION,
            id: `decision:${record.decisionId}`,
            sequence: event.sequence,
            at: event.timestamp,
            decisionId: record.decisionId,
            assessmentRuleId: record.assessmentRuleId,
            concept: concepts.get(record.assessmentRuleId) ?? null,
            record,
          });
        }
        break;
      }
      case AGENTIC_ASSESSMENT_EVENT_TYPES.ARTIFACT_CHANGED:
        break;
    }
  }

  if (
    !completionEmitted &&
    lifecycle?.state === ASSESSMENT_LIFECYCLE_STATES.COMPLETE
  ) {
    closeWork(detail?.updated_at ?? "");
    turns.push(completionTurn(input, lastSequence, detail?.updated_at ?? ""));
  }
  // A question the event window does not carry still belongs in the conversation: OPEN ones as
  // the live question, answered ones as history (before their answers).
  for (const request of input.requests) {
    if (
      !turns.some(
        (turn) =>
          turn.kind === CONVERSATION_TURN_KINDS.QUESTION &&
          turn.request.requestId === request.requestId,
      )
    ) {
      closeWork(detail?.updated_at ?? "");
      turns.push({
        kind: CONVERSATION_TURN_KINDS.QUESTION,
        id: `question:${request.requestId}`,
        sequence: lastSequence,
        at: detail?.updated_at ?? "",
        request,
        open: request.status === HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
      });
    }
  }
  flushAnswers(null);

  const tail = turns.at(-1);
  if (state.work) {
    turns.push(finishWork(state.work, state.work.lastAt, running));
  } else if (running) {
    const at = tail?.at || detail?.updated_at || "";
    turns.push({
      kind: CONVERSATION_TURN_KINDS.WORK,
      id: `work:pending:${lastSequence}`,
      sequence: lastSequence,
      at,
      endedAt: at,
      durationMs: 0,
      running: true,
      steps: [],
      usage: null,
      technical: [],
    });
  }

  const openRequest = input.requests.find(
    (request) => request.status === HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN,
  );
  // A failed run followed later by a completed run is history, not an action item.
  let completedLater = false;
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    if (turn.kind !== CONVERSATION_TURN_KINDS.NOTICE) continue;
    if (turn.notice === CONVERSATION_NOTICE_KINDS.COMPLETED)
      completedLater = true;
    else if (turn.notice === CONVERSATION_NOTICE_KINDS.FAILED && completedLater)
      turn.superseded = true;
  }
  // Resolve rule concepts last so every work turn's technical events are already built.
  attachRuleConcepts(turns, concepts);
  // A persisted current decision can be available before its event is in the client's timeline.
  const findings = (detail?.case?.coverage ?? []).flatMap((row): DecisionTurn[] => {
    const record = decisions.get(row.currentDecisionId ?? "");
    if (row.resolutionState === DECISION_RESOLUTION_STATES.INVALIDATED ||
        record?.state !== ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED ||
        record.assessmentRuleId !== row.assessmentRuleId) return [];
    return [{
      kind: CONVERSATION_TURN_KINDS.DECISION,
      id: `decision:${record.decisionId}`,
      sequence: lastSequence,
      at: record.createdAt,
      decisionId: record.decisionId,
      assessmentRuleId: row.assessmentRuleId,
      concept: row.concept,
      record,
    }];
  });
  return {
    turns,
    findings,
    running,
    openRequestId: openRequest?.requestId ?? null,
    followKey: [
      lastSequence,
      turns.length,
      running ? "R" : "S",
      lifecycle?.state ?? "-",
      input.requests.reduce(
        (count, request) => count + request.answers.length,
        0,
      ),
    ].join(":"),
  };
}

/** One event per id, in canonical sequence order, whatever order or duplication it arrived in. */
function normalizeEvents(
  events: readonly AssessmentEvent[],
): AssessmentEvent[] {
  const byId = new Map<string, AssessmentEvent>();
  for (const event of events)
    if (!byId.has(event.eventId)) byId.set(event.eventId, event);
  return [...byId.values()].sort(
    (left, right) =>
      left.sequence - right.sequence ||
      left.timestamp.localeCompare(right.timestamp),
  );
}

/**
 * Business purpose: Close a completed assessment with one customer-readable tally of what was evaluated and how each
 * rule ended, so the final message always adds up and an unsettled rule is never hidden inside the compliant count.
 *
 * Business rules:
 * - Only accepted decisions count; superseded or rejected records never appear in the totals.
 * - A rule is counted by what the auditor decided: compliant, non-compliant, not applicable, or insufficient evidence
 *   (the auditor looked and could not establish the answer). Insufficient evidence is its own count, never folded into
 *   compliant, non-compliant or not applicable.
 * - The report link is the one active final report, if the report has been produced.
 *
 * Execution flow:
 * 1. Keep the accepted decision records of the assessment case.
 * 2. Find the active final report artifact, if any.
 * 3. Count the records by compliance outcome and applicability and attach the report id.
 *
 * Failure cases:
 * - A case with no decisions or no report yields zero counts and no report id rather than an error.
 *
 * Side effects:
 * - None; pure projection of the fetched assessment detail.
 */
function completionTurn(
  input: ConversationInput,
  sequence: number,
  at: string,
): ConversationTurn {
  const records = (input.detail?.case?.decisions ?? []).filter(
    (record) => record.state === ASSESSMENT_DECISION_RECORD_STATES.ACCEPTED,
  );
  const report = input.detail?.case?.artifacts.find(
    (artifact) => artifact.lifecycleState === ARTIFACT_LIFECYCLE_STATES.ACTIVE,
  );
  return {
    kind: CONVERSATION_TURN_KINDS.COMPLETION,
    id: "completion",
    sequence,
    at,
    assessmentId: input.assessmentId,
    evaluated: records.length,
    compliant: records.filter(
      (record) =>
        record.decision.compliance ===
        RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT,
    ).length,
    nonCompliant: records.filter(
      (record) =>
        record.decision.compliance ===
        RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT,
    ).length,
    notApplicable: records.filter(
      (record) =>
        record.decision.applicability ===
        RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE,
    ).length,
    insufficientEvidence: records.filter(
      (record) =>
        record.decision.compliance ===
        RULE_DECISION_COMPLIANCE_OUTCOMES.INSUFFICIENT_EVIDENCE,
    ).length,
    reportArtifactId: report?.artifactId ?? null,
  };
}
