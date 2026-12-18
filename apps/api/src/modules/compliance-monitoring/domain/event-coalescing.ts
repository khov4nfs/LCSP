import {
  COMPLIANCE_CHANGE_EVENT_KINDS,
  COMPLIANCE_CHANGE_EVENT_STATES,
  type ComplianceChangeEventState,
} from "@lcsp/contracts/compliance-monitoring";

import { sameCommit } from "./commit-identity.js";

/** Commit pair the monitor observed for one repository: what the baseline assessed and where the branch is now. */
export type RepositoryTarget = {
  baseCommit: string;
  targetCommit: string;
};
export type RepositoryTargets = Record<string, RepositoryTarget>;

/** The open change event a head observation is coalesced into. */
export interface CoalescableEvent {
  state: ComplianceChangeEventState;
  settleAt: Date | null;
  targets: RepositoryTargets;
}

/** One observed branch head of one monitored repository. */
export interface HeadObservation {
  repositoryKey: string;
  baselineCommit: string;
  head: string;
  /** The same repository and head already belongs to a settled event (completed, dismissed, failed or in flight). */
  handled: boolean;
}

/** What the observer must do with the monitor's single open repository-change event. */
export const COALESCE_ACTIONS = {
  /** Nothing to change. */
  NONE: "NONE",
  /** Open a new event in COALESCING. */
  CREATE: "CREATE",
  /** Replace the targets of the open event, push its settle time forward and keep it COALESCING. */
  UPDATE: "UPDATE",
  /** The settle window elapsed with a stable head: the event becomes READY. */
  PROMOTE: "PROMOTE",
  /** Every observed change disappeared: the open event no longer describes anything. */
  SUPERSEDE: "SUPERSEDE",
  /** The open event awaits an approval for a stale commit pair: supersede it and open a fresh one. */
  REPLACE: "REPLACE",
} as const;
export type CoalesceAction =
  (typeof COALESCE_ACTIONS)[keyof typeof COALESCE_ACTIONS];

export type CoalesceDecision =
  | { action: typeof COALESCE_ACTIONS.NONE }
  | { action: typeof COALESCE_ACTIONS.PROMOTE }
  | { action: typeof COALESCE_ACTIONS.SUPERSEDE }
  | {
      action:
        | typeof COALESCE_ACTIONS.CREATE
        | typeof COALESCE_ACTIONS.UPDATE
        | typeof COALESCE_ACTIONS.REPLACE;
      targets: RepositoryTargets;
      settleAt: Date;
    };

const NO_CHANGE: CoalesceDecision = { action: COALESCE_ACTIONS.NONE };

/**
 * Business purpose: Give a stable identity to "this repository moved to this commit" so the same change is never
 * proposed twice for a monitor.
 * Business rules:
 * - The key is scoped by monitor, repository and head commit; the commit is case-normalised.
 * Execution flow:
 * 1. Join the kind, monitor, repository and lower-cased head.
 * Failure cases:
 * - None; any input yields a key.
 * Side effects:
 * - Pure; no persistence.
 */
export function repositoryVersionChangedDedupeKey(
  monitorId: string,
  repositoryKey: string,
  head: string,
): string {
  return `${COMPLIANCE_CHANGE_EVENT_KINDS.REPOSITORY_VERSION_CHANGED}:${monitorId}:${repositoryKey}:${head.toLowerCase()}`;
}

/**
 * Business purpose: Choose between editing the open event and replacing it when its set of changed repositories moves.
 * Business rules:
 * - An event awaiting approval is replaced, never edited: the owner would otherwise approve a commit pair that no
 *   longer matches the branch.
 * - Any other open event is edited in place and its settle window restarts.
 * Execution flow:
 * 1. Return a REPLACE decision for an event awaiting approval, otherwise an UPDATE decision.
 * Failure cases:
 * - None; every state yields a decision.
 * Side effects:
 * - Pure; the caller persists the decision.
 */
function retargetDecision(
  state: ComplianceChangeEventState,
  targets: RepositoryTargets,
  settleAt: Date,
): CoalesceDecision {
  return state === COMPLIANCE_CHANGE_EVENT_STATES.AWAITING_APPROVAL
    ? { action: COALESCE_ACTIONS.REPLACE, targets, settleAt }
    : { action: COALESCE_ACTIONS.UPDATE, targets, settleAt };
}

/**
 * Business purpose: Turn a burst of pushes into one change event, so the owner gets one proposal per stable change
 * instead of one per push, and a push that is reverted leaves nothing behind.
 * Business rules:
 * - A first change opens one COALESCING event whose settle time is now plus the settle window.
 * - A later push (or a change in another repository) inside the window replaces the target, extends the settle time
 *   and keeps one event; a READY event that was not planned yet goes back to COALESCING.
 * - Once the settle time passed and the head is unchanged the event becomes READY.
 * - A head back at the baseline, or at a commit already settled, removes that repository from the event; when no
 *   repository is left the event is superseded.
 * - A head that already belongs to a settled event creates nothing.
 * - An event awaiting approval is never edited in place: its commit pair is exactly what the owner would approve, so a
 *   different head supersedes it and a new event is opened.
 * Execution flow:
 * 1. Without an open event: open one for a new head, otherwise do nothing.
 * 2. With an open event: remove the repository when the head returned to baseline or to a settled commit.
 * 3. Promote the event when the head is unchanged and the window elapsed; do nothing while it is still open.
 * 4. Otherwise record the new target and extend the window.
 * Failure cases:
 * - None; every combination yields a decision.
 * Side effects:
 * - Pure; the caller persists the decision.
 */
export function coalesce(
  event: CoalescableEvent | null,
  observation: HeadObservation,
  now: Date,
  settleMs: number,
): CoalesceDecision {
  const { repositoryKey, baselineCommit, head } = observation;
  const settleAt = new Date(now.getTime() + settleMs);
  const atBaseline = sameCommit(head, baselineCommit);
  const ownTarget = event?.targets[repositoryKey];
  const newTarget: RepositoryTarget = {
    baseCommit: baselineCommit,
    targetCommit: head,
  };

  if (!event) {
    if (atBaseline || observation.handled) return NO_CHANGE;
    return {
      action: COALESCE_ACTIONS.CREATE,
      targets: { [repositoryKey]: newTarget },
      settleAt,
    };
  }

  if (atBaseline || observation.handled) {
    if (!ownTarget) return NO_CHANGE;
    const remaining = Object.fromEntries(
      Object.entries(event.targets).filter(([key]) => key !== repositoryKey),
    );
    return Object.keys(remaining).length === 0
      ? { action: COALESCE_ACTIONS.SUPERSEDE }
      : retargetDecision(event.state, remaining, settleAt);
  }

  if (ownTarget && sameCommit(ownTarget.targetCommit, head)) {
    return event.state === COMPLIANCE_CHANGE_EVENT_STATES.COALESCING &&
      event.settleAt !== null &&
      now.getTime() >= event.settleAt.getTime()
      ? { action: COALESCE_ACTIONS.PROMOTE }
      : NO_CHANGE;
  }

  return retargetDecision(
    event.state,
    { ...event.targets, [repositoryKey]: newTarget },
    settleAt,
  );
}
