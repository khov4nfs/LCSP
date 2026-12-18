import {
  COMPLIANCE_EXECUTION_POLICIES,
  COMPLIANCE_MONITORING_ERROR_CODES,
  type BudgetPolicy,
  type ComplianceExecutionPolicy,
  type ComplianceMonitorRepositorySelection,
  type ComplianceMonitoringErrorCode,
} from "@lcsp/contracts/compliance-monitoring";

/** What to do with the stored `autoReassessConsentedAt` when a policy change is saved. */
export const CONSENT_ACTIONS = {
  /** Record a fresh consent timestamp now. */
  STAMP: "STAMP",
  /** The policy is no longer automatic: forget the consent. */
  CLEAR: "CLEAR",
  /** Nothing changes: a standing consent already covers the unchanged automatic policy. */
  KEEP: "KEEP",
} as const;
export type ConsentAction =
  (typeof CONSENT_ACTIONS)[keyof typeof CONSENT_ACTIONS];

export type MonitorPolicyDecision =
  | { ok: true; consent: ConsentAction }
  | { ok: false; code: ComplianceMonitoringErrorCode };

/** One repository pinned by the baseline assessment, as far as monitoring needs to know it. */
export interface BaselineRepositoryPin {
  repositoryKey: string;
  connectionId: string;
  repositoryFullName: string;
  /** Commit the baseline was assessed at. */
  repositoryCommit: string;
  /** Branch the baseline snapshot was pinned from; null when it was pinned by commit or ref only. */
  snapshotBranch: string | null;
}

/** A repository the monitor will observe, resolved against the baseline pins. */
export interface MonitoredRepositoryPlan {
  repositoryKey: string;
  connectionId: string;
  repositoryFullName: string;
  branch: string;
  baselineCommit: string;
}

export type RepositorySelectionResult =
  | { ok: true; repositories: MonitoredRepositoryPlan[] }
  | { ok: false; code: ComplianceMonitoringErrorCode };

/**
 * Business purpose: Decide whether an execution policy may be saved, so a monitor can never start (and bill)
 * a reassessment on its own without the customer's explicit, recorded opt-in and a spending limit.
 * Business rules:
 * - Notify-only and approval-required policies need no consent and drop any earlier consent.
 * - Automatic reassessment needs an explicit `consentToAutoReassess: true` whenever the policy becomes automatic
 *   (a new monitor or a change from another policy), and whenever no standing consent exists.
 * - Automatic reassessment also needs a budget policy with a monthly credit cap.
 * - A client can never supply the consent timestamp; the caller stamps it from the returned action.
 * Execution flow:
 * 1. A non-automatic policy returns CLEAR immediately.
 * 2. For an automatic policy, work out whether consent must be (re)asserted and reject when it is missing.
 * 3. Reject when no budget policy is present; otherwise return STAMP (consent asserted) or KEEP (standing consent).
 * Failure cases:
 * - AUTO_REASSESS_NOT_CONSENTED and BUDGET_POLICY_REQUIRED (both reported by the API as 422).
 * Side effects:
 * - Pure decision; nothing is read or written.
 */
export function evaluateExecutionPolicy(input: {
  executionPolicy: ComplianceExecutionPolicy;
  /** The saved policy before this change; null when the monitor is being created. */
  previousExecutionPolicy: ComplianceExecutionPolicy | null;
  consentToAutoReassess: boolean | undefined;
  hasStandingConsent: boolean;
  budgetPolicy: BudgetPolicy | null;
}): MonitorPolicyDecision {
  if (input.executionPolicy !== COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS) {
    return { ok: true, consent: CONSENT_ACTIONS.CLEAR };
  }
  const consentRequired =
    input.previousExecutionPolicy !==
      COMPLIANCE_EXECUTION_POLICIES.AUTO_REASSESS || !input.hasStandingConsent;
  if (consentRequired && input.consentToAutoReassess !== true) {
    return {
      ok: false,
      code: COMPLIANCE_MONITORING_ERROR_CODES.AUTO_REASSESS_NOT_CONSENTED,
    };
  }
  if (input.budgetPolicy === null) {
    return {
      ok: false,
      code: COMPLIANCE_MONITORING_ERROR_CODES.BUDGET_POLICY_REQUIRED,
    };
  }
  return {
    ok: true,
    consent: consentRequired ? CONSENT_ACTIONS.STAMP : CONSENT_ACTIONS.KEEP,
  };
}

/**
 * Business purpose: Turn the customer's choice of repositories and branches into the exact set a monitor will watch,
 * so monitoring always starts from what the baseline assessment really covered.
 * Business rules:
 * - Repositories come only from the baseline's own pinned repositories; the caller may choose a subset.
 * - Omitting the selection monitors every baseline repository.
 * - The branch is the caller's explicit choice or the branch the baseline snapshot was pinned from; the repository
 *   default branch is never assumed, so a baseline pinned by commit or ref needs an explicit branch.
 * - A repository can be selected once.
 * Execution flow:
 * 1. Use every baseline repository when nothing was selected.
 * 2. Match each selection to a baseline repository by key and reject duplicates and unknown keys.
 * 3. Resolve the branch and record the baseline commit each repository is compared against.
 * Failure cases:
 * - REPOSITORY_NOT_IN_BASELINE for an unknown or repeated key; BRANCH_REQUIRED when no branch is known.
 * Side effects:
 * - Pure decision; nothing is read or written.
 */
export function selectMonitoredRepositories(
  baseline: readonly BaselineRepositoryPin[],
  selection: readonly ComplianceMonitorRepositorySelection[] | undefined,
): RepositorySelectionResult {
  const chosen: readonly ComplianceMonitorRepositorySelection[] =
    selection ??
    baseline.map((pin) => ({ repositoryKey: pin.repositoryKey }));
  const byKey = new Map(baseline.map((pin) => [pin.repositoryKey, pin]));
  const seen = new Set<string>();
  const repositories: MonitoredRepositoryPlan[] = [];
  for (const entry of chosen) {
    const pin = byKey.get(entry.repositoryKey);
    if (!pin || seen.has(entry.repositoryKey)) {
      return {
        ok: false,
        code: COMPLIANCE_MONITORING_ERROR_CODES.REPOSITORY_NOT_IN_BASELINE,
      };
    }
    seen.add(entry.repositoryKey);
    const branch = entry.branch ?? pin.snapshotBranch;
    if (!branch) {
      return {
        ok: false,
        code: COMPLIANCE_MONITORING_ERROR_CODES.BRANCH_REQUIRED,
      };
    }
    repositories.push({
      repositoryKey: pin.repositoryKey,
      connectionId: pin.connectionId,
      repositoryFullName: pin.repositoryFullName,
      branch,
      baselineCommit: pin.repositoryCommit.toLowerCase(),
    });
  }
  return { ok: true, repositories };
}
