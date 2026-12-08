import type { RuleAuditCatalog } from "@lcsp/contracts/assessment-domain";

import type { DecisionTurn } from "../types/conversation.types";
import { formatHumanReadableLocator } from "./legal-rule-presentation";
import { legalReferenceLabels } from "./rule-selection";

/**
 * Business purpose: Navigate assessment results by the pinned legal provision being assessed.
 * Business rules:
 * - Group only matching document, version and exact locator using the primary source shown in the result detail.
 * - Preserve all recorded decisions in each group.
 * Execution flow:
 * 1. Resolve each decision's primary source from the pinned catalog.
 * 2. Append it to that provision's group in the original decision order.
 * Failure cases:
 * - An unresolved provision keeps its own row so unrelated decisions never merge.
 * Side effects:
 * - Pure projection of the supplied catalog and decisions.
 */
export function groupFindingProvisions(
  turns: readonly DecisionTurn[],
  catalog: RuleAuditCatalog | undefined,
  groupByProvision: boolean,
) {
  const catalogByRule = new Map(
    catalog?.rules.map((rule) => [rule.assessmentRuleId, rule]),
  );
  const groups = new Map<
    string,
    { key: string; locator?: string; reference?: string; turns: DecisionTurn[] }
  >();

  for (const turn of turns) {
    const rule = catalogByRule.get(turn.record.assessmentRuleId);
    const source = rule?.legalRequirements[0]?.sources[0];
    const hasProvision = groupByProvision && source?.documentId && source.locator;
    // Include the pinned identity so equal article numbers in separate documents stay separate.
    const key = hasProvision
      ? JSON.stringify([
          source.legalSourceVersionId ?? turn.record.decision.ruleSetVersionId,
          source.documentId,
          source.locator,
        ])
      : turn.decisionId;
    const group = groups.get(key);
    if (group) {
      group.turns.push(turn);
      continue;
    }
    groups.set(key, {
      key,
      locator: hasProvision ? formatHumanReadableLocator(source.locator) : undefined,
      reference: rule ? legalReferenceLabels(rule).join("; ") : undefined,
      turns: [turn],
    });
  }
  return [...groups.values()];
}
