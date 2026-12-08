import { z } from "zod";
import {
  adminUsageQuerySchema,
  MODEL_ATTEMPT_STATUSES,
  type AdminUsageQuery,
} from "@lcsp/contracts/billing";
import {
  DEFAULT_USAGE_FILTERS,
  USAGE_FILTER_FIELDS,
} from "../config/admin-usage.config";
const text = z.string().trim().max(200);
export const adminUsageFiltersSchema = z
  .object({
    from: z.union([z.iso.date(), z.literal("")]),
    to: z.union([z.iso.date(), z.literal("")]),
    provider: text,
    model: text,
    agentRole: text,
    assessmentId: text,
    userEmail: z.union([
      z.string().trim().toLowerCase().pipe(z.email()),
      z.literal(""),
    ]),
    // The shared API schema validates nonblank domains; blank means all accounts.
    userEmailDomain: text,
    operationType: text,
    minDurationMs: z.string().regex(/^\d*$/),
    maxDurationMs: z.string().regex(/^\d*$/),
    attemptStatus: z.union([z.enum(MODEL_ATTEMPT_STATUSES), z.literal("")]),
  })
  // Attribute inverted latency to its upper bound so the form can explain the correction beside the range.
  .refine(
    (x) =>
      !x.minDurationMs ||
      !x.maxDurationMs ||
      Number(x.minDurationMs) <= Number(x.maxDurationMs),
    {
      path: ["maxDurationMs"],
      message: "pages.admin.usage.invalidLatencyRange",
    },
  )
  .refine((x) => adminUsageQuerySchema.safeParse(toUsageQuery(x)).success);
export type AdminUsageFilters = z.infer<typeof adminUsageFiltersSchema>;
/**
 * Business purpose: Translate Admin usage form values into API filter parameters.
 *
 * Business rules:
 * - Omit blank values, trim ordinary filters and expand selected dates to inclusive UTC day
 *   boundaries; the caller validates the resulting query.
 *
 * Execution flow:
 * 1. Filter empty entries and map from/to dates or trimmed text into request values.
 *
 * Failure cases:
 * - This mapper does not validate date syntax; the enclosing/shared query schema rejects
 *   invalid output.
 *
 * Side effects:
 * - None: returns a new query object.
 */
export function toUsageQuery(values: Record<string, string>) {
  return Object.fromEntries(
    Object.entries(values)
      .filter(([, v]) => v.trim())
      .map(([k, v]) => [
        k,
        k === "from"
          ? `${v}T00:00:00.000Z`
          : k === "to"
            ? `${v}T23:59:59.999Z`
            : v.trim(),
      ]),
  );
}

/**
 * Business purpose: Populate a newly opened filter dialog with the currently applied report scope.
 * Business rules:
 * - Draft edits stay local until submit; reopening after cancellation restores applied filters rather than stale draft values.
 * - UTC timestamps map to date inputs and blank filters retain the canonical form shape.
 * Execution flow: 1. Start with empty form defaults. 2. Copy applied filters. 3. Convert timestamps to UTC date strings.
 * Failure cases:
 * - Query values must already pass the shared query schema; undefined query produces empty defaults.
 * Side effects:
 * - Pure form initialization without changing query state or issuing requests.
 */
export function toUsageFilterDefaults(
  query?: AdminUsageQuery,
): AdminUsageFilters {
  // A dialog remount must not silently discard model/user filters introduced by chart drilldown.
  const values: AdminUsageFilters = { ...DEFAULT_USAGE_FILTERS };
  for (const field of USAGE_FILTER_FIELDS) {
    const value = query?.[field]?.toString();
    values[field] = value
      ? field === "from" || field === "to"
        ? value.slice(0, 10)
        : value
      : "";
  }
  values.attemptStatus = query?.attemptStatus ?? "";
  return values;
}
