import type {
  ModelPricingCoverageRow,
  CreateModelTariffSnapshotResponse,
  ModelTariffRateScheduleView,
  ModelTariffAssignmentView,
  ModelTariffDraftView,
  ModelTariffSnapshotView,
} from "@lcsp/contracts/billing";

/**
 * Discriminator constants for the read-only Admin Model Pricing inspection dialog.
 * Why: Eliminates raw string-literal unions and maintains canonical SCREAMING_SNAKE_CASE values.
 * How: Defined as an `as const` object with a derived union type.
 * Invariants: Covers every inspectable entity rendered on `/admin/pricing`.
 */
export const PRICING_DETAIL_KINDS = {
  coverage: "COVERAGE",
  assignment: "ASSIGNMENT",
  draft: "DRAFT",
  snapshot: "SNAPSHOT",
} as const;

export type PricingDetailKind =
  (typeof PRICING_DETAIL_KINDS)[keyof typeof PRICING_DETAIL_KINDS];

export type PricingDetailTarget =
  | {
      kind: typeof PRICING_DETAIL_KINDS.coverage;
      item: ModelPricingCoverageRow;
    }
  | {
      kind: typeof PRICING_DETAIL_KINDS.assignment;
      item: ModelTariffAssignmentView;
      snapshot: ModelTariffSnapshotView | null;
    }
  | { kind: typeof PRICING_DETAIL_KINDS.draft; item: ModelTariffDraftView }
  | {
      kind: typeof PRICING_DETAIL_KINDS.snapshot;
      item: ModelTariffSnapshotView;
    };

export type AdminModelPriceFormProps = {
  initialCoverage?: ModelPricingCoverageRow | null;
  onSaved?: (result: CreateModelTariffSnapshotResponse) => void;
};

export type AdminPriceRateFieldsProps = {
  currentRates?: ModelTariffRateScheduleView | null;
};

export type AdminPricingSummaryProps = {
  models: number;
  gaps: number;
  assignments: number;
  snapshots: number;
};
export type AdminPricingFiltersFormProps = {
  filters: import("../schemas/admin-pricing.schema").AdminPricingFilters;
  onApply: (
    filters: import("../schemas/admin-pricing.schema").AdminPricingFilters,
  ) => void;
  onReset: () => void;
  providers: string[];
  models: string[];
};

export type PricingDetailField = { field: string; value: string };
export type AdminPricingDetailDialogProps = {
  target: PricingDetailTarget | null;
  locale: import("@lcsp/contracts/shared").Locale;
  onClose: () => void;
  onCopyId: (id: string) => void;
  copiedId?: string | null;
  copyFailed?: boolean;
  copyNotice?: string | null;
};
export type PricingRateScheduleProps = {
  rates: ModelTariffRateScheduleView;
  locale: import("@lcsp/contracts/shared").Locale;
  technical?: boolean;
};

export type PricingAssumptionsProps = {
  assumptions: import("@lcsp/contracts/billing").OperationalAssumptions;
};

export type PricingPriceReview = {
  data: import("../schemas/admin-model-price-form.schema").AdminModelPriceFormData;
  request: import("@lcsp/contracts/billing").CreateModelTariffSnapshotInput;
  modelName: string;
};
export type AdminPriceComparisonProps = AdminPriceRateFieldsProps & {
  newRates: import("@lcsp/contracts/billing").CreateModelTariffSnapshotInput;
  draft: import("../schemas/admin-model-price-form.schema").AdminModelPriceFormData;
};
export type AdminPriceConfirmationProps = AdminPriceRateFieldsProps & {
  review: PricingPriceReview;
  pending: boolean;
  onBack: () => void;
  onConfirm: () => void;
};

// History joins each interval to its pinned price; versions without intervals remain explicit.
export type PricingHistoryRow = {
  id: string;
  snapshot: ModelTariffSnapshotView | null;
  assignment: ModelTariffAssignmentView | null;
  target: PricingDetailTarget;
};
export type AdminPricingHistoryTableProps = {
  dbUtcNow: string;
  onCancel: (row: PricingHistoryRow) => void;
  rows: readonly PricingHistoryRow[];
  hasActiveFilters: boolean;
  locale: import("@lcsp/contracts/shared").Locale;
  onResetFilters: () => void;
  onInspect: (target: PricingDetailTarget) => void;
};

export type AdminPricingRecordActionsProps = {
  kind: PricingDetailTarget["kind"];
  id?: string | null;
  copiedId?: string | null;
  onInspect: () => void;
  onCopyId?: (id: string) => void;
  onCancel?: () => void;
};
export type AdminCancelPriceDialogProps = {
  row: PricingHistoryRow;
  locale: import("@lcsp/contracts/shared").Locale;
  onClose: () => void;
  onCancelled: () => void;
};

// Rate inputs share RHF wiring across the default and optional TTL schedules.
export type AdminPriceRateInputProps = {
  field:
    | (typeof import("../config/admin-ai-configuration.config").AI_PRICE_FIELDS)[number]
    | (typeof import("../config/admin-ai-configuration.config").AI_CACHE_TTL_PRICE_FIELDS)[number];
};
