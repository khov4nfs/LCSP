import {
  legalRuleCitationSchema,
  type LegalRuleFilter,
} from "@lcsp/contracts/legal-rule-catalog";
import { z } from "zod";
import { parseProvisionLocator } from "./legal-source-provision-composer.js";

// Numeric collation handles article and clause numbers; Vietnamese collation orders point letters such as d and đ.
const provisionOrder = new Intl.Collator("vi", { numeric: true });
const citationsSchema = z.array(legalRuleCitationSchema);

/**
 * Business purpose: Order catalog rule IDs by the provision order of their pinned source.
 * Business rules:
 * - Follow the source's document order. Within a file, use the first structural citation; generated rules put the provision before ancestor citations.
 * - A file filter uses only citations to that file. Keep rules without a structural locator visible after numbered provisions, with a stable rule ID tie break.
 * Execution flow:
 * 1. Index source documents in their displayed order.
 * 2. Resolve one ordering locator per rule using stored citation metadata.
 * 3. Compare document rank, natural locator order, then rule ID.
 * Failure cases:
 * - Invalid or missing locators fall back to stable rule ID order. An unmatched file citation excludes the rule from that file.
 * Side effects:
 * - Returns ordered IDs for pagination without reading source content or mutating rules.
 */
export function orderLegalRuleIdsBySource(
  rules: readonly {
    id: string;
    legalRuleId: string;
    citationLocatorRefs: unknown;
  }[],
  documents: readonly { documentId: string }[],
  documentId: LegalRuleFilter["documentId"],
): string[] {
  const rank = new Map(
    documents.map((document, index) => [document.documentId, index]),
  );
  const ordered = rules.flatMap((rule) => {
    const citations =
      citationsSchema.safeParse(rule.citationLocatorRefs).data ?? [];
    const document = documentId ?? citations[0]?.documentId;
    const refs = citations.filter((ref) => ref.documentId === document);
    if (documentId && refs.length === 0) return [];

    // Ignore transport parts and keep the first structural citation as the rule's reading position.
    const parsed = refs
      .map((ref) => parseProvisionLocator(ref.locator))
      .find(Boolean);
    return [
      {
        id: rule.id,
        legalRuleId: rule.legalRuleId,
        rank: rank.get(document ?? "") ?? rank.size,
        locator: parsed?.segments.join("::"),
        occurrence: parsed?.identityLocator,
      },
    ];
  });
  return ordered
    .sort(
      (left, right) =>
        left.rank - right.rank ||
        Number(!left.locator) - Number(!right.locator) ||
        provisionOrder.compare(left.locator ?? "", right.locator ?? "") ||
        provisionOrder.compare(left.occurrence ?? "", right.occurrence ?? "") ||
        left.legalRuleId.localeCompare(right.legalRuleId, "en") ||
        left.id.localeCompare(right.id, "en"),
    )
    .map(({ id }) => id);
}
