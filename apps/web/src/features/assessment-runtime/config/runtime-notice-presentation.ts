import { CONVERSATION_NOTICE_KINDS } from "../types/conversation.types";

/**
 * Which transcript notices carry a next-step hint and a status pill, and the status tone of
 * that pill. RESUMED is a transient acknowledgement, so it has neither.
 */
export const RUNTIME_NOTICE_PRESENTATION = {
  [CONVERSATION_NOTICE_KINDS.PAUSED]: { pill: true, tone: "neutral" },
  [CONVERSATION_NOTICE_KINDS.RESUMED]: { pill: false, tone: "neutral" },
  [CONVERSATION_NOTICE_KINDS.FINALIZING]: { pill: true, tone: "neutral" },
  [CONVERSATION_NOTICE_KINDS.BLOCKED]: { pill: true, tone: "warning" },
  [CONVERSATION_NOTICE_KINDS.FAILED]: { pill: true, tone: "danger" },
  [CONVERSATION_NOTICE_KINDS.CANCELLED]: { pill: true, tone: "neutral" },
  [CONVERSATION_NOTICE_KINDS.COMPLETED]: { pill: false, tone: "neutral" },
} as const;

export const RUNTIME_NOTICE_PILL_CLASSES = {
  neutral: "border-border bg-muted text-muted-foreground",
  warning: "border-status-warning-border bg-status-warning-bg text-status-warning",
  danger: "border-status-danger-border bg-status-danger-bg text-status-danger",
} as const;
