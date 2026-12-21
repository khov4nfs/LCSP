/** ASSESSMENT assessment-domain value sets. Closed vocabularies, `as const` objects only (no TS enums
 * or hand-written literal unions). Canonical values are SCREAMING_SNAKE_CASE.
 *
 * The AssessmentCase/Evidence/Request/Decision rows are the single authoritative domain state;
 * nothing here makes a semantic legal/compliance judgment. Every semantic choice belongs to the
 * Assessment Root agent; these values only describe accepted records and mechanical failures.
 */

/** Accepted evidence kinds. SEARCH_COVERAGE is a subtype of the one evidence ledger. */
export const ASSESSMENT_EVIDENCE_TYPES = {
  OCI_ARTIFACT: "OCI_ARTIFACT",
  REPOSITORY_SOURCE: "REPOSITORY_SOURCE",
  REPOSITORY_DOCUMENT: "REPOSITORY_DOCUMENT",
  SEARCH_COVERAGE: "SEARCH_COVERAGE",
  HUMAN_ANSWER: "HUMAN_ANSWER",
} as const;
export type AssessmentEvidenceType =
  (typeof ASSESSMENT_EVIDENCE_TYPES)[keyof typeof ASSESSMENT_EVIDENCE_TYPES];

/** Evidence/fact record state. INVALIDATED is terminal and cascades to dependent decisions. */
export const ASSESSMENT_RECORD_STATES = {
  ACCEPTED: "ACCEPTED",
  INVALIDATED: "INVALIDATED",
} as const;
export type AssessmentRecordState =
  (typeof ASSESSMENT_RECORD_STATES)[keyof typeof ASSESSMENT_RECORD_STATES];

/** Accepted case records: a plain fact or the use-case description of the assessed system. */
export const ASSESSMENT_FACT_KINDS = {
  FACT: "FACT",
  USE_CASE: "USE_CASE",
} as const;
export type AssessmentFactKind =
  (typeof ASSESSMENT_FACT_KINDS)[keyof typeof ASSESSMENT_FACT_KINDS];

/** Who owns the authority of a fact. HUMAN_PROVIDED facts are written only by the human
 * resolution API (ASSESSMENT); the Root can only propose EVIDENCE_CITED facts. */
export const ASSESSMENT_FACT_AUTHORITIES = {
  EVIDENCE_CITED: "EVIDENCE_CITED",
  HUMAN_PROVIDED: "HUMAN_PROVIDED",
} as const;
export type AssessmentFactAuthority =
  (typeof ASSESSMENT_FACT_AUTHORITIES)[keyof typeof ASSESSMENT_FACT_AUTHORITIES];

/** A decision row is accepted exactly once; later decisions supersede it in history. */
export const ASSESSMENT_DECISION_RECORD_STATES = {
  ACCEPTED: "ACCEPTED",
  SUPERSEDED: "SUPERSEDED",
  INVALIDATED: "INVALIDATED",
} as const;
export type AssessmentDecisionRecordState =
  (typeof ASSESSMENT_DECISION_RECORD_STATES)[keyof typeof ASSESSMENT_DECISION_RECORD_STATES];

export const ASSESSMENT_ARTIFACT_KINDS = {
  FINAL_REPORT: "FINAL_REPORT",
} as const;
/** Availability of the validated final report within a telemetry/session export. */
export const ASSESSMENT_SESSION_REPORT_STATES = {
  AVAILABLE: "AVAILABLE",
  UNAVAILABLE: "UNAVAILABLE",
} as const;
export type AssessmentSessionReportState =
  (typeof ASSESSMENT_SESSION_REPORT_STATES)[keyof typeof ASSESSMENT_SESSION_REPORT_STATES];

/** Semantic role of a legal citation in a HITL question: primary fact basis vs rule-level context. */
export const CITATION_ROLES = {
  PRIMARY_FACT_BASIS: "PRIMARY_FACT_BASIS",
  RULE_CONTEXT: "RULE_CONTEXT",
} as const;
export type CitationRole = (typeof CITATION_ROLES)[keyof typeof CITATION_ROLES];

/** Availability of session duration measurements; turn timestamps do not prove active execution time. */
export const ASSESSMENT_SESSION_DURATION_MEASUREMENTS = {
  OBSERVED_TURN_SPANS: "OBSERVED_TURN_SPANS",
  WALL_ONLY: "WALL_ONLY",
  UNAVAILABLE: "UNAVAILABLE",
} as const;
export type AssessmentSessionDurationMeasurement =
  (typeof ASSESSMENT_SESSION_DURATION_MEASUREMENTS)[keyof typeof ASSESSMENT_SESSION_DURATION_MEASUREMENTS];

/** Mechanical presentation checks for an optional final-report review helper. */
export const ASSESSMENT_FINAL_REPORT_QUALITY_FAILURE_REASONS = {
  SUMMARY_PREFIX_MISSING_OR_INCORRECT: "SUMMARY_PREFIX_MISSING_OR_INCORRECT",
  NON_COMPLIANT_RECOMMENDATION_MISSING: "NON_COMPLIANT_RECOMMENDATION_MISSING",
  DECISION_TOTALS_MISSING_OR_INCORRECT: "DECISION_TOTALS_MISSING_OR_INCORRECT",
  OVERALL_SUMMARY_CONTRADICTS_DECISIONS:
    "OVERALL_SUMMARY_CONTRADICTS_DECISIONS",
} as const;
export type AssessmentFinalReportQualityFailureReason =
  (typeof ASSESSMENT_FINAL_REPORT_QUALITY_FAILURE_REASONS)[keyof typeof ASSESSMENT_FINAL_REPORT_QUALITY_FAILURE_REASONS];

export const ASSESSMENT_FINAL_REPORT_SCHEMA_VERSION =
  "ASSESSMENT_FINAL_REPORT_V1" as const;
export const ASSESSMENT_PROVENANCE_SCHEMA_VERSION =
  "ASSESSMENT_PROVENANCE_V1" as const;
export const ASSESSMENT_FINAL_REPORT_V2_SCHEMA_VERSION =
  "ASSESSMENT_FINAL_REPORT_V2" as const;
export const ASSESSMENT_FINAL_REPORT_V3_SCHEMA_VERSION =
  "ASSESSMENT_FINAL_REPORT_V3" as const;
/** Report of an assessment pinned to two or more repositories; single-repository assessments keep V3. */
export const ASSESSMENT_FINAL_REPORT_V4_SCHEMA_VERSION =
  "ASSESSMENT_FINAL_REPORT_V4" as const;

export const ASSESSMENT_COMPLETION_BLOCKER_CODES = {
  ASSESSMENT_NOT_ACTIVE: "ASSESSMENT_NOT_ACTIVE",
  ASSESSMENT_BLOCKED: "ASSESSMENT_BLOCKED",
  REQUIRED_INPUT_UNRESOLVED: "REQUIRED_INPUT_UNRESOLVED",
  EXECUTION_FAILURE: "EXECUTION_FAILURE",
  RUNTIME_STOP_REQUESTED: "RUNTIME_STOP_REQUESTED",
  PINS_MISSING: "PINS_MISSING",
  RULE_SET_INVALID: "RULE_SET_INVALID",
  REPOSITORY_SNAPSHOT_INVALID: "REPOSITORY_SNAPSHOT_INVALID",
  MISSING_RULE_COVERAGE: "MISSING_RULE_COVERAGE",
  EXTRA_RULE_COVERAGE: "EXTRA_RULE_COVERAGE",
  DECISION_UNRESOLVED: "DECISION_UNRESOLVED",
  STALE_DECISION: "STALE_DECISION",
  STALE_EVIDENCE: "STALE_EVIDENCE",
  STALE_FACT: "STALE_FACT",
  OPEN_HUMAN_REQUEST: "OPEN_HUMAN_REQUEST",
  INVALID_ARTIFACT_PREREQUISITE: "INVALID_ARTIFACT_PREREQUISITE",
  LEGAL_SOURCE_PIN_MISMATCH: "LEGAL_SOURCE_PIN_MISMATCH",
  LEGAL_SOURCE_REFERENCE_INVALID: "LEGAL_SOURCE_REFERENCE_INVALID",
  LEGAL_SOURCE_HASH_MISMATCH: "LEGAL_SOURCE_HASH_MISMATCH",
  RULE_REQUIREMENT_LINK_INVALID: "RULE_REQUIREMENT_LINK_INVALID",
  REPORT_PROVENANCE_INCOMPLETE: "REPORT_PROVENANCE_INCOMPLETE",
  RISK_ASSESSMENT_REQUIRED: "RISK_ASSESSMENT_REQUIRED",
} as const;
export type AssessmentCompletionBlockerCode =
  (typeof ASSESSMENT_COMPLETION_BLOCKER_CODES)[keyof typeof ASSESSMENT_COMPLETION_BLOCKER_CODES];

/** Search scope kinds a coverage record may declare. */
export const SEARCH_COVERAGE_SCOPE_KINDS = {
  SOURCE_DIRECTORY: "SOURCE_DIRECTORY",
  SOURCE_FILE: "SOURCE_FILE",
  GRAPH_INDEX: "GRAPH_INDEX",
} as const;
export type SearchCoverageScopeKind =
  (typeof SEARCH_COVERAGE_SCOPE_KINDS)[keyof typeof SEARCH_COVERAGE_SCOPE_KINDS];

/** The single decision scope of an assessment. Multi-scope decisions are a later extension. */
export const ASSESSMENT_DECISION_SCOPE = "ASSESSMENT" as const;

export const HUMAN_RESOLUTION_CONTROL_TYPES = {
  FREE_TEXT: "FREE_TEXT",
  SINGLE_SELECT: "SINGLE_SELECT",
  BOOLEAN: "BOOLEAN",
  MULTI_SELECT: "MULTI_SELECT",
} as const;

// Keep existing answer transport compatible while reserving the separator for multi-select.
export const HUMAN_RESOLUTION_MULTI_SELECT_SEPARATOR = ", ";
export const HUMAN_RESOLUTION_BOOLEAN_VALUES = { TRUE: "true", FALSE: "false" } as const;

/** Mechanical DecisionValidator failures. These reject a packet's identity/structure only;
 * they never re-evaluate what the Root decided. */
export const DECISION_VALIDATION_FAILURE_CODES = {
  UNKNOWN_ASSESSMENT_RULE: "UNKNOWN_ASSESSMENT_RULE",
  ASSESSMENT_RULE_VERSION_MISMATCH: "ASSESSMENT_RULE_VERSION_MISMATCH",
  RULE_SET_PIN_MISMATCH: "RULE_SET_PIN_MISMATCH",
  REPOSITORY_PIN_MISMATCH: "REPOSITORY_PIN_MISMATCH",
  CASE_REVISION_STALE: "CASE_REVISION_STALE",
  UNKNOWN_SCOPE: "UNKNOWN_SCOPE",
  UNKNOWN_LEGAL_CONTEXT: "UNKNOWN_LEGAL_CONTEXT",
  CRITERIA_INCOMPLETE: "CRITERIA_INCOMPLETE",
  UNKNOWN_CRITERION: "UNKNOWN_CRITERION",
  UNKNOWN_EVIDENCE_REFERENCE: "UNKNOWN_EVIDENCE_REFERENCE",
  EVIDENCE_NOT_ACCEPTED: "EVIDENCE_NOT_ACCEPTED",
  EVIDENCE_PIN_MISMATCH: "EVIDENCE_PIN_MISMATCH",
  SEARCH_COVERAGE_INCOMPLETE: "SEARCH_COVERAGE_INCOMPLETE",
  UNKNOWN_FACT_REFERENCE: "UNKNOWN_FACT_REFERENCE",
  FACT_NOT_ACCEPTED: "FACT_NOT_ACCEPTED",
  FACT_REVISION_MISMATCH: "FACT_REVISION_MISMATCH",
  FACT_EVIDENCE_MISSING: "FACT_EVIDENCE_MISSING",
  UNKNOWN_APPLICABILITY_ELEMENT: "UNKNOWN_APPLICABILITY_ELEMENT",
  APPLICABILITY_BASIS_UNREFERENCED: "APPLICABILITY_BASIS_UNREFERENCED",
  APPLICABILITY_BASIS_REQUIRED: "APPLICABILITY_BASIS_REQUIRED",
  APPLICABILITY_BASIS_CONTRADICTION: "APPLICABILITY_BASIS_CONTRADICTION",
  // Distinguish a customer dependency from a search that did not cover this criterion.
  BUSINESS_FACT_REQUIRED: "BUSINESS_FACT_REQUIRED",
  ABSTENTION_COVERAGE_UNRELATED: "ABSTENTION_COVERAGE_UNRELATED",
  /** A NOT_DETERMINED criterion must cite recorded search coverage; the ref is the criterion ID. */
  ABSTENTION_COVERAGE_REQUIRED: "ABSTENTION_COVERAGE_REQUIRED",
} as const;
export type DecisionValidationFailureCode =
  (typeof DECISION_VALIDATION_FAILURE_CODES)[keyof typeof DECISION_VALIDATION_FAILURE_CODES];

/**
 * Cross-field failures the autonomous decision gate reports in `meta.failures`, next to
 * `<DECISION_VALIDATION_FAILURE_CODE>:<ref>` entries and `SUFFICIENCY_<criterion>` entries.
 */
export const DECISION_SEMANTIC_FAILURE_CODES = {
  COMPLIANT_OUTCOME_REQUIRES_ALL_CRITERIA_MET:
    "COMPLIANT_OUTCOME_REQUIRES_ALL_CRITERIA_MET",
  NON_COMPLIANT_OUTCOME_REQUIRES_NOT_MET_CRITERION:
    "NON_COMPLIANT_OUTCOME_REQUIRES_NOT_MET_CRITERION",
  COMPLIANT_CANNOT_RELY_ONLY_ON_SEARCH_COVERAGE:
    "COMPLIANT_CANNOT_RELY_ONLY_ON_SEARCH_COVERAGE",
  INSUFFICIENT_EVIDENCE_OUTCOME_REQUIRES_NOT_DETERMINED_CRITERION:
    "INSUFFICIENT_EVIDENCE_OUTCOME_REQUIRES_NOT_DETERMINED_CRITERION",
  INSUFFICIENT_EVIDENCE_OUTCOME_FORBIDS_NOT_MET_CRITERION:
    "INSUFFICIENT_EVIDENCE_OUTCOME_FORBIDS_NOT_MET_CRITERION",
} as const;
export type DecisionSemanticFailureCode =
  (typeof DECISION_SEMANTIC_FAILURE_CODES)[keyof typeof DECISION_SEMANTIC_FAILURE_CODES];

/** Problem-envelope codes of the assessment-domain API. */
export const ASSESSMENT_DOMAIN_ERROR_CODES = {
  RUNTIME_NOT_FOUND: "ASSESSMENT_RUNTIME_NOT_FOUND",
  THREAD_MISMATCH: "ASSESSMENT_THREAD_MISMATCH",
  EXECUTION_LEASE_INVALID: "ASSESSMENT_EXECUTION_LEASE_INVALID",
  EXECUTION_LEASE_HELD: "ASSESSMENT_EXECUTION_LEASE_HELD",
  NOT_ACTIVE: "ASSESSMENT_NOT_ACTIVE",
  PINS_NOT_READY: "ASSESSMENT_PINS_NOT_READY",
  REQUEST_INVALID: "ASSESSMENT_DOMAIN_REQUEST_INVALID",
  CASE_REVISION_STALE: "ASSESSMENT_CASE_REVISION_STALE",
  DECISION_REVISION_STALE: "ASSESSMENT_DECISION_REVISION_STALE",
  EVIDENCE_PIN_MISMATCH: "ASSESSMENT_EVIDENCE_PIN_MISMATCH",
  EVIDENCE_SOURCE_SCOPE_MISMATCH: "ASSESSMENT_EVIDENCE_SOURCE_SCOPE_MISMATCH",
  SOURCE_EXCERPT_UNAVAILABLE: "ASSESSMENT_SOURCE_EXCERPT_UNAVAILABLE",
  EVIDENCE_REFERENCE_INVALID: "ASSESSMENT_EVIDENCE_REFERENCE_INVALID",
  DECISION_VALIDATION_FAILED: "ASSESSMENT_DECISION_VALIDATION_FAILED",
  RULE_NOT_IN_RULE_SET: "ASSESSMENT_RULE_NOT_IN_RULE_SET",
  IDEMPOTENCY_CONFLICT: "ASSESSMENT_IDEMPOTENCY_CONFLICT",
  HUMAN_REQUEST_INVALID: "ASSESSMENT_HUMAN_REQUEST_INVALID",
  HUMAN_REQUEST_NOT_FOUND: "ASSESSMENT_HUMAN_REQUEST_NOT_FOUND",
  HUMAN_REQUEST_REVISION_STALE: "ASSESSMENT_HUMAN_REQUEST_REVISION_STALE",
  HUMAN_REQUEST_CLOSED: "ASSESSMENT_HUMAN_REQUEST_CLOSED",
  HUMAN_ANSWER_INVALID: "ASSESSMENT_HUMAN_ANSWER_INVALID",
  CHECKPOINT_INVALID: "ASSESSMENT_CHECKPOINT_INVALID",
  COMPLETION_GATE_BLOCKED: "ASSESSMENT_COMPLETION_GATE_BLOCKED",
  FINAL_REPORT_INVALID: "ASSESSMENT_FINAL_REPORT_INVALID",
  FINAL_REPORT_ALREADY_CREATED: "ASSESSMENT_FINAL_REPORT_ALREADY_CREATED",
  PROVENANCE_INTEGRITY_MISMATCH: "ASSESSMENT_PROVENANCE_INTEGRITY_MISMATCH",
  PROVENANCE_NOT_FOUND: "ASSESSMENT_PROVENANCE_NOT_FOUND",
  // Why: R2 removes `NO_PROGRESS_LIMIT_EXCEEDED` as an assessment blocker and Admin unlock,
  // so `ASSESSMENT_NO_PROGRESS_LIMIT_REACHED` is no longer a domain error code.
  // How: Removed `NO_PROGRESS_LIMIT_REACHED` from this canonical error-code map.
  // Invariants: Hard budget exhaustion continues to use `BUDGET_EXHAUSTED`.
  BUDGET_EXHAUSTED: "ASSESSMENT_BUDGET_EXHAUSTED",
} as const;
export type AssessmentDomainErrorCode =
  (typeof ASSESSMENT_DOMAIN_ERROR_CODES)[keyof typeof ASSESSMENT_DOMAIN_ERROR_CODES];

/** Outbox/queue command that starts (or resumes) the one Root run of an assessment. */
export const ASSESSMENT_ROOT_COMMAND_TYPES = {
  ROOT_REQUESTED: "command.assessment.root.requested.v1",
} as const;
export type AssessmentRootCommandType =
  (typeof ASSESSMENT_ROOT_COMMAND_TYPES)[keyof typeof ASSESSMENT_ROOT_COMMAND_TYPES];

/** Deterministic, no-model repository discovery requested before customer audit selection. */
export const ASSESSMENT_DISCOVERY_COMMAND_TYPES = {
  DISCOVERY_REQUESTED: "command.assessment.discovery.requested.v1",
} as const;
export type AssessmentDiscoveryCommandType =
  (typeof ASSESSMENT_DISCOVERY_COMMAND_TYPES)[keyof typeof ASSESSMENT_DISCOVERY_COMMAND_TYPES];

/** Customer-safe activity label keys written by the domain boundary. */
export const ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS = {
  FACT_ACCEPTED: "assessment.activity.factAccepted",
  RULE_INVESTIGATION_STARTED: "assessment.activity.ruleInvestigationStarted",
  ROOT_STARTED: "assessment.activity.rootStarted",
  TASK_STARTED: "assessment.activity.taskStarted",
  TASK_FINISHED: "assessment.activity.taskFinished",
  MODEL_STEP_COMPLETED: "assessment.activity.modelStepCompleted",
  REPOSITORY_INSPECTED: "assessment.activity.repositoryInspected",
} as const;
export type AssessmentDomainActivityLabelKey =
  (typeof ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS)[keyof typeof ASSESSMENT_DOMAIN_ACTIVITY_LABEL_KEYS];

export const ASSESSMENT_DOMAIN_LIMITS = {
  LEASE_SECONDS: 600,
  MAX_PATH_LENGTH: 1024,
  MAX_LINE_SPAN: 2000,
  MAX_COVERAGE_ITEMS: 1000,
  MAX_EVIDENCE_REFERENCES: 100,
  MAX_STATEMENT_LENGTH: 10000,
  /** Locations one search query may record; mirrored by the Python search tracer. */
  MAX_COVERAGE_MATCHES_PER_QUERY: 10,
} as const;

/** Bounds of the source excerpt read on demand from the pinned commit; nothing is stored. */
export const SOURCE_EXCERPT_LIMITS = {
  CONTEXT_LINES: 3,
  MAX_LINES: 60,
  MAX_LINE_LENGTH: 400,
} as const;

/** Audit event names for authority-bearing domain writes. */
export const ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES = {
  RUNTIME_ACTIVATED: "ASSESSMENT_RUNTIME_ACTIVATED",
  RULE_DECISION_ACCEPTED: "ASSESSMENT_RULE_DECISION_ACCEPTED",
  // The target event records server-revalidated lineage separately from Root acceptance.
  RULE_DECISION_REUSED: "ASSESSMENT_RULE_DECISION_REUSED",
  HUMAN_REQUEST_OPENED: "ASSESSMENT_HUMAN_REQUEST_OPENED",
  HUMAN_ANSWER_RECORDED: "ASSESSMENT_HUMAN_ANSWER_RECORDED",
  HUMAN_FACT_UNRESOLVABLE_REPORTED:
    "ASSESSMENT_HUMAN_FACT_UNRESOLVABLE_REPORTED",
  // Sensitive export bytes are released only after this canonical business
  // audit event persists with the owner, artifact and correlation boundary.
  RULE_AUDIT_EXPORT_DOWNLOADED: "ASSESSMENT_RULE_AUDIT_EXPORT_DOWNLOADED",
  // Admin runtime budget override is committed atomically with this canonical audit event.
  // Operator consent and delayed delivery are recorded in one transaction.
  CHECKPOINT_RETRY_OVERRIDE_AUTHORIZED: "ASSESSMENT_CHECKPOINT_RETRY_OVERRIDE_AUTHORIZED",
  BUDGET_OVERRIDE_AUTHORIZED: "ASSESSMENT_BUDGET_OVERRIDE_AUTHORIZED",
} as const;
export type AssessmentDomainAuditEventType =
  (typeof ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES)[keyof typeof ASSESSMENT_DOMAIN_AUDIT_EVENT_TYPES];

// Why: Provenance read/export failures must use the same audit reason across API paths.
// How: Preserve the already persisted reason values while giving consumers one contract source.
// Invariant: This refactor changes no historical audit payload or public API value.
export const ASSESSMENT_PROVENANCE_AUDIT_REASONS = {
  INTEGRITY_MISMATCH: "PROVENANCE_INTEGRITY_MISMATCH",
  ACCESS_DENIED_OR_NOT_FOUND: "ACCESS_DENIED_OR_NOT_FOUND",
} as const;

/** Control journal boundary of the single server-owned Root. */
export const ASSESSMENT_ROOT_BOUNDARY = "ASSESSMENT_ROOT" as const;

/** Largest page of canonical assessment events one customer read returns. */
export const ASSESSMENT_EVENTS_PAGE_LIMIT = 500;

/** Tracking change types indicating material change since latest usable result. */
export const TRACKING_CHANGE_TYPES = {
  REPORT_READY: "REPORT_READY",
  REASSESSMENT_REQUIRED: "REASSESSMENT_REQUIRED",
  OUTCOME_COMPLETED: "OUTCOME_COMPLETED",
} as const;
export type TrackingChangeType =
  (typeof TRACKING_CHANGE_TYPES)[keyof typeof TRACKING_CHANGE_TYPES];

/** Trust status of an assessed system/result. */
export const TRACKING_TRUST_STATUSES = {
  TRUSTED: "TRUSTED",
  STALE: "STALE",
  IN_PROGRESS: "IN_PROGRESS",
  BLOCKED: "BLOCKED",
  DATA_UNAVAILABLE: "DATA_UNAVAILABLE",
} as const;
export type TrackingTrustStatus =
  (typeof TRACKING_TRUST_STATUSES)[keyof typeof TRACKING_TRUST_STATUSES];

/** Freshness status of the assessed repository commit relative to authoritative sources. */
export const TRACKING_FRESHNESS_STATUSES = {
  CURRENT: "FRESHNESS_CURRENT",
  STALE: "FRESHNESS_STALE",
  UNKNOWN: "FRESHNESS_UNKNOWN",
} as const;
export type TrackingFreshnessStatus =
  (typeof TRACKING_FRESHNESS_STATUSES)[keyof typeof TRACKING_FRESHNESS_STATUSES];

/** Action reasons for actionable items requiring customer input. */
export const TRACKING_ACTION_REASONS = {
  HUMAN_FACT_REQUIRED: "HUMAN_FACT_REQUIRED",
  CLARIFICATION_REQUIRED: "CLARIFICATION_REQUIRED",
} as const;
export type TrackingActionReason =
  (typeof TRACKING_ACTION_REASONS)[keyof typeof TRACKING_ACTION_REASONS];

export const TRACKING_RULE_OUTCOMES = {
  COMPLIANT: "COMPLIANT",
  NON_COMPLIANT: "NON_COMPLIANT",
  NOT_APPLICABLE: "NOT_APPLICABLE",
  UNRESOLVED: "UNRESOLVED",
} as const;
export type TrackingRuleOutcome =
  (typeof TRACKING_RULE_OUTCOMES)[keyof typeof TRACKING_RULE_OUTCOMES];

/** Operational anomaly types for admin tracking. */
export const TRACKING_ANOMALY_TYPES = {
  EXECUTION_FAILED: "EXECUTION_FAILED",
  EXECUTION_PAUSED: "EXECUTION_PAUSED",
  EXECUTION_INTERRUPTED: "EXECUTION_INTERRUPTED",
  ABNORMAL_RUNTIME_DURATION: "ABNORMAL_RUNTIME_DURATION",
} as const;
export type TrackingAnomalyType =
  (typeof TRACKING_ANOMALY_TYPES)[keyof typeof TRACKING_ANOMALY_TYPES];

/** Untrusted projection reasons for admin tracking. */
export const TRACKING_UNTRUSTED_REASONS = {
  MISSING_PINS: "MISSING_PINS",
  SOURCE_SNAPSHOT_STALE: "SOURCE_SNAPSHOT_STALE",
  SOURCE_FRESHNESS_UNKNOWN: "SOURCE_FRESHNESS_UNKNOWN",
  RULE_SET_UNAVAILABLE: "RULE_SET_UNAVAILABLE",
  DECISIONS_INVALIDATED: "DECISIONS_INVALIDATED",
  EVIDENCE_INVALIDATED: "EVIDENCE_INVALIDATED",
  INCOMPLETE_COVERAGE: "INCOMPLETE_COVERAGE",
  DECISION_INCONSISTENCY: "DECISION_INCONSISTENCY",
} as const;
export type TrackingUntrustedReason =
  (typeof TRACKING_UNTRUSTED_REASONS)[keyof typeof TRACKING_UNTRUSTED_REASONS];

/** Customer-impacting platform failure or blocker reason for admin tracking. */
export const TRACKING_IMPACT_REASONS = {
  PLATFORM_FAILURE: "PLATFORM_FAILURE",
  BLOCKED_ON_INPUT: "BLOCKED_ON_INPUT",
  UNRESOLVABLE_FACT: "UNRESOLVABLE_FACT",
  RESOURCE_UNAVAILABLE: "RESOURCE_UNAVAILABLE",
} as const;
export type TrackingImpactReason =
  (typeof TRACKING_IMPACT_REASONS)[keyof typeof TRACKING_IMPACT_REASONS];

/** Advisory factual subjects used by the optional human-answer consistency helper. */
export const HUMAN_FACT_TOPICS = {
  SERIOUS_AI_INCIDENT: "SERIOUS_AI_INCIDENT",
  SENSITIVE_DATA_BREACH: "SENSITIVE_DATA_BREACH",
  FORMAL_SECURITY_LEVEL: "FORMAL_SECURITY_LEVEL",
} as const;
export type HumanFactTopic =
  (typeof HUMAN_FACT_TOPICS)[keyof typeof HUMAN_FACT_TOPICS];

/** Structured candidate interpretations; no value grants authority to create a fact. */
export const HUMAN_FACT_CLAIMS = {
  YES: "YES",
  NO: "NO",
  UNKNOWN: "UNKNOWN",
  LEVEL_1: "LEVEL_1",
  LEVEL_2: "LEVEL_2",
  LEVEL_3: "LEVEL_3",
  LEVEL_4: "LEVEL_4",
  AMBIGUOUS: "AMBIGUOUS",
} as const;
export type HumanFactClaim =
  (typeof HUMAN_FACT_CLAIMS)[keyof typeof HUMAN_FACT_CLAIMS];

/** Mechanical consistency results returned to the optional helper's caller. */
export const HUMAN_FACT_GUARD_FAILURES = {
  UNKNOWN_ANSWER_MUST_USE_DOES_NOT_KNOW:
    "UNKNOWN_ANSWER_MUST_USE_DOES_NOT_KNOW",
  AMBIGUOUS_HUMAN_ANSWER: "AMBIGUOUS_HUMAN_ANSWER",
  CONTRADICTS_PRIOR_HUMAN_FACT: "CONTRADICTS_PRIOR_HUMAN_FACT",
} as const;
export type HumanFactGuardFailure =
  (typeof HUMAN_FACT_GUARD_FAILURES)[keyof typeof HUMAN_FACT_GUARD_FAILURES];

/** Lifecycle of one immutable human fact proposal derived from a submitted answer. */
export const HUMAN_FACT_PROPOSAL_STATUSES = {
  pendingReview: "PENDING_REVIEW",
  accepted: "ACCEPTED",
} as const;
export type HumanFactProposalStatus =
  (typeof HUMAN_FACT_PROPOSAL_STATUSES)[keyof typeof HUMAN_FACT_PROPOSAL_STATUSES];
