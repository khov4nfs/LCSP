import {
  TECHNICAL_ITEM_TYPES,
  type TechnicalTimelineGroup,
} from "../../types/technical-timeline.types";
import { presentTechnicalGroup } from "../../utils/technical-group-presentation";
import { presentTechnicalEvent } from "../../utils/technical-event-presentation";
import { ConversationTechnicalEventRow } from "./conversation-technical-event-row";

/**
 * One rule, task or general group of "Technical details" as a nested disclosure: header with title,
 * state, duration, step count and tokens; body with its steps and nested task groups in order.
 * The running group starts open, finished groups start collapsed. It recurses, so a task group
 * nested under a rule (or under the general group) renders the same way.
 */
export function ConversationTechnicalProcessGroup({
  group,
}: {
  group: TechnicalTimelineGroup;
}) {
  const header = presentTechnicalGroup(group);
  const facts = [
    header.statusLabel,
    header.duration,
    header.steps,
    header.tokens,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
  return (
    <li
      data-slot="technical-group"
      data-kind={group.kind}
      data-status={group.status}
    >
      <details open={header.active || undefined}>
        <summary className="cursor-pointer list-none rounded-md py-0.5 select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden">
          <span className="font-medium text-foreground">{header.title}</span>
          {" · "}
          {facts}
        </summary>
        <ol className="mt-1 ml-3 flex flex-col gap-1.5 border-l border-border pl-3">
          {group.items.map((item) =>
            item.type === TECHNICAL_ITEM_TYPES.STEP ? (
              <ConversationTechnicalEventRow
                key={item.event.eventId}
                row={presentTechnicalEvent(item.event)}
              />
            ) : (
              <ConversationTechnicalProcessGroup
                key={item.group.key}
                group={item.group}
              />
            ),
          )}
        </ol>
      </details>
    </li>
  );
}
