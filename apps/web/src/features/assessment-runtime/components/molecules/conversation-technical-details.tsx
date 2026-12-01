import type { TechnicalEvent } from "../../types/conversation.types";
import { copy } from "../../utils/conversation-copy";
import { presentTechnicalEvent } from "../../utils/technical-event-presentation";
import { ConversationTechnicalEventRow } from "./conversation-technical-event-row";

/**
 * Per-turn "Technical details": one readable line per recorded event with translated actions,
 * duration, result counts and token usage. Collapsed by default and local to the turn, never a
 * global feed. Raw event types, label keys and full identifiers are never printed.
 */
export function ConversationTechnicalDetails({
  events,
}: {
  events: readonly TechnicalEvent[];
}) {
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
          {events.map((event) => (
            <ConversationTechnicalEventRow
              key={event.eventId}
              row={presentTechnicalEvent(event)}
            />
          ))}
        </ol>
      )}
    </details>
  );
}
