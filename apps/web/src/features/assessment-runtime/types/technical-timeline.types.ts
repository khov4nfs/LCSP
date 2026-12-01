import type {
  TechnicalEvent,
  UsageTotals,
  WorkStepStatus,
} from "./conversation.types";

/** What a group of technical events stands for. */
export const TECHNICAL_GROUP_KINDS = {
  /** Steps that happened before (or outside) any rule investigation in the turn. */
  GENERAL: "GENERAL",
  RULE: "RULE",
  TASK: "TASK",
} as const;
export type TechnicalGroupKind =
  (typeof TECHNICAL_GROUP_KINDS)[keyof typeof TECHNICAL_GROUP_KINDS];

export const TECHNICAL_ITEM_TYPES = {
  STEP: "STEP",
  GROUP: "GROUP",
} as const;

export type TechnicalTimelineItem =
  | { type: typeof TECHNICAL_ITEM_TYPES.STEP; event: TechnicalEvent }
  | { type: typeof TECHNICAL_ITEM_TYPES.GROUP; group: TechnicalTimelineGroup };

/** One rule, task or general bucket of the "Technical details" tree, in order of appearance. */
export type TechnicalTimelineGroup = {
  key: string;
  kind: TechnicalGroupKind;
  /** RULE only: the customer-visible concept, or null when the rule is unknown. */
  ruleConcept: string | null;
  /** TASK only: 1-based position of the task inside its rule. */
  taskIndex: number | null;
  /** Work steps and their groups share the same running/done states. */
  status: WorkStepStatus;
  durationMs: number;
  /** Steps in this group, including those inside its nested task groups. */
  stepCount: number;
  usage: UsageTotals | null;
  items: TechnicalTimelineItem[];
};
