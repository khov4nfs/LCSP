import {
  RULE_AUDIT_PROGRESS_STATES,
  type RuleAuditCatalog,
} from "@lcsp/contracts/assessment-domain";
import { RULE_FILTER_ALL } from "../config/rule-selection.config";

type CatalogRule = RuleAuditCatalog["rules"][number];

/**
 * Business purpose: Decide which catalog rules the customer may pick for a new audit, so a rule that already has a durable result is never silently re-requested from the selection step.
 * Business rules:
 * - Only the backend catalog is consulted; no rule is invented or defaulted into the selection.
 * - A rule whose progress is RESULT_READY is locked; every other progress state can be (re)requested.
 * Execution flow:
 * 1. Keep the rules whose progress is not RESULT_READY.
 * 2. Return their assessment rule IDs in catalog order.
 * Failure cases:
 * - An empty catalog yields an empty list; nothing is fabricated.
 * Side effects:
 * - Pure; no persistence or network access.
 */
export function selectableRuleIds(rules: readonly CatalogRule[]): string[] {
  return rules
    .filter((rule) => rule.progress !== RULE_AUDIT_PROGRESS_STATES.RESULT_READY)
    .map((rule) => rule.assessmentRuleId);
}

/**
 * Business purpose: Apply the "Select all matching" action of the rule selection table to the rules the customer currently sees, without touching rules hidden by a filter.
 * Business rules:
 * - Only selectable (not RESULT_READY) matching rules can be added; locked rules never enter the selection.
 * - When every selectable matching rule is already chosen the action deselects exactly those rules; selections outside the current filter are preserved either way.
 * Execution flow:
 * 1. Compute the selectable IDs among the matching rules.
 * 2. If all of them are already selected, remove them from the selection; otherwise add them, de-duplicated.
 * Failure cases:
 * - With no selectable matching rule the selection is returned unchanged.
 * Side effects:
 * - Pure; the caller writes the returned selection into the form.
 */
export function toggleMatchingSelection(
  selected: readonly string[],
  matching: readonly CatalogRule[],
): string[] {
  const candidates = selectableRuleIds(matching);
  if (candidates.length === 0) return [...selected];
  const chosen = new Set(selected);
  if (candidates.every((ruleId) => chosen.has(ruleId)))
    return selected.filter((ruleId) => !candidates.includes(ruleId));
  return [...new Set([...selected, ...candidates])];
}

/**
 * Business purpose: Show the customer which legal source backs each rule, using only the pinned requirement titles and source locators from the backend catalog.
 * Business rules:
 * - A requirement with a source is shown as "document · locator"; one without a source falls back to its title.
 * - No legal citation is generated; a rule without requirements has no reference.
 * Execution flow:
 * 1. Map each legal requirement to its first source label or its title.
 * 2. Drop duplicates while keeping catalog order.
 * Failure cases:
 * - A rule without requirements returns an empty list.
 * Side effects:
 * - Pure; reads the supplied catalog rules only and performs no persistence or network access.
 */
export function legalReferenceLabels(rule: CatalogRule): string[] {
  const labels = rule.legalRequirements.map((requirement) => {
    const source = requirement.sources[0];
    return source
      ? `${source.documentId} · ${source.locator}`
      : requirement.title;
  });
  return [...new Set(labels)];
}

/**
 * Business purpose: Narrow the visible rule list by the customer's search text, legal source and previous result while leaving the chosen rules untouched.
 * Business rules:
 * - Filters only change visibility; they never add, remove or reorder the selection.
 * - Search matches the rule concept, summary, ID, group names and requirement titles; the source filter matches any of the rule's legal references; the outcome filter matches its progress state.
 * Execution flow:
 * 1. Normalise the search term.
 * 2. Keep rules that satisfy search, source and outcome together.
 * Failure cases:
 * - No match returns an empty list so the caller can show the filtered empty state.
 * Side effects:
 * - Pure; reads the supplied catalog rules only and performs no persistence or network access.
 */
export function filterRules(
  rules: readonly CatalogRule[],
  groups: RuleAuditCatalog["groups"],
  filters: { search: string; source: string; outcome: string },
): CatalogRule[] {
  const term = filters.search.trim().toLocaleLowerCase();
  return rules.filter((rule) => {
    if (
      filters.source !== RULE_FILTER_ALL &&
      !legalReferenceLabels(rule).includes(filters.source)
    )
      return false;
    if (filters.outcome !== RULE_FILTER_ALL && rule.progress !== filters.outcome)
      return false;
    if (!term) return true;
    return [
      rule.concept,
      rule.summary,
      rule.assessmentRuleId,
      ...groups
        .filter((group) => group.ruleIds.includes(rule.assessmentRuleId))
        .flatMap((group) => [
          group.nameEn,
          group.nameVi,
          group.descriptionEn,
          group.descriptionVi,
        ]),
      ...rule.legalRequirements.map((requirement) => requirement.title),
    ].some((value) => value.toLocaleLowerCase().includes(term));
  });
}

/**
 * Business purpose: Flip one rule in or out of the customer's explicit selection when its checkbox is used.
 * Business rules:
 * - Only an explicit customer action changes the selection; the caller never invokes this for locked rules.
 * - Order of selection is preserved so the submitted scope matches what the customer chose.
 * Execution flow:
 * 1. If the rule is already selected, remove it.
 * 2. Otherwise append it.
 * Failure cases:
 * - None; an unknown rule ID is simply added and the server revalidates membership on submit.
 * Side effects:
 * - Pure; the caller writes the result into the form.
 */
export function toggleRuleSelection(
  selected: readonly string[],
  ruleId: string,
): string[] {
  return selected.includes(ruleId)
    ? selected.filter((id) => id !== ruleId)
    : [...selected, ruleId];
}

/**
 * Business purpose: Add a whole server-approved group to the selection with one action, never a partial group.
 * Business rules:
 * - Only the group's selectable (not RESULT_READY) members are added; selections from other groups are kept.
 * Execution flow:
 * 1. Merge the selectable member IDs into the current selection without duplicates.
 * Failure cases:
 * - With no selectable member the selection is unchanged.
 * Side effects:
 * - Pure; the caller writes the result into the form.
 */
export function selectGroupMembers(
  selected: readonly string[],
  selectableMemberIds: readonly string[],
): string[] {
  return [...new Set([...selected, ...selectableMemberIds])];
}

/**
 * Business purpose: Remove a whole group from the selection with one action.
 * Business rules:
 * - Only that group's rules are removed; selections from other groups are kept.
 * Execution flow:
 * 1. Drop every selected ID that belongs to the group.
 * Failure cases:
 * - A group with no selected rule leaves the selection unchanged.
 * Side effects:
 * - Pure; the caller writes the result into the form.
 */
export function clearGroupMembers(
  selected: readonly string[],
  groupRuleIds: readonly string[],
): string[] {
  return selected.filter((id) => !groupRuleIds.includes(id));
}
