import {
  CUSTOMER_TARIFF_DRAFT_STATUSES,
  MODEL_PRICING_SCOPES,
  MODEL_USAGE_DEBIT_MODES,
  PRICING_ASSIGNMENT_STATUSES,
  TOKEN_BUCKET_POLICIES,
  type ModelUsageDebitMode,
  type CustomerTariffDraftStatus,
  type ModelPricingScope,
  type PricingAssignmentStatus,
  type TokenBucketPolicy,
} from "@lcsp/contracts/billing";
import type { MessageKey } from "@lcsp/i18n";
import { TagsIcon, HistoryIcon, type LucideIcon } from "lucide-react";

/**
 * Default filter form values for the read-only Admin Model Pricing workbench.
 * Why: Keeps React Hook Form initialization deterministic and aligned with empty query parameters.
 * How: Uses empty strings for optional text/select inputs and `false` for `coverageGapOnly`.
 * Invariants: Resetting the form always returns to this exact initial state.
 */
export const DEFAULT_ADMIN_PRICING_FILTERS = {
  provider: "",
  resolvedModel: "",
  scope: "",
  status: "",
  coverageGapOnly: false,
} as const;

export const PRICING_SCOPE_OPTIONS = [
  MODEL_PRICING_SCOPES.exactModel,
  MODEL_PRICING_SCOPES.providerDefault,
  MODEL_PRICING_SCOPES.globalDefault,
] as const;

export const PRICING_ASSIGNMENT_STATUS_OPTIONS = [
  PRICING_ASSIGNMENT_STATUSES.cancelled,
  PRICING_ASSIGNMENT_STATUSES.active,
  PRICING_ASSIGNMENT_STATUSES.scheduled,
  PRICING_ASSIGNMENT_STATUSES.superseded,
] as const;

export const PRICING_SCOPE_LABEL_KEYS: Record<ModelPricingScope, MessageKey> = {
  [MODEL_PRICING_SCOPES.exactModel]: "pages.admin.pricing.scopes.EXACT_MODEL",
  [MODEL_PRICING_SCOPES.providerDefault]:
    "pages.admin.pricing.scopes.PROVIDER_DEFAULT",
  [MODEL_PRICING_SCOPES.globalDefault]:
    "pages.admin.pricing.scopes.GLOBAL_DEFAULT",
};

export const PRICING_ASSIGNMENT_STATUS_LABEL_KEYS: Record<
  PricingAssignmentStatus,
  MessageKey
> = {
  [PRICING_ASSIGNMENT_STATUSES.cancelled]:
    "pages.admin.pricing.assignmentStatuses.CANCELLED",
  [PRICING_ASSIGNMENT_STATUSES.active]:
    "pages.admin.pricing.assignmentStatuses.ACTIVE",
  [PRICING_ASSIGNMENT_STATUSES.scheduled]:
    "pages.admin.pricing.assignmentStatuses.SCHEDULED",
  [PRICING_ASSIGNMENT_STATUSES.superseded]:
    "pages.admin.pricing.assignmentStatuses.SUPERSEDED",
};

export const PRICING_DRAFT_STATUS_LABEL_KEYS: Record<
  CustomerTariffDraftStatus,
  MessageKey
> = {
  [CUSTOMER_TARIFF_DRAFT_STATUSES.draft]:
    "pages.admin.pricing.draftStatuses.DRAFT",
  [CUSTOMER_TARIFF_DRAFT_STATUSES.published]:
    "pages.admin.pricing.draftStatuses.PUBLISHED",
  [CUSTOMER_TARIFF_DRAFT_STATUSES.abandoned]:
    "pages.admin.pricing.draftStatuses.ABANDONED",
};

export const TOKEN_BUCKET_POLICY_LABEL_KEYS: Record<
  TokenBucketPolicy,
  MessageKey
> = {
  [TOKEN_BUCKET_POLICIES.separateRate]:
    "pages.admin.pricing.bucketPolicies.SEPARATE_RATE",
  [TOKEN_BUCKET_POLICIES.useOutputRate]:
    "pages.admin.pricing.bucketPolicies.USE_OUTPUT_RATE",
  [TOKEN_BUCKET_POLICIES.includedInOutput]:
    "pages.admin.pricing.bucketPolicies.INCLUDED_IN_OUTPUT",
  [TOKEN_BUCKET_POLICIES.unsupported]:
    "pages.admin.pricing.bucketPolicies.UNSUPPORTED",
};

export const PRICING_DEBIT_MODE_LABEL_KEYS = {
  [MODEL_USAGE_DEBIT_MODES.ON]: "pages.admin.pricing.debitModeValues.ON",
  [MODEL_USAGE_DEBIT_MODES.OFF]: "pages.admin.pricing.debitModeValues.OFF",
  [MODEL_USAGE_DEBIT_MODES.SHADOW]:
    "pages.admin.pricing.debitModeValues.SHADOW",
} as const satisfies Record<ModelUsageDebitMode, MessageKey>;

// UI-only navigation keeps the large read-only tables accessible without stacking them vertically.
export const PRICING_VIEW_IDS = {
  coverage: "COVERAGE",
  snapshots: "SNAPSHOTS",
} as const;
export const PRICING_VIEW_OPTIONS = [
  {
    value: PRICING_VIEW_IDS.coverage,
    icon: TagsIcon,
    label: "pages.admin.pricing.navigation.coverage",
  },
  {
    value: PRICING_VIEW_IDS.snapshots,
    icon: HistoryIcon,
    label: "pages.admin.pricing.navigation.snapshots",
  },
] as const satisfies readonly {
  value: string;
  label: MessageKey;
  icon: LucideIcon;
}[];

// Bound the displayed table independently of the loaded reporting inventory.
export const PRICING_TABLE_PAGE_SIZE = 20;

// Operational counts are data, not four independent decorated KPI cards.
export const PRICING_SUMMARY_FIELDS = [
  { key: "models", label: "pages.admin.pricing.workbench.models" },
  { key: "assignments", label: "pages.admin.pricing.workbench.assignments" },
  { key: "snapshots", label: "pages.admin.pricing.workbench.snapshots" },
  { key: "gaps", label: "pages.admin.pricing.workbench.gaps" },
] as const satisfies readonly {
  key: keyof import("../types/admin-pricing.types").AdminPricingSummaryProps;
  label: MessageKey;
}[];

// One bucket inventory keeps displayed credit rates and raw technical rates in parity.
export const PRICING_DETAIL_RATE_FIELDS = [
  { rate: "inputMicrocreditsPerMillion", label: "inputRate" },
  { rate: "outputMicrocreditsPerMillion", label: "outputRate" },
  {
    rate: "cachedInputMicrocreditsPerMillion",
    label: "cachedInputRate",
    policy: "cachedInputPolicy",
  },
  {
    rate: "cacheWriteMicrocreditsPerMillion",
    label: "cacheWriteRate",
    policy: "cacheWritePolicy",
  },
  { rate: "cacheWrite5mMicrocreditsPerMillion", label: "cacheWrite5mRate" },
  { rate: "cacheWrite1hMicrocreditsPerMillion", label: "cacheWrite1hRate" },
  {
    rate: "reasoningMicrocreditsPerMillion",
    label: "reasoningRate",
    policy: "reasoningPolicy",
  },
] as const;
