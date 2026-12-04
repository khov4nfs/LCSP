import {
  RULE_CATALOG_GROUP_DEFINITIONS,
  RULE_CATALOG_GROUP_IDS,
  RULE_CATALOG_GROUP_IMPORT_RATIONALE,
  RULE_CATALOG_TAXONOMY_VERSION,
  type RuleCatalogGroupId,
} from "@lcsp/contracts/assessment-domain";

const KNOWN_GROUPS = new Set<string>(Object.values(RULE_CATALOG_GROUP_IDS));

/** One published Assessment Rule with the facts needed to place it in a group. */
export interface GroupableRule {
  assessmentRuleId: string;
  assessmentRuleVersion: string;
  ordinal: number;
  contract: unknown;
  actor: string;
  sourceReferences: { documentId: string; locator: string }[];
}

/** A membership ready to persist; review state and actor identity are added at the persistence boundary. */
export interface GroupMembershipRow {
  assessmentRuleId: string;
  assessmentRuleVersion: string;
  groupId: RuleCatalogGroupId;
  taxonomyVersion: string;
  nameEn: string;
  nameVi: string;
  descriptionEn: string;
  descriptionVi: string;
  rationaleEn: string;
  rationaleVi: string;
  actor: string;
  lifecycleStage: string;
  sourceReferences: { documentId: string; locator: string }[];
  ordinal: number;
}

/**
 * Business purpose: Read the main group an import document declared for a published Assessment Rule.
 *
 * Business rules:
 * - Only a group of the current taxonomy counts; absent, malformed or retired values mean the rule is ungrouped, never guessed.
 *
 * Execution flow:
 * 1. Require the stored rule contract to be an object.
 * 2. Accept its mainGroup only when it is a known group id.
 *
 * Failure cases:
 * - Anything else returns null, so the rule simply stays in the flat list.
 *
 * Side effects:
 * - Pure read; nothing is persisted.
 */
export function declaredMainGroup(
  contract: unknown,
): RuleCatalogGroupId | null {
  if (!contract || typeof contract !== "object" || Array.isArray(contract))
    return null;
  const value = (contract as Record<string, unknown>).mainGroup;
  return typeof value === "string" && KNOWN_GROUPS.has(value)
    ? (value as RuleCatalogGroupId)
    : null;
}

/**
 * Business purpose: Name who a rule's obligations bind, for display next to its group.
 *
 * Business rules:
 * - Actors come only from the legal requirement's own operative propositions; duplicates collapse and order is stable.
 *
 * Execution flow:
 * 1. Keep propositions that are objects with a string actor.
 * 2. Deduplicate, sort and join with "; ".
 *
 * Failure cases:
 * - Malformed propositions are skipped; no propositions yield an empty string.
 *
 * Side effects:
 * - Pure; nothing is persisted.
 */
export function actorsOfPropositions(propositions: unknown[]): string {
  return [
    ...new Set(
      propositions.flatMap((proposition) =>
        proposition &&
        typeof proposition === "object" &&
        !Array.isArray(proposition) &&
        typeof (proposition as Record<string, unknown>).actor === "string"
          ? [(proposition as { actor: string }).actor]
          : [],
      ),
    ),
  ]
    .sort()
    .join("; ");
}

/**
 * Business purpose: Turn the main groups declared at import into the group memberships customers see on the rule list.
 *
 * Business rules:
 * - A rule appears in exactly the group it declared; rules without a valid declaration get no membership and stay in the flat list.
 * - Group names and descriptions come only from the shared taxonomy config, never from the import document.
 * - Grouping is presentation only and never changes legal scope or applicability.
 *
 * Execution flow:
 * 1. Resolve each rule's declared group.
 * 2. Copy the group's labels, the fixed import rationale, the rule's actor, sources and order.
 *
 * Failure cases:
 * - Undeclared rules are omitted; an empty input yields no rows.
 *
 * Side effects:
 * - Pure; persistence happens in the activation transaction.
 */
export function buildGroupMemberships(
  rules: GroupableRule[],
): GroupMembershipRow[] {
  return rules.flatMap((rule) => {
    const groupId = declaredMainGroup(rule.contract);
    if (!groupId) return [];
    const definition = RULE_CATALOG_GROUP_DEFINITIONS[groupId];
    return [
      {
        assessmentRuleId: rule.assessmentRuleId,
        assessmentRuleVersion: rule.assessmentRuleVersion,
        groupId,
        taxonomyVersion: RULE_CATALOG_TAXONOMY_VERSION,
        nameEn: definition.nameEn,
        nameVi: definition.nameVi,
        descriptionEn: definition.descriptionEn,
        descriptionVi: definition.descriptionVi,
        rationaleEn: RULE_CATALOG_GROUP_IMPORT_RATIONALE.en,
        rationaleVi: RULE_CATALOG_GROUP_IMPORT_RATIONALE.vi,
        actor: rule.actor,
        lifecycleStage: "SYSTEM_COMPLIANCE",
        sourceReferences: rule.sourceReferences,
        ordinal: rule.ordinal,
      },
    ];
  });
}
