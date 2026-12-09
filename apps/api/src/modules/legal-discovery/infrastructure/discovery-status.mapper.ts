import {
  LegalDiscoveryAlertReason as PrismaAlertReason,
  LegalDiscoveryAlertStatus as PrismaAlertStatus,
  LegalDiscoveryCandidateStatus as PrismaCandidateStatus,
  LegalDiscoveryJobKind as PrismaJobKind,
  LegalDiscoveryRunState as PrismaRunState,
  LegalDiscoverySource as PrismaSource,
} from "@prisma/client";
import {
  LEGAL_DISCOVERY_ALERT_REASONS,
  LEGAL_DISCOVERY_ALERT_STATUSES,
  LEGAL_DISCOVERY_CANDIDATE_STATUSES,
  LEGAL_DISCOVERY_JOB_KINDS,
  LEGAL_DISCOVERY_RUN_STATES,
  LEGAL_DISCOVERY_SOURCES,
  type LegalDiscoveryAlertReason,
  type LegalDiscoveryAlertStatus,
  type LegalDiscoveryCandidateStatus,
  type LegalDiscoveryJobKind,
  type LegalDiscoveryRunState,
  type LegalDiscoverySource,
} from "@lcsp/contracts/legal-discovery";

/**
 * Why: Contract values and Prisma enum members must meet only at this persistence boundary.
 * How: Exhaustive `satisfies Record` maps in both directions fail compilation when either value set grows.
 * Invariant: Values are one-to-one; an unknown value throws rather than falling back silently.
 */
const SOURCE_TO_PRISMA = {
  [LEGAL_DISCOVERY_SOURCES.congBao]: PrismaSource.CONG_BAO,
  [LEGAL_DISCOVERY_SOURCES.vbpl]: PrismaSource.VBPL,
} as const satisfies Record<LegalDiscoverySource, PrismaSource>;
const SOURCE_FROM_PRISMA = {
  [PrismaSource.CONG_BAO]: LEGAL_DISCOVERY_SOURCES.congBao,
  [PrismaSource.VBPL]: LEGAL_DISCOVERY_SOURCES.vbpl,
} as const satisfies Record<PrismaSource, LegalDiscoverySource>;

const JOB_KIND_TO_PRISMA = {
  [LEGAL_DISCOVERY_JOB_KINDS.discover]: PrismaJobKind.DISCOVER,
  [LEGAL_DISCOVERY_JOB_KINDS.checkLibrary]: PrismaJobKind.CHECK_LIBRARY,
  [LEGAL_DISCOVERY_JOB_KINDS.backfill]: PrismaJobKind.BACKFILL,
} as const satisfies Record<LegalDiscoveryJobKind, PrismaJobKind>;
const JOB_KIND_FROM_PRISMA = {
  [PrismaJobKind.DISCOVER]: LEGAL_DISCOVERY_JOB_KINDS.discover,
  [PrismaJobKind.CHECK_LIBRARY]: LEGAL_DISCOVERY_JOB_KINDS.checkLibrary,
  [PrismaJobKind.BACKFILL]: LEGAL_DISCOVERY_JOB_KINDS.backfill,
} as const satisfies Record<PrismaJobKind, LegalDiscoveryJobKind>;

const RUN_STATE_TO_PRISMA = {
  [LEGAL_DISCOVERY_RUN_STATES.running]: PrismaRunState.RUNNING,
  [LEGAL_DISCOVERY_RUN_STATES.stopped]: PrismaRunState.STOPPED,
  [LEGAL_DISCOVERY_RUN_STATES.finished]: PrismaRunState.FINISHED,
} as const satisfies Record<LegalDiscoveryRunState, PrismaRunState>;
const RUN_STATE_FROM_PRISMA = {
  [PrismaRunState.RUNNING]: LEGAL_DISCOVERY_RUN_STATES.running,
  [PrismaRunState.STOPPED]: LEGAL_DISCOVERY_RUN_STATES.stopped,
  [PrismaRunState.FINISHED]: LEGAL_DISCOVERY_RUN_STATES.finished,
} as const satisfies Record<PrismaRunState, LegalDiscoveryRunState>;

const CANDIDATE_STATUS_TO_PRISMA = {
  [LEGAL_DISCOVERY_CANDIDATE_STATUSES.pendingReview]:
    PrismaCandidateStatus.PENDING_REVIEW,
  [LEGAL_DISCOVERY_CANDIDATE_STATUSES.filteredOut]:
    PrismaCandidateStatus.FILTERED_OUT,
  [LEGAL_DISCOVERY_CANDIDATE_STATUSES.approved]: PrismaCandidateStatus.APPROVED,
  [LEGAL_DISCOVERY_CANDIDATE_STATUSES.imported]: PrismaCandidateStatus.IMPORTED,
  [LEGAL_DISCOVERY_CANDIDATE_STATUSES.importFailed]:
    PrismaCandidateStatus.IMPORT_FAILED,
  [LEGAL_DISCOVERY_CANDIDATE_STATUSES.dismissed]:
    PrismaCandidateStatus.DISMISSED,
} as const satisfies Record<
  LegalDiscoveryCandidateStatus,
  PrismaCandidateStatus
>;
const CANDIDATE_STATUS_FROM_PRISMA = {
  [PrismaCandidateStatus.PENDING_REVIEW]:
    LEGAL_DISCOVERY_CANDIDATE_STATUSES.pendingReview,
  [PrismaCandidateStatus.FILTERED_OUT]:
    LEGAL_DISCOVERY_CANDIDATE_STATUSES.filteredOut,
  [PrismaCandidateStatus.APPROVED]: LEGAL_DISCOVERY_CANDIDATE_STATUSES.approved,
  [PrismaCandidateStatus.IMPORTED]: LEGAL_DISCOVERY_CANDIDATE_STATUSES.imported,
  [PrismaCandidateStatus.IMPORT_FAILED]:
    LEGAL_DISCOVERY_CANDIDATE_STATUSES.importFailed,
  [PrismaCandidateStatus.DISMISSED]:
    LEGAL_DISCOVERY_CANDIDATE_STATUSES.dismissed,
} as const satisfies Record<
  PrismaCandidateStatus,
  LegalDiscoveryCandidateStatus
>;

const ALERT_STATUS_TO_PRISMA = {
  [LEGAL_DISCOVERY_ALERT_STATUSES.open]: PrismaAlertStatus.OPEN,
  [LEGAL_DISCOVERY_ALERT_STATUSES.acknowledged]: PrismaAlertStatus.ACKNOWLEDGED,
} as const satisfies Record<LegalDiscoveryAlertStatus, PrismaAlertStatus>;
const ALERT_STATUS_FROM_PRISMA = {
  [PrismaAlertStatus.OPEN]: LEGAL_DISCOVERY_ALERT_STATUSES.open,
  [PrismaAlertStatus.ACKNOWLEDGED]: LEGAL_DISCOVERY_ALERT_STATUSES.acknowledged,
} as const satisfies Record<PrismaAlertStatus, LegalDiscoveryAlertStatus>;

const ALERT_REASON_TO_PRISMA = {
  [LEGAL_DISCOVERY_ALERT_REASONS.effectStatusChanged]:
    PrismaAlertReason.EFFECT_STATUS_CHANGED,
  [LEGAL_DISCOVERY_ALERT_REASONS.contentChanged]:
    PrismaAlertReason.CONTENT_CHANGED,
} as const satisfies Record<LegalDiscoveryAlertReason, PrismaAlertReason>;
const ALERT_REASON_FROM_PRISMA = {
  [PrismaAlertReason.EFFECT_STATUS_CHANGED]:
    LEGAL_DISCOVERY_ALERT_REASONS.effectStatusChanged,
  [PrismaAlertReason.CONTENT_CHANGED]:
    LEGAL_DISCOVERY_ALERT_REASONS.contentChanged,
} as const satisfies Record<PrismaAlertReason, LegalDiscoveryAlertReason>;

function lookup<K extends string, V>(
  table: Readonly<Record<K, V>>,
  key: K,
  label: string,
): V {
  const value = table[key];
  if (value === undefined) throw new Error(`Unsupported ${label}: ${key}`);
  return value;
}

export const toPrismaSource = (value: LegalDiscoverySource) =>
  lookup(SOURCE_TO_PRISMA, value, "discovery source");
export const fromPrismaSource = (value: PrismaSource) =>
  lookup(SOURCE_FROM_PRISMA, value, "Prisma discovery source");
export const toPrismaJobKind = (value: LegalDiscoveryJobKind) =>
  lookup(JOB_KIND_TO_PRISMA, value, "discovery job kind");
export const fromPrismaJobKind = (value: PrismaJobKind) =>
  lookup(JOB_KIND_FROM_PRISMA, value, "Prisma discovery job kind");
export const toPrismaRunState = (value: LegalDiscoveryRunState) =>
  lookup(RUN_STATE_TO_PRISMA, value, "discovery run state");
export const fromPrismaRunState = (value: PrismaRunState) =>
  lookup(RUN_STATE_FROM_PRISMA, value, "Prisma discovery run state");
export const toPrismaCandidateStatus = (value: LegalDiscoveryCandidateStatus) =>
  lookup(CANDIDATE_STATUS_TO_PRISMA, value, "candidate status");
export const fromPrismaCandidateStatus = (value: PrismaCandidateStatus) =>
  lookup(CANDIDATE_STATUS_FROM_PRISMA, value, "Prisma candidate status");
export const toPrismaAlertStatus = (value: LegalDiscoveryAlertStatus) =>
  lookup(ALERT_STATUS_TO_PRISMA, value, "alert status");
export const fromPrismaAlertStatus = (value: PrismaAlertStatus) =>
  lookup(ALERT_STATUS_FROM_PRISMA, value, "Prisma alert status");
export const toPrismaAlertReason = (value: LegalDiscoveryAlertReason) =>
  lookup(ALERT_REASON_TO_PRISMA, value, "alert reason");
export const fromPrismaAlertReason = (value: PrismaAlertReason) =>
  lookup(ALERT_REASON_FROM_PRISMA, value, "Prisma alert reason");
