import {
  ARTIFACT_LIFECYCLE_STATES,
  type ArtifactLifecycleState,
} from "@lcsp/contracts/assessment";
import type { RuleSetDiff } from "@lcsp/contracts/compliance-rule-set";
import {
  ACTIVE_BASELINE_ITEM_STATUSES,
  LEGAL_RULE_CATALOG_ERRORS,
  type ActiveBaseline,
  type LegalRuleListItem,
} from "@lcsp/contracts/legal-rule-catalog";
import type { MessageKey } from "@lcsp/i18n";
import { ApiRequestError } from "@/lib/api/api-request";
import { resolveAppMessage } from "@/lib/i18n";
import {
  DIFF_FILTERS,
  DIFF_UNGROUPED,
  COMPLIANCE_RULE_SETS_ROUTE,
  DIFF_PREVIEW_STATUSES,
  RULE_SET_COMPARE_QUERY,
  type DiffFilter,
  type DiffPreviewStatus,
} from "../config/rule-set-diff";
import { resolveActivationProblemMessageKey } from "./legal-rule-formatter";

/**
 * Business purpose: Decide whether the Admin may confirm a publication given what the server's change preview found.
 *
 * Business rules:
 * - Confirmation is blocked until the preview has loaded: publishing blind to removals is exactly the risk this guards.
 * - When the preview reports removals, the Admin must have ticked the acknowledgement.
 * - The server re-enforces the same rule; this only keeps the UI from offering a doomed action.
 *
 * Execution flow:
 * 1. Block while the preview is pending or failed.
 * 2. Otherwise allow unless acknowledgement is required and missing.
 *
 * Failure cases:
 * - A failed preview keeps Confirm disabled; the Admin reopens the review to retry.
 *
 * Side effects:
 * - Pure decision; no state or network access.
 */
export function resolveActivationConfirmGate(input: {
  previewStatus: DiffPreviewStatus;
  requiresAcknowledgement: boolean;
  acknowledged: boolean;
}): { canConfirm: boolean } {
  if (input.previewStatus !== DIFF_PREVIEW_STATUSES.SUCCESS)
    return { canConfirm: false };
  return { canConfirm: !input.requiresAcknowledgement || input.acknowledged };
}

/**
 * Business purpose: Turn the ACTIVE Rule Set baseline into a starting selection, carrying over only results that are still valid unchanged.
 *
 * Business rules:
 * - Only CURRENT items are selected; STALE and MISSING rules need an Admin decision and are counted as skipped.
 * - Selecting never publishes anything; the Admin still reviews and confirms.
 *
 * Execution flow:
 * 1. Keep CURRENT items that carry a rule id, result id and revision.
 * 2. Count every other item as skipped.
 *
 * Failure cases:
 * - An empty baseline yields no selection and zero skipped.
 *
 * Side effects:
 * - Pure; returns data only.
 */
export function resolveBaselineSelection(baseline: ActiveBaseline): {
  selected: Array<{ ruleId: string; resultId: string; revision: number }>;
  skippedCount: number;
} {
  const selected: Array<{ ruleId: string; resultId: string; revision: number }> = [];
  for (const item of baseline.items) {
    // A CURRENT item without ids cannot be selected, so it falls into the skipped count.
    if (
      item.status === ACTIVE_BASELINE_ITEM_STATUSES.CURRENT &&
      item.ruleId &&
      item.resultId &&
      item.revision
    )
      selected.push({ ruleId: item.ruleId, resultId: item.resultId, revision: item.revision });
  }
  return { selected, skippedCount: baseline.items.length - selected.length };
}

/**
 * Business purpose: Turn the ACTIVE Rule Set baseline into a catalog selection that is safe to carry over, keeping only rules whose latest prepared result is still exactly the one the ACTIVE set was built from.
 *
 * Business rules:
 * - Only CURRENT baseline items are candidates, and each must still match the catalog's prepared result for the same LegalRule id by both result id and revision; a result that was re-prepared since is not carried over silently.
 * - Every baseline item that is not selected (STALE, MISSING, changed or absent from the catalog) counts as skipped so the Admin knows how many need a decision.
 * - Selecting never publishes anything; the Admin still reviews and confirms.
 *
 * Execution flow:
 * 1. Resolve the CURRENT items of the baseline.
 * 2. Look each one up in the catalog's prepared candidates by rule id.
 * 3. Keep it only when the candidate's result id and revision are identical.
 * 4. Report the kept rules and skipped = baseline items - kept.
 *
 * Failure cases:
 * - No CURRENT item, or none still matching, yields an empty selection; the caller shows the unavailable notice and keeps the Admin's current selection.
 *
 * Side effects:
 * - Pure; returns a new Map and counts without touching the inputs.
 */
export function buildBaselineActivationSelection(
  baseline: ActiveBaseline,
  candidates: ReadonlyMap<string, LegalRuleListItem>,
): { selection: Map<string, LegalRuleListItem>; skippedCount: number } {
  const selection = new Map<string, LegalRuleListItem>();
  for (const item of resolveBaselineSelection(baseline).selected) {
    const candidate = candidates.get(item.ruleId);
    if (
      candidate &&
      candidate.lastResultId === item.resultId &&
      candidate.lastResultRevision === item.revision
    )
      selection.set(item.ruleId, candidate);
  }
  return { selection, skippedCount: baseline.items.length - selection.size };
}

/**
 * Business purpose: Let an Admin focus the comparison on the change kind and rule group they are reviewing.
 *
 * Business rules:
 * - Each filter is independent. Rules without a stored group are treated as ungrouped.
 *
 * Execution flow:
 * 1. Apply the selected change kind, or keep every change kind when requested.
 * 2. Apply the selected main group to those matches, using Ungrouped for legacy entries.
 *
 * Failure cases:
 * - None; an empty result is a valid view.
 *
 * Side effects:
 * - Pure; returns a new array (or the input for ALL) without mutation.
 */
export function filterDiffEntries(
  entries: RuleSetDiff["entries"],
  filter: DiffFilter,
  group?: string,
): RuleSetDiff["entries"] {
  // Apply both selectors before paging, preserving the server's row order.
  if (filter === DIFF_FILTERS.ALL && group === undefined) return entries;
  return entries.filter(
    (entry) =>
      (filter === DIFF_FILTERS.ALL || entry.kind === filter) &&
      (group === undefined || (entry.mainGroup ?? DIFF_UNGROUPED) === group),
  );
}

/**
 * Business purpose: Decide whether a stored Rule Set version can be compared with its predecessor, so the comparison is only offered where the server can answer it.
 *
 * Business rules:
 * - Only versions that were published (ACTIVE) or later replaced (SUPERSEDED) have a comparison; BUILDING and INVALID versions are listed in history but the diff endpoint reports them as not found.
 *
 * Execution flow:
 * 1. Accept ACTIVE and SUPERSEDED.
 * 2. Reject every other lifecycle state.
 *
 * Failure cases:
 * - None; every state yields a boolean.
 *
 * Side effects:
 * - Pure decision; no state or network access.
 */
export function isRuleSetComparable(
  lifecycleState: ArtifactLifecycleState,
): boolean {
  return (
    lifecycleState === ARTIFACT_LIFECYCLE_STATES.ACTIVE ||
    lifecycleState === ARTIFACT_LIFECYCLE_STATES.SUPERSEDED
  );
}

/**
 * Business purpose: Decide whether a comparison needs the note explaining that the two Rule Sets share no rule identity, so an Admin is not left wondering why every rule looks removed or added.
 *
 * Business rules:
 * - Applies only when a base version exists, no rule identifier occurs on both sides, and there are entries to explain; the same condition governs the stored-version comparison and the activation preview.
 * - Rule identifiers carry the catalog prefix, so a publication built from a different catalog than ACTIVE has zero overlap even when the rules are conceptually similar.
 *
 * Execution flow:
 * 1. Require a base version.
 * 2. Require zero overlap and at least one entry.
 *
 * Failure cases:
 * - None; every input yields a boolean.
 *
 * Side effects:
 * - Pure decision; no state or network access.
 */
export function shouldShowZeroOverlapNote(
  diff: Pick<RuleSetDiff, "baseRuleSetVersionId" | "overlap" | "entries">,
): boolean {
  return (
    diff.baseRuleSetVersionId !== null &&
    diff.overlap === 0 &&
    diff.entries.length > 0
  );
}

/**
 * Business purpose: Translate the state of the change-preview request into the load status the confirm gate understands.
 *
 * Business rules:
 * - Only a loaded, settled preview counts as SUCCESS; a failed request is ERROR; everything else (not yet requested, in flight, or being re-read while older data is cached) is PENDING so Confirm stays closed.
 * - Cached data never opens Confirm while a re-read is running: the Admin must not confirm against a preview the server is about to replace.
 *
 * Execution flow:
 * 1. Report ERROR when the request failed.
 * 2. Report PENDING while a request is in flight.
 * 3. Report SUCCESS when preview data exists.
 * 4. Otherwise report PENDING.
 *
 * Failure cases:
 * - None; every input maps to exactly one status.
 *
 * Side effects:
 * - Pure mapping; no state or network access.
 */
export function resolveActivationPreviewStatus(input: {
  isError: boolean;
  hasData: boolean;
  isFetching?: boolean;
}): DiffPreviewStatus {
  if (input.isError) return DIFF_PREVIEW_STATUSES.ERROR;
  if (input.isFetching) return DIFF_PREVIEW_STATUSES.PENDING;
  return input.hasData
    ? DIFF_PREVIEW_STATUSES.SUCCESS
    : DIFF_PREVIEW_STATUSES.PENDING;
}

/**
 * Business purpose: Decide whether the publication request may carry the removal acknowledgement, so the Admin's consent is sent only when it is both needed and actually given, and only for the ACTIVE version they reviewed.
 *
 * Business rules:
 * - acknowledgeRemovals is sent only when the server preview said removals need acknowledgement AND the Admin ticked it; otherwise the key is absent so the server's guard stays authoritative.
 * - The acknowledgement always names the ACTIVE Rule Set version the preview was computed against (expectedActiveRuleSetVersionId), so the server can refuse it if ACTIVE has changed since; that field is never sent without the acknowledgement.
 * - A preview computed against no ACTIVE version cannot contain removals, so no acknowledgement is sent for it.
 *
 * Execution flow:
 * 1. Return `{ acknowledgeRemovals: true, expectedActiveRuleSetVersionId }` when acknowledgement is required, given and the reviewed ACTIVE version is known.
 * 2. Otherwise return an empty object to spread into the request.
 *
 * Failure cases:
 * - None; a missing preview (required = false) or a missing ACTIVE version never produces an acknowledgement.
 *
 * Side effects:
 * - Pure; returns data only.
 */
export function resolveAcknowledgeRemovalsPayload(input: {
  requiresAcknowledgement: boolean;
  acknowledged: boolean;
  activeRuleSetVersionId: string | null;
}): { acknowledgeRemovals?: true; expectedActiveRuleSetVersionId?: string } {
  return input.requiresAcknowledgement &&
    input.acknowledged &&
    input.activeRuleSetVersionId !== null
    ? {
        acknowledgeRemovals: true,
        expectedActiveRuleSetVersionId: input.activeRuleSetVersionId,
      }
    : {};
}

/**
 * Business purpose: Pick the message an Admin sees when a publication attempt failed, naming the removal-acknowledgement and outdated-source rejections specifically instead of a generic failure.
 *
 * Business rules:
 * - Only an API problem carrying the removal-acknowledgement or outdated-source code gets dedicated copy; every other failure keeps the caller's generic message.
 *
 * Execution flow:
 * 1. Read the problem code from an API request error.
 * 2. Resolve the dedicated message when the code is the acknowledgement rejection, otherwise return the fallback.
 *
 * Failure cases:
 * - Non-API errors and unknown codes return the fallback; nothing is thrown.
 *
 * Side effects:
 * - Pure lookup; no state or network access.
 */
export function resolveActivationFailureMessage(
  error: unknown,
  fallback: string,
): string {
  const key: MessageKey | null =
    error instanceof ApiRequestError
      ? resolveActivationProblemMessageKey(error.problemCode)
      : null;
  return key ? resolveAppMessage(key) : fallback;
}

/**
 * Business purpose: Recognise a publication failure that means the Admin's view of the removals was out of date, so the preview must be re-read.
 *
 * Business rules:
 * - Only the removal-acknowledgement rejection qualifies; other failures do not change what the preview would say.
 *
 * Execution flow:
 * 1. Check the error is an API problem whose code maps to the dedicated rejection message.
 *
 * Failure cases:
 * - Anything else returns false.
 *
 * Side effects:
 * - Pure check; no state or network access.
 */
export function isRemovalAcknowledgementRejection(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    error.problemCode ===
      LEGAL_RULE_CATALOG_ERRORS.REMOVAL_ACKNOWLEDGEMENT_REQUIRED
  );
}

/**
 * Business purpose: Give the Admin one stable address for a stored Rule Set's result page, optionally opened on its comparison with the previous version.
 *
 * Business rules:
 * - The result page of a version lives under the Rule Set admin route and is identified only by its version id.
 * - The comparison is requested through the `compare=1` flag, which the result page honors by opening the comparison section.
 *
 * Execution flow:
 * 1. Build the result path from the version id, encoding it as a single path segment.
 * 2. When a comparison is requested, add the compare flag through URL query serialization.
 *
 * Failure cases:
 * - None; any id is encoded rather than rejected, and unknown ids are answered by the result page.
 *
 * Side effects:
 * - Pure; returns a relative href and performs no navigation.
 */
export function buildRuleSetResultHref(
  ruleSetVersionId: string,
  options: { compare?: boolean } = {},
): string {
  const path = `${COMPLIANCE_RULE_SETS_ROUTE}/${encodeURIComponent(ruleSetVersionId)}`;
  if (!options.compare) return path;
  const query = new URLSearchParams({
    [RULE_SET_COMPARE_QUERY.PARAM]: RULE_SET_COMPARE_QUERY.ENABLED,
  });
  return `${path}?${query.toString()}`;
}

/**
 * Business purpose: Decide whether a Rule Set result page should open its comparison section straight away.
 *
 * Business rules:
 * - Only the exact `compare=1` flag opens it; any other value or a missing flag keeps the section collapsed so no comparison is requested unasked.
 *
 * Execution flow:
 * 1. Read the compare flag from the supplied query parameters, tolerating their absence.
 * 2. Open only when it equals the enabled value.
 *
 * Failure cases:
 * - Missing query parameters (no router context) mean collapsed; nothing is thrown.
 *
 * Side effects:
 * - Pure; reads the supplied parameters only.
 */
export function isRuleSetComparisonRequested(
  searchParams: { get(name: string): string | null } | null | undefined,
): boolean {
  return (
    searchParams?.get(RULE_SET_COMPARE_QUERY.PARAM) ===
    RULE_SET_COMPARE_QUERY.ENABLED
  );
}
