"use client";

import { useQuery } from "@tanstack/react-query";
import {
  assessmentComparisonSchema,
  assessmentHistorySchema,
  comparisonDecisionDetailSchema,
} from "@lcsp/contracts/assessment-domain";
import { apiValidated } from "./api-request";
import { assessmentComparisonApiHref } from "@/features/assessment-comparison/utils/comparison-href";

/**
 * Business purpose: Read the provisional detail when a customer opens a rule.
 * Business rules:
 * - Cache by assessment and exact decision pin. A report-backed or missing pin does not activate the query.
 * Execution flow:
 * 1. Resolve the pinned read path and validate the customer projection.
 * Failure cases:
 * - Stale and inaccessible decisions reject the query so the dialog can show unavailable detail.
 * Side effects:
 * - A cancellable read through the authenticated BFF.
 */
export function useComparisonDecisionDetailQuery(
  assessmentId: string,
  decisionId?: string,
) {
  return useQuery({
    queryKey: ["assessment", assessmentId, "comparison-decision", decisionId],
    enabled: Boolean(decisionId),
    /**
     * Business purpose: Fetch exactly the decision displayed in the comparison.
     * Business rules:
     * - Use the authorized assessment ID and the decision pin as distinct path segments.
     * Execution flow:
     * 1. Encode both segments, fetch the detail and validate the response.
     * Failure cases:
     * - Reject stale or foreign pins using the standard API problem.
     * Side effects:
     * - Performs one cancellable BFF read.
     */
    queryFn: ({ signal }) =>
      apiValidated(
        `/api/assessments/${encodeURIComponent(assessmentId)}/comparison-decisions/${encodeURIComponent(decisionId ?? "")}`,
        comparisonDecisionDetailSchema,
        { signal },
      ),
  });
}

/**
 * Business purpose: Read the connected reassessment history into the owner's assessment view.
 * Business rules:
 * - Cache under the ordinary assessment key to refresh with other history changes.
 * Execution flow:
 * 1. Resolve the BFF route.
 * 2. Fetch and validate history for that assessment.
 * Failure cases:
 * - Owner and schema failures are returned to the caller.
 * Side effects:
 * - A cancellable query reads the BFF and updates its own cache entry.
 */
export function useAssessmentHistoryQuery(id: string) {
  return useQuery({
    queryKey: ["assessment", id, "reassessment-history"],
    enabled: Boolean(id),
    retry: false,
    /**
     * Business purpose: Read a validated reassessment graph for this assessment.
     * Business rules:
     * - Read through the owner-scoped BFF.
     * Execution flow:
     * 1. Encode the assessment ID and request the history with the cancellation signal.
     * Failure cases:
     * - Reject cancellation, API problems and invalid projections.
     * Side effects:
     * - Performs one cancellable BFF read.
     */
    queryFn: ({ signal }) =>
      apiValidated(
        "/api/assessments/" + encodeURIComponent(id) + "/reassessment-history",
        assessmentHistorySchema,
        { signal },
      ),
  });
}

/**
 * Business purpose: Load the comparison for the selected pair of published reports.
 * Business rules:
 * - Only a submitted pair can fetch results; prefilled selections can load their version options separately.
 * - Cache by ordered pair. Refresh on return because lineage may be reviewed after the first read.
 * Execution flow:
 * 1. Resolve the pair's BFF route.
 * 2. Read and validate the response.
 * Failure cases:
 * - An unavailable report or failed read is shown by the comparison page.
 * Side effects:
 * - A cancellable query reads the BFF and fills the pair's cache.
 */
export function useAssessmentComparisonQuery(
  baseId: string,
  targetId: string,
  submitted: boolean,
) {
  return useQuery({
    queryKey: ["assessment-comparison", baseId, targetId],
    // Keep the fetch function on the shared key while the initial observer stays idle.
    enabled: submitted && Boolean(baseId && targetId),
    retry: false,
    staleTime: 30_000,
    /**
     * Business purpose: Read the comparison for the ordered pair selected in the workspace.
     * Business rules:
     * - Both IDs must pass the owner's API access checks.
     * Execution flow:
     * 1. Fetch the ordered pair and validate the supplied comparison.
     * Failure cases:
     * - Reject unavailable reports, API problems and invalid payloads.
     * Side effects:
     * - Performs one cancellable BFF request.
     */
    queryFn: ({ signal }) =>
      apiValidated(
        assessmentComparisonApiHref(baseId, targetId),
        assessmentComparisonSchema,
        { signal },
      ),
  });
}
