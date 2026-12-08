import {
  AGENTIC_ASSESSMENT_EVENT_TYPES,
  ASSESSMENT_ACTIVITY_OUTCOMES,
  type AssessmentActivityOutcome,
} from "@lcsp/contracts/assessment";
import { resolveMessage, type MessageKey } from "@lcsp/i18n";
import { getAppLocaleSnapshot } from "@/lib/locale";
import type { TechnicalEvent } from "../types/conversation.types";
import { copy } from "./conversation-copy";
import { formatDuration } from "./format-duration";

const ACTIVITY_LABEL_PREFIX = "assessment.activity.";
const SHORT_ID_LENGTH = 8;

export type TechnicalEventRow = {
  eventId: string;
  time: string;
  activity: string;
  toolPhrase: string | null;
  /** Only FAILED and TRUNCATED are surfaced; a completed step needs no marker. */
  outcome: AssessmentActivityOutcome | null;
  outcomeLabel: string | null;
  duration: string | null;
  resultCount: string | null;
  /** Scrubbed file path or search text recorded for the step, shown as plain text. */
  target: string | null;
  tokens: string | null;
  identifiers: Array<{ label: string; value: string; shortValue: string }>;
};

/**
 * Business purpose: Give each technical event a readable, translated headline so customers never see internal event types or label keys.
 *
 * Business rules:
 * - An accepted-evidence event always reads as its own translated phrase.
 * - Only labels inside the assessment.activity.* catalog are resolved; foreign, unknown or missing keys show the generic activity text.
 *
 * Execution flow:
 * 1. Return the accepted-evidence phrase when that is the event type.
 * 2. Otherwise resolve a catalog label key in the active locale.
 * 3. When the key is outside the catalog or unresolved, return the generic activity text.
 *
 * Failure cases:
 * - An unresolved key degrades to the generic wording; it is never shown and never throws.
 *
 * Side effects:
 * - Pure and read-only: it reads the locale catalog and returns a string.
 */
function activityText(event: TechnicalEvent): string {
  if (event.eventType === AGENTIC_ASSESSMENT_EVENT_TYPES.EVIDENCE_ACCEPTED) {
    return copy("work.technicalEventTypes.EVIDENCE_ACCEPTED");
  }
  const key = event.labelKey;
  if (key?.startsWith(ACTIVITY_LABEL_PREFIX)) {
    const text = resolveMessage(getAppLocaleSnapshot(), key as MessageKey);
    if (text !== key) return text;
  }
  return copy("work.technicalUnknownActivity");
}

/**
 * Business purpose: Show how long a recorded step took in a unit that stays meaningful for very short steps.
 *
 * Business rules:
 * - Steps under one second are shown in milliseconds so they do not round to zero seconds.
 * - Longer steps use the shared compact duration format used for "Worked for" summaries.
 *
 * Execution flow:
 * 1. Compare the duration with one second.
 * 2. Return milliseconds for short steps, or delegate to the shared formatter.
 *
 * Failure cases:
 * - None: any numeric duration produces text.
 *
 * Side effects:
 * - Pure and read-only: no state is read or changed.
 */
export function durationText(durationMs: number): string {
  return durationMs < 1000 ? `${durationMs} ms` : formatDuration(durationMs);
}

/**
 * Business purpose: Turn one recorded technical event into the plain-language parts a customer reads in "Technical details".
 *
 * Business rules:
 * - Only catalog activity labels under assessment.activity.* are translated; any other or unknown key shows the generic activity text, never the raw key or event type.
 * - Only FAILED and TRUNCATED outcomes are labelled; identifiers are shortened for reading while the full value stays available for copying.
 * - A recorded target (file path or search text) is shown as plain text exactly as stored; it was scrubbed and truncated by the API.
 * - Missing detail on legacy events simply omits those parts; nothing is invented.
 *
 * Execution flow:
 * 1. Format the local time and resolve the translated activity text.
 * 2. Resolve the tool phrase, outcome label, duration, result count and token usage from the recorded detail.
 * 3. List the tool call, task, execution and model invocation identifiers that are present.
 *
 * Failure cases:
 * - An unresolved label or unknown category degrades to generic wording and never throws.
 *
 * Side effects:
 * - Pure and read-only: it reads the active locale and returns a new row; nothing is stored or sent.
 */
export function presentTechnicalEvent(
  event: TechnicalEvent,
): TechnicalEventRow {
  const detail = event.detail;
  const outcome =
    detail?.outcome === ASSESSMENT_ACTIVITY_OUTCOMES.FAILED ||
    detail?.outcome === ASSESSMENT_ACTIVITY_OUTCOMES.TRUNCATED
      ? detail.outcome
      : null;
  const identifiers = [
    { label: copy("work.technicalTool"), value: event.toolCallId },
    { label: copy("work.technicalTask"), value: event.taskId },
    { label: copy("work.technicalExecution"), value: event.executionId },
    { label: copy("work.technicalInvocation"), value: event.invocationId },
  ].flatMap(({ label, value }) =>
    value
      ? [{ label, value, shortValue: value.slice(0, SHORT_ID_LENGTH) }]
      : [],
  );
  return {
    eventId: event.eventId,
    time: new Intl.DateTimeFormat(getAppLocaleSnapshot(), {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).format(new Date(event.timestamp)),
    activity: activityText(event),
    toolPhrase: detail?.toolCategory
      ? copy(`work.technicalToolCategories.${detail.toolCategory}`)
      : null,
    outcome,
    outcomeLabel: outcome ? copy(`work.technicalOutcomes.${outcome}`) : null,
    duration:
      detail?.durationMs === undefined ? null : durationText(detail.durationMs),
    resultCount:
      detail?.resultCount === undefined
        ? null
        : copy("work.technicalResultCount", { count: detail.resultCount }),
    target: detail?.target ?? null,
    tokens: event.usage
      ? copy("work.technicalTokens", {
          input: event.usage.inputTokens,
          output: event.usage.outputTokens,
        })
      : null,
    identifiers,
  };
}
