import {
  ASSESSMENT_ACTIVITY_DETAIL_LIMITS,
  ASSESSMENT_ACTIVITY_OUTCOMES,
  ASSESSMENT_ACTIVITY_TOOL_CATEGORIES,
  assessmentActivityDetailSchema,
  assessmentActivityToolCategoryOf,
  type AssessmentActivityDetail,
  type AssessmentActivityOutcome,
  type AssessmentActivityToolCategory,
} from "@lcsp/contracts/assessment";
import { sanitizeAgentStreamText } from "../../../../../platform/runtime-events/agent-stream-sanitizer.js";

/** Tool categories whose single file path or search text may be shown to the customer. */
const TARGET_TOOL_CATEGORIES: ReadonlySet<AssessmentActivityToolCategory> =
  new Set([
    ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.LIST_FILES,
    ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.FIND_FILES,
    ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.SEARCH_TEXT,
    ASSESSMENT_ACTIVITY_TOOL_CATEGORIES.READ_FILE,
  ]);

/** Mirrors SECRET_VALUE_PATTERNS in deepagents/decision/redaction.py. */
const SECRET_LIKE_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/,
  /\bgh[pousr]_[A-Za-z0-9_]{20,}\b/,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9._-]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:api[_-]?key|token|secret|password|credential)\s*[:=]\s*['"]?[A-Za-z0-9._~+/-]{12,}/i,
];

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
 * Business purpose: Decide whether the file path or search text a repository tool reported may be stored and shown to the customer.
 *
 * Business rules:
 * - Only file and text-search tool categories may carry a target.
 * - The API normalizes and bounds the value. Credential-like text, stream redaction markers and control or Unicode format characters are rejected.
 * - The same check runs before stream publication and before canonical projection so a rejected target reaches neither journal.
 *
 * Execution flow:
 * 1. Reject unsupported tools and normalize whitespace in non-empty strings.
 * 2. Reject control and format characters, secret-like text, and values the stream sanitizer would change.
 * 3. Truncate to the contract maximum with a trailing ellipsis.
 *
 * Failure cases:
 * - Any rejected value returns undefined so only the target is omitted; the rest of the activity detail is unaffected.
 *
 * Side effects:
 * - Pure: no persistence or publishing.
 */
export function safeActivityTarget(
  toolCategory: AssessmentActivityToolCategory,
  value: unknown,
): string | undefined {
  if (!TARGET_TOOL_CATEGORIES.has(toolCategory) || typeof value !== "string")
    return undefined;
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) return undefined;
  if (/[\p{Cc}\p{Cf}]/u.test(collapsed)) return undefined;
  // Drop the entire target before truncation or generic redaction can obscure the match.
  if (
    collapsed.includes("[REDACTED]") ||
    SECRET_LIKE_PATTERNS.some((pattern) => pattern.test(collapsed)) ||
    sanitizeAgentStreamText(collapsed) !== collapsed
  )
    return undefined;
  const max = ASSESSMENT_ACTIVITY_DETAIL_LIMITS.MAX_TARGET_LENGTH;
  return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed;
}

/**
 * Business purpose: Turn one runtime model/tool stream event into the bounded detail a customer sees under "Technical details".
 *
 * Business rules:
 * - Only a fixed tool category, an outcome, a duration, a result count and, for file and search tools, a scrubbed single-line target may leave this function; the tool name, other arguments and text never do.
 * - Unknown tool names become OTHER and unknown statuses become COMPLETED; model calls report outcome and duration only and never a target.
 * - A numeric field outside the contract bounds, or a target that fails scrubbing, is dropped on its own; it never discards the rest of the detail.
 * - A failed tool call never reports a result count: the runner sends 0 for failures, which would misleadingly read as "0 results". Its target is kept so the customer can see which step failed.
 *
 * Execution flow:
 * 1. Classify the tool name into a category, or skip it for a model call.
 * 2. Derive the outcome from the stream status.
 * 3. Keep the duration, the result count (unless FAILED) and the target (only for file and search categories) when each is valid.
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
  const toolCategory = input.isModel
    ? undefined
    : assessmentActivityToolCategoryOf(input.toolName);
  const target =
    toolCategory !== undefined
      ? safeActivityTarget(toolCategory, input.data?.target)
      : undefined;
  const parsed = assessmentActivityDetailSchema.safeParse({
    ...(toolCategory === undefined ? {} : { toolCategory }),
    outcome,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(resultCount === undefined ? {} : { resultCount }),
    ...(target === undefined ? {} : { target }),
  });
  return parsed.success ? parsed.data : undefined;
}
