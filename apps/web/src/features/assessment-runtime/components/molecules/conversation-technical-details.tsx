import type { TechnicalEvent } from "../../types/conversation.types";
import {
  TECHNICAL_GROUP_KINDS,
  TECHNICAL_ITEM_TYPES,
} from "../../types/technical-timeline.types";
import { copy } from "../../utils/conversation-copy";
import { presentTechnicalEvent } from "../../utils/technical-event-presentation";
import { buildTechnicalTimeline } from "../../utils/technical-timeline";
import { ConversationTechnicalEventRow } from "./conversation-technical-event-row";
import { ConversationTechnicalProcessGroup } from "./conversation-technical-process-group";

/**
 * Per-turn "Technical details": the order of the work as nested rule → task → step groups, each step
 * one readable line with translated action, target, duration, result count and token usage. A turn
 * without any rule or task marker keeps the flat list. Collapsed by default and local to the turn,
 * never a global feed. Raw event types, label keys and full identifiers are never printed.
 */
export function ConversationTechnicalDetails({
  events,
  running = false,
}: {
  events: readonly TechnicalEvent[];
  /** The turn is still executing, so its last open group shows as running. */
  running?: boolean;
}) {
  const roots = buildTechnicalTimeline(events, { running });
  const [only] = roots;
  // Flat fallback only when the lone general group holds plain steps (no nested task group).
  const flat =
    roots.length === 1 &&
    only?.kind === TECHNICAL_GROUP_KINDS.GENERAL &&
    only.items.every((item) => item.type === TECHNICAL_ITEM_TYPES.STEP);
  return (
    <details
      data-slot="technical-details"
      className="group/technical text-xs text-muted-foreground"
    >
      <summary className="cursor-pointer list-none rounded-md py-0.5 select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden">
        {copy("work.technicalDetails")} ·{" "}
        {copy("work.technicalEvents", { count: events.length })}
      </summary>
      {events.length === 0 ? (
        <p className="mt-1">{copy("work.technicalNoEvents")}</p>
      ) : (
        <ol className="mt-1 flex max-h-72 flex-col gap-1.5 overflow-auto text-xs leading-4">
          {flat && only
            ? only.items.map((item) =>
                item.type === TECHNICAL_ITEM_TYPES.STEP ? (
                  <ConversationTechnicalEventRow
                    key={item.event.eventId}
                    row={presentTechnicalEvent(item.event)}
                  />
                ) : null,
              )
            : roots.map((group) => (
                <ConversationTechnicalProcessGroup
                  key={group.key}
                  group={group}
                />
              ))}
        </ol>
      )}
    </details>
  );
}
