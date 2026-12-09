"use client";

import {
  alertListSchema,
  alertViewSchema,
  candidateListSchema,
  candidateViewSchema,
  sourceStatusListSchema,
  type AlertList,
  type CandidateList,
  type LegalDiscoveryAlertStatus,
  type LegalDiscoveryCandidateStatus,
  type SourceStatusList,
} from "@lcsp/contracts/legal-discovery";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { z } from "zod";

import { apiValidated } from "./api-request";
import { LEGAL_LIBRARY_VERSION_QUERY_KEYS } from "./legal-library-version-queries";

const BASE_PATH = "/api/admin/legal-discovery";
const PAGE_SIZE = 50;

export const LEGAL_DISCOVERY_QUERY_KEYS = {
  candidates: ["admin", "legal-discovery", "candidates"] as const,
  alerts: ["admin", "legal-discovery", "alerts"] as const,
  sources: ["admin", "legal-discovery", "sources"] as const,
} as const;

/**
 * Business purpose: Give the admin page the discovered candidates for one review status, so an administrator
 * can decide which new laws enter the library.
 *
 * Business rules:
 * - The status filter and paging are applied by the API; the cache is keyed by status so each filter keeps its list.
 *
 * Execution flow:
 * 1. Register a query for the status through the shared validated API client and candidate-list schema.
 *
 * Failure cases:
 * - Request or schema failures remain query errors; no empty list is fabricated.
 *
 * Side effects:
 * - Registers a TanStack query that may fetch and cache candidates.
 */
export function useLegalDiscoveryCandidatesQuery(
  status: LegalDiscoveryCandidateStatus,
): UseQueryResult<CandidateList> {
  return useQuery({
    queryKey: [...LEGAL_DISCOVERY_QUERY_KEYS.candidates, status],
    /**
     * Business purpose: Fetch the candidates of one review status for the query cache.
     *
     * Business rules:
     * - Use the shared envelope and session layer and validate candidateListSchema; the API filters and pages.
     *
     * Execution flow:
     * 1. Request the candidates path for the status and return the validated list.
     *
     * Failure cases:
     * - Authorization, transport or schema errors reject the query instead of returning an empty list.
     *
     * Side effects:
     * - Performs an API GET; the query owner manages caching.
     */
    queryFn: () =>
      apiValidated(
        `${BASE_PATH}/candidates?status=${status}&limit=${PAGE_SIZE}`,
        candidateListSchema,
      ),
  });
}

/**
 * Business purpose: Give the admin page the alerts about library documents that changed at their official source.
 *
 * Business rules:
 * - The API filters by status; the page asks for open alerts so acknowledged ones leave the list.
 * - The query runs only while the alerts view is shown, so the other view causes no request.
 *
 * Execution flow:
 * 1. Register a query for the status through the shared validated API client and alert-list schema.
 *
 * Failure cases:
 * - Request or schema failures remain query errors; no empty list is fabricated.
 *
 * Side effects:
 * - Registers a TanStack query that may fetch and cache alerts.
 */
export function useLegalDiscoveryAlertsQuery(
  status: LegalDiscoveryAlertStatus,
  enabled = true,
): UseQueryResult<AlertList> {
  return useQuery({
    queryKey: [...LEGAL_DISCOVERY_QUERY_KEYS.alerts, status],
    enabled,
    /**
     * Business purpose: Fetch the alerts of one status for the query cache.
     *
     * Business rules:
     * - Use the shared envelope and session layer and validate alertListSchema; the API filters and pages.
     *
     * Execution flow:
     * 1. Request the alerts path for the status and return the validated list.
     *
     * Failure cases:
     * - Authorization, transport or schema errors reject the query instead of returning an empty list.
     *
     * Side effects:
     * - Performs an API GET; the query owner manages caching.
     */
    queryFn: () =>
      apiValidated(
        `${BASE_PATH}/alerts?status=${status}&limit=${PAGE_SIZE}`,
        alertListSchema,
      ),
  });
}

/**
 * Business purpose: Show administrators when each official source was last read successfully and what last went wrong.
 *
 * Business rules:
 * - Read-only health information; the schedule itself is deploy-time configuration.
 *
 * Execution flow:
 * 1. Register a query for the per-source job states through the shared validated API client.
 *
 * Failure cases:
 * - Request or schema failures remain query errors.
 *
 * Side effects:
 * - Registers a TanStack query that may fetch and cache job states.
 */
export function useLegalDiscoverySourceStatusQuery(): UseQueryResult<SourceStatusList> {
  return useQuery({
    queryKey: LEGAL_DISCOVERY_QUERY_KEYS.sources,
    /**
     * Business purpose: Fetch the per-source job states for the query cache.
     *
     * Business rules:
     * - Use the shared envelope and session layer and validate sourceStatusListSchema.
     *
     * Execution flow:
     * 1. Request the source status path and return the validated states.
     *
     * Failure cases:
     * - Authorization, transport or schema errors reject the query instead of returning empty states.
     *
     * Side effects:
     * - Performs an API GET; the query owner manages caching.
     */
    queryFn: () =>
      apiValidated(`${BASE_PATH}/sources/status`, sourceStatusListSchema),
  });
}

/**
 * Business purpose: Build the mutation that sends one administrator decision on a candidate or alert and
 * refreshes the lists it affects.
 *
 * Business rules:
 * - Only a validated API success refreshes caches; authorization, state rules and the import itself stay on the server.
 * - A candidate decision refreshes candidates; an approval also refreshes the library versions because a draft may have been created.
 *
 * Execution flow:
 * 1. POST to the decision path and validate the returned view.
 * 2. Invalidate the affected query keys after success.
 *
 * Failure cases:
 * - Rejected or malformed responses remain mutation errors and leave caches untouched.
 *
 * Side effects:
 * - Sends one API mutation and invalidates cached lists.
 */
function useDecisionMutation<TSchema extends z.ZodType>(
  pathFor: (id: string) => string,
  schema: TSchema,
  invalidate: ReadonlyArray<readonly unknown[]>,
) {
  const client = useQueryClient();
  return useMutation({
    /**
     * Business purpose: Send one administrator decision for the identified candidate or alert.
     *
     * Business rules:
     * - Only the identity is sent; the server decides authorization, state rules and the audit trail.
     *
     * Execution flow:
     * 1. POST to the decision path and validate the returned view.
     *
     * Failure cases:
     * - Rejected or malformed responses reject the mutation.
     *
     * Side effects:
     * - Performs one API POST that changes server state.
     */
    mutationFn: (id: string) =>
      apiValidated(pathFor(id), schema as z.ZodType<z.infer<TSchema>>, {
        method: "POST",
      }),
    /**
     * Business purpose: Refresh the lists a decision affects once the server has accepted it.
     *
     * Business rules:
     * - Only a successful decision invalidates caches, so rejected writes never change what is shown.
     *
     * Execution flow:
     * 1. Invalidate every query key the decision affects and wait for the refetches.
     *
     * Failure cases:
     * - A failed refetch surfaces as a query error on that list; the decision itself already succeeded.
     *
     * Side effects:
     * - Invalidates cached lists, which triggers read requests.
     */
    onSuccess: async () => {
      await Promise.all(
        invalidate.map((queryKey) => client.invalidateQueries({ queryKey })),
      );
    },
  });
}

/**
 * Business purpose: Let an administrator add a discovered law to the open library draft.
 *
 * Business rules:
 * - Approval never activates a version; the server picks or creates the draft, imports the document and may report a failed import as a failed candidate.
 * - Both the candidate list and the library version list refresh afterwards, because a draft may have been created.
 *
 * Execution flow:
 * 1. Register the approve decision mutation with its refresh keys.
 *
 * Failure cases:
 * - Request or contract failures remain mutation errors and refresh nothing.
 *
 * Side effects:
 * - May send one approval request; invalidates candidate and version caches.
 */
export function useApproveLegalDiscoveryCandidateMutation() {
  return useDecisionMutation(
    (id) => `${BASE_PATH}/candidates/${id}/approve`,
    candidateViewSchema,
    [
      LEGAL_DISCOVERY_QUERY_KEYS.candidates,
      LEGAL_LIBRARY_VERSION_QUERY_KEYS.list,
    ],
  );
}

/**
 * Business purpose: Let an administrator drop a discovered law they do not want.
 *
 * Business rules:
 * - Only an undecided or failed candidate can be dismissed; the server enforces that.
 *
 * Execution flow:
 * 1. Register the dismiss decision mutation with the candidate refresh key.
 *
 * Failure cases:
 * - Request or contract failures remain mutation errors and refresh nothing.
 *
 * Side effects:
 * - May send one dismissal request; invalidates the candidate cache.
 */
export function useDismissLegalDiscoveryCandidateMutation() {
  return useDecisionMutation(
    (id) => `${BASE_PATH}/candidates/${id}/dismiss`,
    candidateViewSchema,
    [LEGAL_DISCOVERY_QUERY_KEYS.candidates],
  );
}

/**
 * Business purpose: Let an administrator pull a filtered-out law into the review queue.
 *
 * Business rules:
 * - Only a filtered-out candidate can be promoted; the server enforces that.
 *
 * Execution flow:
 * 1. Register the promote decision mutation with the candidate refresh key.
 *
 * Failure cases:
 * - Request or contract failures remain mutation errors and refresh nothing.
 *
 * Side effects:
 * - May send one promotion request; invalidates the candidate cache.
 */
export function usePromoteLegalDiscoveryCandidateMutation() {
  return useDecisionMutation(
    (id) => `${BASE_PATH}/candidates/${id}/promote`,
    candidateViewSchema,
    [LEGAL_DISCOVERY_QUERY_KEYS.candidates],
  );
}

/**
 * Business purpose: Let an administrator mark an update alert as seen so it leaves the open list.
 *
 * Business rules:
 * - Acknowledging is idempotent on the server and never changes the library document.
 *
 * Execution flow:
 * 1. Register the acknowledge decision mutation with the alert refresh key.
 *
 * Failure cases:
 * - Request or contract failures remain mutation errors and refresh nothing.
 *
 * Side effects:
 * - May send one acknowledgement request; invalidates the alert cache.
 */
export function useAcknowledgeLegalDiscoveryAlertMutation() {
  return useDecisionMutation(
    (id) => `${BASE_PATH}/alerts/${id}/acknowledge`,
    alertViewSchema,
    [LEGAL_DISCOVERY_QUERY_KEYS.alerts],
  );
}
