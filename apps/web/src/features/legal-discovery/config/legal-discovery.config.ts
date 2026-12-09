import {
  LEGAL_DISCOVERY_ALERT_REASONS,
  LEGAL_DISCOVERY_EFFECT_STATES,
  LEGAL_DISCOVERY_CANDIDATE_STATUSES as STATUS,
  LEGAL_DISCOVERY_JOB_KINDS,
  LEGAL_DISCOVERY_REFERENCE_REASON,
  LEGAL_DISCOVERY_SOURCES,
  type LegalDiscoveryAlertReason,
  type LegalDiscoveryCandidateStatus,
  type LegalDiscoveryEffectState,
  type LegalDiscoveryJobKind,
  type LegalDiscoverySource,
} from "@lcsp/contracts/legal-discovery";
import type { MessageKey } from "@lcsp/i18n";

import {
  STATUS_BADGE_TONES,
  type StatusBadgeTone,
} from "@/components/atoms/status-badge";

import { CANDIDATE_ACTIONS_KINDS, type CandidateActionKind } from "../types/legal-discovery.types";

/** The two views of the page: new laws awaiting a decision, and library documents needing an update. */
export const LEGAL_DISCOVERY_TABS = {
  candidates: "CANDIDATES",
  alerts: "ALERTS",
} as const;

/** Sources an administrator can filter the candidate list by, in display order. */
export const LEGAL_DISCOVERY_FILTER_SOURCES: readonly LegalDiscoverySource[] = [
  LEGAL_DISCOVERY_SOURCES.congBao,
  LEGAL_DISCOVERY_SOURCES.vbpl,
];

/** A backfill that is RUNNING with no recorded progress for this long has lost its worker or command. */
export const BACKFILL_STALL_AFTER_MS = 30 * 60_000;
/** Number of VBPL sitemap files the backfill reads, for the "part N of M" line. */
export const BACKFILL_FILE_COUNT = 4;

/** Review statuses an administrator can filter by, in display order. */
export const LEGAL_DISCOVERY_FILTER_STATUSES: readonly LegalDiscoveryCandidateStatus[] = [
  STATUS.pendingReview,
  STATUS.filteredOut,
  STATUS.approved,
  STATUS.importFailed,
  STATUS.imported,
  STATUS.dismissed,
];

/** An import still marked in progress after this long has died; the administrator may retry or dismiss it. */
export const STALE_IMPORT_AFTER_MS = 15 * 60_000;

export const LEGAL_DISCOVERY_DEFAULT_FILTER = STATUS.pendingReview;

export const CANDIDATE_STATUS_MESSAGE_KEYS: Record<LegalDiscoveryCandidateStatus, MessageKey> = {
  [STATUS.pendingReview]: "pages.legalDiscovery.statuses.PENDING_REVIEW",
  [STATUS.filteredOut]: "pages.legalDiscovery.statuses.FILTERED_OUT",
  [STATUS.approved]: "pages.legalDiscovery.statuses.APPROVED",
  [STATUS.imported]: "pages.legalDiscovery.statuses.IMPORTED",
  [STATUS.importFailed]: "pages.legalDiscovery.statuses.IMPORT_FAILED",
  [STATUS.dismissed]: "pages.legalDiscovery.statuses.DISMISSED",
};

export const CANDIDATE_STATUS_TONES: Record<LegalDiscoveryCandidateStatus, StatusBadgeTone> = {
  [STATUS.pendingReview]: STATUS_BADGE_TONES.info,
  [STATUS.filteredOut]: STATUS_BADGE_TONES.muted,
  [STATUS.approved]: STATUS_BADGE_TONES.info,
  [STATUS.imported]: STATUS_BADGE_TONES.success,
  [STATUS.importFailed]: STATUS_BADGE_TONES.danger,
  [STATUS.dismissed]: STATUS_BADGE_TONES.muted,
};

/** Which decisions each review status offers; a decided candidate offers none. */
export const CANDIDATE_ACTIONS: Record<LegalDiscoveryCandidateStatus, readonly CandidateActionKind[]> = {
  [STATUS.pendingReview]: [CANDIDATE_ACTIONS_KINDS.approve, CANDIDATE_ACTIONS_KINDS.dismiss],
  [STATUS.filteredOut]: [CANDIDATE_ACTIONS_KINDS.promote, CANDIDATE_ACTIONS_KINDS.dismiss],
  [STATUS.importFailed]: [CANDIDATE_ACTIONS_KINDS.retry, CANDIDATE_ACTIONS_KINDS.dismiss],
  [STATUS.approved]: [],
  [STATUS.imported]: [],
  [STATUS.dismissed]: [],
};

export const ALERT_REASON_MESSAGE_KEYS: Record<LegalDiscoveryAlertReason, MessageKey> = {
  [LEGAL_DISCOVERY_ALERT_REASONS.effectStatusChanged]: "pages.legalDiscovery.alertReasons.EFFECT_STATUS_CHANGED",
  [LEGAL_DISCOVERY_ALERT_REASONS.contentChanged]: "pages.legalDiscovery.alertReasons.CONTENT_CHANGED",
};

/** Legal-effect states an alert can name, mapped to plain-language labels. */
export const EFFECT_STATE_MESSAGE_KEYS: Record<LegalDiscoveryEffectState, MessageKey> = {
  [LEGAL_DISCOVERY_EFFECT_STATES.inForce]: "pages.legalDiscovery.effectStates.IN_FORCE",
  [LEGAL_DISCOVERY_EFFECT_STATES.partlyExpired]: "pages.legalDiscovery.effectStates.PARTLY_EXPIRED",
  [LEGAL_DISCOVERY_EFFECT_STATES.notYetInForce]: "pages.legalDiscovery.effectStates.NOT_YET_IN_FORCE",
  [LEGAL_DISCOVERY_EFFECT_STATES.suspended]: "pages.legalDiscovery.effectStates.SUSPENDED",
  [LEGAL_DISCOVERY_EFFECT_STATES.expired]: "pages.legalDiscovery.effectStates.EXPIRED",
  [LEGAL_DISCOVERY_EFFECT_STATES.noLongerApplicable]: "pages.legalDiscovery.effectStates.NO_LONGER_APPLICABLE",
};

export const SOURCE_MESSAGE_KEYS: Record<LegalDiscoverySource, MessageKey> = {
  [LEGAL_DISCOVERY_SOURCES.congBao]: "pages.legalDiscovery.sources.CONG_BAO",
  [LEGAL_DISCOVERY_SOURCES.vbpl]: "pages.legalDiscovery.sources.VBPL",
};

export const JOB_KIND_MESSAGE_KEYS: Record<LegalDiscoveryJobKind, MessageKey> = {
  [LEGAL_DISCOVERY_JOB_KINDS.discover]: "pages.legalDiscovery.jobKinds.DISCOVER",
  [LEGAL_DISCOVERY_JOB_KINDS.checkLibrary]: "pages.legalDiscovery.jobKinds.CHECK_LIBRARY",
  [LEGAL_DISCOVERY_JOB_KINDS.backfill]: "pages.legalDiscovery.jobKinds.BACKFILL",
};

/** Topic groups the relevance filter reports, mapped to localized names; anything else shows a generic topic. */
export const MATCHED_REASON_MESSAGE_KEYS: Readonly<Record<string, MessageKey>> = {
  technology: "pages.legalDiscovery.matchedReasons.technology",
  artificial_intelligence: "pages.legalDiscovery.matchedReasons.artificial_intelligence",
  data_protection: "pages.legalDiscovery.matchedReasons.data_protection",
  cybersecurity: "pages.legalDiscovery.matchedReasons.cybersecurity",
  electronic_transactions: "pages.legalDiscovery.matchedReasons.electronic_transactions",
  "issuing-body": "pages.legalDiscovery.matchedReasons.issuing-body",
  [LEGAL_DISCOVERY_REFERENCE_REASON]: "pages.legalDiscovery.matchedReasons.referenced-by-library",
};
export const MATCHED_REASON_FALLBACK_KEY: MessageKey = "pages.legalDiscovery.matchedReasons.other";

/** Import rejections and job failures the worker or API can report, mapped to plain-language copy. */
export const FAILURE_CODE_MESSAGE_KEYS: Readonly<Record<string, MessageKey>> = {
  HOST_IS_ADDRESS: "pages.legalDiscovery.failureCodes.HOST_IS_ADDRESS",
  INVALID_URL: "pages.legalDiscovery.failureCodes.INVALID_URL",
  SCHEME_NOT_HTTPS: "pages.legalDiscovery.failureCodes.SCHEME_NOT_HTTPS",
  CREDENTIALS_IN_URL: "pages.legalDiscovery.failureCodes.CREDENTIALS_IN_URL",
  PORT_NOT_ALLOWED: "pages.legalDiscovery.failureCodes.PORT_NOT_ALLOWED",
  HOST_NOT_RESOLVABLE: "pages.legalDiscovery.failureCodes.HOST_NOT_RESOLVABLE",
  ADDRESS_NOT_PUBLIC: "pages.legalDiscovery.failureCodes.ADDRESS_NOT_PUBLIC",
  TOO_MANY_REDIRECTS: "pages.legalDiscovery.failureCodes.TOO_MANY_REDIRECTS",
  REDIRECT_REJECTED: "pages.legalDiscovery.failureCodes.REDIRECT_REJECTED",
  RESPONSE_NOT_OK: "pages.legalDiscovery.failureCodes.RESPONSE_NOT_OK",
  CONTENT_TYPE_NOT_ALLOWED: "pages.legalDiscovery.failureCodes.CONTENT_TYPE_NOT_ALLOWED",
  RESPONSE_TOO_LARGE: "pages.legalDiscovery.failureCodes.RESPONSE_TOO_LARGE",
  RESPONSE_EMPTY: "pages.legalDiscovery.failureCodes.RESPONSE_EMPTY",
  TIMED_OUT: "pages.legalDiscovery.failureCodes.TIMED_OUT",
  CONNECTION_FAILED: "pages.legalDiscovery.failureCodes.CONNECTION_FAILED",
  SOURCE_UNAVAILABLE: "pages.legalDiscovery.failureCodes.SOURCE_UNAVAILABLE",
  RSS_PARSE_FAILED: "pages.legalDiscovery.failureCodes.RSS_PARSE_FAILED",
  HOST_NOT_ALLOWED: "pages.legalDiscovery.failureCodes.HOST_NOT_ALLOWED",
  SCHEME_NOT_ALLOWED: "pages.legalDiscovery.failureCodes.SCHEME_NOT_ALLOWED",
  REDIRECT_NOT_ALLOWED: "pages.legalDiscovery.failureCodes.REDIRECT_NOT_ALLOWED",
  VBPL_RESPONSE_INVALID: "pages.legalDiscovery.failureCodes.VBPL_RESPONSE_INVALID",
  VBPL_EFFECT_STATUS_MISSING: "pages.legalDiscovery.failureCodes.VBPL_EFFECT_STATUS_MISSING",
  IMPORT_FAILED: "pages.legalDiscovery.failureCodes.IMPORT_FAILED",
  LEGAL_SOURCE_DOCUMENT_LIMIT_REACHED: "pages.legalDiscovery.failureCodes.LEGAL_SOURCE_DOCUMENT_LIMIT_REACHED",
  SOURCE_RESPONSE_INVALID: "pages.legalDiscovery.failureCodes.SOURCE_RESPONSE_INVALID",
  BACKFILL_TOO_MANY_FAILURES: "pages.legalDiscovery.failureCodes.BACKFILL_TOO_MANY_FAILURES",
  BACKFILL_CURSOR_INVALID: "pages.legalDiscovery.failureCodes.BACKFILL_CURSOR_INVALID",
  SITEMAP_SHAPE_CHANGED: "pages.legalDiscovery.failureCodes.SITEMAP_SHAPE_CHANGED",
  API_REJECTED: "pages.legalDiscovery.failureCodes.API_REJECTED",
  API_UNAVAILABLE: "pages.legalDiscovery.failureCodes.API_UNAVAILABLE",
  RSS_SHAPE_CHANGED: "pages.legalDiscovery.failureCodes.RSS_SHAPE_CHANGED",
};
export const FAILURE_CODE_FALLBACK_KEY: MessageKey = "pages.legalDiscovery.failureCodes.other";
