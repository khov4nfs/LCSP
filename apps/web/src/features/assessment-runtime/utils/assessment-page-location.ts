import {
  ASSESSMENT_PAGE_VIEWS,
  type AssessmentPageView,
} from "../config/assessment-page-views";
import {
  ASSESSMENT_WORKSPACE_TABS,
  type AssessmentWorkspaceTab,
} from "../components/organisms/assessment-workspace-layout";

/** Query parameter names that carry the assessment page location, so Back, refresh and shared links keep the customer's place. */
export const ASSESSMENT_LOCATION_PARAMS = {
  tab: "tab",
  view: "view",
} as const;

export interface AssessmentPageLocation {
  tab: AssessmentWorkspaceTab;
  view: AssessmentPageView;
  /** True when the URL itself names a tab or a page, so automatic landing must not override it. */
  explicit: boolean;
}

/**
 * Business purpose: Recover which part of the assessment the customer was on (workspace tab, rule selection page or run progress page) from the URL, so that browser Back, refresh and a shared link return to the same place instead of the Overview.
 * Business rules:
 * - Only the known tab names and the `select` / `progress` pages are accepted; anything else is ignored and the default is used, so a hand-edited or stale link never blanks the page.
 * - A follow-up request deep link (`requestId`) lands on the Information requests tab unless the URL names a tab explicitly.
 * - The workspace page is the default view; selection and progress are standalone pages without tabs.
 * Execution flow:
 * 1. Read the `tab` and `view` parameters.
 * 2. Validate each against the known values.
 * 3. Fall back to the Overview tab (or Information requests for a request deep link) and the workspace view.
 * Failure cases:
 * - A value that is not a known tab or page falls back to the defaults and the location is reported as not explicit for that part.
 * Side effects:
 * - Pure: reads the supplied parameters only.
 */
export function parseAssessmentLocation(
  params: URLSearchParams,
  hasRequestDeepLink: boolean,
): AssessmentPageLocation {
  const tabParam = params.get(ASSESSMENT_LOCATION_PARAMS.tab);
  const viewParam = params.get(ASSESSMENT_LOCATION_PARAMS.view)?.toUpperCase();
  const view =
    viewParam === ASSESSMENT_PAGE_VIEWS.SELECT ||
    viewParam === ASSESSMENT_PAGE_VIEWS.PROGRESS
      ? viewParam
      : ASSESSMENT_PAGE_VIEWS.WORKSPACE;
  const knownTab = Object.values(ASSESSMENT_WORKSPACE_TABS).find(
    (candidate) => candidate === tabParam,
  );
  const tab = knownTab
    ? knownTab
    : hasRequestDeepLink
      ? ASSESSMENT_WORKSPACE_TABS.requests
      : ASSESSMENT_WORKSPACE_TABS.overview;
  return {
    tab,
    view,
    explicit: Boolean(knownTab) || view !== ASSESSMENT_PAGE_VIEWS.WORKSPACE,
  };
}

/**
 * Business purpose: Write the customer's new place in the assessment (tab or standalone page) into the URL query, leaving every other parameter such as a follow-up `requestId` untouched.
 * Business rules:
 * - Choosing a tab always returns to the workspace page, because tabs only exist there.
 * - Choosing the selection or progress page keeps the current tab so closing it returns to where the customer was.
 * - The workspace view is represented by the absence of `view`, keeping URLs short.
 * Execution flow:
 * 1. Copy the current query.
 * 2. Apply the requested tab and/or view.
 * 3. Return the new query string.
 * Failure cases:
 * - None; any input yields a valid query.
 * Side effects:
 * - Pure: returns a new string and does not touch the browser history.
 */
export function assessmentLocationQuery(
  current: URLSearchParams,
  next: { tab?: AssessmentWorkspaceTab; view?: AssessmentPageView },
): string {
  const params = new URLSearchParams(current);
  if (next.tab) {
    params.set(ASSESSMENT_LOCATION_PARAMS.tab, next.tab);
    params.delete(ASSESSMENT_LOCATION_PARAMS.view);
  }
  if (next.view) {
    if (next.view === ASSESSMENT_PAGE_VIEWS.WORKSPACE)
      params.delete(ASSESSMENT_LOCATION_PARAMS.view);
    else params.set(ASSESSMENT_LOCATION_PARAMS.view, next.view.toLowerCase());
  }
  return params.toString();
}
