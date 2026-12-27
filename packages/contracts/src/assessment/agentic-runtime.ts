import { z } from "zod";
import { ASSESSMENT_DOMAIN_LIMITS } from "../assessment-domain/constants.ts";

/** Frozen V2 contract. No legacy aliases; adoption and deletion occur in later waves.
 * Schemas validate structure only. API boundaries must authenticate tenant/actor,
 * server-owned assessment/thread/execution lineage, source/HMAC/citation provenance,
 * current pins and revisions, leases, billing, and transactional event ordering.
 */
export const ASSESSMENT_LIFECYCLE_STATES = {
  CREATED: "CREATED",
  PREPARING: "PREPARING",
  ACTIVE: "ACTIVE",
  WAITING_FOR_HUMAN: "WAITING_FOR_HUMAN",
  WAITING_FOR_REQUIRED_INPUT: "WAITING_FOR_REQUIRED_INPUT",
  PAUSED: "PAUSED",
  FINALIZING: "FINALIZING",
  COMPLETE: "COMPLETE",
  BLOCKED: "BLOCKED",
  FAILED: "FAILED",
  CANCELLED: "CANCELLED",
} as const;
export type AssessmentLifecycleState =
  (typeof ASSESSMENT_LIFECYCLE_STATES)[keyof typeof ASSESSMENT_LIFECYCLE_STATES];

export const AGENT_EXECUTION_STATES = {
  QUEUED: "QUEUED",
  RUNNING: "RUNNING",
  // Why: A committed cancellation request must fence publication while the API retries native runtime cancellation.
  // How: Consumers treat this as nonterminal; only a confirmed stop transitions to CANCELLED.
  // Invariant: This state never claims the worker has already stopped.
  CANCEL_REQUESTED: "CANCEL_REQUESTED",
  INTERRUPTED: "INTERRUPTED",
  PAUSED: "PAUSED",
  SUCCEEDED: "SUCCEEDED",
  FAILED: "FAILED",
  CANCELLED: "CANCELLED",
} as const;
export type AgentExecutionState =
  (typeof AGENT_EXECUTION_STATES)[keyof typeof AGENT_EXECUTION_STATES];

/** Customer-safe reason a Root run ended FAILED. Never carries messages, traces, paths or identifiers. */
export const RUNTIME_FAILURE_REASONS = {
  MODEL_PROVIDER_UNAVAILABLE: "MODEL_PROVIDER_UNAVAILABLE",
  MODEL_CALL_FAILED: "MODEL_CALL_FAILED",
  // A provider refusal has its own customer-safe explanation.
  MODEL_REFUSAL: "MODEL_REFUSAL",
  REPOSITORY_INDEX_FAILED: "REPOSITORY_INDEX_FAILED",
  REPOSITORY_SANDBOX_UNAVAILABLE: "REPOSITORY_SANDBOX_UNAVAILABLE",
  USAGE_RECORDING_FAILED: "USAGE_RECORDING_FAILED",
  PLATFORM_INTEGRITY_ERROR: "PLATFORM_INTEGRITY_ERROR",
  EXECUTION_LEASE_LOST: "EXECUTION_LEASE_LOST",
  CHECKPOINT_NOT_AUTHORIZED: "CHECKPOINT_NOT_AUTHORIZED",
  CAPACITY_UNAVAILABLE: "CAPACITY_UNAVAILABLE",
  INTERNAL_ERROR: "INTERNAL_ERROR",
} as const;
export type RuntimeFailureReason =
  (typeof RUNTIME_FAILURE_REASONS)[keyof typeof RUNTIME_FAILURE_REASONS];

/**
 * Business purpose: Decide whether a stored execution-state reason is one of the bounded customer-safe failure reasons, so only those are ever shown to a customer.
 * Business rules:
 * - Only exact RUNTIME_FAILURE_REASONS values qualify; pause/budget reasons and free text do not.
 * Execution flow:
 * 1. Reject non-string values.
 * 2. Return whether the string is a RUNTIME_FAILURE_REASONS value.
 * Failure cases:
 * - Values outside the bounded set (legacy, malformed or unrecognized) return false instead of throwing; callers then fall back to generic failure copy.
 * Side effects:
 * - Read-only and pure: no persistence, auditing, notifications or I/O of any kind.
 */
export function isRuntimeFailureReason(
  value: unknown,
): value is RuntimeFailureReason {
  return (
    typeof value === "string" &&
    (Object.values(RUNTIME_FAILURE_REASONS) as string[]).includes(value)
  );
}

export const DECISION_RESOLUTION_STATES = {
  PENDING: "PENDING",
  INVESTIGATING: "INVESTIGATING",
  WAITING_FOR_INPUT: "WAITING_FOR_INPUT",
  RESOLVED: "RESOLVED",
  INVALIDATED: "INVALIDATED",
} as const;
export type DecisionResolutionState =
  (typeof DECISION_RESOLUTION_STATES)[keyof typeof DECISION_RESOLUTION_STATES];

export const ARTIFACT_LIFECYCLE_STATES = {
  BUILDING: "BUILDING",
  ACTIVE: "ACTIVE",
  SUPERSEDED: "SUPERSEDED",
  INVALID: "INVALID",
} as const;
export type ArtifactLifecycleState =
  (typeof ARTIFACT_LIFECYCLE_STATES)[keyof typeof ARTIFACT_LIFECYCLE_STATES];

export const BLOCKER_REASONS = {
  HUMAN_FACT_UNRESOLVABLE: "HUMAN_FACT_UNRESOLVABLE",
  REQUIRED_DOCUMENT_UNAVAILABLE: "REQUIRED_DOCUMENT_UNAVAILABLE",
  REQUIRED_RUNTIME_INPUT_UNAVAILABLE: "REQUIRED_RUNTIME_INPUT_UNAVAILABLE",
  COMPLIANCE_RULE_SET_UNAVAILABLE: "COMPLIANCE_RULE_SET_UNAVAILABLE",
  REPOSITORY_SNAPSHOT_UNAVAILABLE: "REPOSITORY_SNAPSHOT_UNAVAILABLE",
} as const;
export type BlockerReason =
  (typeof BLOCKER_REASONS)[keyof typeof BLOCKER_REASONS];

export const RULE_DECISION_APPLICABILITIES = {
  APPLICABLE: "APPLICABLE",
  NOT_APPLICABLE: "NOT_APPLICABLE",
} as const;
export type RuleDecisionApplicability =
  (typeof RULE_DECISION_APPLICABILITIES)[keyof typeof RULE_DECISION_APPLICABILITIES];

/**
 * Per-criterion finding. `NOT_DETERMINED` is the auditor's own conclusion that the evidence cannot settle the
 * criterion after bounded investigation; it is never `MET` and never `NOT_MET`, and it must name its gap.
 */
export const RULE_DECISION_CRITERION_OUTCOMES = {
  MET: "MET",
  NOT_MET: "NOT_MET",
  NOT_DETERMINED: "NOT_DETERMINED",
} as const;
export type RuleDecisionCriterionOutcome =
  (typeof RULE_DECISION_CRITERION_OUTCOMES)[keyof typeof RULE_DECISION_CRITERION_OUTCOMES];

/**
 * Rule-level compliance, derived from the criteria: any `NOT_MET` is `NON_COMPLIANT` (a proven violation is
 * never hidden by an unrelated gap), otherwise any `NOT_DETERMINED` is `INSUFFICIENT_EVIDENCE`, otherwise
 * `COMPLIANT`. `INSUFFICIENT_EVIDENCE` is terminal but not conclusive: it is neither compliant nor non-compliant.
 */
export const RULE_DECISION_COMPLIANCE_OUTCOMES = {
  COMPLIANT: "COMPLIANT",
  NON_COMPLIANT: "NON_COMPLIANT",
  INSUFFICIENT_EVIDENCE: "INSUFFICIENT_EVIDENCE",
} as const;
export type RuleDecisionComplianceOutcome =
  (typeof RULE_DECISION_COMPLIANCE_OUTCOMES)[keyof typeof RULE_DECISION_COMPLIANCE_OUTCOMES];

/**
 * Why a criterion could not be settled. `NOT_OBSERVABLE`: the repository cannot show the property (runtime,
 * organisational or third-party). `NOT_FOUND`: searched under recorded coverage and found nothing either way;
 * absence of evidence is not proof.
 */
export const RULE_DECISION_GAP_KINDS = {
  NOT_OBSERVABLE: "NOT_OBSERVABLE",
  NOT_FOUND: "NOT_FOUND",
} as const;
export type RuleDecisionGapKind =
  (typeof RULE_DECISION_GAP_KINDS)[keyof typeof RULE_DECISION_GAP_KINDS];

// Search method and missing authority are independent. OPERATOR always routes back to HITL.
export const RULE_DECISION_GAP_SOURCES = {
  REPOSITORY: "REPOSITORY",
  PINNED_LAW: "PINNED_LAW",
  INDEPENDENT_THIRD_PARTY: "INDEPENDENT_THIRD_PARTY",
  OPERATOR: "OPERATOR",
} as const;

/** The four-way outcome of one rule decision, used wherever decisions are counted or presented. */
export const RULE_DECISION_OUTCOMES = {
  NOT_APPLICABLE: "NOT_APPLICABLE",
  COMPLIANT: "COMPLIANT",
  NON_COMPLIANT: "NON_COMPLIANT",
  INSUFFICIENT_EVIDENCE: "INSUFFICIENT_EVIDENCE",
} as const;
export type RuleDecisionOutcome =
  (typeof RULE_DECISION_OUTCOMES)[keyof typeof RULE_DECISION_OUTCOMES];

export const HUMAN_RESOLUTION_REQUEST_STATUSES = {
  OPEN: "OPEN",
  RESOLVED: "RESOLVED",
  SUPERSEDED: "SUPERSEDED",
  CANCELLED: "CANCELLED",
} as const;
export type HumanResolutionRequestStatus =
  (typeof HUMAN_RESOLUTION_REQUEST_STATUSES)[keyof typeof HUMAN_RESOLUTION_REQUEST_STATUSES];

export const AGENTIC_ASSESSMENT_EVENT_TYPES = {
  ACTIVITY_RECORDED: "ACTIVITY_RECORDED",
  ASSESSMENT_LIFECYCLE_CHANGED: "ASSESSMENT_LIFECYCLE_CHANGED",
  EXECUTION_STATE_CHANGED: "EXECUTION_STATE_CHANGED",
  EVIDENCE_ACCEPTED: "EVIDENCE_ACCEPTED",
  DECISION_ACCEPTED: "DECISION_ACCEPTED",
  HUMAN_RESOLUTION_CHANGED: "HUMAN_RESOLUTION_CHANGED",
  ARTIFACT_CHANGED: "ARTIFACT_CHANGED",
} as const;
export type AssessmentEventType =
  (typeof AGENTIC_ASSESSMENT_EVENT_TYPES)[keyof typeof AGENTIC_ASSESSMENT_EVENT_TYPES];

export const ASSESSMENT_EVENT_ACTOR_TYPES = {
  RUNTIME: "RUNTIME",
  ASSESSMENT_ROOT: "ASSESSMENT_ROOT",
  SUBAGENT: "SUBAGENT",
  TOOL: "TOOL",
  API: "API",
} as const;
export type AssessmentEventActorType =
  (typeof ASSESSMENT_EVENT_ACTOR_TYPES)[keyof typeof ASSESSMENT_EVENT_ACTOR_TYPES];

export const ASSESSMENT_ACTIVITY_KINDS = {
  MODEL: "MODEL",
  TOOL: "TOOL",
  TASK: "TASK",
  DOMAIN: "DOMAIN",
} as const;
export type AssessmentActivityKind =
  (typeof ASSESSMENT_ACTIVITY_KINDS)[keyof typeof ASSESSMENT_ACTIVITY_KINDS];

/**
 * Customer-safe classes of repository tool work. The runtime tool name is mapped to one of these
 * by the API; the tool name itself is never stored on the event.
 */
export const ASSESSMENT_ACTIVITY_TOOL_CATEGORIES = {
  LIST_FILES: "LIST_FILES",
  FIND_FILES: "FIND_FILES",
  SEARCH_TEXT: "SEARCH_TEXT",
  READ_FILE: "READ_FILE",
  SEARCH_CODE_GRAPH: "SEARCH_CODE_GRAPH",
  TRACE_CALL_PATH: "TRACE_CALL_PATH",
  REPOSITORY_ARCHITECTURE: "REPOSITORY_ARCHITECTURE",
  OTHER: "OTHER",
} as const;
export type AssessmentActivityToolCategory =
  (typeof ASSESSMENT_ACTIVITY_TOOL_CATEGORIES)[keyof typeof ASSESSMENT_ACTIVITY_TOOL_CATEGORIES];

/**
 * Runtime repository tool name -> customer-safe category. A name that is not listed maps to OTHER;
 * the tool name itself is never stored on the canonical event or shown to a customer.
 */
export const ASSESSMENT_ACTIVITY_TOOL_CATEGORY_BY_TOOL_NAME: Readonly<
  Record<string, AssessmentActivityToolCategory>
> = {
  ls: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.LIST_FILES,
  glob: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.FIND_FILES,
  grep: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.SEARCH_TEXT,
  search_code_text: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.SEARCH_TEXT,
  read_file: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.READ_FILE,
  search_code_graph: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.SEARCH_CODE_GRAPH,
  trace_call_path: ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.TRACE_CALL_PATH,
  get_repository_architecture:
    ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.REPOSITORY_ARCHITECTURE,
};

/**
 * Business purpose: Describe which kind of repository inspection a tool performed without revealing the tool's own name.
 *
 * Business rules:
 * - Only tool names in the approved category table are classified; every other name, including inherited object keys, is OTHER.
 *
 * Execution flow:
 * 1. Look the tool name up in the own-property category table and fall back to OTHER.
 *
 * Failure cases:
 * - A null, undefined or unlisted tool name returns OTHER rather than failing.
 *
 * Side effects:
 * - Pure: no persistence or publishing.
 */
export function assessmentActivityToolCategoryOf(
  toolName: string | null | undefined,
): AssessmentActivityToolCategory {
  if (
    typeof toolName === "string" &&
    Object.hasOwn(ASSESSMENT_ACTIVITY_TOOL_CATEGORY_BY_TOOL_NAME, toolName)
  ) {
    return (
      ASSESSMENT_ACTIVITY_TOOL_CATEGORY_BY_TOOL_NAME[toolName] ??
      ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.OTHER
    );
  }
  return ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.OTHER;
}

/** How one recorded activity ended. The runner also sends these values as the tool-result stream status. */
export const ASSESSMENT_ACTIVITY_OUTCOMES = {
  COMPLETED: "COMPLETED",
  TRUNCATED: "TRUNCATED",
  FAILED: "FAILED",
} as const;
export type AssessmentActivityOutcome =
  (typeof ASSESSMENT_ACTIVITY_OUTCOMES)[keyof typeof ASSESSMENT_ACTIVITY_OUTCOMES];

export const ASSESSMENT_ACTIVITY_DETAIL_LIMITS = {
  MAX_DURATION_MS: 86_400_000,
  MAX_RESULT_COUNT: 1_000_000,
  MAX_TARGET_LENGTH: 160,
} as const;

export const RULE_DECISION_REFERENCE_TYPES = {
  ASSESSMENT_EVIDENCE: "ASSESSMENT_EVIDENCE",
  CONFIRMED_FACT: "CONFIRMED_FACT",
} as const;
export type RuleDecisionReferenceType =
  (typeof RULE_DECISION_REFERENCE_TYPES)[keyof typeof RULE_DECISION_REFERENCE_TYPES];

/**
 * Which source-stated element of a pinned LegalRequirement an applicability finding is about. The
 * element lists are authored from the legal source by Rule Set Preparation; this contract names
 * source addresses, never any legal role, category or term. OPERATIVE_SCOPE addresses an
 * operative proposition's actor/activity and inherited scope, including unconditional duties.
 */
export const RULE_DECISION_BASIS_KINDS = {
  OPERATIVE_SCOPE: "OPERATIVE_SCOPE",
  APPLICABILITY_CONDITION: "APPLICABILITY_CONDITION",
  QUALIFIER: "QUALIFIER",
  EXCEPTION: "EXCEPTION",
} as const;
export type RuleDecisionBasisKind =
  (typeof RULE_DECISION_BASIS_KINDS)[keyof typeof RULE_DECISION_BASIS_KINDS];

/** What the Root found for one element. NOT_ESTABLISHED means the evidence does not settle it. */
export const RULE_DECISION_BASIS_FINDINGS = {
  ESTABLISHED: "ESTABLISHED",
  REFUTED: "REFUTED",
  NOT_ESTABLISHED: "NOT_ESTABLISHED",
} as const;
export type RuleDecisionBasisFinding =
  (typeof RULE_DECISION_BASIS_FINDINGS)[keyof typeof RULE_DECISION_BASIS_FINDINGS];

/**
 * Logical connector for applicability condition evaluation:
 * - ALL (conjunction): all required conditions must be ESTABLISHED.
 * - ANY (disjunction): at least one condition must be ESTABLISHED, and having another branch REFUTED is not a contradiction.
 */
export const APPLICABILITY_CONDITION_LOGIC = {
  ALL: "ALL",
  ANY: "ANY",
} as const;
export type ApplicabilityConditionLogic =
  (typeof APPLICABILITY_CONDITION_LOGIC)[keyof typeof APPLICABILITY_CONDITION_LOGIC];

export const AGENTIC_RUNTIME_TRANSITION_GUARDS = {
  AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT:
    "AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT",
  RUNTIME_EXECUTION_AUTHORITY: "RUNTIME_EXECUTION_AUTHORITY",
  DECISION_COVERAGE_AUTHORITY: "DECISION_COVERAGE_AUTHORITY",
  ARTIFACT_OWNER_AUTHORITY: "ARTIFACT_OWNER_AUTHORITY",
  HUMAN_RESOLUTION_AUTHORITY: "HUMAN_RESOLUTION_AUTHORITY",
  PINNED_RUNTIME_INPUTS_READY: "PINNED_RUNTIME_INPUTS_READY",
  ALL_CHECKPOINT_BLOCKERS_RESOLVED: "ALL_CHECKPOINT_BLOCKERS_RESOLVED",
  SAME_ASSESSMENT_ROOT_THREAD: "SAME_ASSESSMENT_ROOT_THREAD",
  OPEN_MATERIAL_HUMAN_REQUEST: "OPEN_MATERIAL_HUMAN_REQUEST",
  OUTSTANDING_REQUIRED_INPUT: "OUTSTANDING_REQUIRED_INPUT",
  EXPLICIT_SAFE_PAUSE: "EXPLICIT_SAFE_PAUSE",
  COMPLETION_GATE_ZERO_BLOCKERS: "COMPLETION_GATE_ZERO_BLOCKERS",
  ARTIFACT_PERSISTED_AND_VALIDATED: "ARTIFACT_PERSISTED_AND_VALIDATED",
  DEPENDENCY_PERMANENTLY_UNOBTAINABLE: "DEPENDENCY_PERMANENTLY_UNOBTAINABLE",
  EXPLICIT_NEW_RESOLVABLE_INPUT_ACCEPTED:
    "EXPLICIT_NEW_RESOLVABLE_INPUT_ACCEPTED",
  GOVERNED_RETRY: "GOVERNED_RETRY",
  UNRECOVERABLE_RUNTIME_FAILURE: "UNRECOVERABLE_RUNTIME_FAILURE",
  EXPLICIT_CANCELLATION_BEFORE_PUBLICATION:
    "EXPLICIT_CANCELLATION_BEFORE_PUBLICATION",
  ACCEPTED_COMPLETE_RULE_DECISION: "ACCEPTED_COMPLETE_RULE_DECISION",
  VALIDATED_ARTIFACT: "VALIDATED_ARTIFACT",
  VALIDATED_AUDITED_RULE_SET_ROLLBACK: "VALIDATED_AUDITED_RULE_SET_ROLLBACK",
  VALID_SUFFICIENT_FACT_ANSWER: "VALID_SUFFICIENT_FACT_ANSWER",
  QUESTION_NO_LONGER_MATERIAL: "QUESTION_NO_LONGER_MATERIAL",
  ASSESSMENT_CANCELLED: "ASSESSMENT_CANCELLED",
} as const;
export type AgenticRuntimeTransitionGuard =
  (typeof AGENTIC_RUNTIME_TRANSITION_GUARDS)[keyof typeof AGENTIC_RUNTIME_TRANSITION_GUARDS];

/** Guard names are obligations, not client/agent-supplied assertions.
 * Only the owning server boundary supplies verifiedGuards from authoritative state.
 * Missing guard evidence fails closed; this helper neither writes state nor judges facts.
 */
export type AgenticRuntimeTransitionTable<State extends string> = {
  readonly [From in State]: Readonly<
    Partial<Record<State, readonly AgenticRuntimeTransitionGuard[]>>
  >;
};

export function isAgenticRuntimeTransitionAllowed<State extends string>(
  table: AgenticRuntimeTransitionTable<State>,
  fromState: State,
  toState: State,
  verifiedGuards: readonly AgenticRuntimeTransitionGuard[],
): boolean {
  const guards = table[fromState]?.[toState];
  return (
    Array.isArray(guards) &&
    guards.every((guard) => verifiedGuards.includes(guard))
  );
}

export const ASSESSMENT_LIFECYCLE_TRANSITIONS = {
  [ASSESSMENT_LIFECYCLE_STATES.CREATED]: {
    [ASSESSMENT_LIFECYCLE_STATES.PREPARING]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.FAILED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.UNRECOVERABLE_RUNTIME_FAILURE,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.CANCELLED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.EXPLICIT_CANCELLATION_BEFORE_PUBLICATION,
    ],
  },
  [ASSESSMENT_LIFECYCLE_STATES.PREPARING]: {
    [ASSESSMENT_LIFECYCLE_STATES.ACTIVE]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.PINNED_RUNTIME_INPUTS_READY,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.ALL_CHECKPOINT_BLOCKERS_RESOLVED,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.SAME_ASSESSMENT_ROOT_THREAD,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_REQUIRED_INPUT]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.OUTSTANDING_REQUIRED_INPUT,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.BLOCKED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.DEPENDENCY_PERMANENTLY_UNOBTAINABLE,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.FAILED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.UNRECOVERABLE_RUNTIME_FAILURE,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.CANCELLED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.EXPLICIT_CANCELLATION_BEFORE_PUBLICATION,
    ],
  },
  [ASSESSMENT_LIFECYCLE_STATES.ACTIVE]: {
    [ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.OPEN_MATERIAL_HUMAN_REQUEST,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_REQUIRED_INPUT]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.OUTSTANDING_REQUIRED_INPUT,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.PAUSED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.EXPLICIT_SAFE_PAUSE,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.FINALIZING]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.COMPLETION_GATE_ZERO_BLOCKERS,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.BLOCKED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.DEPENDENCY_PERMANENTLY_UNOBTAINABLE,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.FAILED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.UNRECOVERABLE_RUNTIME_FAILURE,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.CANCELLED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.EXPLICIT_CANCELLATION_BEFORE_PUBLICATION,
    ],
  },
  [ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN]: {
    [ASSESSMENT_LIFECYCLE_STATES.ACTIVE]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.PINNED_RUNTIME_INPUTS_READY,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.ALL_CHECKPOINT_BLOCKERS_RESOLVED,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.SAME_ASSESSMENT_ROOT_THREAD,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_REQUIRED_INPUT]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.OUTSTANDING_REQUIRED_INPUT,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.PAUSED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.EXPLICIT_SAFE_PAUSE,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.BLOCKED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.DEPENDENCY_PERMANENTLY_UNOBTAINABLE,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.CANCELLED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.EXPLICIT_CANCELLATION_BEFORE_PUBLICATION,
    ],
  },
  [ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_REQUIRED_INPUT]: {
    [ASSESSMENT_LIFECYCLE_STATES.ACTIVE]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.PINNED_RUNTIME_INPUTS_READY,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.ALL_CHECKPOINT_BLOCKERS_RESOLVED,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.SAME_ASSESSMENT_ROOT_THREAD,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.OPEN_MATERIAL_HUMAN_REQUEST,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.PAUSED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.EXPLICIT_SAFE_PAUSE,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.BLOCKED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.DEPENDENCY_PERMANENTLY_UNOBTAINABLE,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.CANCELLED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.EXPLICIT_CANCELLATION_BEFORE_PUBLICATION,
    ],
  },
  [ASSESSMENT_LIFECYCLE_STATES.PAUSED]: {
    [ASSESSMENT_LIFECYCLE_STATES.ACTIVE]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.PINNED_RUNTIME_INPUTS_READY,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.ALL_CHECKPOINT_BLOCKERS_RESOLVED,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.SAME_ASSESSMENT_ROOT_THREAD,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_HUMAN]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.OPEN_MATERIAL_HUMAN_REQUEST,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.SAME_ASSESSMENT_ROOT_THREAD,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.WAITING_FOR_REQUIRED_INPUT]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.OUTSTANDING_REQUIRED_INPUT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.SAME_ASSESSMENT_ROOT_THREAD,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.CANCELLED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.EXPLICIT_CANCELLATION_BEFORE_PUBLICATION,
    ],
  },
  [ASSESSMENT_LIFECYCLE_STATES.FINALIZING]: {
    [ASSESSMENT_LIFECYCLE_STATES.COMPLETE]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.ARTIFACT_PERSISTED_AND_VALIDATED,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.FAILED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.UNRECOVERABLE_RUNTIME_FAILURE,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.CANCELLED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.EXPLICIT_CANCELLATION_BEFORE_PUBLICATION,
    ],
  },
  [ASSESSMENT_LIFECYCLE_STATES.COMPLETE]: {},
  [ASSESSMENT_LIFECYCLE_STATES.BLOCKED]: {
    [ASSESSMENT_LIFECYCLE_STATES.ACTIVE]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.PINNED_RUNTIME_INPUTS_READY,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.ALL_CHECKPOINT_BLOCKERS_RESOLVED,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.SAME_ASSESSMENT_ROOT_THREAD,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.EXPLICIT_NEW_RESOLVABLE_INPUT_ACCEPTED,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.CANCELLED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.EXPLICIT_CANCELLATION_BEFORE_PUBLICATION,
    ],
  },
  [ASSESSMENT_LIFECYCLE_STATES.FAILED]: {
    [ASSESSMENT_LIFECYCLE_STATES.ACTIVE]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.PINNED_RUNTIME_INPUTS_READY,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.ALL_CHECKPOINT_BLOCKERS_RESOLVED,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.SAME_ASSESSMENT_ROOT_THREAD,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.GOVERNED_RETRY,
    ],
    [ASSESSMENT_LIFECYCLE_STATES.CANCELLED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.AUTHORIZED_REVISION_CAS_AND_ATOMIC_EVENT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.EXPLICIT_CANCELLATION_BEFORE_PUBLICATION,
    ],
  },
  [ASSESSMENT_LIFECYCLE_STATES.CANCELLED]: {},
} as const satisfies AgenticRuntimeTransitionTable<AssessmentLifecycleState>;

export const AGENT_EXECUTION_TRANSITIONS = {
  [AGENT_EXECUTION_STATES.QUEUED]: {
    [AGENT_EXECUTION_STATES.RUNNING]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.RUNTIME_EXECUTION_AUTHORITY,
    ],
    [AGENT_EXECUTION_STATES.FAILED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.RUNTIME_EXECUTION_AUTHORITY,
    ],
    [AGENT_EXECUTION_STATES.CANCELLED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.RUNTIME_EXECUTION_AUTHORITY,
    ],
  },
  [AGENT_EXECUTION_STATES.RUNNING]: {
    [AGENT_EXECUTION_STATES.CANCEL_REQUESTED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.RUNTIME_EXECUTION_AUTHORITY,
    ],
    [AGENT_EXECUTION_STATES.INTERRUPTED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.RUNTIME_EXECUTION_AUTHORITY,
    ],
    [AGENT_EXECUTION_STATES.PAUSED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.RUNTIME_EXECUTION_AUTHORITY,
    ],
    [AGENT_EXECUTION_STATES.SUCCEEDED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.RUNTIME_EXECUTION_AUTHORITY,
    ],
    [AGENT_EXECUTION_STATES.FAILED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.RUNTIME_EXECUTION_AUTHORITY,
    ],
    [AGENT_EXECUTION_STATES.CANCELLED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.RUNTIME_EXECUTION_AUTHORITY,
    ],
  },
  [AGENT_EXECUTION_STATES.INTERRUPTED]: {
    [AGENT_EXECUTION_STATES.RUNNING]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.RUNTIME_EXECUTION_AUTHORITY,
    ],
    [AGENT_EXECUTION_STATES.PAUSED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.RUNTIME_EXECUTION_AUTHORITY,
    ],
    [AGENT_EXECUTION_STATES.FAILED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.RUNTIME_EXECUTION_AUTHORITY,
    ],
    [AGENT_EXECUTION_STATES.CANCELLED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.RUNTIME_EXECUTION_AUTHORITY,
    ],
  },
  [AGENT_EXECUTION_STATES.PAUSED]: {
    [AGENT_EXECUTION_STATES.RUNNING]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.RUNTIME_EXECUTION_AUTHORITY,
    ],
    [AGENT_EXECUTION_STATES.FAILED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.RUNTIME_EXECUTION_AUTHORITY,
    ],
    [AGENT_EXECUTION_STATES.CANCELLED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.RUNTIME_EXECUTION_AUTHORITY,
    ],
  },
  [AGENT_EXECUTION_STATES.CANCEL_REQUESTED]: {
    [AGENT_EXECUTION_STATES.CANCELLED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.RUNTIME_EXECUTION_AUTHORITY,
    ],
  },
  [AGENT_EXECUTION_STATES.SUCCEEDED]: {},
  [AGENT_EXECUTION_STATES.FAILED]: {},
  [AGENT_EXECUTION_STATES.CANCELLED]: {},
} as const satisfies AgenticRuntimeTransitionTable<AgentExecutionState>;

export const DECISION_RESOLUTION_TRANSITIONS = {
  [DECISION_RESOLUTION_STATES.PENDING]: {
    [DECISION_RESOLUTION_STATES.INVESTIGATING]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.DECISION_COVERAGE_AUTHORITY,
    ],
  },
  [DECISION_RESOLUTION_STATES.INVESTIGATING]: {
    [DECISION_RESOLUTION_STATES.WAITING_FOR_INPUT]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.DECISION_COVERAGE_AUTHORITY,
    ],
    [DECISION_RESOLUTION_STATES.RESOLVED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.DECISION_COVERAGE_AUTHORITY,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.ACCEPTED_COMPLETE_RULE_DECISION,
    ],
    [DECISION_RESOLUTION_STATES.INVALIDATED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.DECISION_COVERAGE_AUTHORITY,
    ],
  },
  [DECISION_RESOLUTION_STATES.WAITING_FOR_INPUT]: {
    [DECISION_RESOLUTION_STATES.INVESTIGATING]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.DECISION_COVERAGE_AUTHORITY,
    ],
    [DECISION_RESOLUTION_STATES.RESOLVED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.DECISION_COVERAGE_AUTHORITY,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.ACCEPTED_COMPLETE_RULE_DECISION,
    ],
    [DECISION_RESOLUTION_STATES.INVALIDATED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.DECISION_COVERAGE_AUTHORITY,
    ],
  },
  [DECISION_RESOLUTION_STATES.RESOLVED]: {
    [DECISION_RESOLUTION_STATES.INVALIDATED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.DECISION_COVERAGE_AUTHORITY,
    ],
  },
  [DECISION_RESOLUTION_STATES.INVALIDATED]: {
    [DECISION_RESOLUTION_STATES.INVESTIGATING]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.DECISION_COVERAGE_AUTHORITY,
    ],
  },
} as const satisfies AgenticRuntimeTransitionTable<DecisionResolutionState>;

export const ARTIFACT_LIFECYCLE_TRANSITIONS = {
  [ARTIFACT_LIFECYCLE_STATES.BUILDING]: {
    [ARTIFACT_LIFECYCLE_STATES.ACTIVE]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.ARTIFACT_OWNER_AUTHORITY,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.VALIDATED_ARTIFACT,
    ],
    [ARTIFACT_LIFECYCLE_STATES.INVALID]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.ARTIFACT_OWNER_AUTHORITY,
    ],
  },
  [ARTIFACT_LIFECYCLE_STATES.ACTIVE]: {
    [ARTIFACT_LIFECYCLE_STATES.SUPERSEDED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.ARTIFACT_OWNER_AUTHORITY,
    ],
    [ARTIFACT_LIFECYCLE_STATES.INVALID]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.ARTIFACT_OWNER_AUTHORITY,
    ],
  },
  [ARTIFACT_LIFECYCLE_STATES.SUPERSEDED]: {
    [ARTIFACT_LIFECYCLE_STATES.ACTIVE]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.ARTIFACT_OWNER_AUTHORITY,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.VALIDATED_ARTIFACT,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.VALIDATED_AUDITED_RULE_SET_ROLLBACK,
    ],
    [ARTIFACT_LIFECYCLE_STATES.INVALID]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.ARTIFACT_OWNER_AUTHORITY,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.VALIDATED_AUDITED_RULE_SET_ROLLBACK,
    ],
  },
  [ARTIFACT_LIFECYCLE_STATES.INVALID]: {},
} as const satisfies AgenticRuntimeTransitionTable<ArtifactLifecycleState>;

export const HUMAN_RESOLUTION_REQUEST_TRANSITIONS = {
  [HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN]: {
    [HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.HUMAN_RESOLUTION_AUTHORITY,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.VALID_SUFFICIENT_FACT_ANSWER,
    ],
    [HUMAN_RESOLUTION_REQUEST_STATUSES.SUPERSEDED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.HUMAN_RESOLUTION_AUTHORITY,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.QUESTION_NO_LONGER_MATERIAL,
    ],
    [HUMAN_RESOLUTION_REQUEST_STATUSES.CANCELLED]: [
      AGENTIC_RUNTIME_TRANSITION_GUARDS.HUMAN_RESOLUTION_AUTHORITY,
      AGENTIC_RUNTIME_TRANSITION_GUARDS.ASSESSMENT_CANCELLED,
    ],
  },
  [HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED]: {},
  [HUMAN_RESOLUTION_REQUEST_STATUSES.SUPERSEDED]: {},
  [HUMAN_RESOLUTION_REQUEST_STATUSES.CANCELLED]: {},
} as const satisfies AgenticRuntimeTransitionTable<HumanResolutionRequestStatus>;

const uuidSchema = z.uuid();
const revisionSchema = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER);
const identifierSchema = z.string().trim().min(1).max(200);
const privateTextSchema = z.string().trim().min(1).max(10000);

export const assessmentLifecycleStateSchema = z.enum(
  ASSESSMENT_LIFECYCLE_STATES,
);
export const agentExecutionStateSchema = z.enum(AGENT_EXECUTION_STATES);
export const decisionResolutionStateSchema = z.enum(DECISION_RESOLUTION_STATES);
export const artifactLifecycleStateSchema = z.enum(ARTIFACT_LIFECYCLE_STATES);
export const blockerReasonSchema = z.enum(BLOCKER_REASONS);
export const humanResolutionRequestStatusSchema = z.enum(
  HUMAN_RESOLUTION_REQUEST_STATUSES,
);

export const assessmentBlockerSchema = z.discriminatedUnion("reason", [
  z.strictObject({
    reason: z.literal(BLOCKER_REASONS.HUMAN_FACT_UNRESOLVABLE),
    reference: z.strictObject({ humanResolutionRequestId: uuidSchema }),
  }),
  z.strictObject({
    reason: z.literal(BLOCKER_REASONS.REQUIRED_DOCUMENT_UNAVAILABLE),
    reference: z.strictObject({ documentRequestId: uuidSchema }),
  }),
  z.strictObject({
    reason: z.literal(BLOCKER_REASONS.REQUIRED_RUNTIME_INPUT_UNAVAILABLE),
    reference: z.strictObject({ requiredInputId: uuidSchema }),
  }),
  z.strictObject({
    reason: z.literal(BLOCKER_REASONS.COMPLIANCE_RULE_SET_UNAVAILABLE),
    // A dependency may be unobtainable before a version exists. The API verifies
    // the required input's kind and assessment ownership, never inventing a pin.
    reference: z.union([
      z.strictObject({ ruleSetVersionId: uuidSchema }),
      z.strictObject({ requiredInputId: uuidSchema }),
    ]),
  }),
  z.strictObject({
    reason: z.literal(BLOCKER_REASONS.REPOSITORY_SNAPSHOT_UNAVAILABLE),
    reference: z.union([
      z.strictObject({ repositorySnapshotId: uuidSchema }),
      z.strictObject({ requiredInputId: uuidSchema }),
    ]),
  }),
]);
export type AssessmentBlocker = z.infer<typeof assessmentBlockerSchema>;

export const assessmentLifecycleSchema = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal(ASSESSMENT_LIFECYCLE_STATES.BLOCKED),
    assessmentRevision: revisionSchema,
    blocker: assessmentBlockerSchema,
  }),
  z.strictObject({
    state: assessmentLifecycleStateSchema.exclude([
      ASSESSMENT_LIFECYCLE_STATES.BLOCKED,
    ]),
    assessmentRevision: revisionSchema,
  }),
]);
export type AssessmentLifecycle = z.infer<typeof assessmentLifecycleSchema>;

export const confirmedFactReferenceSchema = z.strictObject({
  type: z.literal(RULE_DECISION_REFERENCE_TYPES.CONFIRMED_FACT),
  factId: uuidSchema,
  caseRevision: revisionSchema,
});
export type ConfirmedFactReference = z.infer<
  typeof confirmedFactReferenceSchema
>;

export const ruleDecisionReferenceSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal(RULE_DECISION_REFERENCE_TYPES.ASSESSMENT_EVIDENCE),
    evidenceId: uuidSchema,
  }),
  confirmedFactReferenceSchema,
]);
export type RuleDecisionReference = z.infer<typeof ruleDecisionReferenceSchema>;

const decisionReferencesSchema = z.array(ruleDecisionReferenceSchema).min(1);

/**
 * The named gap behind a `NOT_DETERMINED` criterion: its kind, the information that would settle the criterion
 * and what the auditor already tried. The server verifies the receipts (cited search coverage); it never
 * decides which gap is right.
 */
export const ruleDecisionGapSchema = z.strictObject({
  kind: z.enum(RULE_DECISION_GAP_KINDS),
  // Keep historical reports readable. The decision gate requires classification on submission and reuse.
  source: z.enum(RULE_DECISION_GAP_SOURCES).optional(),
  missingInformation: privateTextSchema,
  attempts: z.array(privateTextSchema).min(1).max(10),
});
export type RuleDecisionGap = z.infer<typeof ruleDecisionGapSchema>;

export const ruleDecisionCriterionSchema = z.strictObject({
  // A material dependency belongs to this finding. Other findings cannot supply its human citation.
  businessFact: privateTextSchema.optional(),
  criterionId: identifierSchema,
  outcome: z.enum(RULE_DECISION_CRITERION_OUTCOMES),
  rationale: privateTextSchema,
  references: decisionReferencesSchema,
  /** Present exactly when `outcome` is `NOT_DETERMINED` (enforced by `ruleDecisionSchema`). */
  gap: ruleDecisionGapSchema.optional(),
});
export type RuleDecisionCriterion = z.infer<typeof ruleDecisionCriterionSchema>;

/**
 * One element-by-element applicability finding. `index` is the position in the linked
 * LegalRequirement's list of that `kind`; DecisionValidator checks it exists and that findings
 * cohere with the overall applicability. It never decides which finding is right.
 */
export const ruleDecisionApplicabilityBasisSchema = z.strictObject({
  // A material dependency belongs to this finding. Other findings cannot supply its human citation.
  businessFact: privateTextSchema.optional(),
  legalRequirementId: identifierSchema,
  kind: z.enum(RULE_DECISION_BASIS_KINDS),
  index: z.number().int().nonnegative(),
  finding: z.enum(RULE_DECISION_BASIS_FINDINGS),
  rationale: privateTextSchema,
  references: z.array(ruleDecisionReferenceSchema),
});
export type RuleDecisionApplicabilityBasis = z.infer<
  typeof ruleDecisionApplicabilityBasisSchema
>;

export const ruleDecisionLegalContextReferenceSchema = z.strictObject({
  legalContextId: identifierSchema,
});
export type RuleDecisionLegalContextReference = z.infer<
  typeof ruleDecisionLegalContextReferenceSchema
>;

/**
 * Business purpose: State the one compliance outcome the submitted criterion findings allow, so a rule can
 * never be reported as more settled than its criteria are.
 *
 * Business rules:
 * - Any `NOT_MET` criterion makes the rule `NON_COMPLIANT`: a proven violation is never hidden by an unrelated gap.
 * - Otherwise any `NOT_DETERMINED` criterion makes it `INSUFFICIENT_EVIDENCE`: neither compliant nor non-compliant.
 * - Only when every criterion is `MET` is the rule `COMPLIANT`; an empty list is vacuously compliant and is
 *   rejected elsewhere (an applicable decision needs at least one criterion).
 *
 * Execution flow:
 * 1. Look for an unmet criterion, then for an undetermined one, then fall through to compliant.
 *
 * Failure cases:
 * - None; every combination of outcomes maps to exactly one compliance value.
 *
 * Side effects:
 * - Pure derivation; nothing is persisted or accepted by calling it.
 */
export function deriveRuleCompliance(
  criteria: ReadonlyArray<{ outcome: RuleDecisionCriterionOutcome }>,
): RuleDecisionComplianceOutcome {
  if (
    criteria.some(
      (criterion) =>
        criterion.outcome === RULE_DECISION_CRITERION_OUTCOMES.NOT_MET,
    )
  ) {
    return RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT;
  }
  if (
    criteria.some(
      (criterion) =>
        criterion.outcome === RULE_DECISION_CRITERION_OUTCOMES.NOT_DETERMINED,
    )
  ) {
    return RULE_DECISION_COMPLIANCE_OUTCOMES.INSUFFICIENT_EVIDENCE;
  }
  return RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT;
}

const decisionScopeShape = {
  assessmentRuleId: identifierSchema,
  assessmentRuleVersion: identifierSchema,
  scopeId: identifierSchema,
  ruleSetVersionId: uuidSchema,
  repositorySnapshotId: uuidSchema,
  repositoryCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  caseRevision: revisionSchema,
  legalContextRefs: z.array(ruleDecisionLegalContextReferenceSchema).min(1),
};

// Model supplies evidence-bound reasoning, never the final severity or approval.
export const findingRiskDimensionProposalSchema = z.strictObject({
  level: z.enum(["LOW", "MEDIUM", "HIGH"]),
  rationale: privateTextSchema,
  factIds: z
    .array(uuidSchema)
    .max(ASSESSMENT_DOMAIN_LIMITS.MAX_EVIDENCE_REFERENCES),
  evidenceIds: z
    .array(uuidSchema)
    .min(1)
    .max(ASSESSMENT_DOMAIN_LIMITS.MAX_EVIDENCE_REFERENCES),
});
export const findingRiskProposalSchema = z.strictObject({
  impact: findingRiskDimensionProposalSchema,
  exposure: findingRiskDimensionProposalSchema,
});
export type FindingRiskProposal = z.infer<typeof findingRiskProposalSchema>;

/** Root-authored private domain data. Required criterion IDs and reference authority
 * must be checked against the pinned rule set/ledger by DecisionValidator, not
 * trusted from this packet. No semantic outcome is derived by this schema.
 */
export const ruleDecisionSchema = z
  .discriminatedUnion("applicability", [
    z.strictObject({
      ...decisionScopeShape,
      applicability: z.literal(RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE),
      rationale: privateTextSchema,
      references: decisionReferencesSchema,
      applicabilityBasis: z
        .array(ruleDecisionApplicabilityBasisSchema)
        .optional(),
      criteria: z.array(ruleDecisionCriterionSchema).length(0),
      compliance: z.null(),
    }),
    z.strictObject({
      ...decisionScopeShape,
      applicability: z.literal(RULE_DECISION_APPLICABILITIES.APPLICABLE),
      rationale: privateTextSchema,
      references: decisionReferencesSchema,
      applicabilityBasis: z
        .array(ruleDecisionApplicabilityBasisSchema)
        .optional(),
      criteria: z.array(ruleDecisionCriterionSchema).min(1),
      compliance: z.enum(RULE_DECISION_COMPLIANCE_OUTCOMES),
      /** Impact and exposure of a non-compliant finding; severity is derived from the fixed rubric. */
      riskBasis: findingRiskProposalSchema.optional(),
      // Why: Partial and SELECTED_RULES reports bypass submit_final_report, so recommendations must be stored on RuleDecision itself.
      // How: Allow up to 20 bounded private-text recommendations on APPLICABLE decisions while keeping the field optional for legacy rows.
      // Invariants: Strict objects forbid recommendations on NOT_APPLICABLE decisions; bounds align with finalReportFindingRequestSchema.
      recommendations: z.array(privateTextSchema).max(20).optional(),
    }),
  ])
  .superRefine((decision, ctx) => {
    if (decision.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE) {
      if (decision.compliance !== deriveRuleCompliance(decision.criteria)) {
        ctx.addIssue({
          code: "custom",
          path: ["compliance"],
          message:
            "Compliance must cohere with the submitted criterion outcomes",
        });
      }
    }
    decision.criteria.forEach((criterion, index) => {
      const undetermined =
        criterion.outcome === RULE_DECISION_CRITERION_OUTCOMES.NOT_DETERMINED;
      if (undetermined !== (criterion.gap !== undefined)) {
        ctx.addIssue({
          code: "custom",
          path: ["criteria", index, "gap"],
          message: undetermined
            ? "A NOT_DETERMINED criterion must name its gap"
            : "Only a NOT_DETERMINED criterion may carry a gap",
        });
      }
    });
    if (
      new Set(decision.criteria.map((criterion) => criterion.criterionId))
        .size !== decision.criteria.length
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["criteria"],
        message: "Criterion IDs must be unique",
      });
    }
    if (
      decision.applicability === RULE_DECISION_APPLICABILITIES.APPLICABLE &&
      decision.riskBasis !== undefined
    ) {
      if (
        decision.compliance !== RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["riskBasis"],
          message: "Only a NON_COMPLIANT decision may carry a risk basis",
        });
      }
      const cited = new Set(
        ruleDecisionReferences(decision).map((reference) =>
          reference.type === RULE_DECISION_REFERENCE_TYPES.CONFIRMED_FACT
            ? reference.factId
            : reference.evidenceId,
        ),
      );
      const { impact, exposure } = decision.riskBasis;
      if (
        [impact, exposure].some((dimension) =>
          [...dimension.evidenceIds, ...dimension.factIds].some(
            (id) => !cited.has(id),
          ),
        )
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["riskBasis"],
          message: "Risk basis may cite only references of this decision",
        });
      }
    }
    const basisKeys = (decision.applicabilityBasis ?? []).map(
      (entry) => `${entry.legalRequirementId}|${entry.kind}|${entry.index}`,
    );
    if (new Set(basisKeys).size !== basisKeys.length) {
      ctx.addIssue({
        code: "custom",
        path: ["applicabilityBasis"],
        message: "Each applicability element may be reported once",
      });
    }
    for (const reference of ruleDecisionReferences(decision)) {
      if (
        reference.type === RULE_DECISION_REFERENCE_TYPES.CONFIRMED_FACT &&
        reference.caseRevision !== decision.caseRevision
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["references"],
          message: "Fact revision must match decision case revision",
        });
      }
    }
  });
export type RuleDecision = z.infer<typeof ruleDecisionSchema>;

/** Every evidence/fact reference of a decision: overall, per criterion and per applicability element. */
/**
 * Business purpose: Collect all accepted-reference claims carried by an Assessment rule decision for downstream integrity validation.
 *
 * Business rules:
 * - Include decision-level, criterion-level and applicability-basis references; preserve duplicates and leave validity/deduplication to the consumer.
 *
 * Execution flow:
 * 1. Concatenate the decision references with each criterion and optional applicability finding's references.
 *
 * Failure cases:
 * - Absent applicability basis contributes no references; malformed required decision/criterion arrays propagate rather than invent evidence.
 *
 * Side effects:
 * - Pure projection; does not accept references or persist decisions.
 */
export function ruleDecisionReferences(
  decision: RuleDecision,
): RuleDecisionReference[] {
  return [
    ...decision.references,
    ...decision.criteria.flatMap((criterion) => criterion.references),
    ...(decision.applicabilityBasis ?? []).flatMap((entry) => entry.references),
  ];
}

/**
 * Business purpose: Classify one accepted rule decision into the single outcome that reports, counts and the
 * workspace UI present, so an unsettled rule can never be counted as compliant or non-compliant by a catch-all branch.
 *
 * Business rules:
 * - A `NOT_APPLICABLE` decision is its own outcome and carries no compliance.
 * - An applicable decision maps one-to-one onto its compliance value, including `INSUFFICIENT_EVIDENCE`.
 * - An applicable decision without a supported compliance value is a corrupt record and is never bucketed silently.
 *
 * Execution flow:
 * 1. Return `NOT_APPLICABLE` when the rule does not apply.
 * 2. Otherwise return the compliance value, failing loudly on anything outside the value set.
 *
 * Failure cases:
 * - Throws when an applicable decision has a null or unknown compliance, which `ruleDecisionSchema` forbids.
 *
 * Side effects:
 * - Pure projection; nothing is persisted.
 */
export function ruleDecisionOutcomeOf(decision: {
  applicability: RuleDecisionApplicability;
  compliance: RuleDecisionComplianceOutcome | null;
}): RuleDecisionOutcome {
  if (decision.applicability === RULE_DECISION_APPLICABILITIES.NOT_APPLICABLE) {
    return RULE_DECISION_OUTCOMES.NOT_APPLICABLE;
  }
  switch (decision.compliance) {
    case RULE_DECISION_COMPLIANCE_OUTCOMES.COMPLIANT:
      return RULE_DECISION_OUTCOMES.COMPLIANT;
    case RULE_DECISION_COMPLIANCE_OUTCOMES.NON_COMPLIANT:
      return RULE_DECISION_OUTCOMES.NON_COMPLIANT;
    case RULE_DECISION_COMPLIANCE_OUTCOMES.INSUFFICIENT_EVIDENCE:
      return RULE_DECISION_OUTCOMES.INSUFFICIENT_EVIDENCE;
    case null:
      throw new Error(
        "An applicable rule decision must carry a compliance outcome",
      );
    default: {
      const unsupported: never = decision.compliance;
      throw new Error(
        `Unsupported rule decision compliance: ${String(unsupported)}`,
      );
    }
  }
}

const humanQuestionShape = {
  assessmentRuleId: identifierSchema,
  criterionIds: z.array(identifierSchema),
  question: privateTextSchema,
  unresolvedFact: privateTextSchema,
  decisionImpact: z.array(privateTextSchema).min(1),
  resolutionAttempts: z.array(privateTextSchema).min(1),
  controlType: identifierSchema,
  choices: z.array(
    z.strictObject({
      value: identifierSchema,
      label: privateTextSchema,
      // Advisory metadata is optional for historical requests and has no answer authority.
      recommended: z.boolean().optional(),
    }),
  ),
};

/** Root proposes a material fact question after investigation. API supplies all
 * identities and validates privacy, authority, current revision and provenance.
 */
export const openHumanResolutionRequestSchema = z.strictObject({
  ...humanQuestionShape,
  expectedCaseRevision: revisionSchema,
});
export type OpenHumanResolutionRequest = z.infer<
  typeof openHumanResolutionRequestSchema
>;

/** An answer supplies facts only, never a verdict or request/lifecycle status.
 * doesNotKnow=true is recorded without resolving the OPEN request. A known answer
 * still requires server validation of sufficiency before resolution.
 */
export const answerHumanResolutionRequestSchema = z.discriminatedUnion(
  "doesNotKnow",
  [
    z.strictObject({
      expectedCaseRevision: revisionSchema,
      doesNotKnow: z.literal(true),
    }),
    z.strictObject({
      expectedCaseRevision: revisionSchema,
      doesNotKnow: z.literal(false),
      answer: privateTextSchema,
    }),
  ],
);
export type AnswerHumanResolutionRequest = z.infer<
  typeof answerHumanResolutionRequestSchema
>;

const humanResolutionAnswerSchema = z.discriminatedUnion("doesNotKnow", [
  z.strictObject({
    doesNotKnow: z.literal(true),
    answeredAt: z.iso.datetime(),
  }),
  z.strictObject({
    doesNotKnow: z.literal(false),
    answer: privateTextSchema,
    answeredAt: z.iso.datetime(),
  }),
]);

const humanRequestShape = {
  ...humanQuestionShape,
  requestId: uuidSchema,
  assessmentId: uuidSchema,
  threadId: uuidSchema,
  caseRevision: revisionSchema,
  createdAt: z.iso.datetime(),
};
export const humanResolutionRequestSchema = z
  .discriminatedUnion("status", [
    z.strictObject({
      ...humanRequestShape,
      status: z.literal(HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED),
      answers: z.array(humanResolutionAnswerSchema).min(1),
      resolvedFactRef: confirmedFactReferenceSchema,
      resolvedAt: z.iso.datetime(),
    }),
    z.strictObject({
      ...humanRequestShape,
      answers: z.array(humanResolutionAnswerSchema),
      status: humanResolutionRequestStatusSchema.exclude([
        HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED,
      ]),
    }),
  ])
  .superRefine((request, ctx) => {
    if (
      request.status === HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED &&
      request.resolvedFactRef.caseRevision !== request.caseRevision
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["resolvedFactRef", "caseRevision"],
        message: "Resolved fact revision must match request case revision",
      });
    }
    if (
      request.answers.at(-1)?.doesNotKnow === true &&
      request.status === HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["status"],
        message: "An unknown answer cannot resolve the request",
      });
    }
  });
export type HumanResolutionRequest = z.infer<
  typeof humanResolutionRequestSchema
>;

/** Bounded, customer-safe facts about one activity. Every field is optional so legacy events stay valid. */
export const assessmentActivityDetailSchema = z.strictObject({
  toolCategory: z.enum(ASSESSMENT_ACTIVITY_TOOL_CATEGORIES).optional(),
  outcome: z.enum(ASSESSMENT_ACTIVITY_OUTCOMES).optional(),
  durationMs: z
    .number()
    .int()
    .min(0)
    .max(ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_DURATION_MS)
    .optional(),
  resultCount: z
    .number()
    .int()
    .min(0)
    .max(ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_RESULT_COUNT)
    .optional(),
  /** The file path or search text of a repository step: one line, no control characters, already scrubbed by the API. */
  target: z
    .string()
    .min(1)
    .max(ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_TARGET_LENGTH)
    .regex(/^[^\p{Cc}]+$/u)
    .optional(),
});
export type AssessmentActivityDetail = z.infer<
  typeof assessmentActivityDetailSchema
>;

/** Catalog labels remain structural; optional authored summaries require durable locale projection. */
export const assessmentActivityPayloadSchema = z.strictObject({
  kind: z.enum(ASSESSMENT_ACTIVITY_KINDS),
  labelKey: z
    .string()
    .regex(/^[a-zA-Z][a-zA-Z0-9]*(?:\.[a-zA-Z][a-zA-Z0-9]*)+$/)
    .max(200),
  summary: privateTextSchema.optional(),
  /** Set only by the rule-investigation domain event so the timeline can group work by rule. */
  assessmentRuleId: identifierSchema.optional(),
  detail: assessmentActivityDetailSchema.optional(),
});
export type AssessmentActivityPayload = z.infer<
  typeof assessmentActivityPayloadSchema
>;

// Topology checks for persisted events do not re-run historical server guards.
function hasTransition<State extends string>(
  table: AgenticRuntimeTransitionTable<State>,
  fromState: State,
  toState: State,
): boolean {
  return (
    Object.hasOwn(table, fromState) && Object.hasOwn(table[fromState], toState)
  );
}

const lifecycleChangeShape = {
  fromState: assessmentLifecycleStateSchema,
  assessmentRevision: revisionSchema,
};
export const assessmentLifecycleChangedPayloadSchema = z
  .discriminatedUnion("toState", [
    z.strictObject({
      ...lifecycleChangeShape,
      toState: z.literal(ASSESSMENT_LIFECYCLE_STATES.BLOCKED),
      blocker: assessmentBlockerSchema,
    }),
    z.strictObject({
      ...lifecycleChangeShape,
      toState: assessmentLifecycleStateSchema.exclude([
        ASSESSMENT_LIFECYCLE_STATES.BLOCKED,
      ]),
    }),
  ])
  .refine(
    (value) =>
      hasTransition<AssessmentLifecycleState>(
        ASSESSMENT_LIFECYCLE_TRANSITIONS,
        value.fromState,
        value.toState,
      ),
    {
      message: "Illegal assessment lifecycle transition",
    },
  );

export const executionStateChangedPayloadSchema = z
  .strictObject({
    fromState: agentExecutionStateSchema,
    toState: agentExecutionStateSchema,
    reason: z.string().max(100).optional(),
  })
  .refine(
    (value) =>
      hasTransition<AgentExecutionState>(
        AGENT_EXECUTION_TRANSITIONS,
        value.fromState,
        value.toState,
      ),
    {
      message:
        "Illegal execution transition; retry requires a new execution ID",
    },
  );

export const humanResolutionChangedPayloadSchema = z
  .strictObject({
    requestId: uuidSchema,
    fromStatus: humanResolutionRequestStatusSchema.nullable(),
    toStatus: humanResolutionRequestStatusSchema,
    caseRevision: revisionSchema,
  })
  .refine(
    (value) =>
      value.fromStatus === null
        ? value.toStatus === HUMAN_RESOLUTION_REQUEST_STATUSES.OPEN
        : hasTransition<HumanResolutionRequestStatus>(
            HUMAN_RESOLUTION_REQUEST_TRANSITIONS,
            value.fromStatus,
            value.toStatus,
          ),
    {
      message: "Illegal human request transition",
    },
  );

export const artifactChangedPayloadSchema = z
  .strictObject({
    artifactId: uuidSchema,
    fromState: artifactLifecycleStateSchema.nullable(),
    toState: artifactLifecycleStateSchema,
  })
  .refine(
    (value) =>
      value.fromState === null
        ? value.toState === ARTIFACT_LIFECYCLE_STATES.BUILDING
        : hasTransition<ArtifactLifecycleState>(
            ARTIFACT_LIFECYCLE_TRANSITIONS,
            value.fromState,
            value.toState,
          ),
    {
      message: "Illegal artifact transition",
    },
  );

export const assessmentEventTokenUsageSchema = z
  .strictObject({
    invocationId: identifierSchema,
    promptTokens: revisionSchema,
    completionTokens: revisionSchema,
    totalTokens: revisionSchema,
    cost: z.number().nonnegative().optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
  })
  .refine(
    (value) => (value.cost === undefined) === (value.currency === undefined),
    {
      message: "Cost and currency must be supplied together",
    },
  );
export type AssessmentEventTokenUsage = z.infer<
  typeof assessmentEventTokenUsageSchema
>;

/** Output-only server envelope. Never use this schema as command ingress.
 * API constructs identity/order/actor fields from authenticated persisted state;
 * UUID syntax is not proof of ownership. Usage comes only from trusted metrics.
 */
const assessmentEventEnvelopeShape = {
  eventId: uuidSchema,
  assessmentId: uuidSchema,
  threadId: uuidSchema,
  sequence: revisionSchema,
  timestamp: z.iso.datetime(),
  actorType: z.enum(ASSESSMENT_EVENT_ACTOR_TYPES),
  executionId: uuidSchema.optional(),
  parentExecutionId: uuidSchema.optional(),
  taskId: identifierSchema.optional(),
  toolCallId: identifierSchema.optional(),
  tokenUsage: assessmentEventTokenUsageSchema.optional(),
  technicalDetailsRef: uuidSchema.optional(),
};

const assessmentEventBodySchema = z
  .discriminatedUnion("eventType", [
    z.strictObject({
      ...assessmentEventEnvelopeShape,
      eventType: z.literal(AGENTIC_ASSESSMENT_EVENT_TYPES.ACTIVITY_RECORDED),
      payload: assessmentActivityPayloadSchema,
    }),
    z.strictObject({
      ...assessmentEventEnvelopeShape,
      actorType: z.literal(ASSESSMENT_EVENT_ACTOR_TYPES.API),
      eventType: z.literal(
        AGENTIC_ASSESSMENT_EVENT_TYPES.ASSESSMENT_LIFECYCLE_CHANGED,
      ),
      payload: assessmentLifecycleChangedPayloadSchema,
    }),
    z.strictObject({
      ...assessmentEventEnvelopeShape,
      actorType: z.literal(ASSESSMENT_EVENT_ACTOR_TYPES.RUNTIME),
      executionId: uuidSchema,
      eventType: z.literal(
        AGENTIC_ASSESSMENT_EVENT_TYPES.EXECUTION_STATE_CHANGED,
      ),
      payload: executionStateChangedPayloadSchema,
    }),
    z.strictObject({
      ...assessmentEventEnvelopeShape,
      actorType: z.literal(ASSESSMENT_EVENT_ACTOR_TYPES.API),
      eventType: z.literal(AGENTIC_ASSESSMENT_EVENT_TYPES.EVIDENCE_ACCEPTED),
      payload: z.strictObject({
        evidenceId: uuidSchema,
        caseRevision: revisionSchema,
      }),
    }),
    z.strictObject({
      ...assessmentEventEnvelopeShape,
      actorType: z.literal(ASSESSMENT_EVENT_ACTOR_TYPES.API),
      eventType: z.literal(AGENTIC_ASSESSMENT_EVENT_TYPES.DECISION_ACCEPTED),
      payload: z.strictObject({
        decisionId: uuidSchema,
        assessmentRuleId: identifierSchema,
        decisionRevision: revisionSchema,
      }),
    }),
    z.strictObject({
      ...assessmentEventEnvelopeShape,
      actorType: z.literal(ASSESSMENT_EVENT_ACTOR_TYPES.API),
      eventType: z.literal(
        AGENTIC_ASSESSMENT_EVENT_TYPES.HUMAN_RESOLUTION_CHANGED,
      ),
      payload: humanResolutionChangedPayloadSchema,
    }),
    z.strictObject({
      ...assessmentEventEnvelopeShape,
      actorType: z.literal(ASSESSMENT_EVENT_ACTOR_TYPES.API),
      eventType: z.literal(AGENTIC_ASSESSMENT_EVENT_TYPES.ARTIFACT_CHANGED),
      payload: artifactChangedPayloadSchema,
    }),
  ])
  .superRefine((event, ctx) => {
    const isChild =
      event.actorType === ASSESSMENT_EVENT_ACTOR_TYPES.SUBAGENT ||
      event.parentExecutionId !== undefined ||
      event.taskId !== undefined;
    if (
      isChild &&
      (!event.executionId || !event.parentExecutionId || !event.taskId)
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "Child events require executionId, parentExecutionId and taskId",
      });
    }
    if (event.executionId && event.executionId === event.parentExecutionId) {
      ctx.addIssue({
        code: "custom",
        path: ["parentExecutionId"],
        message: "An execution cannot be its own parent",
      });
    }
  });
// Preserve required SUBAGENT lineage in the TypeScript type as well as validation.
export const assessmentEventSchema = assessmentEventBodySchema.and(
  z.discriminatedUnion("actorType", [
    z.object({
      actorType: z.literal(ASSESSMENT_EVENT_ACTOR_TYPES.SUBAGENT),
      executionId: uuidSchema,
      parentExecutionId: uuidSchema,
      taskId: identifierSchema,
    }),
    z.object({
      actorType: z
        .enum(ASSESSMENT_EVENT_ACTOR_TYPES)
        .exclude([ASSESSMENT_EVENT_ACTOR_TYPES.SUBAGENT]),
    }),
  ]),
);
export type AssessmentEvent = z.infer<typeof assessmentEventSchema>;
