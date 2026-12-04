import type {
  AdminUsageAnalytics,
  UsageAnalyticsSummary,
  AdminUsageQuery,
} from "@lcsp/contracts/billing";
import type { AdminUsageFilters } from "../schemas/admin-usage.schema";
export type UsageFiltersProps = {
  query?: AdminUsageQuery;
  assessments?: { key: string; label?: string | null }[];
  emails?: string[];
  onApply: (filters: AdminUsageFilters) => void;
};
export type UsageMetricsProps = { summary: UsageAnalyticsSummary };
export type UsageInvocation = AdminUsageAnalytics["items"][number];
export type UsageInvocationsProps = { items: UsageInvocation[] };

// Chart types reference the canonical API breakdown instead of duplicating its payload shape.
export type UsageChartRow = AdminUsageAnalytics["breakdowns"][number];
export type UsageChartMetric =
  (typeof import("../config/admin-usage.config").USAGE_CHART_METRICS)[keyof typeof import("../config/admin-usage.config").USAGE_CHART_METRICS];

export interface UsageComparisonChartProps {
  rows: UsageChartRow[];
  metric: UsageChartMetric;
  title: string;
  onSelect: (key: string) => void;
}

export interface UsageNavigationState {
  tab: string;
  metric: UsageChartMetric;
  modelGroup: string;
}
