"use client";

import { useQuery } from "@tanstack/react-query";
import {
  fetchAdminBilling,
  type AdminBillingQuery,
} from "./admin-billing-client";
import { apiQueryKeys } from "./query-keys";

/**
 * Business purpose: Cache Admin payment reports by their complete server query scope.
 * Business rules:
 * - Wait for URL hydration when requested; isolate search and pagination within the Admin cache namespace.
 * Execution flow:
 * 1. Build the complete query key and delegate loading to the validated domain client.
 * Failure cases:
 * - Transport errors propagate to query error state instead of returning fake totals.
 * Side effects:
 * - Read-only fetching and query cache updates.
 */
export function useAdminBillingQuery(query: AdminBillingQuery, enabled = true) {
  return useQuery({
    enabled,
    queryKey: apiQueryKeys.admin.billing(
      query.period,
      query.status,
      query.gateway,
      query.page,
      query.pageSize,
      query.search ?? "",
    ),
    queryFn: () => fetchAdminBilling(query),
  });
}
