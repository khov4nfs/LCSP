import { CUSTOMER_ASSESSMENT_STATES } from "./customer-assessment-states";

/** Status-dot tones of the interaction bar message; colour never carries meaning alone. */
export const BAR_STATUS_TONES = {
  neutral: "neutral",
  success: "success",
  warning: "warning",
  danger: "danger",
} as const;
export type BarStatusTone =
  (typeof BAR_STATUS_TONES)[keyof typeof BAR_STATUS_TONES];

export const BAR_STATUS_DOT_CLASSES = {
  neutral: "bg-muted-foreground",
  success: "bg-status-success",
  warning: "bg-status-warning",
  danger: "bg-status-danger",
} as const;

/** Tone of the "needs attention" bar message for each terminal state that offers Refresh. */
export const ATTENTION_TONES = {
  [CUSTOMER_ASSESSMENT_STATES.BLOCKED]: BAR_STATUS_TONES.warning,
  [CUSTOMER_ASSESSMENT_STATES.FAILED]: BAR_STATUS_TONES.danger,
  [CUSTOMER_ASSESSMENT_STATES.CANCELLED]: BAR_STATUS_TONES.neutral,
} as const;
