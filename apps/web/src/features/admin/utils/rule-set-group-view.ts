import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_GROUP_IDS,
  type RuleCatalogGroupId,
} from "@lcsp/contracts/assessment-domain";
import type { Locale } from "@lcsp/contracts/shared";
import type { ComplianceRuleSetResultAssessmentRule } from "../types/compliance-rule-set-result.types";
import type { RuleSetGroupBucket } from "../types/compliance-rule-set-groups.types";

const TAXONOMY_ORDER = Object.values(RULE_CATALOG_GROUP_IDS);

/**
 * Business purpose: Show the legal limits that apply to a particular assessment rule in a stored version.
 *
 * Business rules:
 * - Only the qualifiers of explicitly linked requirements contribute limits. Repeated values appear once.
 *
 * Execution flow:
 * 1. Look up qualifier text for every linked requirement.
 * 2. Return unique values in link order.
 *
 * Failure cases:
 * - A missing link contributes no qualifiers.
 *
 * Side effects:
 * - Pure projection of the supplied version data.
 */
export function getAssessmentRuleLimits(
  requirementIds: readonly string[],
  limitsByRequirement: ReadonlyMap<string, readonly string[]>,
): string[] {
  // Follow the same requirement links when opening a rule from either review tab.
  return [
    ...new Set(
      requirementIds.flatMap((id) => limitsByRequirement.get(id) ?? []),
    ),
  ];
}

/**
 * Business purpose: Arrange a Rule Set's Assessment Rules under the main group their import declared, so an admin can see how customers will find them.
 *
 * Business rules:
 * - Groups appear in taxonomy order, not arrival order; rules keep their own order inside a group.
 * - A rule with no main group, or one outside the current taxonomy, is never guessed into a group: it goes to a single trailing ungrouped bucket.
 * - Only groups with assessment rules appear.
 *
 * Execution flow:
 * 1. Bucket each rule by its declared main group, or set it aside as ungrouped.
 * 2. Emit populated groups in taxonomy order, then Ungrouped if it holds any assessment rules.
 *
 * Failure cases:
 * - Rules with group IDs outside the taxonomy fall into Ungrouped.
 *
 * Side effects:
 * - Pure; nothing is read from or written to any service.
 */
export function groupRulesByMainGroup(
  rules: readonly ComplianceRuleSetResultAssessmentRule[],
): RuleSetGroupBucket[] {
  const byGroup = new Map<
    RuleCatalogGroupId,
    ComplianceRuleSetResultAssessmentRule[]
  >();
  const ungrouped: ComplianceRuleSetResultAssessmentRule[] = [];
  for (const rule of rules) {
    const groupId = rule.mainGroup;
    if (groupId && TAXONOMY_ORDER.includes(groupId)) {
      byGroup.set(groupId, [...(byGroup.get(groupId) ?? []), rule]);
    } else {
      ungrouped.push(rule);
    }
  }
  // Build the tab list from rules so standalone requirements cannot create empty tabs.
  return [
    ...TAXONOMY_ORDER.flatMap((groupId) => {
      const members = byGroup.get(groupId);
      return members?.length ? [{ groupId, rules: members }] : [];
    }),
    ...(ungrouped.length ? [{ groupId: null, rules: ungrouped }] : []),
  ];
}

/**
 * Business purpose: Give a group's summary chip and its section the same in-page anchor.
 *
 * Business rules:
 * - The ungrouped bucket has its own fixed anchor so it can be linked like any group.
 *
 * Execution flow:
 * 1. Prefix the group id, or the fixed ungrouped token.
 *
 * Failure cases:
 * - A null group id yields the fixed ungrouped anchor, so no input can produce a missing or duplicate anchor.
 *
 * Side effects:
 * - Pure string building; nothing is read from or written to any service.
 */
export function ruleSetGroupAnchorId(groupId: RuleCatalogGroupId | null) {
  return `rule-group-${groupId ?? "UNGROUPED"}`;
}

/**
 * Business purpose: Show a group's name and description in the admin's language, using the same labels customers see.
 *
 * Business rules:
 * - Labels come only from the shared taxonomy definitions, never from the import document.
 * - The ungrouped bucket has no definition; the caller supplies its translated copy.
 *
 * Execution flow:
 * 1. Return null for the ungrouped bucket.
 * 2. Otherwise pick the Vietnamese or English label pair of the group.
 *
 * Failure cases:
 * - None can occur: every taxonomy id has a definition, and the ungrouped bucket returns null for the caller to translate.
 *
 * Side effects:
 * - Pure lookup in the shared taxonomy definitions; nothing is read from or written to any service.
 */
export function ruleSetGroupText(
  groupId: RuleCatalogGroupId | null,
  locale: Locale,
): { name: string; description: string } | null {
  if (!groupId) return null;
  const definition = RULE_CATALOG_GROUP_DEFINITIONS[groupId];
  return locale === "vi"
    ? { name: definition.nameVi, description: definition.descriptionVi }
    : { name: definition.nameEn, description: definition.descriptionEn };
}
