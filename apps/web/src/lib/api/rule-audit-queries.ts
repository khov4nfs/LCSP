"use client";
import { useSyncExternalStore } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ruleAuditCatalogSchema,
  AUTHORED_LOCALIZATION_READINESS_STATES,
  ruleAuditRequestViewSchema,
  RULE_AUDIT_STATUSES,
  type RuleAuditRequestView,
  type SubmitRuleAudit,
} from "@lcsp/contracts/assessment-domain";
import { apiValidated } from "./api-request";
import { getAppLocaleSnapshot, subscribeToAppLocale } from "../locale";

export const ruleAuditKeys = {
  /**
   * Business purpose: Identify the complete pinned catalog cache for one assessment.
   * Business rules:
   * - Assessment identity partitions owner-scoped catalog projections.
   * Execution flow:
   * 1. Build the stable catalog key.
   * Failure cases:
   * - No hidden fallback key is used for a missing assessment identity.
   * Side effects:
   * - Pure cache-key construction.
   */
  catalog: (id: string) => ["assessment", id, "rule-audit-catalog"] as const,
  /**
   * Business purpose: Identify one immutable request's live progress cache.
   * Business rules:
   * - Request identity separates later audit runs on the same assessment.
   * Execution flow:
   * 1. Build the assessment and request key.
   * Failure cases:
   * - The caller disables querying when the request ID is absent.
   * Side effects:
   * - Pure cache-key construction.
   */
  request: (id: string, requestId: string) =>
    ["assessment", id, "rule-audit", requestId] as const,
};

/**
 * Business purpose: Present the full pinned customer catalog, including rules beyond the first page.
 * Business rules:
 * - A partial page must never become the authority for Select all or customer counts.
 * Execution flow:
 * 1. Load consecutive server pages until nextOffset is null.
 * 2. Reject a looping cursor and return one aggregated read model.
 * Failure cases:
 * - Invalid pages or a repeated cursor fail the query rather than omitting rules.
 * Side effects:
 * - Read-only owner-scoped BFF requests and TanStack cache population.
 */
export function useRuleAuditCatalogQuery(id: string) {
  const locale = useSyncExternalStore(
    subscribeToAppLocale,
    getAppLocaleSnapshot,
    getAppLocaleSnapshot,
  );
  return useQuery({
    queryKey: [...ruleAuditKeys.catalog(id), locale],
    placeholderData: undefined,
    enabled: Boolean(id),
    /**
     * Business purpose: Assemble the entire pinned catalog for explicit customer selection.
     * Business rules:
     * - Every page must be read under the same captured locale and counts must match before Select all becomes available.
     * - Showing original text preserves the pending translation status; the picker may submit canonical rule identities.
     * Execution flow:
     * 1. Follow each next offset with the pinned locale and AbortSignal.
     * 2. Reject repeated cursors or mid-pagination locale changes.
     * 3. Validate the combined catalog.
     * Failure cases:
     * - Incomplete pages, locale switches or looped pagination reject the query.
     * Side effects:
     * - Performs owner-scoped reads; no audit starts.
     */
    queryFn: async ({ signal }) => {
      let offset = 0;
      let first: Awaited<ReturnType<typeof loadPage>> | null = null;
      const rules: Awaited<ReturnType<typeof loadPage>>["rules"] = [];
      const seen = new Set<number>();
      const ruleIds = new Set<string>();
      let hasFallback = false;
      while (true) {
        signal.throwIfAborted();
        if (getAppLocaleSnapshot() !== locale)
          throw new Error("Rule catalog locale changed before page request");
        if (seen.has(offset)) throw new Error("Rule catalog cursor repeated");
        seen.add(offset);
        const page = await loadPage(id, offset, locale, signal);
        hasFallback ||= page.localizationFallback === true;
        signal.throwIfAborted();
        if (getAppLocaleSnapshot() !== locale)
          throw new Error("Rule catalog locale changed during pagination");
        first ??= page;
        if (
          page.ruleSetVersionId !== first.ruleSetVersionId ||
          page.ruleSetDigest !== first.ruleSetDigest ||
          page.repositorySnapshotId !== first.repositorySnapshotId ||
          page.repositoryCommit !== first.repositoryCommit ||
          page.repositorySetDigest !== first.repositorySetDigest ||
          page.auditRevision !== first.auditRevision ||
          JSON.stringify(page.groups) !== JSON.stringify(first.groups)
        )
          throw new Error("Rule catalog snapshot changed");
        for (const rule of page.rules) {
          if (ruleIds.has(rule.assessmentRuleId))
            throw new Error("Duplicate rule membership");
          ruleIds.add(rule.assessmentRuleId);
        }
        rules.push(...page.rules);
        if (page.nextOffset === null) {
          if (rules.length !== page.total)
            throw new Error("Rule catalog incomplete");
          for (const group of page.groups)
            if (
              group.count !== group.ruleIds.length ||
              new Set(group.ruleIds).size !== group.ruleIds.length ||
              group.ruleIds.some((id) => !ruleIds.has(id))
            )
              throw new Error("Group catalog incomplete");
          return ruleAuditCatalogSchema.parse({
            ...first,
            // Fallback preserves pending presentation readiness without promoting an unapproved translation.
            ...(hasFallback
              ? {
                  localizationFallback: true,
                  localizationState:
                    first.localizationState ===
                    AUTHORED_LOCALIZATION_READINESS_STATES.READY
                      ? AUTHORED_LOCALIZATION_READINESS_STATES.PENDING
                      : first.localizationState,
                }
              : {}),
            rules,
            nextOffset: null,
          });
        }
        offset = page.nextOffset;
      }
    },
  });
}

/**
 * Business purpose: Fetch one bounded page from the assessment's pinned selectable catalog.
 * Business rules:
 * - The API response schema and pinned locale header are required before adding a page to Select all.
 * Execution flow:
 * 1. Request the next offset with the captured locale and AbortSignal and validate the envelope.
 * Failure cases:
 * - Network, cancellation, ownership and schema failures reject the caller.
 * Side effects:
 * - One read-only BFF request.
 */
async function loadPage(
  id: string,
  offset: number,
  locale: string,
  signal: AbortSignal,
) {
  return apiValidated(
    `/api/assessments/${encodeURIComponent(id)}/rules?offset=${offset}&limit=100`,
    ruleAuditCatalogSchema,
    { signal, headers: { "x-lcsp-locale": locale } },
  );
}

/**
 * Business purpose: Keep an accepted request and its progress fresh across SSE and reloads.
 * Business rules:
 * - The server request ID is the only authority for selected membership.
 * Execution flow:
 * 1. Read and validate the owner-scoped request whenever its key is active.
 * Failure cases:
 * - Missing or invalid request stays an error, not a fabricated empty result.
 * Side effects:
 * - One read-only BFF request and query cache updates.
 */
export function useRuleAuditRequestQuery(id: string, requestId: string | null) {
  // Keep the polling callback and tab consumers typed to the validated request projection.
  return useQuery<RuleAuditRequestView>({
    queryKey: ruleAuditKeys.request(id, requestId ?? ""),
    enabled: Boolean(id && requestId),
    /**
     * Business purpose: Refresh durable progress even when no stream event arrives.
     * Business rules:
     * - Poll only active requests while the view is foregrounded; never start execution.
     * Execution flow:
     * 1. Inspect the last validated request status.
     * 2. Use a bounded interval for active work or stop for terminal work.
     * Failure cases:
     * - No validated request disables polling until a successful read.
     * Side effects:
     * - Schedules read-only request refetches.
     */
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === RULE_AUDIT_STATUSES.QUEUED || status === RULE_AUDIT_STATUSES.RUNNING
        ? 5000
        : status === RULE_AUDIT_STATUSES.WAITING_FOR_CUSTOMER || status === RULE_AUDIT_STATUSES.INTERRUPTED
          ? 15000
          : false;
    },
    refetchIntervalInBackground: false,
    /**
     * Business purpose: Reload durable per-rule status for one frozen request.
     * Business rules:
     * - The owner API is authoritative for accepted decisions and stale state.
     * Execution flow:
     * 1. Fetch and validate the request projection.
     * Failure cases:
     * - API and schema failures reject without optimistic results.
     * Side effects:
     * - Read-only owner-scoped BFF request.
     */
    queryFn: ({ signal }) =>
      apiValidated(
        `/api/assessments/${encodeURIComponent(id)}/rule-audits/${encodeURIComponent(requestId!)}`,
        ruleAuditRequestViewSchema,
        { signal },
      ),
  });
}

/**
 * Business purpose: Submit one explicit frozen customer choice and refresh its authoritative projection.
 * Business rules:
 * - The caller supplies a stable idempotency key for retries; no optimistic verdict is created.
 * Execution flow:
 * 1. POST the validated selection.
 * 2. Refresh catalog, detail and events after acceptance.
 * Failure cases:
 * - Rejected scope leaves cache and old decisions intact.
 * Side effects:
 * - One owner-scoped audit request and query invalidations.
 */
export function useSubmitRuleAudit(id: string) {
  const client = useQueryClient();
  return useMutation({
    /**
     * Business purpose: Send a frozen selected-rule audit choice.
     * Business rules:
     * - Exact pins and a stable retry key travel unchanged to the API.
     * Execution flow:
     * 1. POST and validate the persisted request response.
     * Failure cases:
     * - Rejected scope remains a mutation error with prior results intact.
     * Side effects:
     * - Submits one owner-scoped audit request.
     */
    mutationFn: (body: SubmitRuleAudit) =>
      apiValidated(
        `/api/assessments/${encodeURIComponent(id)}/rule-audits`,
        ruleAuditRequestViewSchema,
        { method: "POST", body: JSON.stringify(body) },
      ),
    /**
     * Business purpose: Show the newly persisted scope and Root progress.
     * Business rules:
     * - Canonical server projections replace all stale local assessment reads.
     * Execution flow:
     * 1. Invalidate this assessment's active queries.
     * Failure cases:
     * - Refetch errors remain query errors, not fabricated status.
     * Side effects:
     * - Invalidates TanStack cache entries.
     */
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["assessment", id] });
    },
  });
}

/**
 * Business purpose: Resume the exact failed selected scope with a replay-safe retry identity.
 * Business rules:
 * - The server retains membership, checkpoint and paid usage authority.
 * Execution flow:
 * 1. POST the failed request's stable retry key.
 * 2. Refresh all assessment projections after the server accepts it.
 * Failure cases:
 * - A stale or nonfailed request stays an error with its earlier results available.
 * Side effects:
 * - Enqueues one Root retry through the owner-scoped BFF and invalidates queries.
 */
export function useRetryRuleAudit(id: string) {
  const client = useQueryClient();
  return useMutation({
    /**
     * Business purpose: Retry a failed request under its original frozen membership.
     * Business rules:
     * - Request ID and retry key are required for safe server replay.
     * Execution flow:
     * 1. POST and validate the current request projection.
     * Failure cases:
     * - Stale or active requests remain rejected with earlier results visible.
     * Side effects:
     * - Sends one owner-scoped retry command.
     */
    mutationFn: ({
      requestId,
      idempotencyKey,
    }: {
      requestId: string;
      idempotencyKey: string;
    }) =>
      apiValidated(
        `/api/assessments/${encodeURIComponent(id)}/rule-audits/${encodeURIComponent(requestId)}/retry`,
        ruleAuditRequestViewSchema,
        { method: "POST", body: JSON.stringify({ idempotencyKey }) },
      ),
    /**
     * Business purpose: Refresh failed-request progress after retry acceptance.
     * Business rules:
     * - Server state stays authoritative for checkpoint and decision recovery.
     * Execution flow:
     * 1. Invalidate active assessment queries.
     * Failure cases:
     * - Failed refetch leaves a query error rather than a local verdict.
     * Side effects:
     * - Invalidates TanStack cache entries.
     */
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["assessment", id] });
    },
  });
}
