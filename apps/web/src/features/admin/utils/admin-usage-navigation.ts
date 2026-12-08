import {
  USAGE_CHART_METRICS,
  USAGE_DASHBOARD_TABS,
  USAGE_MODEL_GROUPS,
} from "../config/admin-usage.config";
import { USAGE_ANALYTICS_DIMENSIONS } from "@lcsp/contracts/billing";
import type { UsageNavigationState } from "../types/admin-usage.types";

/**
 * Business purpose: Restore the selected Admin usage task from a refreshable link.
 * Business rules:
 * - Only declared tabs, dimensions and metrics are accepted; URL state grants no API authority.
 * Execution flow: 1. Read navigation parameters. 2. Match canonical UI options. 3. Default only missing or invalid values.
 * Failure cases:
 * - Unsupported values fall back to overview, credits and agent grouping without affecting report access.
 * Side effects:
 * - Pure query-string parsing; no browser or storage writes.
 */
export function readUsageNavigation(search: string): UsageNavigationState {
  const params = new URLSearchParams(search);
  return {
    tab:
      Object.values(USAGE_DASHBOARD_TABS).find(
        (value) => value === params.get("tab"),
      ) ?? USAGE_DASHBOARD_TABS.overview,
    metric:
      Object.values(USAGE_CHART_METRICS).find(
        (value) => value === params.get("metric"),
      ) ?? USAGE_CHART_METRICS.credits,
    modelGroup:
      USAGE_MODEL_GROUPS.find((value) => value === params.get("group")) ??
      USAGE_ANALYTICS_DIMENSIONS.AGENT_ROLE,
  };
}

/**
 * Business purpose: Keep the usage task addressable without replacing unrelated URL parameters.
 * Business rules:
 * - Navigation includes no credentials or report payload; the current route/hash and Next history state are preserved by the caller.
 * Execution flow: 1. Clone the current URL. 2. Set tab, metric and group. 3. Return the new URL.
 * Failure cases:
 * - An invalid base URL rejects rather than redirecting to another origin.
 * Side effects:
 * - Pure URL construction; never performs navigation or persistence itself.
 */
export function usageNavigationUrl(
  current: string,
  state: UsageNavigationState,
): URL {
  const url = new URL(current);
  url.searchParams.set("tab", state.tab);
  url.searchParams.set("metric", state.metric);
  url.searchParams.set("group", state.modelGroup);
  return url;
}
