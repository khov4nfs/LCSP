import { RULE_SET_DIFF_CHANGE_KINDS } from "@lcsp/contracts/compliance-rule-set";
import { STATUS_BADGE_TONES } from "@/components/atoms/status-badge";

/** Filter choices for the Rule Set comparison; ALL plus one entry per change kind. */
export const DIFF_FILTERS = {
  ALL: "ALL",
  ADDED: RULE_SET_DIFF_CHANGE_KINDS.ADDED,
  REMOVED: RULE_SET_DIFF_CHANGE_KINDS.REMOVED,
  CHANGED: RULE_SET_DIFF_CHANGE_KINDS.CHANGED,
} as const;
export type DiffFilter = (typeof DIFF_FILTERS)[keyof typeof DIFF_FILTERS];

// Legacy diff rows without a group still get a review tab.
export const DIFF_UNGROUPED = "UNGROUPED";
// Local display states for the version review tabs.
export const RULE_SET_REVIEW_TABS = {
  GROUPS: "GROUPS",
  COMPARISON: "COMPARISON",
} as const;

/** Show twenty changes per page to reduce navigation through long comparisons. */
export const RULE_SET_DIFF_PAGE_SIZE = 20;

/** Load state of the server-side change preview that gates publication. */
export const DIFF_PREVIEW_STATUSES = {
  PENDING: "pending",
  SUCCESS: "success",
  ERROR: "error",
} as const;
export type DiffPreviewStatus =
  (typeof DIFF_PREVIEW_STATUSES)[keyof typeof DIFF_PREVIEW_STATUSES];

/** Visual tone per change kind; maps onto the shared StatusBadge tones. */
export const DIFF_KIND_TONES = {
  [RULE_SET_DIFF_CHANGE_KINDS.ADDED]: STATUS_BADGE_TONES.success,
  [RULE_SET_DIFF_CHANGE_KINDS.REMOVED]: STATUS_BADGE_TONES.danger,
  [RULE_SET_DIFF_CHANGE_KINDS.CHANGED]: STATUS_BADGE_TONES.warning,
} as const;

/** Display order of the filter buttons. */
export const DIFF_FILTER_ORDER = [
  DIFF_FILTERS.ALL,
  DIFF_FILTERS.ADDED,
  DIFF_FILTERS.REMOVED,
  DIFF_FILTERS.CHANGED,
] as const;

/** i18n key for each filter button label. */
export const DIFF_FILTER_LABEL_KEYS = {
  [DIFF_FILTERS.ALL]: "pages.complianceRuleSets.diff.filterAll",
  [DIFF_FILTERS.ADDED]: "pages.complianceRuleSets.diff.kind.ADDED",
  [DIFF_FILTERS.REMOVED]: "pages.complianceRuleSets.diff.kind.REMOVED",
  [DIFF_FILTERS.CHANGED]: "pages.complianceRuleSets.diff.kind.CHANGED",
} as const;

/** URL flag that opens the comparison section on a Rule Set result page (`?compare=1`). */
export const RULE_SET_COMPARE_QUERY = {
  PARAM: "compare",
  ENABLED: "1",
} as const;

/** Admin route of the Rule Set history and result pages. */
export const COMPLIANCE_RULE_SETS_ROUTE = "/admin/compliance-rule-sets";
