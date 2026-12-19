"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import {
  REASSESSMENT_ERROR_CODES,
  reassessmentConfirmRequestSchema,
  reassessmentLineageEntrySchema,
  reassessmentOptionsSchema,
  reassessmentOutcomeSchema,
  reassessmentPreviewRequestSchema,
  reassessmentPreviewResponseSchema,
  type ReassessmentConfirmRequest,
  type ReassessmentPreviewRequest,
} from "@lcsp/contracts/assessment-domain";

import { ApiRequestError, apiValidated } from "./api-request";

/** The three cached reads of reassessment, each kept under its own assessment id. */
export const REASSESSMENT_QUERY_VIEWS = {
  options: "reassessment-options",
  origin: "reassessment-origin",
  children: "reassessments",
} as const;
type ReassessmentQueryView =
  (typeof REASSESSMENT_QUERY_VIEWS)[keyof typeof REASSESSMENT_QUERY_VIEWS];

/**
 * Business purpose: Give every reassessment read one cache identity under its assessment, so a change to the assessment
 * refreshes them together.
 * Business rules:
 * - Keys sit under the assessment's own key prefix so existing assessment invalidation also reaches them.
 * Execution flow:
 * 1. Build the key from the assessment id and the read being cached.
 * Failure cases:
 * - None; any id and view produce a valid key.
 * Side effects:
 * - Pure construction with no persistence.
 */
export function reassessmentQueryKey(id: string, view: ReassessmentQueryView) {
  return ["assessment", id, view] as const;
}

/**
 * Business purpose: Find out whether an assessment was created from an earlier one, so its report can say so.
 * Business rules:
 * - Missing lineage is a normal answer (null), not an error; the lookup never blocks the report.
 * Execution flow:
 * 1. Fetch and validate the nullable origin through the owner-scoped BFF.
 * Failure cases:
 * - Failures reject the query; callers treat that as "no banner".
 * Side effects:
 * - Reads the BFF and fills the assessment cache.
 */
export function useReassessmentOriginQuery(id: string) {
  return useQuery({
    queryKey: reassessmentQueryKey(id, REASSESSMENT_QUERY_VIEWS.origin),
    /**
     * Business purpose: Fetch the nullable origin of one assessment.
     * Business rules:
     * - The response must match the lineage contract or be null.
     * Execution flow:
     * 1. Read the origin with the cancellation signal and validate it.
     * Failure cases:
     * - Cancellation, authorization and contract errors reject the read.
     * Side effects:
     * - Performs an owner-scoped BFF read.
     */
    queryFn: ({ signal }) =>
      apiValidated(
        `/api/assessments/${encodeURIComponent(id)}/reassessment-origin`,
        reassessmentLineageEntrySchema.nullable(),
        { signal },
      ),
    enabled: Boolean(id),
    retry: false,
  });
}

/**
 * Business purpose: List the reassessments created from one assessment, so the history of a branching line is visible.
 * Business rules:
 * - Newest first, as the server orders them; an assessment without any returns an empty list.
 * Execution flow:
 * 1. Fetch and validate the lineage list through the owner-scoped BFF.
 * Failure cases:
 * - Failures reject the query; callers treat that as "no history".
 * Side effects:
 * - Reads the BFF and fills the assessment cache.
 */
export function useReassessmentChildrenQuery(id: string) {
  return useQuery({
    queryKey: reassessmentQueryKey(id, REASSESSMENT_QUERY_VIEWS.children),
    /**
     * Business purpose: Fetch the reassessments made from one assessment.
     * Business rules:
     * - Every entry must match the lineage contract.
     * Execution flow:
     * 1. Read the list with the cancellation signal and validate it.
     * Failure cases:
     * - Cancellation, authorization and contract errors reject the read.
     * Side effects:
     * - Performs an owner-scoped BFF read.
     */
    queryFn: ({ signal }) =>
      apiValidated(
        `/api/assessments/${encodeURIComponent(id)}/reassessments`,
        z.array(reassessmentLineageEntrySchema),
        { signal },
      ),
    enabled: Boolean(id),
    retry: false,
  });
}

/**
 * Business purpose: Load everything the create-reassessment screen may offer for one finished assessment.
 * Business rules:
 * - Cached under the base assessment id; an assessment that cannot be reassessed is not retried, because the answer
 *   will not change until it finishes.
 * Execution flow:
 * 1. Fetch and validate the options view through the owner-scoped BFF.
 * Failure cases:
 * - Cancellation, authorization and contract errors reject the query.
 * Side effects:
 * - Reads the BFF and fills the assessment cache; nothing is written.
 */
export function useReassessmentOptionsQuery(id: string) {
  return useQuery({
    queryKey: reassessmentQueryKey(id, REASSESSMENT_QUERY_VIEWS.options),
    /**
     * Business purpose: Fetch the options a customer may choose from.
     * Business rules:
     * - The response must match the options contract.
     * Execution flow:
     * 1. Read the options with the cancellation signal and validate them.
     * Failure cases:
     * - Cancellation, authorization and contract errors reject the read.
     * Side effects:
     * - Performs an owner-scoped BFF read.
     */
    queryFn: ({ signal }) =>
      apiValidated(
        `/api/assessments/${encodeURIComponent(id)}/reassessment-options`,
        reassessmentOptionsSchema,
        { signal },
      ),
    enabled: Boolean(id),
    /**
     * Business purpose: Avoid retrying a read whose answer cannot change until the assessment finishes.
     * Business rules:
     * - An assessment that is not finished is never retried; any other failure is retried once.
     * Execution flow:
     * 1. Compare the attempt count and the refusal code.
     * Failure cases:
     * - Returns false after one retry or when the base is not eligible.
     * Side effects:
     * - Pure decision with no persistence.
     */
    retry: (failureCount, error) =>
      failureCount < 1 &&
      !(
        error instanceof ApiRequestError &&
        error.problemCode === REASSESSMENT_ERROR_CODES.BASE_NOT_ELIGIBLE
      ),
  });
}

/**
 * Business purpose: Ask the server to resolve the customer's choices into one exact, confirmable plan.
 * Business rules:
 * - The request is validated before it leaves the browser; the server returns concrete commits and ids.
 * Execution flow:
 * 1. Send the validated selection. 2. Validate the plan that comes back.
 * Failure cases:
 * - Refusals reject the mutation with the API problem so the screen can explain them.
 * Side effects:
 * - Stores a plan on the server; nothing is created or billed.
 */
export function usePreviewReassessmentMutation(id: string) {
  return useMutation({
    /**
     * Business purpose: Send one preview request for the base assessment.
     * Business rules:
     * - The request must satisfy the shared preview contract before it is sent.
     * Execution flow:
     * 1. Validate and post the selection. 2. Validate the plan response.
     * Failure cases:
     * - Invalid input throws before sending; refusals reject with the API problem.
     * Side effects:
     * - Stores a plan upstream.
     */
    mutationFn: (request: ReassessmentPreviewRequest) =>
      apiValidated(
        `/api/assessments/${encodeURIComponent(id)}/reassessments/preview`,
        reassessmentPreviewResponseSchema,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(reassessmentPreviewRequestSchema.parse(request)),
        },
      ),
  });
}

/**
 * Business purpose: Create the new assessment from the plan the customer reviewed and start its audit.
 * Business rules:
 * - The request carries the plan identity and a client-held idempotency key, so a repeated click or retry creates only
 *   one assessment.
 * - The assessment lists are refreshed so the new assessment appears.
 * Execution flow:
 * 1. Send the validated confirmation. 2. Validate the outcome and refresh the assessment lists.
 * Failure cases:
 * - Refusals reject the mutation with the API problem; nothing is refreshed.
 * Side effects:
 * - Creates an assessment upstream and marks cached assessment lists stale.
 */
export function useConfirmReassessmentMutation(id: string) {
  const client = useQueryClient();
  return useMutation({
    /**
     * Business purpose: Send one confirmation for a reviewed plan.
     * Business rules:
     * - The request must satisfy the shared confirmation contract before it is sent.
     * Execution flow:
     * 1. Validate and post the confirmation. 2. Validate the outcome.
     * Failure cases:
     * - Invalid input throws before sending; refusals reject with the API problem.
     * Side effects:
     * - Creates an assessment upstream.
     */
    mutationFn: (request: ReassessmentConfirmRequest) =>
      apiValidated(
        `/api/assessments/${encodeURIComponent(id)}/reassessments`,
        reassessmentOutcomeSchema,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(reassessmentConfirmRequestSchema.parse(request)),
        },
      ),
    /**
     * Business purpose: Make the new assessment appear in the customer's lists right away.
     * Business rules:
     * - Runs only after a successful confirmation.
     * Execution flow:
     * 1. Mark the cached assessment lists stale so they refetch.
     * Failure cases:
     * - None here; a failed refetch is handled by the lists themselves.
     * Side effects:
     * - Invalidates cached assessment lists.
     */
    onSuccess: () => client.invalidateQueries({ queryKey: ["assessments"] }),
  });
}

/**
 * Business purpose: Start the audit for the pending/affected rules of a deferred reassessment.
 * Business rules:
 * - Only runs when the customer explicitly clicks "Run affected rules" on a READY_FOR_AUDIT reassessment.
 * - Refreshes origin, rule-audit, and assessment caches so progress updates immediately.
 * Execution flow:
 * 1. Post to `/api/assessments/[id]/reassessment-run-affected`.
 * 2. Invalidate affected query caches on success.
 * Failure cases:
 * - 402 PAYMENT_REQUIRED or admission errors reject so the UI can surface the problem or billing prompt.
 * Side effects:
 * - Queues Root upstream and invalidates React Query caches.
 */
export function useRunDeferredReassessmentMutation(id: string) {
  const client = useQueryClient();
  return useMutation({
    /**
     * Business purpose: Post a deferred-run trigger for the target reassessment.
     * Business rules:
     * - Validates the returned outcome against reassessmentOutcomeSchema.
     * Execution flow:
     * 1. Send POST to `/api/assessments/[id]/reassessment-run-affected`.
     * Failure cases:
     * - Rejects on network or upstream problem envelopes (402/404/409/422).
     * Side effects:
     * - Queues Root upstream.
     */
    mutationFn: () =>
      apiValidated(
        `/api/assessments/${encodeURIComponent(id)}/reassessment-run-affected`,
        reassessmentOutcomeSchema,
        { method: "POST" },
      ),
    /**
     * Business purpose: Refresh assessment lists and origin status after starting affected rules.
     * Business rules:
     * - Invalidates both `assessments` and the target assessment's `origin` query.
     * Execution flow:
     * 1. Invalidate React Query caches in parallel.
     * Failure cases:
     * - None; cache invalidation errors do not roll back the upstream start.
     * Side effects:
     * - Triggers React Query refetches.
     */
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ["assessments"] }),
        client.invalidateQueries({
          queryKey: reassessmentQueryKey(id, REASSESSMENT_QUERY_VIEWS.origin),
        }),
      ]);
    },
  });
}
