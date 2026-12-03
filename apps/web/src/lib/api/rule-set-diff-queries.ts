"use client";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ruleSetDiffSchema } from "@lcsp/contracts/compliance-rule-set";
import * as C from "@lcsp/contracts/legal-rule-catalog";
import { apiValidated } from "./api-request";

const catalogRoot = "/api/admin/legal-rule-catalog";
// Deliberately not under legalRuleCatalogKey: invalidating the catalog must not trigger a lock-taking preview.
const ACTIVATION_PREVIEW_KEY = ["admin", "activation-preview"] as const;

/**
 * Business purpose: Read how one stored Rule Set differs from the version it replaced.
 *
 * Business rules:
 * - The server decides what the previous version is; the browser only names the Rule Set.
 *
 * Execution flow:
 * 1. Request the validated diff under a Rule Set-specific cache key.
 *
 * Failure cases:
 * - Missing or unreadable versions and contract violations remain query errors.
 *
 * Side effects:
 * - Read-only request and cache subscription.
 */
export function useRuleSetDiff(ruleSetVersionId: string, enabled = true) {
  return useQuery({
    queryKey: ["admin", "compliance-rule-sets", ruleSetVersionId, "diff"],
    enabled: enabled && Boolean(ruleSetVersionId),
    /**
     * Business purpose: Fetch the stored comparison of one Rule Set with its predecessor.
     * Business rules:
     * - Only the Rule Set identity is sent; the server chooses the base version and the response must satisfy ruleSetDiffSchema.
     * Execution flow:
     * 1. Request the diff route through the shared schema-validating client.
     * Failure cases:
     * - Transport, authorization and contract failures reject the query.
     * Side effects:
     * - Read-only request; nothing is persisted.
     */
    queryFn: () =>
      apiValidated(
        `/api/admin/compliance-rule-sets/${encodeURIComponent(ruleSetVersionId)}/diff`,
        ruleSetDiffSchema,
      ),
  });
}

/**
 * Business purpose: Preview, before confirmation, what a selected publication would add, remove or
 *   change versus the ACTIVE Rule Set.
 *
 * Business rules:
 * - Read-only POST with the exact activation body; keyed by the pinned revision and results so it
 *   refetches only when the pinned snapshot changes.
 * - The server takes row locks and revalidates every selected result for each preview, so it is never
 *   refetched by window focus and its key sits outside the catalog key: a catalog invalidation after a
 *   publish must not fire another preview. Re-reads happen only on mount or when asked for explicitly.
 *
 * Execution flow:
 * 1. When a request exists, POST it to the preview route.
 * 2. Validate the result against the preview contract.
 *
 * Failure cases:
 * - Stale or invalid selections and contract violations remain query errors; there is no retry,
 *   the Admin reopens the review.
 *
 * Side effects:
 * - One read-only request; nothing is published.
 */
export function useLegalRuleActivationPreview(
  catalogId: string,
  request: C.LegalRuleActivationRequest | null,
) {
  return useQuery({
    // Keyed by the pinned content (revision + exact results), not by the idempotency key, because the
    // preview ignores the key and the workflow only creates its publish key at confirmation time.
    queryKey: [
      ...ACTIVATION_PREVIEW_KEY,
      catalogId,
      request ? JSON.stringify([request.expectedRevision, request.results]) : null,
    ],
    enabled: request !== null,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
    /**
     * Business purpose: Fetch the read-only change preview for the exact pinned activation selection.
     * Business rules:
     * - The body is the activation request unchanged; the preview never publishes and its response must satisfy legalRuleActivationPreviewSchema.
     * Execution flow:
     * 1. POST the pinned request to the activation-preview route through the shared schema-validating client.
     * Failure cases:
     * - Stale revisions, invalid selections, authorization and contract failures reject the query without retry.
     * Side effects:
     * - Read-only request; no Rule Set or activation record is created.
     */
    queryFn: () =>
      apiValidated(
        `${catalogRoot}/${encodeURIComponent(catalogId)}/assessment-rules/activation-preview`,
        C.legalRuleActivationPreviewSchema,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(request),
        },
      ),
  });
}

/**
 * Business purpose: Load which results of the ACTIVE Rule Set can seed a new selection.
 *
 * Business rules:
 * - Triggered explicitly by the Admin; the server matches rules by stable legalRuleId.
 *
 * Execution flow:
 * 1. GET the baseline when the mutation runs.
 * 2. Validate it against the baseline contract.
 *
 * Failure cases:
 * - Authorization, missing catalog and contract errors reject the mutation.
 *
 * Side effects:
 * - One read-only request; no selection is made here.
 */
export function useActiveBaseline(catalogId: string) {
  return useMutation({
    /**
     * Business purpose: Fetch the ACTIVE Rule Set's carry-over candidates when the Admin asks for them.
     * Business rules:
     * - Rules are matched by stable legalRuleId on the server and the response must satisfy activeBaselineSchema.
     * Execution flow:
     * 1. GET the active-baseline route through the shared schema-validating client.
     * Failure cases:
     * - Authorization, missing catalog and contract failures reject the mutation.
     * Side effects:
     * - Read-only request; no selection state is changed here.
     */
    mutationFn: () =>
      apiValidated(
        `${catalogRoot}/${encodeURIComponent(catalogId)}/assessment-rules/active-baseline`,
        C.activeBaselineSchema,
      ),
  });
}
