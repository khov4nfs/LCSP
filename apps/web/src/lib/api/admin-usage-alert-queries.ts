"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  usageAlertOverviewSchema,
  usageAlertSettingsSchema,
  type UsageAlertSettings,
  BILLING_ERROR_CODES,
} from "@lcsp/contracts/billing";
import { apiRequest } from "./api-request";
const key = ["admin", "usage-alert-settings"] as const;
/**
 * Business purpose: Load shared dashboard policy and current UTC-day usage for warning evaluation.
 * Business rules:
 * - Daily totals are independent of the selected report window; successful payloads must validate.
 * Execution flow: 1. Read Admin BFF. 2. Parse daily overview. 3. Refresh periodically while mounted.
 * Failure cases:
 * - Auth and network failures remain errors, never a fabricated disabled policy.
 * Side effects:
 * - Authenticated reads every minute; no runtime enforcement or notifications.
 */
export function useUsageAlertOverview() {
  return useQuery({
    queryKey: key,
    refetchInterval: 60000,
    // Why: Keep alert settings fresh for 60s across tab switches without triggering extra remote DB reads.
    staleTime: 60_000,
    /**
     * Business purpose: Fetch the validated daily warning overview.
     * Business rules:
     * - Daily usage is server-owned and independent of dashboard report filters.
     * Execution flow: 1. GET BFF. 2. Reject failure. 3. Parse response.
     * Failure cases:
     * - Network, authorization and payload errors reject the query.
     * Side effects:
     * - One authenticated read.
     */
    queryFn: async () => {
      const response = await apiRequest("/api/admin/usage/alert-settings");
      if (!response.ok)
        throw new Error(
          response.problemCode ?? BILLING_ERROR_CODES.validationFailed,
        );
      return usageAlertOverviewSchema.parse(response.payload);
    },
  });
}
/**
 * Business purpose: Save versioned dashboard warning thresholds for all Admins.
 * Business rules:
 * - No automatic retry of stale policy; a save only changes warning settings.
 * Execution flow: 1. Validate input. 2. PUT BFF. 3. Validate saved policy. 4. Refresh policy cache.
 * Failure cases:
 * - Conflicts and validation failures are displayed to the editor.
 * Side effects:
 * - One settings write and cache invalidation; no debit or provider dispatch.
 */
export function useSaveUsageAlerts() {
  const client = useQueryClient();
  return useMutation({
    retry: false,
    /**
     * Business purpose: Submit a versioned warning policy explicitly approved by Admin.
     * Business rules:
     * - Canonical schema validates all limits; never auto-retry conflicts.
     * Execution flow: 1. Validate input. 2. PUT BFF. 3. Parse saved policy.
     * Failure cases:
     * - Conflicts or network failures reject without editing the form draft.
     * Side effects:
     * - One shared settings mutation.
     */
    mutationFn: async (input: UsageAlertSettings) => {
      const response = await apiRequest("/api/admin/usage/alert-settings", {
        method: "PUT",
        body: JSON.stringify(usageAlertSettingsSchema.parse(input)),
      });
      if (!response.ok)
        throw new Error(
          response.problemCode ?? BILLING_ERROR_CODES.validationFailed,
        );
      return usageAlertSettingsSchema.parse(response.payload);
    },
    /**
     * Business purpose: Refresh all views after a warning policy was saved.
     * Business rules:
     * - Only the warning-policy cache is invalidated.
     * Execution flow: 1. Invalidate the shared policy query.
     * Failure cases:
     * - Refresh errors remain query errors without changing runtime state.
     * Side effects:
     * - Refetches warning settings for subscribed views.
     */
    onSuccess: () => client.invalidateQueries({ queryKey: key }),
  });
}
