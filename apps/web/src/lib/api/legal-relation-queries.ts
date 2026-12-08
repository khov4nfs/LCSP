"use client";

import {
  legalDocumentRelationListSchema,
  legalDocumentRelationSchema,
  type LegalDocumentRelationView,
  type LegalRelationListQuery,
  type LegalRelationReviewDecision,
} from "@lcsp/contracts/legal-source";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";

import { apiValidated } from "./api-request";
import { LEGAL_SOURCE_QUERY_KEYS } from "./legal-source-queries";

/**
 * Business purpose: Build the BFF path of one Legal Source Version for relation requests.
 *
 * Business rules:
 * - The version id is part of the path and is never interpolated into a query string.
 *
 * Execution flow:
 * 1. Append the version id to the admin legal-source-versions path.
 *
 * Failure cases:
 * - None: validation of the id is the BFF route's job.
 *
 * Side effects:
 * - None: pure string construction.
 */
const versionPath = (versionId: string) =>
  `/api/admin/legal-source-versions/${versionId}`;

export const LEGAL_RELATION_QUERY_KEYS = {
  /** Every relation list of one version, whatever its filters. */
  /**
   * Business purpose: Name the cache scope of every relation list of one version so one invalidation refreshes all filters.
   *
   * Business rules:
   * - The key extends the version-detail key, so invalidating the version also refreshes its relations.
   *
   * Execution flow:
   * 1. Return the version namespace plus the relations segment.
   *
   * Failure cases:
   * - A blank version id yields a key that matches no cached data; the consuming query is disabled in that case.
   *
   * Side effects:
   * - None: pure key construction.
   */
  all: (versionId: string) =>
    ["admin", "legal-source-versions", versionId, "relations"] as const,
  /**
   * Business purpose: Give each filter combination of a version's relation list its own cache entry.
   *
   * Business rules:
   * - Document, node and direction filters are part of the key; absent filters are normalised to null.
   *
   * Execution flow:
   * 1. Append the three filter values to the version's relations key.
   *
   * Failure cases:
   * - A blank version id yields a key that matches no cached data; the consuming query is disabled in that case.
   *
   * Side effects:
   * - None: pure key construction.
   */
  list: (versionId: string, query: LegalRelationListQuery) =>
    [
      ...LEGAL_RELATION_QUERY_KEYS.all(versionId),
      query.documentId ?? null,
      query.nodeId ?? null,
      query.direction ?? null,
    ] as const,
} as const;

/**
 * Business purpose: Load the legal relations (repeals, amendments, implementation, legal basis) of one
 *   Legal Source Version, optionally scoped to a document or provision.
 *
 * Business rules:
 * - Relations, their review state and their effect on legal status are server decisions; the client only
 *   displays the validated list.
 * - The query is disabled until a version id exists, and every filter combination has its own cache entry.
 *
 * Execution flow:
 * 1. Build the filter query string and GET the version's relations through the shared validated API client.
 *
 * Failure cases:
 * - Request or response-schema failures remain query errors; no empty list is fabricated.
 *
 * Side effects:
 * - Registers a TanStack query that may fetch and cache relation lists.
 */
export function useLegalRelationsQuery(
  versionId: string | undefined,
  query: LegalRelationListQuery,
): UseQueryResult<LegalDocumentRelationView[]> {
  const search = new URLSearchParams({
    ...(query.documentId ? { documentId: query.documentId } : {}),
    ...(query.nodeId ? { nodeId: query.nodeId } : {}),
    ...(query.direction ? { direction: query.direction } : {}),
  });
  return useQuery({
    queryKey: LEGAL_RELATION_QUERY_KEYS.list(versionId ?? "", query),
    enabled: Boolean(versionId),
    /**
     * Business purpose: Fetch the validated relation list of one version for its query cache.
     *
     * Business rules:
     * - Use the shared API client and validate the relation list schema; authorization stays with the API.
     *
     * Execution flow:
     * 1. GET the version's relations with the filter query string and return the validated list.
     *
     * Failure cases:
     * - Authorization, transport or schema failures reject the query; no empty list is fabricated.
     *
     * Side effects:
     * - Performs an API GET.
     */
    queryFn: () =>
      apiValidated(
        `${versionPath(versionId!)}/relations?${search.toString()}`,
        legalDocumentRelationListSchema,
      ),
  });
}

/**
 * Business purpose: Send an Administrator's confirm or reject decision on one derived legal relation and
 *   refresh everything that decision can change.
 *
 * Business rules:
 * - The server owns authorization, the DRAFT-only rule and the legal-effect consequence; the client does not
 *   edit relation or provision status optimistically.
 * - A decision can change chunk effect status, so relation lists and the version detail are refetched.
 *
 * Execution flow:
 * 1. POST the decision for one relation and validate the returned relation.
 * 2. Invalidate the version's relation lists and its detail after the server accepts the decision.
 *
 * Failure cases:
 * - Rejections (immutable version, unknown or non-reviewable relation) stay mutation errors and trigger no refresh.
 *
 * Side effects:
 * - Performs one API write; invalidates relation and version-detail caches only.
 */
export function useReviewLegalRelationMutation(versionId: string) {
  const client = useQueryClient();
  return useMutation({
    /**
     * Business purpose: Ask the API to record an administrator's decision on one relation.
     *
     * Business rules:
     * - Only CONFIRMED or REJECTED can be sent; the API owns authorization, the DRAFT-only rule and the audit.
     *
     * Execution flow:
     * 1. POST the decision as JSON for the relation and validate the returned relation.
     *
     * Failure cases:
     * - Server rejections and schema failures propagate to the mutation; nothing is faked as success.
     *
     * Side effects:
     * - Performs the API write.
     */
    mutationFn: (input: {
      relationId: string;
      decision: LegalRelationReviewDecision;
    }) =>
      apiValidated(
        `${versionPath(versionId)}/relations/${input.relationId}/review`,
        legalDocumentRelationSchema,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ decision: input.decision }),
        },
      ),
    /**
     * Business purpose: Refresh what a recorded decision can change.
     *
     * Business rules:
     * - Relation lists and the version detail are refetched; nothing is edited optimistically.
     *
     * Execution flow:
     * 1. Invalidate the version's relation lists.
     * 2. Invalidate the version detail.
     *
     * Failure cases:
     * - Refresh failures propagate to TanStack handling and never undo the accepted decision.
     *
     * Side effects:
     * - Invalidates caches only.
     */
    onSuccess: async () => {
      await client.invalidateQueries({
        queryKey: LEGAL_RELATION_QUERY_KEYS.all(versionId),
      });
      await client.invalidateQueries({
        queryKey: LEGAL_SOURCE_QUERY_KEYS.version(versionId),
      });
    },
  });
}
