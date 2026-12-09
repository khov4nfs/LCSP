"use client";

import {
  alertListSchema,
  alertViewSchema,
  candidateListSchema,
  candidateViewSchema,
  jobStateSchema,
  sourceStatusListSchema,
  LEGAL_DISCOVERY_JOB_KINDS,
  LEGAL_DISCOVERY_RUN_STATES,
  type AlertList,
  type CandidateList,
  type LegalDiscoveryAlertStatus,
  type LegalDiscoveryCandidateStatus,
  type LegalDiscoverySource,
  type SourceStatusList,
} from "@lcsp/contracts/legal-discovery";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type UseInfiniteQueryResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { z } from "zod";

import { apiValidated } from "./api-request";
import { LEGAL_LIBRARY_VERSION_QUERY_KEYS } from "./legal-library-version-queries";

const BASE_PATH = "/api/admin/legal-discovery";
const PAGE_SIZE = 50;

const LEGAL_DISCOVERY_QUERY_KEYS = {
  candidates: ["admin", "legal-discovery", "candidates"] as const,
  alerts: ["admin", "legal-discovery", "alerts"] as const,
  sources: ["admin", "legal-discovery", "sources"] as const,
} as const;

/**
 * Business purpose: Give the admin page the discovered candidates for one review status (and optionally one
 * source), page by page, so an administrator can decide which new laws enter the library even when a backfill
 * has offered thousands.
 *
 * Business rules:
 * - The status and source filters and the paging are applied by the API; the cache is keyed by status and source
 *   so each filter keeps its own list, and further pages are fetched only when asked for.
 * - The pages are presented as one growing list with the next-page cursor of the last page.
 *
 * Execution flow:
 * 1. Register an infinite query for the status and source through the shared validated API client.
 * 2. Join the fetched pages into one list.
 *
 * Failure cases:
 * - Request or schema failures remain query errors; no empty list is fabricated.
 *
 * Side effects:
 * - Registers a TanStack query that may fetch and cache candidate pages.
 */
export function useLegalDiscoveryCandidatesQuery(
  status: LegalDiscoveryCandidateStatus,
  source: LegalDiscoverySource | null = null,
): UseInfiniteQueryResult<CandidateList> {
  return useInfiniteQuery({
    queryKey: [...LEGAL_DISCOVERY_QUERY_KEYS.candidates, status, source],
    initialPageParam: null as string | null,
    /**
     * Business purpose: Fetch one page of candidates for the query cache.
     *
     * Business rules:
     * - Use the shared envelope and session layer and validate candidateListSchema; the API filters and pages.
     *
     * Execution flow:
     * 1. Request the candidates path for the status, source and page cursor and return the validated page.
     *
     * Failure cases:
     * - Authorization, transport or schema errors reject the query instead of returning an empty list.
     *
     * Side effects:
     * - Performs an API GET; the query owner manages caching.
     */
    queryFn: ({ pageParam }) =>
      apiValidated(
        `${BASE_PATH}/candidates?status=${status}&limit=${PAGE_SIZE}${source ? `&source=${source}` : ""}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ""}`,
        candidateListSchema,
      ),
    /**
     * Business purpose: Tell the list which page to ask for next, so "show more" continues exactly after the last row.
     *
     * Business rules:
     * - The next page is the cursor the API returned with the last page; no cursor means the end.
     *
     * Execution flow:
     * 1. Return the last page's cursor, or undefined at the end.
     *
     * Failure cases:
     * - None thrown; a missing cursor ends paging.
     *
     * Side effects:
     * - Pure: no I/O, persistence or network.
     */
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    /**
     * Business purpose: Present the fetched pages as one growing list for the admin page.
     *
     * Business rules:
     * - Rows keep the API's newest-first order across pages; the cursor shown is the last page's.
     *
     * Execution flow:
     * 1. Join the pages' rows and take the last page's cursor.
     *
     * Failure cases:
     * - None thrown; no pages yields an empty list.
     *
     * Side effects:
     * - Pure: no I/O, persistence or network.
     */
    select: (data) => ({
      items: data.pages.flatMap((page) => page.items),
      nextCursor: data.pages[data.pages.length - 1]?.nextCursor ?? null,
    }),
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
     * Business purpose: Keep the backfill progress current while a scan is running, without polling when idle.
     *
     * Business rules:
     * - Refresh every 15 seconds only while the VBPL backfill is RUNNING; otherwise do not poll.
     *
     * Execution flow:
     * 1. Look at the cached job states and return the interval or false.
     *
     * Failure cases:
     * - No cached data means no polling; a failed refresh surfaces as a query error.
     *
     * Side effects:
     * - Causes periodic read requests while a scan runs.
     */
    refetchInterval: (query) =>
      query.state.data?.items.some(
        (item) =>
          item.jobKind === LEGAL_DISCOVERY_JOB_KINDS.backfill &&
          item.runState === LEGAL_DISCOVERY_RUN_STATES.running,
      )
        ? 15_000
        : false,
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

/**
 * Business purpose: Give the admin page one way to start, resume or stop the VBPL backfill, sharing the request
 * and refresh behaviour of both controls.
 *
 * Business rules:
 * - The server owns every rule (deployment switch, run state, audit); the mutation only sends the request and
 *   refreshes the progress afterwards.
 *
 * Execution flow:
 * 1. Register a mutation that POSTs to the start or stop path and validates the returned job state.
 * 2. After success, invalidate the source status query.
 *
 * Failure cases:
 * - Refusals, transport and schema failures reject the mutation and refresh nothing.
 *
 * Side effects:
 * - Performs one API POST that changes the backfill run, and invalidates a cached status on success.
 */
function useBackfillControlMutation(action: "start" | "stop") {
  const client = useQueryClient();
  return useMutation({
    /**
     * Business purpose: Send the administrator's request to start, resume or stop the VBPL backfill.
     *
     * Business rules:
     * - No payload is sent; the server decides whether the deployment allows it, the run-state rules and the audit trail.
     *
     * Execution flow:
     * 1. POST to the start or stop path and validate the returned job state.
     *
     * Failure cases:
     * - Refusals (disabled, already running), transport and schema errors reject the mutation.
     *
     * Side effects:
     * - Performs one API POST that changes the backfill run.
     */
    mutationFn: () =>
      apiValidated(`${BASE_PATH}/backfill/${action}`, jobStateSchema, {
        method: "POST",
      }),
    /**
     * Business purpose: Refresh the backfill progress once the server accepted the request.
     *
     * Business rules:
     * - Only a successful request refreshes, so a refused one leaves what is shown untouched.
     *
     * Execution flow:
     * 1. Invalidate the source status query and wait for it.
     *
     * Failure cases:
     * - A failed refetch surfaces as a query error on that status; the request itself already succeeded.
     *
     * Side effects:
     * - Invalidates a cached status, which triggers a read request.
     */
    onSuccess: async () => {
      await client.invalidateQueries({
        queryKey: LEGAL_DISCOVERY_QUERY_KEYS.sources,
      });
    },
  });
}

/**
 * Business purpose: Let an administrator start, resume or restart the one-time VBPL backfill scan.
 *
 * Business rules:
 * - Allowed only when the deployment enables the backfill and no recent run is in progress; the server enforces it.
 *
 * Execution flow:
 * 1. Register the start control mutation.
 *
 * Failure cases:
 * - A refused request rejects the mutation and leaves the displayed run unchanged.
 *
 * Side effects:
 * - May send one POST that queues the next scan batch; refreshes the progress on success.
 */
export function useStartLegalDiscoveryBackfillMutation() {
  return useBackfillControlMutation("start");
}

/**
 * Business purpose: Let an administrator stop the VBPL backfill scan without losing its place.
 *
 * Business rules:
 * - Only a running scan stops; its position and totals are kept so it can be resumed.
 *
 * Execution flow:
 * 1. Register the stop control mutation.
 *
 * Failure cases:
 * - A failed request rejects the mutation and leaves the displayed run unchanged.
 *
 * Side effects:
 * - May send one POST that stops queuing scan batches; refreshes the progress on success.
 */
export function useStopLegalDiscoveryBackfillMutation() {
  return useBackfillControlMutation("stop");
}
