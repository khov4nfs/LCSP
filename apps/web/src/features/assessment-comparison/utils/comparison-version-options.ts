import type {
  AssessmentHistory,
  CustomerTrackingAssessmentItem,
} from "@lcsp/contracts/assessment-domain";
import type { ComparisonSelectableAssessment } from "../types/comparison.types";

/**
 * Business purpose: Restrict version-comparison choices to versions of the anchored assessment when entered from an assessment context.
 * Business rules:
 * - When an anchor assessment ID (`initialBaseId` or `initialTargetId`) is present, return only nodes from that assessment's connected reassessment history so unrelated assessments never appear.
 * - When no anchor assessment ID is provided (standalone `/assessments/compare`), expose the owner's tracking assessment list for free selection.
 * Execution flow:
 * 1. Check whether an anchor assessment ID is set.
 * 2. If anchored, map each node in `history.nodes` (chronological order) into a selectable `{ assessmentId, name }` option.
 * 3. Otherwise, map `overviewAssessments` into selectable `{ assessmentId, name }` options.
 * Failure cases:
 * - Missing or still-loading data returns an empty array without throwing.
 * Side effects:
 * - Pure projection; performs no network requests or state mutations.
 */
export function resolveComparisonVersionOptions(input: {
  anchorAssessmentId: string;
  history: AssessmentHistory | undefined;
  overviewAssessments: readonly CustomerTrackingAssessmentItem[];
}): ComparisonSelectableAssessment[] {
  // Why: Entering compare from a specific assessment (or viewing `/[base]/compare/[target]`) must isolate versions of that assessment lineage only.
  // How: Connected reassessment history already returns root + all descendant versions in chronological order; standalone entry falls back to overview.
  // Invariants: Never mixes assessments from different roots when `anchorAssessmentId` is non-empty.
  if (input.anchorAssessmentId) {
    return (input.history?.nodes ?? []).map((node) => ({
      assessmentId: node.assessmentId,
      name: node.name,
    }));
  }

  return input.overviewAssessments.map((item) => ({
    assessmentId: item.assessmentId,
    name: item.name,
  }));
}

/**
 * Business purpose: Build a Base UI select item lookup and human-readable label resolver for version dropdowns.
 * Business rules:
 * - Selected IDs must display their human assessment name in closed Select triggers rather than raw UUIDs.
 * - Unknown or still-loading IDs resolve to the localized placeholder instead of exposing raw UUIDs.
 * Execution flow:
 * 1. Convert selectable assessments into Base UI `{ value, label }` items.
 * 2. Index names by `assessmentId` in a Map for O(1) lookup by `<SelectValue>`.
 * 3. Return items alongside a `resolveLabel(selectedValue)` helper.
 * Failure cases:
 * - Null, empty, or unloaded selection IDs safely return the localized placeholder string.
 * Side effects:
 * - Pure calculation with no DOM or persistence side effects.
 */
export function buildComparisonSelectModel(
  options: readonly ComparisonSelectableAssessment[],
  placeholder: string,
) {
  // Why: `@base-ui/react/select` falls back to rendering raw option values (UUIDs) unless `items` and/or a label resolver map `value -> label`.
  // How: Supply both Base UI `items` and an explicit `resolveLabel` fallback so raw UUIDs never flash while queries resolve or swap.
  // Invariants: Trigger text always shows either the resolved `name` or the localized placeholder.
  const labelById = new Map(
    options.map((option) => [option.assessmentId, option.name]),
  );
  const items = options.map((option) => ({
    value: option.assessmentId,
    label: option.name,
  }));

  /**
   * Business purpose: Resolve a selected assessment ID to its human display name or fallback placeholder.
   * Business rules:
   * - Never return a raw assessment UUID when no matching label exists in the current option map.
   * Execution flow:
   * 1. Look up the selected ID in `labelById` when non-empty.
   * 2. Return the matched assessment name or fall back to `placeholder`.
   * Failure cases:
   * - Null, undefined, or unmatched IDs safely yield `placeholder`.
   * Side effects:
   * - Pure lookup without mutations or I/O.
   */
  const resolveLabel = (selected: string | null | undefined) =>
    selected ? (labelById.get(selected) ?? placeholder) : placeholder;

  return { items, resolveLabel };
}
