"use client";

import { useEffect, useRef } from "react";
import { DISCOVERY_RULE_CANDIDATE_STATES } from "@lcsp/contracts/assessment-domain";
import { useAssessmentDiscoveryCandidatesQuery } from "@/lib/api/assessment-discovery-queries";

/**
 * Business purpose: Seed the editable rule table from one completed repository's suggestions.
 * Business rules: Only suggested IDs in the current catalog qualify. Defaults never submit an audit.
 * Execution flow: 1. Read the verified candidate pages. 2. Apply matching IDs once per mounted run.
 * Failure cases: Failed or incomplete inventories leave selection under customer control.
 * Side effects: Reads candidate pages and updates the caller's form through its guarded callback.
 */
export function DiscoveryRuleDefaults({
  assessmentId,
  runId,
  eligibleIds,
  onDefaults,
}: {
  assessmentId: string;
  runId: string;
  eligibleIds: readonly string[];
  onDefaults: (ids: string[]) => void;
}) {
  const query = useAssessmentDiscoveryCandidatesQuery(
    assessmentId,
    runId,
    true,
  );
  const applied = useRef(false);
  const { data, fetchNextPage, hasNextPage, isFetching, isError } = query;

  useEffect(() => {
    if (applied.current || !data || isFetching || isError) return;
    if (hasNextPage) {
      void fetchNextPage();
      return;
    }
    const candidates = data.pages.flatMap((page) => page.items);
    if (candidates.length !== data.pages[0]?.total) return;

    // The pinned catalog and candidate state jointly determine editable defaults.
    const eligible = new Set(eligibleIds);
    applied.current = true;
    onDefaults(
      candidates
        .filter(
          ({ assessmentRuleId, state }) =>
            eligible.has(assessmentRuleId) &&
            (state === DISCOVERY_RULE_CANDIDATE_STATES.candidate ||
              state === DISCOVERY_RULE_CANDIDATE_STATES.needsContext),
        )
        .map(({ assessmentRuleId }) => assessmentRuleId),
    );
  }, [
    data,
    eligibleIds,
    fetchNextPage,
    hasNextPage,
    isError,
    isFetching,
    onDefaults,
  ]);

  return null;
}
