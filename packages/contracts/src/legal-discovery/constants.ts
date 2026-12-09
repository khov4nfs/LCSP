/** Official sources the discovery jobs watch. A third source is an additive entry here plus an adapter. */
export const LEGAL_DISCOVERY_SOURCES = {
  congBao: "CONG_BAO",
  vbpl: "VBPL",
} as const;
export type LegalDiscoverySource =
  (typeof LEGAL_DISCOVERY_SOURCES)[keyof typeof LEGAL_DISCOVERY_SOURCES];

/** Scheduled job kinds: find new documents, or re-check documents already in the library. */
export const LEGAL_DISCOVERY_JOB_KINDS = {
  discover: "DISCOVER",
  checkLibrary: "CHECK_LIBRARY",
} as const;
export type LegalDiscoveryJobKind =
  (typeof LEGAL_DISCOVERY_JOB_KINDS)[keyof typeof LEGAL_DISCOVERY_JOB_KINDS];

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

export const LEGAL_DISCOVERY_ERROR_CODES = {
  REQUEST_INVALID: "REQUEST_INVALID",
  CANDIDATE_NOT_FOUND: "CANDIDATE_NOT_FOUND",
  CANDIDATE_STATE_INVALID: "CANDIDATE_STATE_INVALID",
  ALERT_NOT_FOUND: "ALERT_NOT_FOUND",
  IMPORT_URL_REJECTED: "IMPORT_URL_REJECTED",
} as const;
export type LegalDiscoveryErrorCode =
  (typeof LEGAL_DISCOVERY_ERROR_CODES)[keyof typeof LEGAL_DISCOVERY_ERROR_CODES];
