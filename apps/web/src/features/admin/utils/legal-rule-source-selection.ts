import type { LegalRuleSourceProvisionIdentityList } from "@lcsp/contracts/legal-rule-catalog";
import type { SelectedProvisionItem } from "../types/legal-rule-source-selection.types";

/**
 * Business purpose: Add every eligible leaf of the open source file to the Admin's selection in one action.
 * Business rules:
 * - Identities come from the server's eligibility projection, so the selection can only name importable leaves.
 * - Choices already made in other files or pages are kept; a leaf picked twice stays one entry.
 * Execution flow:
 * 1. Copy the current selection so the UI sees a new state value.
 * 2. Add each returned leaf under its stable rule id with its file and source-version scope.
 * Failure cases:
 * - An empty identity list leaves the selection unchanged.
 * Side effects:
 * - Pure; the caller publishes the returned map to dialog state.
 */
export function addDocumentIdentitiesToSelection(
  current: ReadonlyMap<string, SelectedProvisionItem>,
  document: Pick<
    LegalRuleSourceProvisionIdentityList,
    "sourceVersionId" | "documentId" | "items"
  > & { documentTitle: string },
): Map<string, SelectedProvisionItem> {
  const next = new Map(current);
  for (const identity of document.items) {
    next.set(identity.legalRuleId, {
      sourceVersionId: document.sourceVersionId,
      legalRuleId: identity.legalRuleId,
      locator: identity.locator,
      documentId: document.documentId,
      documentTitle: document.documentTitle,
    });
  }
  return next;
}

/**
 * Business purpose: Split a large selection into bounded import requests so adding hundreds of rules stays fast and within the transport limit.
 * Business rules:
 * - A catalog is pinned to one source version, so each batch belongs to exactly one source version.
 * - A batch never exceeds the API's per-request item limit and carries identities only; the API recomposes text and citations.
 * Execution flow:
 * 1. Group selections by source version in selection order.
 * 2. Slice each group into batches of at most the limit.
 * Failure cases:
 * - An empty selection yields no batches; a non-positive limit is a programming error and yields no batches.
 * Side effects:
 * - Pure; the caller sends the batches sequentially so the catalog revision advances once per batch.
 */
export function buildProvisionImportBatches(
  selections: readonly SelectedProvisionItem[],
  batchSize: number,
): Array<{
  sourceVersionId: string;
  items: Array<{ documentId: string; locator: string }>;
}> {
  if (batchSize < 1) return [];
  const bySource = new Map<string, SelectedProvisionItem[]>();
  for (const selection of selections) {
    bySource.set(selection.sourceVersionId, [
      ...(bySource.get(selection.sourceVersionId) ?? []),
      selection,
    ]);
  }
  const batches: ReturnType<typeof buildProvisionImportBatches> = [];
  for (const [sourceVersionId, group] of bySource) {
    for (let start = 0; start < group.length; start += batchSize) {
      batches.push({
        sourceVersionId,
        items: group.slice(start, start + batchSize).map((selection) => ({
          documentId: selection.documentId,
          locator: selection.locator,
        })),
      });
    }
  }
  return batches;
}
