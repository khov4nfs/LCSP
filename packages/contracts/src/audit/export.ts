export const AUDIT_EXPORT_STATUSES = {
  queued: "QUEUED",
  generating: "GENERATING",
  ready: "READY",
  failed: "FAILED",
} as const;

export type AuditExportStatus =
  (typeof AUDIT_EXPORT_STATUSES)[keyof typeof AUDIT_EXPORT_STATUSES];

export const AUDIT_ERROR_CODES = {
  exportNotFound: "AUDIT_EXPORT_NOT_FOUND",
  invalidQuery: "INVALID_AUDIT_QUERY",
  invalidDateRange: "INVALID_DATE_RANGE",
  dateRangeExceeded: "AUDIT_DATE_RANGE_EXCEEDED",
  downloadUrlInvalid: "AUDIT_DOWNLOAD_URL_INVALID",
} as const;

export const AUDIT_EVENT_TYPES = {
  exportGenerated: "AUDIT_EXPORT_GENERATED",
  // Signed downloads are recorded before bytes leave the API, without storing bearer tokens.
  exportDownloaded: "AUDIT_EXPORT_DOWNLOADED",
  sessionExported: "ASSESSMENT_SESSION_EXPORTED",
  // Source-level writers are retired. Keep the canonical event names for historical audit records.
  legalSourceCreated: "LEGAL_SOURCE_CREATED",
  legalSourceUpdated: "LEGAL_SOURCE_UPDATED",
  legalSourceDeleted: "LEGAL_SOURCE_DELETED",
  // Audit each library draft creation with the stable version-level event identity.
  legalSourceVersionCreated: "LEGAL_SOURCE_VERSION_CREATED",
  // A discard audit is keyed by the version resource after its row is removed.
  legalSourceVersionDiscarded: "LEGAL_SOURCE_VERSION_DISCARDED",
  // A confirm or reject decision on a derived legal relation changes legal effect and is always audited.
  legalSourceRelationReviewed: "LEGAL_SOURCE_RELATION_REVIEWED",
  // Finalising a draft applies auto-confirmed repeals without any administrator click, so the outcome is audited.
  legalSourceRelationEffectsApplied: "LEGAL_SOURCE_RELATION_EFFECTS_APPLIED",
  // Discovery persists scored candidates and raises alerts without a human; admin decisions are audited too.
  legalDiscoveryPageRecorded: "LEGAL_DISCOVERY_PAGE_RECORDED",
  legalDiscoveryAlertRaised: "LEGAL_DISCOVERY_ALERT_RAISED",
  legalDiscoveryCandidateApproved: "LEGAL_DISCOVERY_CANDIDATE_APPROVED",
  legalDiscoveryCandidateDismissed: "LEGAL_DISCOVERY_CANDIDATE_DISMISSED",
  legalDiscoveryCandidatePromoted: "LEGAL_DISCOVERY_CANDIDATE_PROMOTED",
  legalDiscoveryAlertAcknowledged: "LEGAL_DISCOVERY_ALERT_ACKNOWLEDGED",
  legalDiscoveryBackfillStarted: "LEGAL_DISCOVERY_BACKFILL_STARTED",
  legalDiscoveryBackfillStopped: "LEGAL_DISCOVERY_BACKFILL_STOPPED",
} as const;

/** Published audit export formats recorded in the audit ledger. */
export const AUDIT_EXPORT_KINDS = {
  sessionJson: "SESSION_JSON",
  // Dedicated structured export for customer/engineering review of agent activity,
  // timing, token consumption, inputs/outputs, and HITL Q&A without altering session.v1.
  agentLogJson: "AGENT_LOG_JSON",
} as const;
export type AuditExportKind =
  (typeof AUDIT_EXPORT_KINDS)[keyof typeof AUDIT_EXPORT_KINDS];
