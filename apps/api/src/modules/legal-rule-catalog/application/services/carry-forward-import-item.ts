import {
  type AssessmentRuleImportItem,
  type PreparationRuleInput,
  type PreparationRuleOutput,
} from "@lcsp/contracts/legal-rule-catalog";

import { normalizedLegalTextSha256 } from "./portable-import-resolution.js";

export type CarryForwardImportItem =
  { ok: true; item: AssessmentRuleImportItem } | { ok: false };

/** Fields the import contract never accepts because the server derives them from the validated requirements. */
const SERVER_DERIVED_RULE_FIELDS = new Set([
  "legalIntent",
  "applicabilityGuidance",
  "unresolvedConditions",
  "contextRelationIds",
  "semanticAuthority",
]);

/**
 * Business purpose: Make every identity of a prepared result carry the legalRuleId prefix, so the import's
 * re-binding, which rewrites that prefix, moves all of them onto the target rule.
 *
 * Business rules:
 * - A prepared result may prefix its identities with the catalog row id or with the legalRuleId; both name the same rule.
 * - Only text starting with the row-id prefix is changed; the legal wording and the source references stay as they are.
 *
 * Execution flow:
 * 1. Walk the value; rewrite each string that starts with the row-id prefix.
 * 2. Rebuild arrays and objects around the rewritten strings.
 *
 * Failure cases:
 * - None; a value without the prefix is returned unchanged.
 *
 * Side effects:
 * - None: builds a new value and leaves the stored result untouched.
 */
function withLegalRuleIdPrefix<T>(
  value: T,
  rowIdPrefix: string,
  legalRuleIdPrefix: string,
): T {
  if (typeof value === "string")
    return (
      value.startsWith(rowIdPrefix)
        ? legalRuleIdPrefix + value.slice(rowIdPrefix.length)
        : value
    ) as T;
  if (Array.isArray(value))
    return value.map((child: unknown) =>
      withLegalRuleIdPrefix(child, rowIdPrefix, legalRuleIdPrefix),
    ) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, child]) => [
        key,
        withLegalRuleIdPrefix(child, rowIdPrefix, legalRuleIdPrefix),
      ]),
    ) as T;
  return value;
}

/**
 * Business purpose: Express a result prepared on an earlier source as a portable import item, so the existing
 * import path can bind it to the same provisions on a draft source without a new model run.
 *
 * Business rules:
 * - Identities are written with the legalRuleId prefix, whichever prefix the stored result used.
 * - The item names its rule by the original legalRuleId and carries the exact provisions it was prepared against,
 *   each by document, locator and layout-free text hash, so the import re-binds it only where the wording matches.
 * - The legal material (requirements, context relations, assessment rules, criteria and evidence) is copied unchanged;
 *   only fields the server derives from the validated requirements are dropped and rendered again, so the carried
 *   result is exactly what the same material would store today.
 * - A main group is not required: a result prepared by the agent declares none, and an absent group never changes the
 *   stored one. The item goes through the import command, not the HTTP contract, whose full output validation,
 *   source pinning and approval checks still apply.
 * - A result with no assessment rules (a rule judged not assessable) is not portable here and is never reshaped.
 * - The provision the rule stands for is only stated when the rule's title names one of its cited locators, because
 *   it is used solely to tell apart rules citing the same text.
 *
 * Execution flow:
 * 1. Refuse results with no assessment rules.
 * 2. Describe the prepared citations by layout-free hash and find the provision locator in the title.
 * 3. Copy the legal material, dropping server-derived fields.
 *
 * Failure cases:
 * - A result with no assessment rules returns `{ ok: false }`; nothing is thrown, so one unportable rule never
 *   stops the others from being carried.
 *
 * Side effects:
 * - None: pure projection of the supplied snapshots.
 */
export function buildCarryForwardImportItem(
  input: PreparationRuleInput,
  output: PreparationRuleOutput,
): CarryForwardImportItem {
  if (output.assessmentRules.length === 0) return { ok: false };
  const provisionLocator = input.citations
    .map((citation) => citation.locator)
    .find((locator) => input.title.endsWith(` - ${locator}`));
  // The import command re-parses every item as agent output, where the main group is optional; only the HTTP contract
  // makes it mandatory, so the item is typed as an import item without claiming a group it may not have.
  const rowIdPrefix = `${input.ruleId}:`;
  const legalRuleIdPrefix = `${input.legalRuleId}:`;
  const item = {
    legalRuleId: input.legalRuleId,
    source: {
      ...(provisionLocator !== undefined && { provisionLocator }),
      citations: input.citations.map((citation) => ({
        documentId: citation.documentId,
        locator: citation.locator,
        normalizedContentSha256: normalizedLegalTextSha256(citation.content),
      })),
    },
    analysis: output.analysis,
    legalRequirements: withLegalRuleIdPrefix(
      output.legalRequirements,
      rowIdPrefix,
      legalRuleIdPrefix,
    ),
    contextRelations: withLegalRuleIdPrefix(
      output.contextRelations,
      rowIdPrefix,
      legalRuleIdPrefix,
    ),
    assessmentRules: withLegalRuleIdPrefix(
      output.assessmentRules,
      rowIdPrefix,
      legalRuleIdPrefix,
    ).map((rule) => ({
      ...Object.fromEntries(
        Object.entries(rule).filter(
          ([key]) => !SERVER_DERIVED_RULE_FIELDS.has(key),
        ),
      ),
      criteria: rule.criteria.map((criterion) =>
        Object.fromEntries(
          Object.entries(criterion).filter(([key]) => key !== "statement"),
        ),
      ),
    })),
  } as unknown as AssessmentRuleImportItem;
  return { ok: true, item };
}
