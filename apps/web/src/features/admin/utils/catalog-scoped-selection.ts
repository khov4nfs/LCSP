import type { LegalRuleFilter } from "@lcsp/contracts/legal-rule-catalog";
import type { CatalogScopedSelection } from "../types/legal-rule-catalog.types";

/**
 * Business purpose: Resolve the exact selection offered by the all-documents toolbar.
 *
 * Business rules:
 * - An explicit whole-catalog selection takes precedence over document selections.
 * - Otherwise use one copy of every selected rule and require one common catalog revision.
 *
 * Execution flow:
 * 1. Reuse the explicitly pinned whole-catalog selection when present.
 * 2. Combine individual document selections by rule ID and check their revisions.
 *
 * Failure cases:
 * - An empty selection or mixed revisions has no valid revision and cannot submit.
 *
 * Side effects:
 * - None. The toolbar selection is computed from existing state.
 */
export function catalogWideSelection<T>(
  scopes: ReadonlyMap<string | null, CatalogScopedSelection<T>>,
): CatalogScopedSelection<T> {
  const global = scopes.get(null);
  if (global) return global;
  const rules = new Map<string, T>();
  const revisions = new Set<number | null>();
  for (const selection of scopes.values()) {
    revisions.add(selection.revision);
    for (const [id, rule] of selection.rules) rules.set(id, rule);
  }
  return {
    rules,
    revision: revisions.size === 1 ? (revisions.values().next().value ?? null) : null,
  };
}

/**
 * Business purpose: Mark a bulk selection as complete only for the exact document and filters it selected.
 *
 * Business rules:
 * - A matching count alone cannot make the checkbox look selected under a different search or status.
 *
 * Execution flow:
 * 1. Compare the acknowledged filters with the current document and list filters.
 *
 * Failure cases:
 * - A missing bulk acknowledgement or differing filters leave the checkbox unchecked.
 *
 * Side effects:
 * - None. This check only controls how the master checkbox is displayed.
 */
export function isCatalogBulkScope(
  bulk: LegalRuleFilter | undefined,
  current: LegalRuleFilter,
): boolean {
  return bulk !== undefined &&
    bulk.documentId === current.documentId &&
    bulk.search === current.search &&
    bulk.state === current.state &&
    Boolean(bulk.withAssessmentRules) === Boolean(current.withAssessmentRules);
}
