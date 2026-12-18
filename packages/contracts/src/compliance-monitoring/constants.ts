/**
 * What a monitor does when it observes a material change: only tell the owner, wait for an explicit approval, or
 * start the reassessment itself (only with recorded consent and a budget).
 */
export const COMPLIANCE_EXECUTION_POLICIES = {
  NOTIFY_ONLY: "NOTIFY_ONLY",
  REQUIRE_APPROVAL: "REQUIRE_APPROVAL",
  AUTO_REASSESS: "AUTO_REASSESS",
} as const;
export type ComplianceExecutionPolicy =
  (typeof COMPLIANCE_EXECUTION_POLICIES)[keyof typeof COMPLIANCE_EXECUTION_POLICIES];

/**
 * How current an assessment is relative to what the monitor has observed. `CURRENT` means "no material change
 * observed within the monitored scope", never "compliant".
 */
export const COMPLIANCE_FRESHNESS_STATUSES = {
  CURRENT: "CURRENT",
  CODE_OUTDATED: "CODE_OUTDATED",
  LAW_OUTDATED: "LAW_OUTDATED",
  CONTEXT_EXPIRED: "CONTEXT_EXPIRED",
  REVIEW_REQUIRED: "REVIEW_REQUIRED",
  REASSESSMENT_RUNNING: "REASSESSMENT_RUNNING",
  MONITORING_UNAVAILABLE: "MONITORING_UNAVAILABLE",
} as const;
export type ComplianceFreshnessStatus =
  (typeof COMPLIANCE_FRESHNESS_STATUSES)[keyof typeof COMPLIANCE_FRESHNESS_STATUSES];

/** Reasons carried next to a freshness status; every active dimension is listed. */
export const COMPLIANCE_FRESHNESS_REASONS = {
  NO_MATERIAL_CHANGE_OBSERVED: "NO_MATERIAL_CHANGE_OBSERVED",
  REPOSITORY_CODE_CHANGED: "REPOSITORY_CODE_CHANGED",
  LEGAL_RULES_CHANGED: "LEGAL_RULES_CHANGED",
  LEGAL_STATE_UNKNOWN: "LEGAL_STATE_UNKNOWN",
  // Older audits without stored manifests cannot establish date-driven applicability.
  LEGAL_BASELINE_UNVERIFIABLE: "LEGAL_BASELINE_UNVERIFIABLE",
  PLAN_REQUIRES_REVIEW: "PLAN_REQUIRES_REVIEW",
  REASSESSMENT_IN_PROGRESS: "REASSESSMENT_IN_PROGRESS",
  REPOSITORY_ACCESS_LOST: "REPOSITORY_ACCESS_LOST",
  BRANCH_DELETED: "BRANCH_DELETED",
  MONITOR_CIRCUIT_OPEN: "MONITOR_CIRCUIT_OPEN",
  MONITOR_BUDGET_EXHAUSTED: "MONITOR_BUDGET_EXHAUSTED",
  BASELINE_INELIGIBLE: "BASELINE_INELIGIBLE",
} as const;
export type ComplianceFreshnessReason =
  (typeof COMPLIANCE_FRESHNESS_REASONS)[keyof typeof COMPLIANCE_FRESHNESS_REASONS];

/** What kind of observed change an event records. `BUSINESS_FACT_EXPIRED` is reserved: nothing produces it yet. */
export const COMPLIANCE_CHANGE_EVENT_KINDS = {
  REPOSITORY_VERSION_CHANGED: "REPOSITORY_VERSION_CHANGED",
  LEGAL_RULE_SET_ACTIVATED: "LEGAL_RULE_SET_ACTIVATED",
  LEGAL_EFFECT_BECAME_APPLICABLE: "LEGAL_EFFECT_BECAME_APPLICABLE",
  BUSINESS_FACT_EXPIRED: "BUSINESS_FACT_EXPIRED",
  COMPLIANCE_REASSESSMENT_REQUESTED: "COMPLIANCE_REASSESSMENT_REQUESTED",
} as const;
export type ComplianceChangeEventKind =
  (typeof COMPLIANCE_CHANGE_EVENT_KINDS)[keyof typeof COMPLIANCE_CHANGE_EVENT_KINDS];

/** Lifecycle of one change event, from coalescing of a burst of changes to a settled outcome. */
export const COMPLIANCE_CHANGE_EVENT_STATES = {
  COALESCING: "COALESCING",
  READY: "READY",
  PLANNED: "PLANNED",
  AWAITING_APPROVAL: "AWAITING_APPROVAL",
  EXECUTING: "EXECUTING",
  COMPLETED: "COMPLETED",
  DISMISSED: "DISMISSED",
  SUPERSEDED: "SUPERSEDED",
  FAILED: "FAILED",
} as const;
export type ComplianceChangeEventState =
  (typeof COMPLIANCE_CHANGE_EVENT_STATES)[keyof typeof COMPLIANCE_CHANGE_EVENT_STATES];

/** Why a monitor stopped observing. A user pause is the only reason the user lifts without fixing something. */
export const COMPLIANCE_MONITOR_PAUSE_REASONS = {
  USER: "USER",
  REPOSITORY_ACCESS_LOST: "REPOSITORY_ACCESS_LOST",
  BRANCH_DELETED: "BRANCH_DELETED",
  BUDGET_EXHAUSTED: "BUDGET_EXHAUSTED",
  CIRCUIT_OPEN: "CIRCUIT_OPEN",
  BASELINE_INELIGIBLE: "BASELINE_INELIGIBLE",
} as const;
export type ComplianceMonitorPauseReason =
  (typeof COMPLIANCE_MONITOR_PAUSE_REASONS)[keyof typeof COMPLIANCE_MONITOR_PAUSE_REASONS];

/** Observation state of one monitored repository. */
export const COMPLIANCE_MONITOR_REPOSITORY_STATES = {
  ACTIVE: "ACTIVE",
  PAUSED: "PAUSED",
  ACCESS_LOST: "ACCESS_LOST",
  BRANCH_DELETED: "BRANCH_DELETED",
} as const;
export type ComplianceMonitorRepositoryState =
  (typeof COMPLIANCE_MONITOR_REPOSITORY_STATES)[keyof typeof COMPLIANCE_MONITOR_REPOSITORY_STATES];

/** Status of one monitor-started reassessment run (the monthly budget ledger). */
export const COMPLIANCE_MONITOR_RUN_STATUSES = {
  RUNNING: "RUNNING",
  COMPLETED: "COMPLETED",
  FAILED: "FAILED",
  CANCELLED: "CANCELLED",
} as const;
export type ComplianceMonitorRunStatus =
  (typeof COMPLIANCE_MONITOR_RUN_STATUSES)[keyof typeof COMPLIANCE_MONITOR_RUN_STATUSES];

/** Outcome recorded for a GitHub webhook delivery id (hint-only ingress). */
export const GITHUB_WEBHOOK_DELIVERY_OUTCOMES = {
  ACCEPTED: "ACCEPTED",
  DUPLICATE: "DUPLICATE",
  IGNORED: "IGNORED",
} as const;
export type GithubWebhookDeliveryOutcome =
  (typeof GITHUB_WEBHOOK_DELIVERY_OUTCOMES)[keyof typeof GITHUB_WEBHOOK_DELIVERY_OUTCOMES];

/** Error codes of the monitoring API; values are prefixed so they never collide with other modules. */
export const COMPLIANCE_MONITORING_ERROR_CODES = {
  MONITOR_NOT_FOUND: "COMPLIANCE_MONITORING_MONITOR_NOT_FOUND",
  BASELINE_NOT_ELIGIBLE: "COMPLIANCE_MONITORING_BASELINE_NOT_ELIGIBLE",
  REPOSITORY_NOT_IN_BASELINE:
    "COMPLIANCE_MONITORING_REPOSITORY_NOT_IN_BASELINE",
  BRANCH_REQUIRED: "COMPLIANCE_MONITORING_BRANCH_REQUIRED",
  AUTO_REASSESS_NOT_CONSENTED:
    "COMPLIANCE_MONITORING_AUTO_REASSESS_NOT_CONSENTED",
  BUDGET_POLICY_REQUIRED: "COMPLIANCE_MONITORING_BUDGET_POLICY_REQUIRED",
  MONITOR_ALREADY_EXISTS: "COMPLIANCE_MONITORING_MONITOR_ALREADY_EXISTS",
  MONITOR_STALE: "COMPLIANCE_MONITORING_MONITOR_STALE",
  REQUEST_INVALID: "COMPLIANCE_MONITORING_REQUEST_INVALID",
  MONITOR_PAUSED: "COMPLIANCE_MONITORING_MONITOR_PAUSED",
  EVENT_NOT_FOUND: "COMPLIANCE_MONITORING_EVENT_NOT_FOUND",
  EVENT_NOT_APPROVABLE: "COMPLIANCE_MONITORING_EVENT_NOT_APPROVABLE",
  WEBHOOK_SIGNATURE_INVALID: "COMPLIANCE_MONITORING_WEBHOOK_SIGNATURE_INVALID",
  WEBHOOK_REPLAY: "COMPLIANCE_MONITORING_WEBHOOK_REPLAY",
  RATE_LIMITED: "COMPLIANCE_MONITORING_RATE_LIMITED",
} as const;
export type ComplianceMonitoringErrorCode =
  (typeof COMPLIANCE_MONITORING_ERROR_CODES)[keyof typeof COMPLIANCE_MONITORING_ERROR_CODES];

/** PBAC actions of the monitoring API. Customers hold `manage` for their own monitors only (tenant-scoped). */
export const COMPLIANCE_MONITORING_ACTIONS = {
  manage: "compliance-monitoring:manage",
} as const;
export type ComplianceMonitoringAction =
  (typeof COMPLIANCE_MONITORING_ACTIONS)[keyof typeof COMPLIANCE_MONITORING_ACTIONS];

/** Defaults and bounds shared by the API and its callers. */
export const COMPLIANCE_MONITORING_LIMITS = {
  defaultPageSize: 50,
  maxPageSize: 100,
  maxBranchLength: 255,
  maxRepositoryKeyLength: 128,
} as const;
