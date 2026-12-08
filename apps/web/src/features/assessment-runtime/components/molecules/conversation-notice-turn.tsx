import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import {
  RUNTIME_NOTICE_PILL_CLASSES,
  RUNTIME_NOTICE_PRESENTATION,
} from "../../config/runtime-notice-presentation";
import {
  CONVERSATION_NOTICE_KINDS,
  type NoticeTurn,
} from "../../types/conversation.types";
import { copy } from "../../utils/conversation-copy";

const NOTICE_BODY_COPY = {
  [CONVERSATION_NOTICE_KINDS.PAUSED]: "notice.paused",
  [CONVERSATION_NOTICE_KINDS.RESUMED]: "notice.resumed",
  [CONVERSATION_NOTICE_KINDS.FINALIZING]: "notice.finalizing",
  [CONVERSATION_NOTICE_KINDS.BLOCKED]: "notice.blocked",
  [CONVERSATION_NOTICE_KINDS.FAILED]: "notice.failed",
  [CONVERSATION_NOTICE_KINDS.CANCELLED]: "notice.cancelled",
  [CONVERSATION_NOTICE_KINDS.COMPLETED]: "notice.completed",
} as const;

/**
 * A runtime state in the thread (paused, finalizing, blocked, failed, cancelled, completed):
 * a short title, what happened, the next-step hint and a status pill, as an assistant turn.
 * A completed run is a plain marker without hint or pill. Consecutive failed runs arrive
 * merged: the title carries the count and the body the localized bounded failure reason.
 * A failure that a later run superseded is shown as history, with a neutral tone and a hint
 * that a later run completed instead of the refresh instruction.
 */
export function ConversationNoticeTurn({ turn }: { turn: NoticeTurn }) {
  const presentation = RUNTIME_NOTICE_PRESENTATION[turn.notice];
  const failed = turn.notice === CONVERSATION_NOTICE_KINDS.FAILED;
  const title =
    failed && turn.failedRuns > 1
      ? copy("notice.titles.FAILED_MANY", { count: turn.failedRuns })
      : copy(`notice.titles.${turn.notice}`);
  const body =
    failed && turn.failureReason
      ? copy(`notice.failureReasons.${turn.failureReason}`)
      : copy(NOTICE_BODY_COPY[turn.notice]);
  const hint =
    failed && turn.superseded
      ? copy("notice.hints.FAILED_SUPERSEDED")
      : copy(`notice.hints.${turn.notice}`);
  // A failure a later run superseded is history, so it loses the danger tone.
  const tone = failed && turn.superseded ? "neutral" : presentation.tone;
  return (
    <div
      data-slot="conversation-notice"
      data-notice={turn.notice}
      data-superseded={turn.superseded ? "true" : undefined}
      role="status"
      className="flex flex-col items-start gap-2"
    >
      <p className="text-xs font-semibold text-foreground">{title}</p>
      <p className="text-sm text-foreground">
        {body}
        {turn.blockerReason
          ? ` ${copy(`notice.blockedReasons.${turn.blockerReason}`)}`
          : ""}
      </p>
      {presentation.pill ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : null}
      {presentation.pill ? (
        <Badge
          variant="outline"
          data-slot="conversation-notice-pill"
          className={cn(
            "h-7 px-3 text-xs tracking-wide uppercase",
            RUNTIME_NOTICE_PILL_CLASSES[tone],
          )}
        >
          {copy(`notice.pills.${turn.notice}`)}
        </Badge>
      ) : null}
    </div>
  );
}
