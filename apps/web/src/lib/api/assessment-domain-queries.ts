"use client";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  ASSESSMENT_EVENTS_PAGE_LIMIT,
  assessmentDetailSchema,
  assessmentEventsPageSchema,
  assessmentHumanRequestsResultSchema,
  assessmentProvenanceArtifactSchema,
  assessmentRepositorySetupSchema,
  reconcileOrphanedAssessmentResultSchema,
  generateAssessmentFinalReportResultSchema,
  answerAssessmentHumanRequestSchema,
  answerAssessmentHumanRequestResultSchema,
  type AnswerAssessmentHumanRequest,
  type AnswerAssessmentHumanRequestResult,
  type AssessmentHumanRequestsResult,
  type AssessmentProvenanceArtifact,
  assessmentSourceExcerptSchema,
  type AssessmentSourceExcerpt,
  type AssessmentSourceExcerptQuery,
} from "@lcsp/contracts/assessment-domain";
import { assessmentFinalReportArtifactVersionedSchema } from "@lcsp/contracts/assessment-report";
import {
  HUMAN_RESOLUTION_REQUEST_STATUSES,
  type AssessmentEvent,
} from "@lcsp/contracts/assessment";
import { broadcastNotificationSync } from "@/features/notifications/utils/notification-tab-sync";
import { apiValidated } from "./api-request";
import { apiQueryKeys } from "./query-keys";
import { removeAssessmentRepository } from "./repository-analysis-client";

export const assessmentDomainKeys = {
  detail: (id: string) => ["assessment", id, "detail"] as const,
  requests: (id: string) => ["assessment", id, "human-requests"] as const,
  setup: (id: string) => ["assessment", id, "repository-setup"] as const,
  events: (id: string) => ["assessment", id, "events"] as const,
  provenance: (id: string) => ["assessment", id, "provenance"] as const,
};
/**
 * Business purpose: Read the persisted assessment case.
 * Business rules:
 * - Cache detail under the current assessment ID.
 * Execution flow: 1. Fetch and validate the detail response.
 * Failure cases:
 * - Cancellation and invalid or inaccessible responses reject the query.
 * Side effects:
 * - Reads the owner-scoped BFF and updates the assessment cache.
 */
export function useAssessmentDetailQuery(id: string) {
  return useQuery({
    queryKey: assessmentDomainKeys.detail(id),
    /**
     * Business purpose: Fetch the original case projection.
     * Business rules:
     * - The response must match the current assessment detail contract.
     * Execution flow:
     * 1. Read detail with the query cancellation signal and validate the envelope.
     * Failure cases:
     * - Cancellation, authorization and contract errors reject the read.
     * Side effects:
     * - Performs owner-scoped BFF reads.
     */
    queryFn: async ({ signal }) => {
      signal.throwIfAborted();
      return apiValidated(
        `/api/assessments/${encodeURIComponent(id)}`,
        assessmentDetailSchema,
        { signal },
      );
    },
    placeholderData: undefined,
    retry: 1,
    enabled: Boolean(id),
  });
}

/**
 * Business purpose: Coordinate owner-requested cancellation recovery for never-started
 *   orphaned Assessment setup.
 *
 * Business rules:
 * - The backend owns orphan eligibility; refresh detail, events and human requests only after
 *   acknowledged reconciliation.
 *
 * Execution flow:
 * 1. Register the reconciliation mutation and successful-cache invalidation.
 *
 * Failure cases:
 * - Rejected requests remain mutation errors and do not fabricate a cancelled Assessment.
 *
 * Side effects:
 * - Registers a mutation with post-success refetch behavior.
 */
export function useReconcileOrphanedAssessment(id: string) {
  const client = useQueryClient();
  return useMutation({
    /**
     * Business purpose: Send the owner’s scoped Assessment reconciliation request.
     *
     * Business rules:
     * - Encode the Assessment ID and require reconcileOrphanedAssessmentResultSchema.
     *
     * Execution flow:
     * 1. POST the canonical reconcile-orphaned BFF request.
     *
     * Failure cases:
     * - The shared client rejects ownership/state conflicts, invalid responses and network
     *   failures.
     *
     * Side effects:
     * - One upstream reconciliation command; the server owns any cancellation.
     */
    mutationFn: () =>
      apiValidated(
        `/api/assessments/${encodeURIComponent(id)}/reconcile-orphaned`,
        reconcileOrphanedAssessmentResultSchema,
        { method: "POST" },
      ),
    /**
     * Business purpose: Refresh the Assessment projections affected by acknowledged
     *   reconciliation.
     *
     * Business rules:
     * - Invalidate this Assessment’s detail, event and human-request keys together.
     *
     * Execution flow:
     * 1. Await the three cache invalidations in parallel.
     *
     * Failure cases:
     * - Invalidation failures propagate; no local lifecycle result is invented.
     *
     * Side effects:
     * - Marks those query projections stale and refetches active subscriptions.
     */
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: assessmentDomainKeys.detail(id) }),
        client.invalidateQueries({ queryKey: assessmentDomainKeys.events(id) }),
        client.invalidateQueries({
          queryKey: assessmentDomainKeys.requests(id),
        }),
      ]);
    },
  });
}
/**
 * Business purpose: Read persisted human-resolution questions and answers.
 * Business rules:
 * - Keep question and choice identities from the stored response.
 * Execution flow: 1. Fetch and validate the current assessment?s question list.
 * Failure cases:
 * - Cancellation and invalid or inaccessible responses reject the query.
 * Side effects:
 * - Reads the owner-scoped BFF and updates the assessment cache.
 */
export function useHumanRequestsQuery(
  id: string,
): UseQueryResult<AssessmentHumanRequestsResult, Error> {
  return useQuery({
    queryKey: assessmentDomainKeys.requests(id),
    /**
     * Business purpose: Fetch the persisted customer questions.
     * Business rules:
     * - The question and answer IDs are supplied by the assessment API.
     * Execution flow:
     * 1. Read questions with the query cancellation signal and validate the envelope.
     * Failure cases:
     * - Cancellation, authorization and contract errors reject the read.
     * Side effects:
     * - Performs owner-scoped BFF reads.
     */
    queryFn: async ({ signal }) => {
      signal.throwIfAborted();
      return apiValidated(
        `/api/assessments/${encodeURIComponent(id)}/human-requests`,
        assessmentHumanRequestsResultSchema,
        { signal },
      );
    },
    placeholderData: undefined,
    retry: 1,
    enabled: Boolean(id),
  });
}
/** Hard stop for a runaway read; a real assessment is a few hundred events. */
const MAX_EVENT_PAGES = 40;

/**
 * Business purpose: Load the conversation from its persisted history.
 * Business rules:
 * - Canonical sequence deduplicates events and preserves order.
 * Execution flow: 1. Read the assessment cache and merge bounded pages by sequence.
 * Failure cases:
 * - Cancellation and invalid or inaccessible responses reject the query.
 * Side effects:
 * - Reads the owner-scoped BFF and updates the assessment cache.
 */
export function useAssessmentEventsQuery(id: string) {
  const client = useQueryClient();
  const key = assessmentDomainKeys.events(id);
  return useQuery({
    queryKey: key,
    enabled: Boolean(id),
    /**
     * Business purpose: Replay the persisted conversation.
     * Business rules:
     * - Use the last known sequence and deduplicate sequence IDs.
     * Execution flow:
     * 1. Fetch bounded pages after the cursor, merge by sequence and return ordered events.
     * Failure cases:
     * - Cancellation, authorization and contract errors reject the read.
     * Side effects:
     * - Performs owner-scoped BFF reads.
     */
    queryFn: async ({ signal }) => {
      const known = client.getQueryData<AssessmentEvent[]>(key) ?? [];
      const bySequence = new Map(known.map((event) => [event.sequence, event]));
      let after = known.at(-1)?.sequence ?? 0;
      for (let page = 0; page < MAX_EVENT_PAGES; page += 1) {
        signal.throwIfAborted();
        const result = await apiValidated(
          `/api/assessments/${encodeURIComponent(id)}/events?afterSequence=${after}&limit=${ASSESSMENT_EVENTS_PAGE_LIMIT}`,
          assessmentEventsPageSchema,
          { signal },
        );
        for (const event of result.events)
          bySequence.set(event.sequence, event);
        if (!result.hasMore || result.nextAfterSequence === null) break;
        after = result.nextAfterSequence;
      }
      return [...bySequence.values()].sort(
        (left, right) => left.sequence - right.sequence,
      );
    },
  });
}
export function useRepositorySetupQuery(id: string) {
  return useQuery({
    queryKey: assessmentDomainKeys.setup(id),
    queryFn: () =>
      apiValidated(
        `/api/assessments/${encodeURIComponent(id)}/repository-setup`,
        assessmentRepositorySetupSchema,
      ),
    enabled: Boolean(id),
  });
}
/**
 * Business purpose: Let the setup screen drop a repository candidate and show the server list afterwards.
 * Business rules:
 * - Removal always goes through the dedicated endpoint; the setup view is reloaded whether it succeeds or fails,
 *   so the list never keeps a repository the server no longer has (or hides one it still has).
 * Execution flow:
 * 1. Call the removal client for the chosen snapshot.
 * 2. Invalidate the setup query when the call settles.
 * Failure cases:
 * - A rejected removal surfaces to the caller, which shows the removal error; the reload still runs.
 * Side effects:
 * - Deletes one candidate through the API and refreshes the cached setup state.
 */
export function useRemoveAssessmentRepositoryMutation(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: removeCandidate(id),
    onSettled: refreshSetupView(client, id),
  });
}

/**
 * Business purpose: Bind the assessment to the removal call so the setup screen only has to name the snapshot to drop.
 * Business rules:
 * - Removal is always scoped to one assessment; the snapshot alone never selects which assessment to change.
 * Execution flow:
 * 1. Capture the assessment id. 2. Return the removal call for a snapshot id.
 * Failure cases:
 * - None here; the returned call rejects with the API problem when removal is refused.
 * Side effects:
 * - None until the returned call runs, which deletes one candidate through the API.
 */
function removeCandidate(id: string) {
  return (snapshotId: string) => removeAssessmentRepository(id, snapshotId);
}

/**
 * Business purpose: Reload the setup view after a removal attempt so the list always mirrors the server.
 * Business rules:
 * - The reload runs whether the removal succeeded or failed, because a failed call may still have changed state.
 * Execution flow:
 * 1. Capture the cache client and assessment id. 2. Return a callback that invalidates the setup query.
 * Failure cases:
 * - None; invalidation only marks the cached view stale.
 * Side effects:
 * - Marks the cached setup state stale, which triggers one refetch.
 */
function refreshSetupView(
  client: ReturnType<typeof useQueryClient>,
  id: string,
) {
  return () =>
    client.invalidateQueries({ queryKey: assessmentDomainKeys.setup(id) });
}
/**
 * Business purpose: Submit a customer answer for a specific Assessment HumanRequest via the BFF proxy.
 *
 * Business rules:
 * - Validates outgoing request payload with `answerAssessmentHumanRequestSchema` and response with `answerAssessmentHumanRequestResultSchema`.
 *
 * Execution flow:
 * 1. POST validated JSON answer payload to `/api/assessments/:id/human-requests/:requestId/answers`.
 *
 * Failure cases:
 * - Validation and BFF/upstream errors reject via `apiValidated`.
 *
 * Side effects:
 * - Persists the customer answer on the server.
 */
function postHumanRequestAnswer(
  id: string,
  requestId: string,
  answer: AnswerAssessmentHumanRequest,
): Promise<AnswerAssessmentHumanRequestResult> {
  return apiValidated(
    `/api/assessments/${encodeURIComponent(id)}/human-requests/${encodeURIComponent(requestId)}/answers`,
    answerAssessmentHumanRequestResultSchema,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(answerAssessmentHumanRequestSchema.parse(answer)),
    },
  );
}

/**
 * Business purpose: Synchronize Assessment and Notification Center caches after a customer submits a HumanRequest answer.
 *
 * Business rules:
 * - Always invalidates `["assessment", id]` so requests, conversation, and lifecycle views refresh.
 * - When the answer resolves the HumanRequest (`status === RESOLVED`), also invalidates `apiQueryKeys.notifications.all()` and broadcasts cross-tab sync so the Notification Bell unread badge, item read indicator, and browser tab badge clear immediately.
 * - Unresolved answers (`OPEN`, such as `doesNotKnow` or `pendingReview`) leave unread notification state untouched.
 *
 * Execution flow:
 * 1. Invalidate `["assessment", id]`.
 * 2. Check `result.status === HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED`; if true, invalidate `apiQueryKeys.notifications.all()` and call `broadcastNotificationSync()`.
 *
 * Failure cases:
 * - Cache invalidation rejections propagate through the returned promise.
 *
 * Side effects:
 * - Invalidates TanStack Query caches and emits cross-tab `BroadcastChannel`/`localStorage` sync when resolved.
 */
export async function syncAfterHumanRequestAnswer(
  client: Pick<QueryClient, "invalidateQueries">,
  id: string,
  result: AnswerAssessmentHumanRequestResult,
): Promise<void> {
  await client.invalidateQueries({ queryKey: ["assessment", id] });
  if (result.status === HUMAN_RESOLUTION_REQUEST_STATUSES.RESOLVED) {
    // Why: Answering directly in the workspace or from an email deep link resolves and marks the server notification read,
    //   so the client cache and open tabs must refresh immediately without waiting for a manual bell interaction or focus switch.
    // How: Invalidate all notification queries and broadcast cross-tab sync only when the server returned RESOLVED.
    // Invariant: `doesNotKnow` and `pendingReview` answers remain OPEN and keep unread notification state intact.
    await client.invalidateQueries({
      queryKey: apiQueryKeys.notifications.all(),
    });
    broadcastNotificationSync();
  }
}

/**
 * Business purpose: Provide a mutation hook bound to one HumanRequest for submitting customer answers and syncing notifications.
 *
 * Business rules:
 * - Validates and submits the answer payload, then reconciles assessment and notification caches via `syncAfterHumanRequestAnswer`.
 *
 * Execution flow:
 * 1. Call `postHumanRequestAnswer(id, requestId, answer)`.
 * 2. Run `syncAfterHumanRequestAnswer(client, id, result)` on success.
 *
 * Failure cases:
 * - Request or validation failures reject without mutating query caches.
 *
 * Side effects:
 * - Sends POST request to BFF and invalidates matching query caches on success.
 */
export function useAnswerHumanRequestMutation(id: string, requestId: string) {
  const client = useQueryClient();
  return useMutation({
    /**
     * Business purpose: Send the customer's answer for the bound HumanRequest to the BFF.
     *
     * Business rules:
     * - Validates both request payload and server result against shared assessment-domain contracts.
     *
     * Execution flow:
     * 1. Delegate to `postHumanRequestAnswer(id, requestId, answer)`.
     *
     * Failure cases:
     * - Transport, validation, and 409/422 problem responses reject the mutation.
     *
     * Side effects:
     * - Dispatches an HTTP POST request through `/api/assessments/:id/human-requests/:requestId/answers`.
     */
    mutationFn: (answer: AnswerAssessmentHumanRequest) =>
      postHumanRequestAnswer(id, requestId, answer),
    /**
     * Business purpose: Reconcile Assessment and Notification caches after the bound HumanRequest answer commits.
     *
     * Business rules:
     * - Clears unread notification caches and notifies open tabs when the server marks the request `RESOLVED`.
     *
     * Execution flow:
     * 1. Delegate to `syncAfterHumanRequestAnswer(client, id, result)`.
     *
     * Failure cases:
     * - Cache invalidation rejections propagate through React Query mutation state.
     *
     * Side effects:
     * - Invalidates React Query caches and emits cross-tab sync when resolved.
     */
    onSuccess: (result) => syncAfterHumanRequestAnswer(client, id, result),
  });
}

/**
 * Business purpose: Provide a mutation hook for submitting answers to any HumanRequest within an Assessment and syncing notifications.
 *
 * Business rules:
 * - Validates and submits the answer payload for the supplied `requestId`, then reconciles assessment and notification caches via `syncAfterHumanRequestAnswer`.
 *
 * Execution flow:
 * 1. Call `postHumanRequestAnswer(id, requestId, answer)`.
 * 2. Run `syncAfterHumanRequestAnswer(client, id, result)` on success.
 *
 * Failure cases:
 * - Request or validation failures reject without mutating query caches.
 *
 * Side effects:
 * - Sends POST request to BFF and invalidates matching query caches on success.
 */
export function useAnswerAnyHumanRequestMutation(id: string) {
  const client = useQueryClient();
  return useMutation({
    /**
     * Business purpose: Send the customer's answer for a dynamically selected HumanRequest within the assessment.
     *
     * Business rules:
     * - Scopes the submission to the assessment `id` and supplied `requestId` using shared contract schemas.
     *
     * Execution flow:
     * 1. Delegate to `postHumanRequestAnswer(id, requestId, answer)`.
     *
     * Failure cases:
     * - Transport, validation, and conflict responses reject the mutation.
     *
     * Side effects:
     * - Dispatches an HTTP POST request through `/api/assessments/:id/human-requests/:requestId/answers`.
     */
    mutationFn: ({
      requestId,
      answer,
    }: {
      requestId: string;
      answer: AnswerAssessmentHumanRequest;
    }) => postHumanRequestAnswer(id, requestId, answer),
    /**
     * Business purpose: Reconcile Assessment and Notification caches after answering any HumanRequest in the assessment.
     *
     * Business rules:
     * - Clears unread notification caches and notifies open tabs when the server marks the request `RESOLVED`.
     *
     * Execution flow:
     * 1. Delegate to `syncAfterHumanRequestAnswer(client, id, result)`.
     *
     * Failure cases:
     * - Cache invalidation rejections propagate through React Query mutation state.
     *
     * Side effects:
     * - Invalidates React Query caches and emits cross-tab sync when resolved.
     */
    onSuccess: (result) => syncAfterHumanRequestAnswer(client, id, result),
  });
}

/**
 * Business purpose: Load an assessment's stored final-report artifact for the authorized report view.
 *
 * Business rules:
 * - Key the cached result by assessment and artifact identity and validate the response against the versioned immutable report contract.
 * - Do not request until both the assessment ID and artifact ID are available.
 *
 * Execution flow:
 * 1. Construct a stable report query key.
 * 2. Request the selected artifact through the shared API client.
 * 3. Enable the query only when both identities are present.
 *
 * Failure cases:
 * - Upstream API errors and invalid envelopes are surfaced by apiValidated; unavailable IDs keep the query disabled.
 *
 * Side effects:
 * - Performs a read-only API request and updates the query cache.
 */
export function useAssessmentReportQuery(
  id: string,
  artifactId: string | null,
) {
  return useQuery({
    queryKey: ["assessment", id, "report", artifactId] as const,
    placeholderData: undefined,
    /**
     * Business purpose: Retrieve only the report artifact identified by the active assessment view.
     *
     * Business rules:
     * - Encode route identifiers and require the shared client to validate the immutable, versioned artifact contract.
     *
     * Execution flow:
     * 1. Build the report download API path from the assessment and artifact IDs.
     * 2. Parse the success envelope with the report artifact schema.
     *
     * Failure cases:
     * - Invalid responses and API problems reject the query and are handled by the report view's query state.
     *
     * Side effects:
     * - Performs a read-only API request; no report data is modified.
     */
    queryFn: async ({ signal }) => {
      signal.throwIfAborted();
      return apiValidated(
        `/api/assessments/${encodeURIComponent(id)}/artifacts/${encodeURIComponent(artifactId ?? "")}/report`,
        assessmentFinalReportArtifactVersionedSchema,
        { signal },
      );
    },
    enabled: Boolean(id) && artifactId !== null,
  });
}

/**
 * Business purpose: Read the immutable, validated provenance artifact for one Assessment.
 * Business rules:
 * - The shared contract must validate the complete artifact before it enters the query cache.
 * - An empty Assessment identifier disables the request.
 * Execution flow:
 * 1. Build the owner-scoped BFF route and validate its response against the provenance schema.
 * Failure cases:
 * - Authorization, transport, API problems, and schema violations reject the query without fallback data.
 * Side effects:
 * - Performs a read-only BFF request and caches the validated artifact by Assessment identifier.
 */
export function useAssessmentProvenanceQuery(
  id: string,
): UseQueryResult<AssessmentProvenanceArtifact, Error> {
  return useQuery({
    queryKey: assessmentDomainKeys.provenance(id),
    queryFn: () =>
      apiValidated(
        `/api/assessments/${encodeURIComponent(id)}/provenance`,
        assessmentProvenanceArtifactSchema,
      ),
    enabled: Boolean(id),
  });
}

/**
 * Business purpose: Generate or refresh the customer's ACTIVE FINAL_REPORT artifact from evaluated rules.
 *
 * Business rules:
 * - Enables generating a schema-valid FINAL_REPORT (and PDF/JSON export) as soon as at least one rule decision is ready, even when other selected rules have not finished.
 * - On success, invalidate cached assessment detail, report artifacts, and event timeline so the Report tab renders immediately.
 *
 * Execution flow:
 * 1. Register a TanStack mutation posting to `/api/assessments/:id/final-report`.
 * 2. Invalidate detail, report, and event caches on completion.
 *
 * Failure cases:
 * - Backend 403/404/409/422/503 problems propagate via `apiValidated` for inline UI error display.
 *
 * Side effects:
 * - Registers the client mutation hook and invalidates assessment caches upon mutation success.
 */
export function useGenerateAssessmentFinalReportMutation(id: string) {
  const client = useQueryClient();
  return useMutation({
    /**
     * Business purpose: Dispatch the customer's on-demand FINAL_REPORT generation POST request.
     * Business rules:
     * - Validate response strictly against `generateAssessmentFinalReportResultSchema`.
     * Execution flow:
     * 1. Call `apiValidated` with `POST` on the scoped BFF route.
     * Failure cases:
     * - Network, auth, or API problem responses reject with typed error metadata.
     * Side effects:
     * - Triggers upstream report generation and artifact upsert.
     */
    mutationFn: () =>
      apiValidated(
        `/api/assessments/${encodeURIComponent(id)}/final-report`,
        generateAssessmentFinalReportResultSchema,
        { method: "POST" },
      ),
    /**
     * Business purpose: Refresh cached workspace assessment, report, and timeline queries after generating a report.
     * Business rules:
     * - Invalidate detail, report, and events so the Report tab and downloads reflect the new active artifact immediately.
     * Execution flow:
     * 1. Invalidate all three React Query keys in parallel.
     * Failure cases:
     * - Cache invalidation rejections propagate cleanly to TanStack Query.
     * Side effects:
     * - Schedules active React Query refetches without mutating server state.
     */
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: assessmentDomainKeys.detail(id) }),
        client.invalidateQueries({ queryKey: ["assessment", id, "report"] }),
        client.invalidateQueries({ queryKey: assessmentDomainKeys.events(id) }),
      ]);
    },
  });
}

/**
 * Business purpose: Read the code behind one evidence location when the customer opens it.
 *
 * Business rules:
 * - Only the evidence identifier and the position are sent; the backend decides the path and enforces ownership and scope.
 * - The commit is pinned, so a fetched excerpt does not go stale while the page is open; refusals are not retried.
 *
 * Execution flow:
 * 1. Build the source URL from the identifiers and positions.
 * 2. Fetch only while the excerpt is open and validate it against the contract.
 *
 * Failure cases:
 * - Not-found and unavailable problems surface as the query error.
 *
 * Side effects:
 * - Read-only request; the excerpt lives only in the in-memory query cache.
 */
export function useAssessmentSourceExcerptQuery(
  assessmentId: string,
  evidenceId: string,
  selection: AssessmentSourceExcerptQuery,
  enabled: boolean,
): UseQueryResult<AssessmentSourceExcerpt, Error> {
  const search =
    selection.query === undefined
      ? ""
      : `?query=${selection.query}&match=${selection.match}`;
  return useQuery({
    queryKey: ["assessment", assessmentId, "source", evidenceId, search],
    /**
     * Business purpose:
     * Fetch the excerpt for the opened location.
     *
     * Business rules:
     * - The response must match the excerpt contract.
     *
     * Execution flow:
     * 1. Request the evidence source endpoint and validate the envelope.
     *
     * Failure cases:
     * - A refusal rejects the query.
     *
     * Side effects:
     * - One read-only GET.
     */
    queryFn: () =>
      apiValidated(
        `/api/assessments/${encodeURIComponent(assessmentId)}/evidence/${encodeURIComponent(evidenceId)}/source${search}`,
        assessmentSourceExcerptSchema,
      ),
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}
