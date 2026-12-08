import {
  ROOT_CAPACITY_ERROR_CODES,
  type RootCapacityStatus,
} from "@lcsp/contracts/assessment-domain";
import { AUTH_ERROR_CODES } from "@lcsp/contracts/auth";
import { SHARED_ERROR_CODES } from "@lcsp/contracts/shared";
import {
  CAPACITY_CHANGE_OUTCOMES,
  RESERVATION_DISPLAY_STATUSES,
} from "../config/admin-capacity.config";
import type {
  CapacityChangeOutcome,
  CapacityControlInput,
  CapacityImpact,
  ReservationDisplayStatus,
} from "../types/admin-capacity.types";

/**
 * Business purpose: Turn an operator's confirmed capacity into the audited control command the backend accepts.
 * Business rules:
 * - The command is bound to the version the operator reviewed, so a concurrent change is rejected rather than overwritten.
 * - Only the manual capacity override changes; every other limit of the live policy is carried over unchanged.
 * Execution flow:
 * 1. Copy the live policy. 2. Set the manual override to the new capacity. 3. Attach the reviewed version and trimmed reason.
 * Failure cases:
 * - None locally; the API rejects stale versions or out-of-bound values.
 * Side effects:
 * - None: pure payload construction; nothing is sent.
 */
export function buildCapacityControlInput(
  status: RootCapacityStatus,
  capacity: number,
  reason: string,
): CapacityControlInput {
  return {
    expectedVersion: status.version,
    reason: reason.trim(),
    policy: { ...status.policy, manualOverride: capacity },
  };
}

/**
 * Business purpose: Show what a capacity change does to current reservations before the operator confirms it.
 * Business rules:
 * - Changing capacity never cancels or releases active reservations; reservations above the new ceiling only drain naturally.
 * Execution flow:
 * 1. Read the authoritative active count. 2. Compute how many exceed the proposed capacity.
 * Failure cases:
 * - None: counts are non-negative integers from the API, so the overflow never goes negative.
 * Side effects:
 * - None: pure calculation; no reservation is touched.
 */
export function projectCapacityImpact(
  status: Pick<RootCapacityStatus, "active">,
  proposedCapacity: number,
): CapacityImpact {
  return {
    active: status.active,
    draining: Math.max(0, status.active - proposedCapacity),
  };
}

/**
 * Business purpose: Classify a rejected capacity change so the operator sees the right recovery path.
 * Business rules:
 * - A version conflict means someone else changed capacity first and requires a refresh; denials and validation failures are never shown as success.
 * Execution flow:
 * 1. Match the problem code against the capacity and shared error codes.
 * Failure cases:
 * - Unrecognized or missing codes fall back to a generic failed outcome so the change is never reported as saved.
 * Side effects:
 * - None: pure classification.
 */
export function classifyCapacityProblem(
  problemCode: string | undefined,
): CapacityChangeOutcome {
  switch (problemCode) {
    case ROOT_CAPACITY_ERROR_CODES.conflict:
      return CAPACITY_CHANGE_OUTCOMES.conflict;
    case SHARED_ERROR_CODES.forbidden:
    case AUTH_ERROR_CODES.rbacDenied:
      return CAPACITY_CHANGE_OUTCOMES.unauthorized;
    case ROOT_CAPACITY_ERROR_CODES.invalid:
      return CAPACITY_CHANGE_OUTCOMES.invalid;
    default:
      return CAPACITY_CHANGE_OUTCOMES.failed;
  }
}

/**
 * Business purpose: Tell an operator whether an open reservation is merely holding a slot or is actively executing.
 * Business rules:
 * - A reservation without a start time holds capacity but has not begun running; any start time means it is running.
 * Execution flow:
 * 1. Check the reservation's start timestamp from the API.
 * 2. Return the running or reserved display status.
 * Failure cases:
 * - A missing start time is the normal reserved state, never an error.
 * Side effects:
 * - None: pure classification; the reservation is never modified.
 */
export function resolveReservationStatus(
  startedAt: string | null,
): ReservationDisplayStatus {
  return startedAt === null
    ? RESERVATION_DISPLAY_STATUSES.reserved
    : RESERVATION_DISPLAY_STATUSES.running;
}
