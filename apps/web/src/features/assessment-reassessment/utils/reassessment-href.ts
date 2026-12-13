import { REASSESSMENT_PREFILL } from "../config/reassessment.config";

/**
 * Business purpose: Give every entry point (report, assessment list, action center) one way to open the single
 * reassessment screen, so there is never a second place to choose a commit or legal version.
 * Business rules:
 * - The screen is always /assessments/:id/reassess.
 * - When the repository has a newer commit, the link asks the screen to preselect the newest commit of each branch;
 *   the customer still reviews and confirms the plan.
 * Execution flow:
 * 1. Build the path from the encoded assessment id.
 * 2. Append the prefill parameter only for a newer-commit link.
 * Failure cases:
 * - None; any id produces a link.
 * Side effects:
 * - Pure calculation.
 */
export function reassessmentHref(
  assessmentId: string,
  options: { latestCode?: boolean } = {},
): string {
  const path = `/assessments/${encodeURIComponent(assessmentId)}/reassess`;
  return options.latestCode
    ? `${path}?${REASSESSMENT_PREFILL.param}=${REASSESSMENT_PREFILL.latest}`
    : path;
}
