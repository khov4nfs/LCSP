import {
  ASSESSMENT_DOMAIN_ERROR_CODES,
  REASSESSMENT_BUSINESS_CONTEXT_MODES,
  REASSESSMENT_ERROR_CODES,
  REASSESSMENT_EXECUTION_MODES,
  REASSESSMENT_LEGAL_VERSION_TYPES,
  REASSESSMENT_SCOPE_TYPES,
  REASSESSMENT_SELECTOR_TYPES,
  REASSESSMENT_TRIGGER_TYPES,
} from "@lcsp/contracts/assessment-domain";
import { BILLING_ERROR_CODES } from "@lcsp/contracts/billing";
import type { MessageKey } from "@lcsp/i18n";

/** The two screens of the flow: choose what to reassess, then review the exact plan before starting. */
export const REASSESSMENT_STEPS = {
  configure: "configure",
  review: "review",
} as const;
export type ReassessmentStep =
  (typeof REASSESSMENT_STEPS)[keyof typeof REASSESSMENT_STEPS];

/** Query parameter that opens the screen with "newest commit of the branch" preselected for each repository. */
export const REASSESSMENT_PREFILL = {
  param: "revision",
  latest: "latest",
} as const;

/** Code revisions a customer can choose per repository, in the order they are offered. */
export const REASSESSMENT_REVISION_OPTIONS = [
  {
    value: REASSESSMENT_SELECTOR_TYPES.SAME_COMMIT,
    labelKey: "assessment.reassessment.repositories.keep",
    descriptionKey: "assessment.reassessment.repositories.keepHint",
  },
  {
    value: REASSESSMENT_SELECTOR_TYPES.BRANCH,
    labelKey: "assessment.reassessment.repositories.branch",
    descriptionKey: "assessment.reassessment.repositories.branchHint",
  },
  {
    value: REASSESSMENT_SELECTOR_TYPES.COMMIT,
    labelKey: "assessment.reassessment.repositories.commit",
    descriptionKey: "assessment.reassessment.repositories.commitHint",
  },
  {
    value: REASSESSMENT_SELECTOR_TYPES.REF,
    labelKey: "assessment.reassessment.repositories.ref",
    descriptionKey: "assessment.reassessment.repositories.refHint",
  },
] as const satisfies ReadonlyArray<{
  value: string;
  labelKey: MessageKey;
  descriptionKey: MessageKey;
}>;

/** Text field shown under each revision choice that needs the customer to type something. */
export const REASSESSMENT_REVISION_INPUTS = {
  [REASSESSMENT_SELECTOR_TYPES.BRANCH]: {
    labelKey: "assessment.reassessment.repositories.branchLabel",
    placeholderKey: "assessment.reassessment.repositories.branchPlaceholder",
  },
  [REASSESSMENT_SELECTOR_TYPES.COMMIT]: {
    labelKey: "assessment.reassessment.repositories.commitLabel",
    placeholderKey: "assessment.reassessment.repositories.commitPlaceholder",
  },
  [REASSESSMENT_SELECTOR_TYPES.REF]: {
    labelKey: "assessment.reassessment.repositories.refLabel",
    placeholderKey: "assessment.reassessment.repositories.refPlaceholder",
  },
} as const satisfies Record<
  string,
  { labelKey: MessageKey; placeholderKey: MessageKey }
>;

export const REASSESSMENT_SCOPE_OPTIONS = [
  {
    value: REASSESSMENT_SCOPE_TYPES.PREVIOUS_SELECTED_RULES,
    labelKey: "assessment.reassessment.scope.previous",
  },
  {
    value: REASSESSMENT_SCOPE_TYPES.FULL_CATALOG,
    labelKey: "assessment.reassessment.scope.full",
    descriptionKey: "assessment.reassessment.scope.fullHint",
  },
  {
    value: REASSESSMENT_SCOPE_TYPES.CUSTOM,
    labelKey: "assessment.reassessment.scope.custom",
    descriptionKey: "assessment.reassessment.scope.customHint",
  },
] as const satisfies ReadonlyArray<{
  value: string;
  labelKey: MessageKey;
  descriptionKey?: MessageKey;
}>;

export const REASSESSMENT_CONTEXT_OPTIONS = [
  {
    value: REASSESSMENT_BUSINESS_CONTEXT_MODES.COLLECT_AGAIN,
    labelKey: "assessment.reassessment.context.collect",
    descriptionKey: "assessment.reassessment.context.collectHint",
  },
  {
    value: REASSESSMENT_BUSINESS_CONTEXT_MODES.CONFIRM_PREVIOUS,
    labelKey: "assessment.reassessment.context.confirm",
    descriptionKey: "assessment.reassessment.context.confirmHint",
  },
] as const satisfies ReadonlyArray<{
  value: string;
  labelKey: MessageKey;
  descriptionKey: MessageKey;
}>;

/** Legal-version choices; the screen adds the descriptions because they carry version labels. */
export const REASSESSMENT_LEGAL_VALUES = {
  same: REASSESSMENT_LEGAL_VERSION_TYPES.SAME_RULE_SET,
  latest: REASSESSMENT_LEGAL_VERSION_TYPES.LATEST_APPROVED,
  specific: REASSESSMENT_LEGAL_VERSION_TYPES.SPECIFIC_RULE_SET,
} as const;

export const REASSESSMENT_EXECUTION_OPTIONS = [
  {
    value: REASSESSMENT_EXECUTION_MODES.INCREMENTAL,
    labelKey: "assessment.reassessment.execution.incremental",
    descriptionKey: "assessment.reassessment.execution.incrementalHint",
  },
  {
    value: REASSESSMENT_EXECUTION_MODES.FULL,
    labelKey: "assessment.reassessment.execution.full",
    descriptionKey: "assessment.reassessment.execution.fullHint",
  },
] as const satisfies ReadonlyArray<{
  value: string;
  labelKey: MessageKey;
  descriptionKey: MessageKey;
}>;

/** Names of the form fields that more than one component reads or writes. */
export const REASSESSMENT_FIELDS = {
  repositories: "repositories",
  legalMode: "legalMode",
  ruleSetVersionId: "ruleSetVersionId",
  scopeType: "scopeType",
  customRuleIds: "customRuleIds",
  businessContextMode: "businessContextMode",
  executionMode: "executionMode",
} as const;

/** Validation message keys used by the form schema, so the schema file holds no display text. */
export const REASSESSMENT_VALIDATION_KEYS = {
  revisionRequired: "assessment.reassessment.errors.revisionRequired",
  commitInvalid: "assessment.reassessment.errors.commitInvalid",
  ruleSetRequired: "assessment.reassessment.errors.ruleSetRequired",
  rulesRequired: "assessment.reassessment.errors.rulesRequired",
  unmappedNotAcknowledged:
    "assessment.reassessment.errors.unmappedNotAcknowledged",
} as const satisfies Record<string, MessageKey>;

/** Customer wording for every refusal the reassessment API can answer with. */
export const REASSESSMENT_PROBLEM_MESSAGE_KEYS: Readonly<
  Record<string, MessageKey>
> = {
  [REASSESSMENT_ERROR_CODES.BASE_NOT_ELIGIBLE]:
    "assessment.reassessment.errors.baseNotEligible",
  [REASSESSMENT_ERROR_CODES.REPOSITORY_ACCESS_LOST]:
    "assessment.reassessment.errors.accessLost",
  [REASSESSMENT_ERROR_CODES.REVISION_NOT_RESOLVABLE]:
    "assessment.reassessment.errors.revisionNotResolvable",
  [REASSESSMENT_ERROR_CODES.RULE_SET_NOT_ADMITTED]:
    "assessment.reassessment.errors.ruleSetNotAdmitted",
  [REASSESSMENT_ERROR_CODES.PLAN_EXPIRED]:
    "assessment.reassessment.errors.planExpired",
  [REASSESSMENT_ERROR_CODES.PLAN_NOT_FOUND]:
    "assessment.reassessment.errors.planNotFound",
  [REASSESSMENT_ERROR_CODES.PLAN_DIGEST_MISMATCH]:
    "assessment.reassessment.errors.planChanged",
  [REASSESSMENT_ERROR_CODES.UNMAPPED_RULES_NOT_ACKNOWLEDGED]:
    "assessment.reassessment.errors.unmappedNotAcknowledged",
  [REASSESSMENT_ERROR_CODES.IDEMPOTENCY_CONFLICT]:
    "assessment.reassessment.errors.conflict",
  [BILLING_ERROR_CODES.paymentRequired]:
    "assessment.reassessment.errors.paymentRequired",
  [ASSESSMENT_DOMAIN_ERROR_CODES.REQUEST_INVALID]:
    "assessment.reassessment.errors.invalidRequest",
};

/** Problems after which the customer must preview again, because the plan can no longer be confirmed. */
export const REASSESSMENT_REPREVIEW_CODES: ReadonlySet<string> = new Set([
  REASSESSMENT_ERROR_CODES.PLAN_EXPIRED,
  REASSESSMENT_ERROR_CODES.PLAN_NOT_FOUND,
  REASSESSMENT_ERROR_CODES.PLAN_DIGEST_MISMATCH,
  REASSESSMENT_ERROR_CODES.IDEMPOTENCY_CONFLICT,
]);

/** Number of leading characters of a commit id shown to customers. */
export const REASSESSMENT_SHORT_COMMIT_LENGTH = 7;

/** Plain-language description of why a reassessment was started, shown on lineage surfaces. */
export const REASSESSMENT_TRIGGER_MESSAGE_KEYS = {
  [REASSESSMENT_TRIGGER_TYPES.MANUAL_RERUN]:
    "assessment.reassessment.origin.triggers.MANUAL_RERUN",
  [REASSESSMENT_TRIGGER_TYPES.MANUAL_CODE_REASSESSMENT]:
    "assessment.reassessment.origin.triggers.MANUAL_CODE_REASSESSMENT",
  [REASSESSMENT_TRIGGER_TYPES.MANUAL_LEGAL_REASSESSMENT]:
    "assessment.reassessment.origin.triggers.MANUAL_LEGAL_REASSESSMENT",
  [REASSESSMENT_TRIGGER_TYPES.MANUAL_CODE_AND_LEGAL_REASSESSMENT]:
    "assessment.reassessment.origin.triggers.MANUAL_CODE_AND_LEGAL_REASSESSMENT",
  [REASSESSMENT_TRIGGER_TYPES.MONITORED_CODE_REASSESSMENT]:
    "assessment.reassessment.origin.triggers.MONITORED_CODE_REASSESSMENT",
  [REASSESSMENT_TRIGGER_TYPES.MONITORED_LEGAL_REASSESSMENT]:
    "assessment.reassessment.origin.triggers.MONITORED_LEGAL_REASSESSMENT",
  [REASSESSMENT_TRIGGER_TYPES.MONITORED_CODE_AND_LEGAL_REASSESSMENT]:
    "assessment.reassessment.origin.triggers.MONITORED_CODE_AND_LEGAL_REASSESSMENT",
} as const satisfies Record<string, MessageKey>;
