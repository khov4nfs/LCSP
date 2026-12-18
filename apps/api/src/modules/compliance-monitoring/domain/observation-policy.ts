import { REASSESSMENT_ERROR_CODES } from "@lcsp/contracts/assessment-domain";

import {
  MONITOR_BACKOFF_CAP_MS,
  MONITOR_BACKOFF_MAX_EXPONENT,
} from "../config/compliance-monitoring.config.js";

/** What a failed branch-head lookup means for the monitor. */
export const HEAD_FAILURE_KINDS = {
  /** The credential or connection no longer grants access to the repository. */
  ACCESS_LOST: "ACCESS_LOST",
  /** The provider cannot find the monitored branch (it may be deleted or the lookup may have glitched). */
  BRANCH_NOT_FOUND: "BRANCH_NOT_FOUND",
  /** Rate limit, timeout, cancellation or any unexpected error: retry later, change nothing. */
  TRANSIENT: "TRANSIENT",
} as const;
export type HeadFailureKind =
  (typeof HEAD_FAILURE_KINDS)[keyof typeof HEAD_FAILURE_KINDS];

/**
 * Business purpose: Decide whether a failed branch-head lookup means the monitor lost access, the branch may be gone,
 * or the provider simply hiccuped, so the monitor reacts proportionately.
 * Business rules:
 * - Only the revision resolver's explicit access-lost problem pauses a monitor for access.
 * - "Revision not resolvable" on a branch selector means the branch was not found; it needs a second observation
 *   before it counts as deleted.
 * - Everything else, including rate limits, timeouts and unknown errors, is transient and never pauses a monitor.
 * Execution flow:
 * 1. Map the problem code to a failure kind, defaulting to transient.
 * Failure cases:
 * - None; an unknown or missing code is transient.
 * Side effects:
 * - Pure; no persistence.
 */
export function classifyHeadFailure(
  problemCode: string | undefined,
): HeadFailureKind {
  switch (problemCode) {
    case REASSESSMENT_ERROR_CODES.REPOSITORY_ACCESS_LOST:
      return HEAD_FAILURE_KINDS.ACCESS_LOST;
    case REASSESSMENT_ERROR_CODES.REVISION_NOT_RESOLVABLE:
      return HEAD_FAILURE_KINDS.BRANCH_NOT_FOUND;
    default:
      return HEAD_FAILURE_KINDS.TRANSIENT;
  }
}

/**
 * Business purpose: Space out retries after provider trouble so a rate-limited or flaky provider is not hammered and
 * the circuit breaker sees a realistic failure count.
 * Business rules:
 * - The delay doubles with each consecutive failure, starting at the normal poll interval, and never exceeds the cap
 *   (or the poll interval itself when that is larger).
 * Execution flow:
 * 1. Multiply the poll interval by two per consecutive failure (bounded exponent).
 * 2. Clamp to the cap.
 * Failure cases:
 * - None; zero or negative failure counts behave as the first failure.
 * Side effects:
 * - Pure; no persistence.
 */
export function backoffDelayMs(
  consecutiveFailures: number,
  pollIntervalMs: number,
): number {
  const exponent = Math.min(
    Math.max(consecutiveFailures - 1, 0),
    MONITOR_BACKOFF_MAX_EXPONENT,
  );
  return Math.min(
    pollIntervalMs * 2 ** exponent,
    Math.max(MONITOR_BACKOFF_CAP_MS, pollIntervalMs),
  );
}
