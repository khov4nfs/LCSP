import { ASSESSMENT_LIFECYCLE_STATES } from "@lcsp/contracts/assessment";
import { ruleAuditAllowsNewRequest } from "@lcsp/contracts/assessment-domain";

/** Match the API so a paused assessment can start a separate version from the list or detail page. */
const REASSESSABLE_LIFECYCLE_STATES: ReadonlySet<string> = new Set([
  ASSESSMENT_LIFECYCLE_STATES.COMPLETE,
  ASSESSMENT_LIFECYCLE_STATES.FAILED,
  ASSESSMENT_LIFECYCLE_STATES.CANCELLED,
  ASSESSMENT_LIFECYCLE_STATES.PAUSED,
]);

/**
 * Business purpose: Decide whether to offer "Reassess" for an assessment shown in a list, so the customer is never led
 * to a screen that can only say "not yet".
 * Business rules:
 * - Finished and paused assessments are offered. A running,
 *   waiting or blocked one is not, even if its latest execution failed, because the server refuses it as a base.
 * - This only hides the entry point; the server still enforces eligibility (and repositories/rule set) on every request.
 * Execution flow:
 * 1. Check whether the lifecycle is finished or paused.
 * Failure cases:
 * - A missing state is treated as not reassessable.
 * Side effects:
 * - Pure calculation.
 */
export function isReassessableLifecycle(
  lifecycleState: string | null | undefined,
): boolean {
  return lifecycleState != null && REASSESSABLE_LIFECYCLE_STATES.has(lifecycleState);
}

/**
 * Business purpose: Decide whether the assessment page itself offers "Reassess", including a customer-selected
 * assessment that is still open between rule runs, so a customer who ran some rules can rerun them on new code or a
 * new legal version without waiting for an end state that never comes.
 * Business rules:
 * - A finished or paused assessment is offered.
 * - An active customer-selected assessment is offered once it has run at least one rule audit and that latest audit is
 *   closed (completed, failed or cancelled); a queued, running or waiting audit hides the action.
 * - Everything else is not offered. This mirrors the server rule, which still decides on every request.
 * Execution flow:
 * 1. Accept finished and paused lifecycles.
 * 2. For an active customer-selected assessment, require a known latest audit status that allows a new request.
 * Failure cases:
 * - An unknown latest audit status (not loaded, or none yet) hides the action rather than offering a screen that refuses.
 * Side effects:
 * - Pure calculation.
 */
export function canOfferReassessOnAssessmentPage(input: {
  lifecycleState: string | null | undefined;
  customerSelected: boolean;
  latestRunStatus: string | null | undefined;
}): boolean {
  if (isReassessableLifecycle(input.lifecycleState)) return true;
  return (
    input.lifecycleState === ASSESSMENT_LIFECYCLE_STATES.ACTIVE &&
    input.customerSelected &&
    input.latestRunStatus != null &&
    ruleAuditAllowsNewRequest(input.latestRunStatus)
  );
}
