import { WORK_STEP_STATUSES } from "../types/conversation.types";
import {
  TECHNICAL_GROUP_KINDS,
  type TechnicalTimelineGroup,
} from "../types/technical-timeline.types";
import { copy } from "./conversation-copy";
import { durationText } from "./technical-event-presentation";

export type TechnicalGroupHeader = {
  title: string;
  active: boolean;
  statusLabel: string;
  duration: string;
  steps: string;
  tokens: string | null;
};

/**
 * Business purpose: Give each rule, task or general group of "Technical details" a plain-language header with its state, duration, step count and token use.
 *
 * Business rules:
 * - A rule is titled by its customer-visible concept; a rule without a known concept gets generic wording, never its id.
 * - A task has no recorded title, so it is numbered in order within its rule.
 * - Status is spelled out in words so it never depends on colour.
 *
 * Execution flow:
 * 1. Resolve the title from the group kind.
 * 2. Resolve the status label, duration, step count and token text.
 *
 * Failure cases:
 * - Missing concept or usage degrades to generic wording or no token text; nothing throws.
 *
 * Side effects:
 * - Pure and read-only: it reads the active locale and returns a new object.
 */
export function presentTechnicalGroup(
  group: TechnicalTimelineGroup,
): TechnicalGroupHeader {
  // Group disclosures and work steps interpret the same activity state.
  const active = group.status === WORK_STEP_STATUSES.ACTIVE;
  const title =
    group.kind === TECHNICAL_GROUP_KINDS.RULE
      ? group.ruleConcept
        ? copy("work.technicalRuleGroup", { name: group.ruleConcept })
        : copy("work.technicalRuleGroupGeneric")
      : group.kind === TECHNICAL_GROUP_KINDS.TASK
        ? copy("work.technicalTaskGroup", { index: group.taskIndex ?? 0 })
        : copy("work.technicalGeneralSteps");
  return {
    title,
    active,
    statusLabel: copy(
      active ? "work.technicalGroupActive" : "work.technicalGroupDone",
    ),
    duration: durationText(group.durationMs),
    steps: copy("work.technicalGroupSteps", { count: group.stepCount }),
    tokens: group.usage
      ? copy("work.technicalTokens", {
          input: group.usage.inputTokens,
          output: group.usage.outputTokens,
        })
      : null,
  };
}
