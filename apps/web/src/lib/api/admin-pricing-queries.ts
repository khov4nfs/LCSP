"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BILLING_ERROR_CODES,
  cancelModelTariffAssignmentSchema,
  cancelModelTariffAssignmentResponseSchema,
  type CancelModelTariffAssignmentInput,
  adminModelPricingOverviewQuerySchema,
  adminModelPricingOverviewResponseSchema,
  type AdminModelPricingOverviewQuery,
} from "@lcsp/contracts/billing";
import { apiRequest } from "./api-request";
import { apiQueryKeys } from "./query-keys";

/**
 * Business purpose: Subscribe to the read-only Admin Model Pricing overview for the selected filters.
 *
 * Business rules:
 * - Include the normalized query object in `apiQueryKeys.admin.modelPricing` so filter transitions
 *   invalidate and cache independently.
 * - Validate both outbound query parameters and inbound response payloads against `@lcsp/contracts/billing`.
 *
 * Execution flow:
 * 1. Register a TanStack Query subscription keyed by `apiQueryKeys.admin.modelPricing(query)`.
 * 2. Execute the read-only BFF loader inside `queryFn` and return the typed query state.
 *
 * Failure cases:
 * - BFF HTTP failures, schema mismatches, or malformed payloads surface as query errors so
 *   the UI fails closed with an error alert rather than showing fallback rates.
 *
 * Side effects:
 * - Registers a read-only React Query subscription against `/api/admin/billing/model-pricing`.
 */
export function useAdminModelPricingOverviewQuery(
  query: AdminModelPricingOverviewQuery = {},
) {
  return useQuery({
    queryKey: apiQueryKeys.admin.modelPricing(query),
    /**
     * Business purpose: Fetch and strictly validate the Admin Model Pricing overview from the Next.js BFF.
     *
     * Business rules:
     * - Strip undefined filter entries before constructing query parameters.
     * - Reject non-`ok` envelopes and any response failing `adminModelPricingOverviewResponseSchema`.
     *
     * Execution flow:
     * 1. Validate `query` with `adminModelPricingOverviewQuerySchema.parse`.
     * 2. Serialize defined entries into `URLSearchParams` and invoke `apiRequest`.
     * 3. Throw on error envelopes and parse the payload with `adminModelPricingOverviewResponseSchema`.
     *
     * Failure cases:
     * - Throws an Error carrying the reported `problemCode` (or `BILLING_VALIDATION_FAILED`) on failure.
     * - Throws ZodError if the BFF payload violates strict contract schemas.
     *
     * Side effects:
     * - Executes one read-only HTTP GET to `/api/admin/billing/model-pricing`; no pricing mutations.
     */
    queryFn: async () => {
      // Why: Enforce contract compliance on both outgoing filter parameters and incoming BFF payloads.
      // How: Parse query via Zod, omit undefined keys from URLSearchParams, call shared `apiRequest`, and validate response.
      // Invariants: Zero mutation requests and strict rejection of uncontracted fields or malformed posture.
      const validatedQuery = adminModelPricingOverviewQuerySchema.parse(query);
      const params = new URLSearchParams(
        Object.entries(validatedQuery)
          .filter(([, value]) => value !== undefined)
          .map(([key, value]) => [key, String(value)]),
      );
      const url =
        params.size > 0
          ? `/api/admin/billing/model-pricing?${params.toString()}`
          : "/api/admin/billing/model-pricing";
      const response = await apiRequest(url);
      if (!response.ok) {
        throw new Error(
          response.problemCode ?? BILLING_ERROR_CODES.validationFailed,
        );
      }
      return adminModelPricingOverviewResponseSchema.parse(response.payload);
    },
  });
}

/**
 * Business purpose: Cancel an upcoming price period and refresh all affected coverage/history reads.
 * Business rules:
 * - Send only the ID and expected version; never retry automatically or change rates in the browser.
 * Execution flow: 1. Validate the cancellation input. 2. POST through the authenticated BFF. 3. Validate the returned state. 4. Invalidate pricing reads.
 * Failure cases:
 * - Stale/started periods and network failures remain explicit mutation errors.
 * Side effects:
 * - One cancellation command may restore a predecessor period; no wallet changes or model calls.
 */
export function useCancelAdminPriceSchedule() {
  const cache = useQueryClient();
  return useMutation({
    retry: false,
    /**
     * Business purpose: Send an explicit administrator cancellation confirmation.
     * Business rules:
     * - Canonical schema rejects extra payload fields; only the server decides whether the period is still future.
     * Execution flow: 1. Validate input. 2. Send POST. 3. Parse the canonical response.
     * Failure cases:
     * - Preserve server failure code for the dialog without exposing raw diagnostics.
     * Side effects:
     * - Issues one authenticated cancellation request.
     */
    mutationFn: async ({
      id,
      ...input
    }: CancelModelTariffAssignmentInput & { id: string }) => {
      const response = await apiRequest(
        `/api/admin/billing/model-pricing/assignments/${encodeURIComponent(id)}/cancel`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(cancelModelTariffAssignmentSchema.parse(input)),
        },
      );
      if (!response.ok)
        throw new Error(
          response.problemCode ?? BILLING_ERROR_CODES.validationFailed,
        );
      return cancelModelTariffAssignmentResponseSchema.parse(response.payload);
    },
    /**
     * Business purpose: Refresh restored coverage and the cancelled history row together.
     * Business rules:
     * - Invalidate every filter variant, not just the currently visible page.
     * Execution flow: 1. Invalidate the pricing query namespace.
     * Failure cases:
     * - Read failures remain query errors, never synthetic success data.
     * Side effects:
     * - Refreshes browser pricing metadata.
     */
    onSuccess: () =>
      cache.invalidateQueries({
        queryKey: ["admin", "billing", "model-pricing"],
      }),
  });
}
