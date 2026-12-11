/** Official sources the discovery jobs watch. A third source is an additive entry here plus an adapter. */
export const LEGAL_DISCOVERY_SOURCES = {
  congBao: "CONG_BAO",
  vbpl: "VBPL",
} as const;
export type LegalDiscoverySource =
  (typeof LEGAL_DISCOVERY_SOURCES)[keyof typeof LEGAL_DISCOVERY_SOURCES];

/**
 * Job kinds: find new documents, re-check documents already in the library, or (administrator-started, never
 * scheduled) scan a source's whole document list once to offer the existing laws.
 */
export const LEGAL_DISCOVERY_JOB_KINDS = {
  discover: "DISCOVER",
  checkLibrary: "CHECK_LIBRARY",
  backfill: "BACKFILL",
} as const;
export type LegalDiscoveryJobKind =
  (typeof LEGAL_DISCOVERY_JOB_KINDS)[keyof typeof LEGAL_DISCOVERY_JOB_KINDS];

/** Whether an administrator-started backfill is currently being chained, was stopped (also by a failure) or reached its end. */
export const LEGAL_DISCOVERY_RUN_STATES = {
  running: "RUNNING",
  stopped: "STOPPED",
  finished: "FINISHED",
} as const;
export type LegalDiscoveryRunState =
  (typeof LEGAL_DISCOVERY_RUN_STATES)[keyof typeof LEGAL_DISCOVERY_RUN_STATES];

/** Candidate review lifecycle. APPROVED is transient while the import runs. */
export const LEGAL_DISCOVERY_CANDIDATE_STATUSES = {
  pendingReview: "PENDING_REVIEW",
  filteredOut: "FILTERED_OUT",
  approved: "APPROVED",
  imported: "IMPORTED",
  importFailed: "IMPORT_FAILED",
  dismissed: "DISMISSED",
} as const;
export type LegalDiscoveryCandidateStatus =
  (typeof LEGAL_DISCOVERY_CANDIDATE_STATUSES)[keyof typeof LEGAL_DISCOVERY_CANDIDATE_STATUSES];

export const LEGAL_DISCOVERY_ALERT_STATUSES = {
  open: "OPEN",
  acknowledged: "ACKNOWLEDGED",
} as const;
export type LegalDiscoveryAlertStatus =
  (typeof LEGAL_DISCOVERY_ALERT_STATUSES)[keyof typeof LEGAL_DISCOVERY_ALERT_STATUSES];

export const LEGAL_DISCOVERY_ALERT_REASONS = {
  effectStatusChanged: "EFFECT_STATUS_CHANGED",
  contentChanged: "CONTENT_CHANGED",
} as const;
export type LegalDiscoveryAlertReason =
  (typeof LEGAL_DISCOVERY_ALERT_REASONS)[keyof typeof LEGAL_DISCOVERY_ALERT_REASONS];

/** Legal effect of a document as the discovery alerts compare it, whichever vocabulary the source or the library uses. */
export const LEGAL_DISCOVERY_EFFECT_STATES = {
  inForce: "IN_FORCE",
  partlyExpired: "PARTLY_EXPIRED",
  notYetInForce: "NOT_YET_IN_FORCE",
  suspended: "SUSPENDED",
  expired: "EXPIRED",
  noLongerApplicable: "NO_LONGER_APPLICABLE",
} as const;
export type LegalDiscoveryEffectState =
  (typeof LEGAL_DISCOVERY_EFFECT_STATES)[keyof typeof LEGAL_DISCOVERY_EFFECT_STATES];

/** Scheduler command published through the outbox and consumed by the Python discovery boundary. */
export const LEGAL_DISCOVERY_RUN_COMMAND = "cron.legal-discovery.run.v1";

/** Audit actor for writes the discovery worker makes without a human. */
export const LEGAL_DISCOVERY_SYSTEM_ACTOR = "legal-discovery";

/** Matched-reason code stored on a candidate that a library document cites but the library does not hold. */
export const LEGAL_DISCOVERY_REFERENCE_REASON = "referenced-by-library";

export const LEGAL_DISCOVERY_ERROR_CODES = {
  REQUEST_INVALID: "REQUEST_INVALID",
  CANDIDATE_NOT_FOUND: "CANDIDATE_NOT_FOUND",
  CANDIDATE_STATE_INVALID: "CANDIDATE_STATE_INVALID",
  ALERT_NOT_FOUND: "ALERT_NOT_FOUND",
  IMPORT_URL_REJECTED: "IMPORT_URL_REJECTED",
  BACKFILL_DISABLED: "BACKFILL_DISABLED",
  BACKFILL_ALREADY_RUNNING: "BACKFILL_ALREADY_RUNNING",
} as const;
export type LegalDiscoveryErrorCode =
  (typeof LEGAL_DISCOVERY_ERROR_CODES)[keyof typeof LEGAL_DISCOVERY_ERROR_CODES];

/** Outbox event that asks the API to email one administrator about newly reviewable candidates from one discovery run. */
export const LEGAL_DISCOVERY_OUTBOX_EVENT_TYPES = {
  newCandidatesEmail: "event.legal-discovery.new-candidates-email.v1",
} as const;
