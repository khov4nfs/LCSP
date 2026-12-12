
// Reveal controls only in rendered text so stored content and action identities stay intact.
import { revealHiddenText } from "@lcsp/contracts/shared";
import type { WorkTurn } from "../../types/conversation.types";
import { presentTechnicalEvent } from "../../utils/technical-event-presentation";

/**
 * Business purpose: Show authored output in the live audit tab.
 * Business rules:
 * - Display only published summaries. Repository targets, technical metrics and model reasoning are omitted.
 * Execution flow:
 * 1. Select useful events from the chronological work turn.
 * 2. Render each published summary with its recorded time.
 * Failure cases:
 * - Events without displayable data are omitted.
 * Side effects:
 * - Read-only rendering of the authorized assessment projection.
 */
export function ConversationOutputTimeline({ turn }: { turn: WorkTurn }) {
  // A tool target or result count is operational metadata, not a customer-facing finding.
  const events = turn.technical.filter((event) => event.summary?.trim());
  if (events.length === 0) return null;

  return (
    <ol className="flex flex-col gap-4 border-s border-border ps-5">
      {events.map((event) => {
        const row = presentTechnicalEvent(event);
        return (
          <li key={event.eventId} className="relative flex flex-col gap-2">
            <span
              aria-hidden="true"
              className="absolute -start-6 top-1.5 size-2.5 rounded-full bg-primary"
            />
            <time
              dateTime={event.timestamp}
              className="text-sm text-muted-foreground"
            >
              {revealHiddenText(row.time)}
            </time>
            <p className="rounded-lg border border-border bg-card p-3 text-sm whitespace-pre-wrap wrap-break-word">
              {event.summary}
            </p>
          </li>
        );
      })}
    </ol>
  );
}
