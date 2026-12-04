import {
  AGENT_STREAM_BOUNDARY_TYPES,
  ASSESSMENT_AGENT_STREAM_EVENT_TYPES,
  ASSESSMENT_RUNTIME_RUN_STATUSES,
  type AssessmentAgentStreamEvent,
} from "@lcsp/contracts/evidence";
import {
  AGENT_EXECUTION_STATES,
  type AgentExecutionState,
} from "@lcsp/contracts/assessment";
import type { MessageKey } from "@lcsp/i18n";
import {
  CLAIM_DISCOVERY_ACTIVITY_KINDS,
  COMPLIANCE_RULE_SET_VALIDATION_OUTCOMES,
  PREPARATION_STAGE_OBSERVATIONS,
  type PreparationSourceUnitsResponse,
} from "@lcsp/contracts/compliance-rule-set";

const ACTIVITY_KEYS = {
  started: "pages.complianceRuleSets.activity.started",
  loadedSource: "pages.complianceRuleSets.activity.loadedSource",
  claimFileCommitted: "pages.complianceRuleSets.activity.claimFileCommitted",
  readerStarted: "pages.complianceRuleSets.activity.readerStarted",
  readingSource: "pages.complianceRuleSets.activity.readingSource",
  searchingSource: "pages.complianceRuleSets.activity.searchingSource",
  inspectingSource: "pages.complianceRuleSets.activity.inspectingSource",
  readerCompleted: "pages.complianceRuleSets.activity.readerCompleted",
  modelTurn: "pages.complianceRuleSets.activity.modelTurn",
  selectedBuild: "pages.complianceRuleSets.activity.selectedBuild",
  selectedRepair: "pages.complianceRuleSets.activity.selectedRepair",
  selectedDraft: "pages.complianceRuleSets.activity.selectedDraft",
  selectedRejected: "pages.complianceRuleSets.activity.selectedRejected",
  selectedReview: "pages.complianceRuleSets.activity.selectedReview",
  selectedValidationUnavailable: "pages.complianceRuleSets.activity.selectedValidationUnavailable",
  selectedSaved: "pages.complianceRuleSets.activity.selectedSaved",
  selectedDeadlineStop: "pages.complianceRuleSets.activity.selectedDeadlineStop",
  synthesizing: "pages.complianceRuleSets.activity.synthesizing",
  validating: "pages.complianceRuleSets.activity.validating",
  validationPassed: "pages.complianceRuleSets.activity.validationPassed",
  validationFailed: "pages.complianceRuleSets.activity.validationFailed",
  submitting: "pages.complianceRuleSets.activity.submitting",
  sourceBlocked: "pages.complianceRuleSets.activity.sourceBlocked",
  completed: "pages.complianceRuleSets.activity.completed",
  executionFinished: "pages.complianceRuleSets.activity.executionFinished",
  failed: "pages.complianceRuleSets.activity.failed",
  cancelled: "pages.complianceRuleSets.activity.cancelled",
  paused: "pages.complianceRuleSets.activity.paused",
} as const satisfies Record<string, MessageKey>;

const EVENT_TYPES = ASSESSMENT_AGENT_STREAM_EVENT_TYPES;
const ACTIVITY_STATUSES = {
  running: ASSESSMENT_RUNTIME_RUN_STATUSES.running,
  completed: ASSESSMENT_RUNTIME_RUN_STATUSES.completed,
  failed: ASSESSMENT_RUNTIME_RUN_STATUSES.failed,
  cancelled: AGENT_EXECUTION_STATES.CANCELLED,
  paused: AGENT_EXECUTION_STATES.PAUSED,
  unreported: PREPARATION_STAGE_OBSERVATIONS.NOT_REPORTED,
} as const;
type PreparationActivityStatus =
  (typeof ACTIVITY_STATUSES)[keyof typeof ACTIVITY_STATUSES];

export type PreparationActivity = {
  id: string;
  labelKey: MessageKey;
  status: PreparationActivityStatus;
  event: AssessmentAgentStreamEvent;
  details: PreparationActivityDetails;
};

export type SelectedRuleDraftItem = {
  title: string;
  description: string | null;
  points: string[];
  qualifiers?: string[];
  investigationGoals?: string[];
  citationIndexes?: number[];
};

export type SelectedRuleDraftPreview = {
  summary: string | null;
  requirementCount: number | null;
  ruleCount: number | null;
  requirements: SelectedRuleDraftItem[];
  rules: SelectedRuleDraftItem[];
};

export type PreparationActivityDetails = {
  agent: string | null;
  subagent: string | null;
  provider: string | null;
  model: string | null;
  nativeTool: string | null;
  runId: string;
  toolCallId: string | null;
  modelStepId: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  sourcePath: string | null;
  claimFile: string | null;
  committedNodes: number | null;
  rejected: number | null;
  errorType?: string | null;
  lastAttemptErrorClass?: string | null;
  providerErrorCode?: string | null;
  selectedAttempt?: number | null;
  providerAttempts?: number | null;
  draftPreview?: SelectedRuleDraftPreview | null;
};

export type PreparationTokenUsage = {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
};

type ActivityDraft = PreparationActivity;

/**
 * Business purpose: Keep the Admin preparation activity stream open while cancellation is still pending.
 * Business rules:
 * - QUEUED, RUNNING and CANCEL_REQUESTED remain live; completed or paused outcomes end the stream.
 * Execution flow:
 * 1. Compare the authoritative execution state with the three live states.
 * 2. Return the live decision.
 * Failure cases:
 * - A completed, failed, cancelled or paused run returns false, preventing a stale SSE subscription.
 * Side effects:
 * - Pure state classification; no network or persistence changes.
 */
export function isPreparationActivityLive(state: AgentExecutionState): boolean {
  // Why: A stop request may take time to finish. Keeping SSE open captures the eventual terminal event.
  // How: Both Admin preparation surfaces share this exact state predicate.
  // Invariant: CANCEL_REQUESTED must not close the stream before CANCELLED arrives.
  return (
    state === AGENT_EXECUTION_STATES.QUEUED ||
    state === AGENT_EXECUTION_STATES.RUNNING ||
    state === AGENT_EXECUTION_STATES.CANCEL_REQUESTED
  );
}

/**
 * Business purpose: Project ordered Preparation telemetry into stable, localized Admin
 *   activity rows.
 *
 * Business rules:
 * - Keep only Preparation events; merge related tool/model events by identity and replace
 *   claim-file snapshots instead of summing retries.
 *
 * Execution flow:
 * 1. Order events, map supported boundaries/tools/progress into rows, merge repeated
 *   identities and close running rows when terminal is true: failed/cancelled/paused states
 *   map explicitly, while every other or absent execution state defaults to completed.
 *
 * Failure cases:
 * - Unrecognized tool/activity events are omitted and optional details remain nullable; the
 *   projection does not certify legal or execution success.
 *
 * Side effects:
 * - Pure projection into new draft rows; input events and backend state are unchanged.
 */
export function projectPreparationActivity(
  events: AssessmentAgentStreamEvent[],
  terminal = false,
  executionState: AgentExecutionState | null = null,
): PreparationActivity[] {
  const drafts: ActivityDraft[] = [];
  const byId = new Map<string, ActivityDraft>();
  const selectedPhase = new Map<string, { label: MessageKey; attempt: number | null }>();
  const draftParts = new Map<string, { activity: ActivityDraft; parts: Map<number, SelectedRuleDraftPreview> }>();
  const ordered = [...events]
    .filter(
      (event) =>
        event.boundaryType === AGENT_STREAM_BOUNDARY_TYPES.ruleSetPreparation ||
        event.preparationRunId !== null,
    )
    .sort((left, right) => left.sequence - right.sequence);

  for (const event of ordered) {
    const data = record(event.data);
    const tool = event.toolName ?? stringValue(data?.native_tool);
    const modelStepId = stringValue(data?.model_step_id);
    const toolId = event.toolCallId;
    const existingId = toolId ?? modelStepId ?? stringValue(data?.invocation_id);
    const status = statusOf(event.status);

    if (event.eventType === EVENT_TYPES.boundaryStarted) {
      add(drafts, byId, activity(event, ACTIVITY_KEYS.started, status));
      continue;
    }
    if (event.eventType === EVENT_TYPES.boundaryCompleted) {
      const outcome =
        executionState === AGENT_EXECUTION_STATES.PAUSED
          ? { key: ACTIVITY_KEYS.paused, status: ACTIVITY_STATUSES.paused }
          : executionState === AGENT_EXECUTION_STATES.SUCCEEDED
            ? {
                key: ACTIVITY_KEYS.completed,
                status: ACTIVITY_STATUSES.completed,
              }
            : executionState === AGENT_EXECUTION_STATES.FAILED
              ? { key: ACTIVITY_KEYS.failed, status: ACTIVITY_STATUSES.failed }
              : executionState === AGENT_EXECUTION_STATES.CANCELLED
                ? {
                    key: ACTIVITY_KEYS.cancelled,
                    status: ACTIVITY_STATUSES.cancelled,
                  }
                : {
                    key: ACTIVITY_KEYS.executionFinished,
                    status: ACTIVITY_STATUSES.unreported,
                  };
      add(drafts, byId, activity(event, outcome.key, outcome.status));
      continue;
    }
    if (event.eventType === EVENT_TYPES.boundaryFailed) {
      add(
        drafts,
        byId,
        activity(
          event,
          executionState === AGENT_EXECUTION_STATES.PAUSED
            ? ACTIVITY_KEYS.paused
            : ACTIVITY_KEYS.failed,
          executionState === AGENT_EXECUTION_STATES.PAUSED
            ? ACTIVITY_STATUSES.paused
            : ACTIVITY_STATUSES.failed,
        ),
      );
      continue;
    }
    if (event.eventType === EVENT_TYPES.preparationCancelled) {
      add(
        drafts,
        byId,
        activity(event, ACTIVITY_KEYS.cancelled, ACTIVITY_STATUSES.cancelled),
      );
      continue;
    }
    if (event.eventType === EVENT_TYPES.customProgress) {
      const key = stringValue(data?.activity_kind);
      if (key === "SELECTED_RULE_PREPARATION" || key === "SELECTED_RULE_REPAIR") {
        selectedPhase.set(event.runId, {
          label: key === "SELECTED_RULE_REPAIR" ? ACTIVITY_KEYS.selectedRepair : ACTIVITY_KEYS.selectedBuild,
          attempt: numberOrNull(data?.selected_attempt),
        });
        // The boundary has started; do not leave its start row spinning during the model call.
        for (const draft of drafts) {
          if (draft.event.runId === event.runId && draft.labelKey === ACTIVITY_KEYS.started)
            draft.status = ACTIVITY_STATUSES.completed;
        }
      }
      if (key === "SELECTED_RULE_DRAFT_RETURNED") {
        const preview = readSelectedDraftPreview(data?.draft_preview);
        const attempt = numberOrNull(data?.selected_attempt);
        const envelope = record(data?.draft_preview);
        const part = numberOrNull(envelope?.part_index);
        const total = numberOrNull(envelope?.part_count);
        if (preview && attempt !== null && part !== null && total !== null &&
            Number.isSafeInteger(part) && Number.isSafeInteger(total) && part < total && total > 1) {
          const groupKey = JSON.stringify([event.runId, attempt]);
          let group = draftParts.get(groupKey);
          if (!group) {
            const row = activity(event, ACTIVITY_KEYS.selectedDraft, ACTIVITY_STATUSES.completed, {
              selectedAttempt: attempt,
              draftPreview: preview,
            });
            group = { activity: row, parts: new Map() };
            draftParts.set(groupKey, group);
            add(drafts, byId, row);
          }
          group.parts.set(part, preview);
          const orderedParts = [...group.parts.entries()].sort(([a], [b]) => a - b).map(([, value]) => value);
          group.activity.details.draftPreview = {
            summary: orderedParts.find((value) => value.summary !== null)?.summary ?? null,
            requirementCount: preview.requirementCount,
            ruleCount: preview.ruleCount,
            requirements: orderedParts.flatMap((value) => value.requirements),
            rules: orderedParts.flatMap((value) => value.rules),
          };
        } else {
          add(drafts, byId, activity(event, ACTIVITY_KEYS.selectedDraft, ACTIVITY_STATUSES.completed, {
            selectedAttempt: attempt,
            draftPreview: preview,
          }));
        }
      }
      if (key === "SELECTED_RULE_VALIDATION") {
        const outcome = data?.outcome;
        const label = outcome === "PASSED" ? ACTIVITY_KEYS.validationPassed
          : outcome === "REJECTED" ? ACTIVITY_KEYS.selectedRejected
          : outcome === "REVIEW_REQUIRED" ? ACTIVITY_KEYS.selectedReview
          : ACTIVITY_KEYS.selectedValidationUnavailable;
        add(drafts, byId, activity(event, label,
          outcome === "PASSED" ? ACTIVITY_STATUSES.completed
            : outcome === "REJECTED" || outcome === "REVIEW_REQUIRED" ? ACTIVITY_STATUSES.failed
            : ACTIVITY_STATUSES.unreported, { selectedAttempt: numberOrNull(data?.selected_attempt) }));
      }
      if (key === "SELECTED_RULE_PREPARED")
        add(drafts, byId, activity(event, ACTIVITY_KEYS.selectedSaved, ACTIVITY_STATUSES.completed, {
          selectedAttempt: numberOrNull(data?.selected_attempt),
        }));
      if (key === "SELECTED_RULE_DEADLINE_STOP_REQUESTED")
        add(drafts, byId, activity(event, ACTIVITY_KEYS.selectedDeadlineStop, ACTIVITY_STATUSES.completed));
      if (key === "SELECTED_RULE_PREPARATION_FAILED")
        add(drafts, byId, activity(event, ACTIVITY_KEYS.failed, ACTIVITY_STATUSES.failed));
      if (key === CLAIM_DISCOVERY_ACTIVITY_KINDS.SOURCE_MATERIALIZED) {
        add(
          drafts,
          byId,
          activity(
            event,
            ACTIVITY_KEYS.loadedSource,
            ACTIVITY_STATUSES.completed,
          ),
        );
      }
      if (key === CLAIM_DISCOVERY_ACTIVITY_KINDS.PREPARATION_FAILURE) {
        add(
          drafts,
          byId,
          activity(event, ACTIVITY_KEYS.failed, ACTIVITY_STATUSES.failed),
        );
      }
      if (key === CLAIM_DISCOVERY_ACTIVITY_KINDS.PREPARATION_PAUSED) {
        add(
          drafts,
          byId,
          activity(event, ACTIVITY_KEYS.paused, ACTIVITY_STATUSES.paused),
        );
      }
      if (
        key === CLAIM_DISCOVERY_ACTIVITY_KINDS.CLAIM_FILE_COMMITTED &&
        stringValue(data?.file)
      ) {
        const next = activity(
          event,
          ACTIVITY_KEYS.claimFileCommitted,
          ACTIVITY_STATUSES.completed,
          {
            claimFile: stringValue(data?.file),
            committedNodes: countOrNull(data?.committedNodes),
            rejected: countOrNull(data?.rejected),
          },
        );
        // Re-commits replace the file row; counters remain a snapshot, never a sum of retries.
        next.id = `claim-file:${next.details.claimFile}`;
        mergeActivity(drafts, byId, next.id, next);
      }
      continue;
    }
    if (
      event.eventType === EVENT_TYPES.modelCallStarted ||
      event.eventType === EVENT_TYPES.modelCallCompleted ||
      event.eventType === EVENT_TYPES.modelCallFailed ||
      event.eventType === EVENT_TYPES.modelCallTimeout ||
      event.eventType === EVENT_TYPES.modelCallCancelled
    ) {
      const phase = selectedPhase.get(event.runId);
      const prior = existingId ? byId.get(existingId) : undefined;
      const modelStatus = event.eventType === EVENT_TYPES.modelCallCompleted ? ACTIVITY_STATUSES.completed
        : event.eventType === EVENT_TYPES.modelCallFailed || event.eventType === EVENT_TYPES.modelCallTimeout ? ACTIVITY_STATUSES.failed
        : event.eventType === EVENT_TYPES.modelCallCancelled ? ACTIVITY_STATUSES.cancelled : status;
      const next = activity(event, prior?.labelKey ?? phase?.label ?? ACTIVITY_KEYS.modelTurn, modelStatus, {
        selectedAttempt: prior?.details.selectedAttempt ?? phase?.attempt ?? null,
      });
      if (existingId) next.id = existingId;
      mergeActivity(drafts, byId, existingId, next);
      continue;
    }
    if (
      event.eventType === EVENT_TYPES.semanticToolCall ||
      event.eventType === EVENT_TYPES.toolResult
    ) {
      const label = toolLabel(tool, event.eventType, data);
      if (label === null) continue;
      const next = activity(event, label.key, status, {
        subagent: stringValue(data?.subagent_type) ?? event.subagentName,
      });
      mergeActivity(drafts, byId, existingId, next);
    }
  }

  if (terminal) {
    const terminalStatus =
      executionState === AGENT_EXECUTION_STATES.PAUSED
        ? ACTIVITY_STATUSES.paused
        : executionState === AGENT_EXECUTION_STATES.FAILED
          ? ACTIVITY_STATUSES.failed
          : executionState === AGENT_EXECUTION_STATES.CANCELLED
            ? ACTIVITY_STATUSES.cancelled
            : executionState === AGENT_EXECUTION_STATES.SUCCEEDED
              ? ACTIVITY_STATUSES.completed
              : ACTIVITY_STATUSES.unreported;
    for (const draft of drafts) {
      if (draft.status === ACTIVITY_STATUSES.running) {
        draft.status = terminalStatus;
      }
    }
  }
  return drafts;
}

export function preparationTokenUsage(
  events: AssessmentAgentStreamEvent[],
): PreparationTokenUsage {
  const seen = new Set<string>();
  const total: PreparationTokenUsage = {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
  };
  for (const event of events) {
    if (event.eventType !== EVENT_TYPES.modelCallCompleted) continue;
    const data = record(event.data);
    const usage = record(data?.usage);
    const identity =
      stringValue(data?.invocation_id) ??
      stringValue(data?.model_step_id) ??
      event.messageId ??
      event.eventId;
    if (seen.has(identity)) continue;
    seen.add(identity);
    total.inputTokens += numberValue(usage?.input_tokens);
    total.outputTokens += numberValue(usage?.output_tokens);
    total.totalTokens += numberValue(usage?.total_tokens);
  }
  return total;
}

/**
 * Business purpose: Count distinct model invocation identities visible in the Preparation
 *   stream.
 *
 * Business rules:
 * - Count started/completed events once using invocation ID, then model-step/message/event
 *   fallback; this is not a complete provider-network request count.
 *
 * Execution flow:
 * 1. Filter model start/completion events and count their distinct available identities.
 *
 * Failure cases:
 * - Missing stronger identities use the recorded fallback; unobserved attempts are not
 *   invented.
 *
 * Side effects:
 * - None: pure telemetry aggregation.
 */
export function preparationModelCalls(
  events: AssessmentAgentStreamEvent[],
): number {
  return new Set(
    events
      .filter(
        (e) =>
          e.eventType === EVENT_TYPES.modelCallStarted ||
          e.eventType === EVENT_TYPES.modelCallCompleted,
      )
      .map((event) => {
        const data = record(event.data);
        return (
          stringValue(data?.invocation_id) ??
          stringValue(data?.model_step_id) ??
          event.messageId ??
          event.eventId
        );
      }),
  ).size;
}

export type PreparationProgressSummary = {
  reviewed: number | null;
  total: number;
  inconsistent: boolean;
  partial: boolean;
  remaining: number | null;
  reviewedWithClaims: number | null;
  reviewedNoClaims: number | null;
  inReview: number | null;
  pending: number | null;
  blocked: number | null;
  blockedReferences: number | null;
  persistedClaims: number | null;
  claims: number | null;
  requirements: number | null;
  rules: number | null;
};

/**
 * Business purpose: Project the selected run's persisted frontier counters into canonical Source Review progress.
 *
 * Business rules:
 * - The frontier total and its four mutually exclusive review-state counters define the denominator; blocked references remain a separate reference count.
 * - A progress bar is trustworthy only when the review-state counters sum exactly to the persisted total.
 *
 * Execution flow:
 * 1. Sum reviewed-with-claims and reviewed-without-claims units.
 * 2. Validate the pending, in-review, and reviewed unit counters against the persisted total.
 * 3. Return canonical counts and suppress remaining-unit arithmetic when those counters disagree.
 *
 * Failure cases:
 * - Inconsistent counters remain visible but are marked inconsistent and cannot support a percentage bar.
 *
 * Side effects:
 * - None: pure projection of a validated read response.
 */
export function preparationCanonicalProgress(
  coverage: PreparationSourceUnitsResponse["frontier"]["coverage"],
): PreparationProgressSummary {
  const reviewed = coverage.reviewedWithClaims + coverage.reviewedNoClaims;
  const classified =
    coverage.pending +
    coverage.inReview +
    coverage.reviewedWithClaims +
    coverage.reviewedNoClaims;
  const inconsistent =
    classified !== coverage.total || reviewed > coverage.total;
  return {
    reviewed,
    total: coverage.total,
    inconsistent,
    partial: false,
    remaining: inconsistent ? null : coverage.total - reviewed,
    reviewedWithClaims: coverage.reviewedWithClaims,
    reviewedNoClaims: coverage.reviewedNoClaims,
    inReview: coverage.inReview,
    pending: coverage.pending,
    blocked: null,
    blockedReferences: coverage.blockedReferences,
    persistedClaims: coverage.persistedClaims,
    claims: null,
    requirements: null,
    rules: null,
  };
}

/**
 * Business purpose: Display the latest usable run-emitted frontier snapshot using the existing
 *   telemetry counter fallbacks.
 *
 * Business rules:
 * - Require a Preparation custom-progress event with a finite total; retain individually
 *   projected optional counters as null, while reviewed/remaining aggregates use zero defaults.
 *
 * Execution flow:
 * 1. Search newest events, reconcile emitted reviewed counters, and project
 *   remaining/frontier/output counts from that snapshot.
 *
 * Failure cases:
 * - No usable total produces null; when pending is present, missing/invalid in-review and
 *   blocked counts contribute zero to remaining, so that aggregate does not prove complete telemetry.
 *
 * Side effects:
 * - None: reads telemetry and returns a new progress projection.
 */
export function preparationProgress(
  events: AssessmentAgentStreamEvent[],
): PreparationProgressSummary | null {
  for (const event of [...events].sort((a, b) => b.sequence - a.sequence)) {
    if (
      event.eventType !== EVENT_TYPES.customProgress ||
      event.preparationRunId === null
    )
      continue;
    const data = record(event.data);
    const progress = record(record(data?.review_frontier)?.progress);
    const total = numberOrNull(progress?.total);
    const withClaims = numberOrNull(progress?.reviewedWithClaims),
      noClaims = numberOrNull(progress?.reviewedNoClaims);
    const frontier =
      withClaims !== null && noClaims !== null ? withClaims + noClaims : null;
    const reported = numberOrNull(data?.source_nodes_reviewed);
    const reviewed = frontier ?? reported;
    const pending = numberOrNull(progress?.pending),
      inReview = numberOrNull(progress?.inReview),
      blocked = numberOrNull(progress?.blocked);
    const remaining =
      pending !== null && inReview !== null && blocked !== null
        ? pending + inReview + blocked
        : numberOrNull(data?.source_nodes_remaining);
    if (total === null) continue;
    return {
      reviewed,
      total,
      partial: [
        withClaims,
        noClaims,
        pending,
        inReview,
        blocked,
        reviewed,
      ].some((value) => value === null),
      inconsistent:
        (reported !== null && frontier !== null && reported !== frontier) ||
        (reviewed !== null && reviewed > total) ||
        (reviewed !== null &&
          remaining !== null &&
          reviewed + remaining !== total),
      remaining,
      reviewedWithClaims: numberOrNull(progress?.reviewedWithClaims),
      reviewedNoClaims: numberOrNull(progress?.reviewedNoClaims),
      inReview: numberOrNull(progress?.inReview),
      pending: numberOrNull(progress?.pending),
      blocked: numberOrNull(progress?.blocked),
      blockedReferences: null,
      persistedClaims: numberOrNull(progress?.persistedClaims),
      claims: numberOrNull(data?.claim_count),
      requirements: numberOrNull(data?.requirement_count),
      rules: numberOrNull(data?.assessment_rule_count),
    };
  }
  return null;
}

/**
 * Business purpose: Map known native Preparation tools to approved localized activity labels.
 *
 * Business rules:
 * - A validation PASS label requires the emitted PASSED outcome; distinguish legal-source
 *   reader task completion from generic synthesis.
 *
 * Execution flow:
 * 1. Match supported tool names and event/outcome metadata to the appropriate message key.
 *
 * Failure cases:
 * - Unrecognized tools return null instead of an invented activity category.
 *
 * Side effects:
 * - None: pure label selection.
 */
function toolLabel(
  tool: string | null,
  eventType: string,
  data: Record<string, unknown> | null,
): { key: MessageKey } | null {
  if (tool === "task") {
    const reader = stringValue(data?.subagent_type) === "legal-source-reader";
    return {
      key:
        eventType === EVENT_TYPES.toolResult && reader
          ? ACTIVITY_KEYS.readerCompleted
          : reader
            ? ACTIVITY_KEYS.readerStarted
            : ACTIVITY_KEYS.synthesizing,
    };
  }
  if (tool === "read_file") return { key: ACTIVITY_KEYS.readingSource };
  if (tool === "grep") return { key: ACTIVITY_KEYS.searchingSource };
  if (tool === "ls" || tool === "glob") {
    return { key: ACTIVITY_KEYS.inspectingSource };
  }
  if (tool === "validate_compliance_rule_set") {
    return {
      key:
        stringValue(data?.outcome) ===
        COMPLIANCE_RULE_SET_VALIDATION_OUTCOMES.PASSED
          ? ACTIVITY_KEYS.validationPassed
          : eventType === EVENT_TYPES.toolResult && stringValue(data?.outcome)
            ? ACTIVITY_KEYS.validationFailed
            : ACTIVITY_KEYS.validating,
    };
  }
  if (tool === "submit_compliance_rule_set") {
    return { key: ACTIVITY_KEYS.submitting };
  }
  if (tool === "report_rule_set_source_blocked") {
    return { key: ACTIVITY_KEYS.sourceBlocked };
  }
  return null;
}

/**
 * Business purpose: Construct one activity row while preserving recorded model/tool lineage
 *   and unknown details.
 *
 * Business rules:
 * - Prefer tool-call then model-step then event identity; retain optional telemetry as
 *   nullable and apply caller-provided projections last.
 *
 * Execution flow:
 * 1. Project source event fields and data metadata into the activity identity, status and
 *   detail shape.
 *
 * Failure cases:
 * - Absent or malformed optional fields remain null; this helper does not invent token usage
 *   or source provenance.
 *
 * Side effects:
 * - None: creates a new row referencing the immutable input event.
 */
function activity(
  event: AssessmentAgentStreamEvent,
  labelKey: MessageKey,
  status: PreparationActivity["status"],
  overrides: Partial<PreparationActivityDetails> = {},
): ActivityDraft {
  return {
    id:
      event.toolCallId ??
      stringValue(record(event.data)?.model_step_id) ??
      event.eventId,
    labelKey,
    status,
    event,
    details: {
      agent: stringValue(record(event.data)?.agent_role) ?? event.agentName,
      subagent: event.subagentName,
      provider: stringValue(record(event.data)?.provider),
      model: stringValue(record(event.data)?.model),
      nativeTool:
        event.toolName ?? stringValue(record(event.data)?.native_tool),
      runId: event.runId,
      toolCallId: event.toolCallId,
      modelStepId: stringValue(record(event.data)?.model_step_id),
      inputTokens: numberOrNull(
        record(record(event.data)?.usage)?.input_tokens,
      ),
      outputTokens: numberOrNull(
        record(record(event.data)?.usage)?.output_tokens,
      ),
      totalTokens: numberOrNull(
        record(record(event.data)?.usage)?.total_tokens,
      ),
      sourcePath: stringValue(record(event.data)?.source_path),
      claimFile: null,
      committedNodes: null,
      rejected: null,
      errorType: stringValue(record(event.data)?.error_type),
      lastAttemptErrorClass: stringValue(
        record(event.data)?.last_attempt_error_class,
      ),
      providerErrorCode: stringValue(record(event.data)?.provider_error_code),
      providerAttempts: numberOrNull(record(event.data)?.provider_attempts) ?? numberOrNull(record(event.data)?.attempt_ordinal),
      ...overrides,
    },
  };
}

function mergeActivity(
  drafts: ActivityDraft[],
  byId: Map<string, ActivityDraft>,
  id: string | null,
  next: ActivityDraft,
) {
  if (!id) {
    add(drafts, byId, next);
    return;
  }
  const current = byId.get(id);
  if (!current) {
    add(drafts, byId, next);
    return;
  }
  current.status = next.status;
  current.event = next.event;
  current.details = {
    ...current.details,
    ...Object.fromEntries(
      Object.entries(next.details).filter(([, value]) => value !== null),
    ),
  } as PreparationActivityDetails;
  if (next.labelKey !== ACTIVITY_KEYS.modelTurn)
    current.labelKey = next.labelKey;
}

function add(
  drafts: ActivityDraft[],
  byId: Map<string, ActivityDraft>,
  next: ActivityDraft,
) {
  drafts.push(next);
  byId.set(next.id, next);
}

function record(value: unknown) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function numberValue(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : 0;
}

/**
 * Business purpose: Preserve missing or malformed telemetry as unavailable counter evidence.
 * Business rules:
 * - Only nonnegative safe integer counters are accepted; absence is never interpreted as zero.
 * Execution flow:
 * 1. Check the value type, integer bounds and sign.
 * Failure cases:
 * - Unsupported values return null rather than a fabricated count.
 * Side effects:
 * - None: pure counter validation.
 */
function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

/**
 * Business purpose: Read an explicit complete draft preview for the run activity.
 * Business rules:
 * - Render only allowlisted draft fields and leave invalid counts unavailable.
 * Execution flow:
 * 1. Read all allowlisted preview fields and title lists.
 * 2. Preserve unavailable counts as null.
 * Failure cases:
 * - An absent or malformed record returns null.
 * Side effects:
 * - Pure presentation projection without mutation.
 */
function readSelectedDraftPreview(value: unknown): SelectedRuleDraftPreview | null {
  const data = record(value);
  if (!data) return null;
  const requirements = readSelectedDraftItems(data.requirements);
  const rules = readSelectedDraftItems(data.rules);
  return {
    summary: stringValue(data.summary),
    requirementCount: numberOrNull(data.requirement_count),
    ruleCount: numberOrNull(data.assessment_rule_count),
    requirements,
    rules,
  };
}

/**
 * Business purpose: Read complete business details from new and historical draft events.
 * Business rules:
 * - Only titles, explicit descriptions, condition or criterion text and citation positions are projected.
 * Execution flow:
 * 1. Normalize historical title strings and allowlisted item records.
 * 2. Preserve collections and retain only readable plain text and valid citation positions.
 * Failure cases:
 * - Missing or malformed items are omitted; raw objects are never rendered.
 * Side effects:
 * - Pure view projection.
 */
function readSelectedDraftItems(value: unknown): SelectedRuleDraftItem[] {
  if (!Array.isArray(value)) return [];
  const items: SelectedRuleDraftItem[] = [];
  for (const entry of value) {
    const row = record(entry);
    const title = stringValue(row ? row.title : entry);
    if (!title || /^\s*[\[{]/u.test(title)) continue;
    const description = stringValue(row?.description);
    const points = Array.isArray(row?.points)
      ? row.points.filter((point): point is string =>
          typeof point === "string" && !!point.trim() && !/^\s*[\[{]/u.test(point))
      : [];
    /**
     * Business purpose: Normalize optional string arrays (qualifiers or investigation goals) from draft preview payloads.
     * Business rules:
     * - Drops blank entries and raw JSON-like fragments starting with `{` or `[`.
     * Execution flow:
     * 1. Verify the raw value is an array.
     * 2. Filter to non-empty non-JSON strings, returning `undefined` when absent.
     * Failure cases:
     * - Non-array inputs return `undefined` without throwing.
     * Side effects:
     * - Pure read-only projection.
     */
    const readTextList = (raw: unknown): string[] | undefined =>
      Array.isArray(raw)
        ? raw.filter((entry): entry is string =>
            typeof entry === "string" && !!entry.trim() && !/^\s*[\[{]/u.test(entry))
        : undefined;
    const qualifiers = readTextList(row?.qualifiers);
    const investigationGoals = readTextList(row?.investigation_goals);
    items.push({
      title,
      description: description && !/^\s*[\[{]/u.test(description) ? description : null,
      points,
      ...(qualifiers ? { qualifiers } : {}),
      ...(investigationGoals ? { investigationGoals } : {}),
      ...(Array.isArray(row?.citation_indexes) ? {
        citationIndexes: [...new Set(row.citation_indexes.filter(
          (index): index is number => typeof index === "number" &&
            Number.isSafeInteger(index) && index >= 0 && index < 64,
        ))],
      } : {}),
    });
  }
  return items;
}

function statusOf(value: string | null): PreparationActivity["status"] {
  if (value === ACTIVITY_STATUSES.failed) return ACTIVITY_STATUSES.failed;
  if (value === ACTIVITY_STATUSES.completed) {
    return ACTIVITY_STATUSES.completed;
  }
  return ACTIVITY_STATUSES.running;
}

/**
 * Business purpose: Project committed/rejected telemetry counts from the producer’s recorded
 *   shape.
 *
 * Business rules:
 * - Array length, object-key count and a finite numeric count are distinct supported
 *   representations; missing data stays unknown.
 *
 * Execution flow:
 * 1. Return the collection count or recorded finite number, otherwise null.
 *
 * Failure cases:
 * - Unsupported or nonfinite values produce null rather than a guessed count.
 *
 * Side effects:
 * - None: pure count projection.
 */
function countOrNull(value: unknown): number | null {
  return Array.isArray(value)
    ? value.length
    : record(value)
      ? Object.keys(value as Record<string, unknown>).length
      : numberOrNull(value);
}

/**
 * Business purpose: Reconcile replay, historical pages and live events without cross-run leakage.
 * Business rules:
 * - Stable event IDs deduplicate reconnects; deterministic sequence/time/ID order preserves journal chronology.
 * Execution flow:
 * 1. Keep matching run events, deduplicate identity, then sort without mutating inputs.
 * Failure cases:
 * - Foreign run events are excluded rather than displayed under another run.
 * Side effects:
 * - None: pure projection.
 */
export function mergePreparationEvents(
  runId: string,
  ...groups: readonly AssessmentAgentStreamEvent[][]
): AssessmentAgentStreamEvent[] {
  const byId = new Map<string, AssessmentAgentStreamEvent>();
  for (const events of groups)
    for (const event of events)
      if (event.preparationRunId === runId) byId.set(event.eventId, event);
  return [...byId.values()].sort(
    (a, b) =>
      a.sequence - b.sequence ||
      a.emittedAt.localeCompare(b.emittedAt) ||
      a.eventId.localeCompare(b.eventId),
  );
}

/**
 * Business purpose: Identify which observed usage totals have actual token evidence.
 * Business rules:
 * - Missing model usage is not a zero provider charge; each token dimension is checked separately.
 * Execution flow:
 * 1. Inspect completed-call metadata for finite nonnegative token counters.
 * Failure cases:
 * - Absent or malformed usage remains unreported.
 * Side effects:
 * - None: pure metadata inspection.
 */
export function preparationUsageEvidence(events: AssessmentAgentStreamEvent[]) {
  const completed = events.filter(
    (event) => event.eventType === EVENT_TYPES.modelCallCompleted,
  );
  const counters = completed.map((event) => record(record(event.data)?.usage));
  return {
    input: counters.some((usage) => numberOrNull(usage?.input_tokens) !== null),
    output: counters.some(
      (usage) => numberOrNull(usage?.output_tokens) !== null,
    ),
    total: counters.some((usage) => numberOrNull(usage?.total_tokens) !== null),
    partial:
      !completed.length ||
      counters.some((usage) =>
        [usage?.input_tokens, usage?.output_tokens, usage?.total_tokens].some(
          (value) => numberOrNull(value) === null,
        ),
      ),
  };
}
