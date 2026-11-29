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
} as const;

/**
 * A runtime state in the thread (paused, finalizing, blocked, failed, cancelled): a short
 * title, what happened, the next-step hint and a status pill, as an assistant turn.
 */
export function ConversationNoticeTurn({ turn }: { turn: NoticeTurn }) {
  const presentation = RUNTIME_NOTICE_PRESENTATION[turn.notice];
  return (
    <div
      data-slot="conversation-notice"
      data-notice={turn.notice}
      role="status"
      className="flex flex-col items-start gap-2"
    >
      <p className="text-xs font-semibold text-foreground">
        {copy(`notice.titles.${turn.notice}`)}
      </p>
      <p className="text-sm text-foreground">
        {copy(NOTICE_BODY_COPY[turn.notice])}
        {turn.blockerReason
          ? ` ${copy(`notice.blockedReasons.${turn.blockerReason}`)}`
          : ""}
      </p>
      {presentation.pill ? (
        <p className="text-xs text-muted-foreground">
          {copy(`notice.hints.${turn.notice}`)}
        </p>
      ) : null}
      {presentation.pill ? (
        <Badge
          variant="outline"
          data-slot="conversation-notice-pill"
          className={cn(
            "h-7 px-3 text-xs tracking-wide uppercase",
            RUNTIME_NOTICE_PILL_CLASSES[presentation.tone],
          )}
        >
          {copy(`notice.pills.${turn.notice}`)}
        </Badge>
      ) : null}
    </div>
  );
}
