"use client";

import {
  legalLibraryVersionListSchema,
  legalSourceVersionDetailSchema,
  type CreateLegalSourceVersionRequest,
  type LegalLibraryVersionList,
} from "@lcsp/contracts/legal-source";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";

import { apiValidated } from "./api-request";

const LEGAL_LIBRARY_VERSIONS_PATH = "/api/admin/legal-source-versions";

export const LEGAL_LIBRARY_VERSION_QUERY_KEYS = {
  list: ["admin", "legal-library-versions"] as const,
} as const;

/**
 * Business purpose: Keep the Admin list of Legal Source Versions of the single legal library
 *   available through the shared validated API client.
 *
 * Business rules:
 * - All version-list consumers share the canonical list cache key; API authorization, the
 *   newest-first order and the draft-eligibility flags stay on the server.
 *
 * Execution flow:
 * 1. Register the list query using the canonical key and the legal library version-list schema.
 *
 * Failure cases:
 * - Request or response-schema failures remain query errors; no successful list is fabricated.
 *
 * Side effects:
 * - Registers a TanStack query that may fetch and cache Admin version summaries.
 */
export function useLegalLibraryVersionsQuery(): UseQueryResult<LegalLibraryVersionList> {
  return useQuery({
    queryKey: LEGAL_LIBRARY_VERSION_QUERY_KEYS.list,
    /**
     * Business purpose: Fetch the canonical Admin version list for its query cache.
     *
     * Business rules:
     * - Use the shared API envelope/session layer and validate legalLibraryVersionListSchema.
     *
     * Execution flow:
     * 1. Request /api/admin/legal-source-versions and return its validated list.
     *
     * Failure cases:
     * - Authorization, transport or response-schema errors reject the query instead of
     *   returning an empty successful list.
     *
     * Side effects:
     * - Performs an API GET; the query owner manages caching.
     */
    queryFn: () =>
      apiValidated(LEGAL_LIBRARY_VERSIONS_PATH, legalLibraryVersionListSchema),
  });
}

/**
 * Business purpose: Coordinate the client mutation that starts a draft Legal Source Version of
 *   the single legal library and refresh the version list afterwards.
 *
 * Business rules:
 * - Only a successful validated API result triggers cache changes; authorization, the
 *   one-open-draft rule and the assigned version label remain server decisions.
 *
 * Execution flow:
 * 1. Register the mutation for POST /api/admin/legal-source-versions.
 * 2. Invalidate the version list after the server accepts the request.
 *
 * Failure cases:
 * - Request or response-contract failure remains a mutation error; success cache updates do
 *   not run for rejected writes.
 *
 * Side effects:
 * - May send the API mutation; invalidates the version-list cache only.
 */
export function useCreateLegalLibraryVersionMutation() {
  const client = useQueryClient();
  return useMutation({
    /**
     * Business purpose: Request the backend to start a draft version, optionally based on an
     *   earlier version.
     *
     * Business rules:
     * - Use the shared API client and server-owned authorization/lifecycle validation; validate
     *   legalSourceVersionDetailSchema. Serialize the typed request body as JSON.
     *
     * Execution flow:
     * 1. Send POST /api/admin/legal-source-versions and return its validated draft detail; the
     *   server returns the already-open draft when one exists.
     *
     * Failure cases:
     * - Server rejection, transport failure or invalid response propagates to the mutation; no
     *   success value is fabricated.
     *
     * Side effects:
     * - Performs the API write; the server owns persistence and auditing.
     */
    mutationFn: (body: CreateLegalSourceVersionRequest) =>
      apiValidated(LEGAL_LIBRARY_VERSIONS_PATH, legalSourceVersionDetailSchema, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    /**
     * Business purpose: Refresh the version list after the backend accepted the draft request.
     *
     * Business rules:
     * - Avoid optimistic list edits; the server list is the only source of order and flags.
     *
     * Execution flow:
     * 1. Invalidate the version list so it is fetched again.
     *
     * Failure cases:
     * - Cache refresh failures propagate to TanStack mutation handling; they do not roll back an
     *   already accepted server mutation.
     *
     * Side effects:
     * - Invalidates the version-list cache.
     */
    onSuccess: () =>
      client.invalidateQueries({
        queryKey: LEGAL_LIBRARY_VERSION_QUERY_KEYS.list,
      }),
  });
}
