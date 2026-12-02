import { z } from "zod";
import { CAPACITY_REASON_LIMITS } from "../config/admin-capacity.config";
import type { CapacityBounds } from "../types/admin-capacity.types";

/**
 * Business purpose: Validate an operator's proposed capacity before any review or save.
 * Business rules:
 * - Capacity is a whole number inside the policy bounds reported by the backend and must differ from the current value; the reason is mandatory and bounded.
 * Execution flow:
 * 1. Build bounds-aware field rules from the live policy. 2. Return the schema for the form resolver.
 * Failure cases:
 * - Violations carry message keys resolved by the field molecule; nothing is sent to the API.
 * Side effects:
 * - None: pure schema construction with no I/O.
 */
export function createCapacityFormSchema(
  bounds: CapacityBounds,
  currentCapacity: number,
) {
  return z.object({
    capacity: z
      .string()
      .trim()
      .regex(/^\d+$/, "pages.admin.capacity.config.capacityInvalid")
      .transform(Number)
      .pipe(
        z
          .number()
          .int()
          .min(bounds.minimum, "pages.admin.capacity.config.capacityInvalid")
          .max(bounds.maximum, "pages.admin.capacity.config.capacityInvalid")
          .refine(
            (value) => value !== currentCapacity,
            "pages.admin.capacity.config.capacityUnchanged",
          ),
      ),
    reason: z
      .string()
      .trim()
      .min(
        CAPACITY_REASON_LIMITS.min,
        "pages.admin.capacity.config.reasonTooShort",
      )
      .max(
        CAPACITY_REASON_LIMITS.max,
        "pages.admin.capacity.config.reasonTooLong",
      ),
  });
}

export type CapacityFormInput = { capacity: string; reason: string };
export type CapacityFormValues = z.output<
  ReturnType<typeof createCapacityFormSchema>
>;
