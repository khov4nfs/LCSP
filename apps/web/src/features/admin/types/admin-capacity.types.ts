import type {
  RootCapacityControlInput,
  RootCapacityStatus,
} from "@lcsp/contracts/assessment-domain";
import type {
  CAPACITY_CHANGE_OUTCOMES,
  CAPACITY_FLOW_STEPS,
  RESERVATION_DISPLAY_STATUSES,
} from "../config/admin-capacity.config";

export type CapacityFlowStep =
  (typeof CAPACITY_FLOW_STEPS)[keyof typeof CAPACITY_FLOW_STEPS];
export type CapacityChangeOutcome =
  (typeof CAPACITY_CHANGE_OUTCOMES)[keyof typeof CAPACITY_CHANGE_OUTCOMES];

export type CapacityBounds = { minimum: number; maximum: number };

/** Reservation impact of a proposed capacity, derived only from authoritative counts. */
export type CapacityImpact = {
  active: number;
  /** Reservations above the proposed capacity that drain as they finish. */
  draining: number;
};

export type CapacityChangeReceipt = {
  previous: number;
  next: number;
  active: number;
};

export type CapacityStatus = RootCapacityStatus;
export type CapacityControlInput = RootCapacityControlInput;

export type ReservationDisplayStatus =
  (typeof RESERVATION_DISPLAY_STATUSES)[keyof typeof RESERVATION_DISPLAY_STATUSES];
