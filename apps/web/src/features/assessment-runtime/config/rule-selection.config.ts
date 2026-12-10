import { RULE_AUDIT_PROGRESS_STATES } from "@lcsp/contracts/assessment-domain";
import { STATUS_BADGE_TONES } from "@/components/atoms/status-badge";
import type { StatusBadgeTone } from "@/components/atoms/status-badge";
import type {
  PreviousResultKind,
  RuleAuditProgressState,
} from "../types/rule-selection.types";

/** Sentinel value of a filter select meaning "no restriction"; never a catalog value. */
export const RULE_FILTER_ALL = "ALL";

/** Status tone of a rule's durable progress state (Figma `LCSP Data / Status`). */
export const RULE_PROGRESS_BADGE_TONES: Record<
  RuleAuditProgressState,
  StatusBadgeTone
> = {
  [RULE_AUDIT_PROGRESS_STATES.NOT_SELECTED]: STATUS_BADGE_TONES.muted,
  [RULE_AUDIT_PROGRESS_STATES.QUEUED]: STATUS_BADGE_TONES.info,
  [RULE_AUDIT_PROGRESS_STATES.INVESTIGATING]: STATUS_BADGE_TONES.info,
  [RULE_AUDIT_PROGRESS_STATES.WAITING_FOR_CUSTOMER]: STATUS_BADGE_TONES.warning,
  [RULE_AUDIT_PROGRESS_STATES.RESULT_READY]: STATUS_BADGE_TONES.success,
  [RULE_AUDIT_PROGRESS_STATES.FAILED]: STATUS_BADGE_TONES.danger,
  [RULE_AUDIT_PROGRESS_STATES.INTERRUPTED]: STATUS_BADGE_TONES.danger,
  [RULE_AUDIT_PROGRESS_STATES.STALE]: STATUS_BADGE_TONES.warning,
};

/** Customer-facing "Previous result" of a rule in the selection table, the scope banner and the run cards (Figma 76-78 status badges). */
export const PREVIOUS_RESULT_KINDS = {
  COMPLIANT: "COMPLIANT",
  NON_COMPLIANT: "NON_COMPLIANT",
  // The auditor looked and could not settle the rule from the evidence: a recorded result, not a missing one.
  INSUFFICIENT_EVIDENCE: "INSUFFICIENT_EVIDENCE",
  NEEDS_INFORMATION: "NEEDS_INFORMATION",
  NOT_REQUESTED: "NOT_REQUESTED",
} as const;

/** Status tone per previous result (Figma `LCSP Data / Status` success, danger, warning and muted masters). */
export const PREVIOUS_RESULT_TONES: Record<
  PreviousResultKind,
  StatusBadgeTone
> = {
  [PREVIOUS_RESULT_KINDS.COMPLIANT]: STATUS_BADGE_TONES.success,
  [PREVIOUS_RESULT_KINDS.NON_COMPLIANT]: STATUS_BADGE_TONES.danger,
  [PREVIOUS_RESULT_KINDS.INSUFFICIENT_EVIDENCE]: STATUS_BADGE_TONES.warning,
  [PREVIOUS_RESULT_KINDS.NEEDS_INFORMATION]: STATUS_BADGE_TONES.warning,
  [PREVIOUS_RESULT_KINDS.NOT_REQUESTED]: STATUS_BADGE_TONES.muted,
};

/** Message key (under `pages.assessmentWorkspace.selectedAudit.`) of each previous result label. */
export const PREVIOUS_RESULT_LABEL_KEYS: Record<PreviousResultKind, string> = {
  [PREVIOUS_RESULT_KINDS.COMPLIANT]: "previousCompliant",
  [PREVIOUS_RESULT_KINDS.NON_COMPLIANT]: "previousNonCompliant",
  [PREVIOUS_RESULT_KINDS.INSUFFICIENT_EVIDENCE]: "previousInsufficientEvidence",
  [PREVIOUS_RESULT_KINDS.NEEDS_INFORMATION]: "previousNeedsInformation",
  [PREVIOUS_RESULT_KINDS.NOT_REQUESTED]: "previousNotRequested",
};

/** Current-run badge of a rule card (Figma 77 "Ready" / "Running"): tone and message key per durable progress state. */
export const RUN_STATUS_BADGES: Record<
  RuleAuditProgressState,
  { tone: StatusBadgeTone; labelKey: string }
> = {
  [RULE_AUDIT_PROGRESS_STATES.NOT_SELECTED]: {
    tone: STATUS_BADGE_TONES.muted,
    labelKey: "runStatusNotRequested",
  },
  [RULE_AUDIT_PROGRESS_STATES.QUEUED]: {
    tone: STATUS_BADGE_TONES.info,
    labelKey: "runStatusQueued",
  },
  [RULE_AUDIT_PROGRESS_STATES.INVESTIGATING]: {
    tone: STATUS_BADGE_TONES.info,
    labelKey: "runStatusRunning",
  },
  [RULE_AUDIT_PROGRESS_STATES.WAITING_FOR_CUSTOMER]: {
    tone: STATUS_BADGE_TONES.warning,
    labelKey: "runStatusWaiting",
  },
  [RULE_AUDIT_PROGRESS_STATES.RESULT_READY]: {
    tone: STATUS_BADGE_TONES.success,
    labelKey: "runStatusReady",
  },
  [RULE_AUDIT_PROGRESS_STATES.FAILED]: {
    tone: STATUS_BADGE_TONES.danger,
    labelKey: "runStatusFailed",
  },
  [RULE_AUDIT_PROGRESS_STATES.INTERRUPTED]: {
    tone: STATUS_BADGE_TONES.danger,
    labelKey: "runStatusInterrupted",
  },
  [RULE_AUDIT_PROGRESS_STATES.STALE]: {
    tone: STATUS_BADGE_TONES.warning,
    labelKey: "runStatusStale",
  },
};
