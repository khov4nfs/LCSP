import {
  ASSESSMENT_ACTIVITY_DETAIL_LIMITS,
  ASSESSMENT_ACTIVITY_OUTCOMES,
  assessmentActivityDetailSchema,
  assessmentActivityToolCategoryOf,
  type AssessmentActivityDetail,
  type AssessmentActivityOutcome,
} from "@lcsp/contracts/assessment";

/**
 * Business purpose: Keep a runtime-reported duration or result count only when it is safe to show a customer.
 *
 * Business rules:
 * - The value must be a finite number that rounds to a whole number between zero and the contract maximum; anything else is not shown.
 *
 * Execution flow:
 * 1. Reject non-numbers, round to a whole number, then accept it only inside the allowed range.
 *
 * Failure cases:
 * - A missing, non-numeric, negative or oversized value returns undefined so only that field is omitted.
 *
 * Side effects:
 * - Pure: no persistence or publishing.
 */
function boundedInteger(value: unknown, max: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const rounded = Math.round(value);
  return rounded >= 0 && rounded <= max ? rounded : undefined;
}

/**
 * Business purpose: Tell the customer whether a tool call finished, was cut short, or failed.
 *
 * Business rules:
 * - Only the contract outcomes COMPLETED, TRUNCATED and FAILED are reported; any other stream status counts as COMPLETED.
 *
 * Execution flow:
 * 1. Match the stream status against the contract outcome set and default to COMPLETED.
 *
 * Failure cases:
 * - A null or unknown status returns COMPLETED rather than failing.
 *
 * Side effects:
 * - Pure: no persistence or publishing.
 */
function outcomeOf(status: string | null): AssessmentActivityOutcome {
  return (
    Object.values(ASSESSMENT_ACTIVITY_OUTCOMES).find(
      (outcome) => outcome === status,
    ) ?? ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED
  );
}

/**
 * Business purpose: Turn one runtime model/tool stream event into the bounded detail a customer sees under "Technical details".
 *
 * Business rules:
 * - Only a fixed tool category, an outcome, a duration and a result count may leave this function; the tool name, arguments, paths and text never do.
 * - Unknown tool names become OTHER and unknown statuses become COMPLETED; model calls report outcome and duration only.
 * - A numeric field outside the contract bounds is dropped on its own; it never discards the rest of the detail.
 * - A failed tool call never reports a result count: the runner sends 0 for failures, which would misleadingly read as "0 results".
 *
 * Execution flow:
 * 1. Classify the tool name into a category, or skip it for a model call.
 * 2. Derive the outcome from the stream status.
 * 3. Keep the duration, and the result count unless the outcome is FAILED, only when they are whole, in-range numbers.
 * 4. Validate against the activity detail contract and return it, or nothing when validation fails.
 *
 * Failure cases:
 * - A detail that fails contract validation yields undefined, so the caller still records the activity without it.
 *
 * Side effects:
 * - Pure: it reads its input and returns a new object; nothing is persisted or published here.
 */
export function buildActivityDetail(input: {
  isModel: boolean;
  toolName: string | null;
  status: string | null;
  data: Record<string, unknown> | null;
}): AssessmentActivityDetail | undefined {
  const durationMs = boundedInteger(
    input.data?.duration_ms,
    ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_DURATION_MS,
  );
  const outcome = input.isModel
    ? ASSESSMENT_ACTIVITY_OUTCOMES.COMPLETED
    : outcomeOf(input.status);
  const resultCount =
    input.isModel || outcome === ASSESSMENT_ACTIVITY_OUTCOMES.FAILED
      ? undefined
      : boundedInteger(
          input.data?.result_count,
          ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_RESULT_COUNT,
        );
  const parsed = assessmentActivityDetailSchema.safeParse({
    ...(input.isModel
      ? {}
      : { toolCategory: assessmentActivityToolCategoryOf(input.toolName) }),
    outcome,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(resultCount === undefined ? {} : { resultCount }),
  });
  return parsed.success ? parsed.data : undefined;
}
