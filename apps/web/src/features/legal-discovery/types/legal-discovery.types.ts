import type {
  LegalDiscoveryCandidateStatus,
  LegalDiscoverySource,
} from "@lcsp/contracts/legal-discovery";

/** The decisions an administrator can take on a candidate; which ones apply depends on its status. */
export const CANDIDATE_ACTIONS_KINDS = {
  approve: "APPROVE",
  retry: "RETRY",
  dismiss: "DISMISS",
  promote: "PROMOTE",
} as const;

/** How the backfill panel presents the run, derived from the job state. */
export const BACKFILL_PANEL_MODES = {
  notStarted: "PANEL_IDLE",
  running: "PANEL_ACTIVE",
  stalled: "PANEL_STALLED",
  stopped: "PANEL_PAUSED",
  finished: "PANEL_DONE",
} as const;

export type BackfillPanelMode =
  (typeof BACKFILL_PANEL_MODES)[keyof typeof BACKFILL_PANEL_MODES];

/** What an approval ended in, so the page can tell the administrator instead of silently refreshing a list. */
export const APPROVAL_OUTCOME_KINDS = {
  imported: "ADDED",
  failed: "NOT_ADDED",
} as const;

export type ApprovalOutcome =
  | { kind: typeof APPROVAL_OUTCOME_KINDS.imported }
  | { kind: typeof APPROVAL_OUTCOME_KINDS.failed };

export type CandidateActionKind =
  (typeof CANDIDATE_ACTIONS_KINDS)[keyof typeof CANDIDATE_ACTIONS_KINDS];

/** The page owns the query and the filter bar reports only selection changes. */
export type CandidateFiltersProps = {
  status: LegalDiscoveryCandidateStatus;
  source: LegalDiscoverySource | null;
  onStatusChange: (status: LegalDiscoveryCandidateStatus) => void;
  onSourceChange: (source: LegalDiscoverySource | null) => void;
  onReset: () => void;
};
