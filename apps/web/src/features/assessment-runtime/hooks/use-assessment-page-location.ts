"use client";
import { useCallback, useState } from "react";
import { useSearchParams } from "next/navigation";

import type { AssessmentPageView } from "../config/assessment-page-views";
import type { AssessmentWorkspaceTab } from "../components/organisms/assessment-workspace-layout";
import {
  assessmentLocationQuery,
  parseAssessmentLocation,
  type AssessmentPageLocation,
} from "../utils/assessment-page-location";

export interface AssessmentLocationTarget {
  tab?: AssessmentWorkspaceTab;
  view?: AssessmentPageView;
}

/**
 * Business purpose: Keep the assessment page's tab and standalone page (rule selection, run progress) in the browser URL, so Back, refresh and shared links return the customer to the same place.
 * Business rules:
 * - Moving between tabs or pages adds a history entry, so Back steps through what the customer actually did; automatic landing replaces the entry so Back is never trapped on a redirect.
 * - The location mirrors the URL, so the browser's own Back and Forward update the page.
 * Execution flow:
 * 1. Parse the current query into a location.
 * 2. `navigate` writes the new location to the URL (push) and updates the page immediately.
 * 3. `land` does the same with replace, for the one-time automatic landing.
 * Failure cases:
 * - Without a router (isolated rendering) the location is still kept locally, so the page keeps working.
 * Side effects:
 * - Writes the browser history through the History API, which Next.js integrates with its router.
 */
export function useAssessmentPageLocation(hasRequestDeepLink: boolean): {
  location: AssessmentPageLocation;
  navigate: (target: AssessmentLocationTarget) => void;
  land: (target: AssessmentLocationTarget) => void;
} {
  const params = useSearchParams();
  const query = params?.toString() ?? "";
  const [location, setLocation] = useState(() =>
    parseAssessmentLocation(new URLSearchParams(query), hasRequestDeepLink),
  );
  // Whether the URL named a place when the page opened: only then must automatic landing stay out of the way.
  const [openedExplicit] = useState(location.explicit);

  // Back / Forward change the query; follow it (state adjusted during render, as React recommends for derived state).
  const [syncedQuery, setSyncedQuery] = useState(query);
  if (syncedQuery !== query) {
    setSyncedQuery(query);
    setLocation(
      parseAssessmentLocation(new URLSearchParams(query), hasRequestDeepLink),
    );
  }

  const write = useCallback(
    (target: AssessmentLocationTarget, replace: boolean) => {
      const next = assessmentLocationQuery(
        new URLSearchParams(window.location.search),
        target,
      );
      const url = `${window.location.pathname}${next ? `?${next}` : ""}`;
      if (replace) window.history.replaceState(null, "", url);
      else window.history.pushState(null, "", url);
      setLocation(
        parseAssessmentLocation(new URLSearchParams(next), hasRequestDeepLink),
      );
    },
    [hasRequestDeepLink],
  );

  const navigate = useCallback(
    (target: AssessmentLocationTarget) => write(target, false),
    [write],
  );
  const land = useCallback(
    (target: AssessmentLocationTarget) => write(target, true),
    [write],
  );

  return {
    location: { ...location, explicit: openedExplicit },
    navigate,
    land,
  };
}
