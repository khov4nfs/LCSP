/** The decisions an administrator can take on a candidate; which ones apply depends on its status. */
export const CANDIDATE_ACTIONS_KINDS = {
  approve: "APPROVE",
  retry: "RETRY",
  dismiss: "DISMISS",
  promote: "PROMOTE",
} as const;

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
