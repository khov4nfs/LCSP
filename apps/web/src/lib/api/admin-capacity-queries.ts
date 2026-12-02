"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  rootCapacityControlResultSchema,
  rootCapacityStatusSchema,
  type RootCapacityControlInput,
} from "@lcsp/contracts/assessment-domain";
import { SHARED_ERROR_CODES } from "@lcsp/contracts/shared";
import { ApiRequestError, apiRequest } from "./api-request";
import { apiQueryKeys } from "./query-keys";

const CAPACITY_ENDPOINT = "/api/admin/assessment-root-capacity";

/**
 * Business purpose: Subscribe the Admin to the authoritative processing capacity, live reservation counts and change history.
 * Business rules:
 * - Only contract-validated backend data is shown; failures surface as errors, never as synthetic zero capacity.
 * Execution flow:
 * 1. Read the capacity BFF through apiRequest. 2. Parse the status projection.
 * Failure cases:
 * - Problem envelopes or malformed payloads throw to the page error state.
 * Side effects:
 * - One read-only BFF request per cache miss or refresh.
 */
export function useAdminCapacityQuery() {
  return useQuery({
    queryKey: apiQueryKeys.admin.capacity(),
    /**
     * Business purpose: Fetch the authoritative capacity status for the Admin page.
     * Business rules:
     * - An unreadable status is an error, never an empty or zero-capacity substitute.
     * Execution flow:
     * 1. Read the BFF through apiRequest.
     * 2. Parse the full status contract.
     * Failure cases:
     * - Problem envelopes or malformed payloads throw ApiRequestError or a validation error.
     * Side effects:
     * - One read-only BFF request.
     */
    queryFn: async () => {
      const response = await apiRequest(CAPACITY_ENDPOINT);
      if (!response.ok) {
        throw new ApiRequestError(
          response.problemCode ?? SHARED_ERROR_CODES.upstreamResponseInvalid,
        );
      }
      return rootCapacityStatusSchema.parse(response.payload);
    },
  });
}

/**
 * Business purpose: Record one audited Admin capacity change and refresh the displayed truth.
 * Business rules:
 * - The command carries the reviewed version; the server alone decides success, conflict or denial, and reservations are never released by it.
 * Execution flow:
 * 1. POST the control command. 2. Parse the result. 3. Invalidate the capacity status after any server answer.
 * Failure cases:
 * - Rejections throw ApiRequestError with the problem code so the page can classify conflicts and denials.
 * Side effects:
 * - One protected mutation; capacity status is refetched, never patched optimistically.
 */
export function useAdminCapacityChangeMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    /**
     * Business purpose: Submit the confirmed capacity command exactly as reviewed.
     * Business rules:
     * - Only a server acknowledgement counts as success; the command carries the reviewed version for conflict detection.
     * Execution flow:
     * 1. POST the control command to the BFF.
     * 2. Parse the acknowledgement contract.
     * Failure cases:
     * - Conflicts, denials, invalid input or malformed acknowledgements throw with the problem code.
     * Side effects:
     * - One audited capacity mutation; reservations are not released by it.
     */
    mutationFn: async (input: RootCapacityControlInput) => {
      const response = await apiRequest(CAPACITY_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!response.ok) {
        throw new ApiRequestError(
          response.problemCode ?? SHARED_ERROR_CODES.upstreamResponseInvalid,
        );
      }
      return rootCapacityControlResultSchema.parse(response.payload);
    },
    /**
     * Business purpose: Reconcile the displayed capacity with server truth after any answer to a change.
     * Business rules:
     * - Runs on success and failure, so a conflict immediately reveals the newer version instead of a stale optimistic value.
     * Execution flow:
     * 1. Invalidate the capacity status query.
     * Failure cases:
     * - Refetch errors surface through the normal query error state.
     * Side effects:
     * - Triggers one capacity status refetch; no further mutation.
     */
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: apiQueryKeys.admin.capacity() }),
  });
}
