/** The decisions an administrator can take on a candidate; which ones apply depends on its status. */
export const CANDIDATE_ACTIONS_KINDS = {
  approve: "APPROVE",
  retry: "RETRY",
  dismiss: "DISMISS",
  promote: "PROMOTE",
} as const;

export type CandidateActionKind =
  (typeof CANDIDATE_ACTIONS_KINDS)[keyof typeof CANDIDATE_ACTIONS_KINDS];
