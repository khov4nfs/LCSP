import type { RuleAuditCatalog } from "@lcsp/contracts/assessment-domain";
import { RULE_FILTER_ALL } from "../config/rule-selection.config";
import { copy } from "./conversation-copy";
import {
  extractLegalDocumentNumber,
  formatHumanReadableLocator,
} from "./legal-rule-presentation";
import { previousResultOf } from "./previous-result";

import type { LegalReferenceLink } from "../types/selectable-rule-list.types";

type CatalogRule = RuleAuditCatalog["rules"][number];

/**
 * Business purpose: Decide which catalog rules the customer may pick for a new audit; a rule that already has a result stays selectable so it can be re-evaluated (Figma 76 pre-selects previously non-compliant rules for re-evaluation).
 * Business rules:
 * - Only the backend catalog is consulted; no rule is invented or defaulted into the selection.
 * - Every pinned rule can be requested; the server reuses a still-valid result and re-evaluates a stale one.
 * Execution flow:
 * 1. Take every rule of the supplied catalog slice.
 * 2. Return their assessment rule IDs in catalog order.
 * Failure cases:
 * - An empty catalog yields an empty list; nothing is fabricated.
 * Side effects:
 * - Pure; no persistence or network access.
 */
export function selectableRuleIds(rules: readonly CatalogRule[]): string[] {
  return rules.map((rule) => rule.assessmentRuleId);
}

/**
 * Business purpose: Apply the "Select all matching" action of the rule selection table to the rules the customer currently sees, without touching rules hidden by a filter.
 * Business rules:
 * - Every matching rule can be added; rules outside the current filter are never touched.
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
 * - A requirement with a source is shown as "document · provision" using the recorded document title or number and a readable provision address, never an internal id or raw locator; one without a source falls back to its title.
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
    return source ? legalSourceLabel(source) : requirement.title;
  });
  return [...new Set(labels)];
}

/**
 * Business purpose: Give a recorded legal source a readable label in selection and progress.
 * Business rules:
 * - Use the recorded title or number and the source's readable address.
 * Execution flow:
 * 1. Resolve the document label and append the localized locator.
 * Failure cases:
 * - Sources without a displayable title or number use the unavailable-document label.
 * Side effects:
 * - Pure string formatting from the pinned catalog.
 */
function legalSourceLabel(source: CatalogRule["legalRequirements"][number]["sources"][number]): string {
  const document = source.documentTitle ?? source.documentNumber ??
    extractLegalDocumentNumber(source.documentId) ?? copy("decision.missingLegalDocumentLabel");
  return `${document} · ${formatHumanReadableLocator(source.locator)}`;
}

/**
 * Business purpose: Let users inspect the original provision from selection and progress.
 * Business rules:
 * - Links target the assessment's pinned document and exact recorded locator.
 * Execution flow:
 * 1. Label recorded sources and deduplicate their destinations.
 * Failure cases:
 * - Sources without an eligible document row keep a readable text label.
 * Side effects:
 * - Pure projection from the catalog without accessing or changing source data.
 */
export function legalReferenceLinks(rule: CatalogRule, assessmentId: string): LegalReferenceLink[] {
  const links = new Map<string, LegalReferenceLink>();
  for (const requirement of rule.legalRequirements) {
    if (!requirement.sources.length) links.set(requirement.title, { label: requirement.title });
    for (const source of requirement.sources) {
      const label = legalSourceLabel(source);
      const href = source.documentRowId && source.provenanceVerified !== false
        ? `/laws/${encodeURIComponent(source.documentRowId)}?locator=${encodeURIComponent(source.locator)}&assessmentId=${encodeURIComponent(assessmentId)}`
        : undefined;
      links.set(href ?? label, { label, href });
    }
  }
  return [...links.values()];
}

/**
 * Business purpose: Narrow the visible rule list by the customer's search text, legal source and previous result while leaving the chosen rules untouched.
 * Business rules:
 * - Filters only change visibility; they never add, remove or reorder the selection.
 * - Search matches the rule concept, summary, ID, group names and requirement titles; the source filter matches any of the rule's legal references; the outcome filter matches its previous result (compliant, non-compliant, needs information or not requested).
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
    if (
      filters.outcome !== RULE_FILTER_ALL &&
      previousResultOf(rule) !== filters.outcome
    )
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
 * - Only an explicit customer action changes the selection.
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
 * - Only the group's members are added; selections from other groups are kept.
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
