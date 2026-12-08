import {
  HUMAN_RESOLUTION_CONTROL_TYPES,
  HUMAN_RESOLUTION_MULTI_SELECT_SEPARATOR,
} from "@lcsp/contracts/assessment-domain";
import {
  STRUCTURED_ANSWER_MODES,
  type AnswerableRequest,
  type StructuredAnswerMode,
} from "../types/structured-answer.types";

/**
 * Business purpose:
 * Map a human resolution request's controlType and choices to the canonical UI answer mode.
 *
 * Business rules:
 * - `SINGLE_SELECT` with choices renders single-select radio/select; without choices falls back to free text.
 * - `BOOLEAN` renders explicit Yes/No boolean radio cards (defaulting to true/false when choices are omitted).
 * - `MULTI_SELECT` with choices renders multi-select checkboxes; without choices falls back to free text.
 * - Unknown or `FREE_TEXT` types render the free-text composer.
 *
 * Execution flow:
 * 1. Inspect `request.controlType` and `request.choices.length`.
 * 2. Return the matching `StructuredAnswerMode`.
 *
 * Failure cases:
 * - Empty choices on select modes safely fall back to `TEXT` instead of rendering an unanswerable control.
 *
 * Side effects:
 * - Pure mapping function.
 */
export function structuredAnswerMode(
  request: AnswerableRequest,
): StructuredAnswerMode {
  const hasChoices = request.choices.length > 0;
  switch (request.controlType) {
    case HUMAN_RESOLUTION_CONTROL_TYPES.SINGLE_SELECT:
      return hasChoices
        ? STRUCTURED_ANSWER_MODES.CHOICE
        : STRUCTURED_ANSWER_MODES.TEXT;
    case HUMAN_RESOLUTION_CONTROL_TYPES.BOOLEAN:
      return STRUCTURED_ANSWER_MODES.BOOLEAN;
    case HUMAN_RESOLUTION_CONTROL_TYPES.MULTI_SELECT:
      return hasChoices
        ? STRUCTURED_ANSWER_MODES.MULTI_CHOICE
        : STRUCTURED_ANSWER_MODES.TEXT;
    default:
      return STRUCTURED_ANSWER_MODES.TEXT;
  }
}

/**
 * Business purpose: Display submitted option labels in assessment answer history.
 * Business rules:
 * - Resolve labels only for submitted selections. Recommendation metadata has no effect.
 * Execution flow:
 * 1. Decode selections using the request control.
 * 2. Resolve each ID against its frozen choice.
 * Failure cases:
 * - An absent answer or unmatched option returns null so history can show the original answer.
 * Side effects:
 * - Pure display projection. Does not mutate the saved answer.
 */
export function selectedAnswerLabel(
  request: AnswerableRequest | undefined,
  answer: string | null | undefined,
): string | null {
  if (!request || !answer) return null;
  const values = request.controlType === HUMAN_RESOLUTION_CONTROL_TYPES.MULTI_SELECT
    ? answer.split(HUMAN_RESOLUTION_MULTI_SELECT_SEPARATOR)
    : [answer];
  const labels = values.map((value) =>
    request.choices.find((choice) => choice.value === value)?.label,
  );
  return labels.every((label) => label !== undefined)
    ? labels.join(HUMAN_RESOLUTION_MULTI_SELECT_SEPARATOR)
    : null;
}
