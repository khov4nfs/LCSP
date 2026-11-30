/**
 * Which full-page surface of the selected-rule audit flow the assessment page shows (Figma 76-78):
 * the tabbed workspace (78), the rule selection page (76) or the run progress page (77).
 * Selection and progress are standalone pages without the workspace tabs.
 */
export const ASSESSMENT_PAGE_VIEWS = {
  WORKSPACE: "WORKSPACE",
  SELECT: "SELECT",
  PROGRESS: "PROGRESS",
} as const;

export type AssessmentPageView =
  (typeof ASSESSMENT_PAGE_VIEWS)[keyof typeof ASSESSMENT_PAGE_VIEWS];
