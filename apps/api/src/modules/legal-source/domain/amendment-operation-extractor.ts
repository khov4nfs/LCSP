import {
  LEGAL_EFFECT_OPERATIONS as O,
  LEGAL_RELATION_GRANULARITIES as G,
  LEGAL_RELATION_KINDS as K,
  type LegalEffectOperation,
  type LegalRelationGranularity,
  type LegalRelationKind,
  type LegalRelationReviewState,
} from "@lcsp/contracts/legal-source";

import type { AmendmentOperationInput } from "./effective-provision-resolver.js";
import { loose } from "./legal-relation-rules.config.js";

/** The part of a classified relation the extractor needs; the evidence runs from the verb to the cited target. */
export interface AmendmentRelationShape {
  kind: LegalRelationKind;
  granularity: LegalRelationGranularity | null;
  /** True when the target is a whole document, whose repeal the status engine already handles. */
  targetIsDocument: boolean;
  evidenceText: string;
}

export interface ExtractedAmendmentOperation {
  operation: LegalEffectOperation;
  oldText: string | null;
  newText: string | null;
  replacementContent: string | null;
}

const QUOTE_OPEN = String.raw`["“”‘’'«»]`;
/** `"old" bằng [cụm từ] "new"`, the quotes may be straight, typographic or guillemets. */
const REPLACEMENT_PAIR = new RegExp(
  String.raw`${QUOTE_OPEN}([^"“”‘’'«»]+?)${QUOTE_OPEN}\s+${loose("bằng")}\s+(?:(?:${loose("cụm từ")}|${loose("từ ngữ")}|${loose("từ")})\s+)?${QUOTE_OPEN}([^"“”‘’'«»]+?)${QUOTE_OPEN}`,
  "giu",
);

/** `bãi bỏ cụm từ "old"`: the quoted wording is deleted rather than replaced. */
const PHRASE_DELETION = new RegExp(
  String.raw`(?:${loose("bãi bỏ")}|${loose("bỏ")})\s+(?:${loose("cụm từ")}|${loose("từ ngữ")})\s+${QUOTE_OPEN}([^"“”‘’'«»]+?)${QUOTE_OPEN}`,
  "giu",
);

/**
 * Business purpose: Read, from the sentence of an amending document, exactly what it changes in the target
 * provision, so the effective wording can be derived without a person retyping it.
 *
 * Business rules:
 * - Only a phrase amendment with exactly one quoted "old bằng new" pair becomes REPLACE_TEXT; several pairs in one
 *   sentence cannot be tied to one relation, so none is guessed.
 * - A phrase amendment that deletes exactly one quoted phrase ("bãi bỏ cụm từ") is REPLACE_TEXT with empty new wording.
 * - A repeal that names a provision (not a whole document) becomes REMOVE_PROVISION; a whole-document repeal is
 *   left to the status engine.
 * - Citations, implementations, legal bases and replacements never rewrite wording.
 * - A provision-level amendment that supplies new content is not read yet and yields nothing.
 *
 * Execution flow:
 * 1. Branch on the relation kind and granularity.
 * 2. For a phrase amendment, collapse whitespace and collect every quoted replacement pair in the evidence.
 * 3. Return the single pair, a removal, or nothing.
 *
 * Failure cases:
 * - Unrecognised wording returns null; the amendment then stays an informational relation for an administrator.
 *
 * Side effects:
 * - None: pure text inspection.
 */
export function extractAmendmentOperation(
  relation: AmendmentRelationShape,
): ExtractedAmendmentOperation | null {
  if (relation.kind === K.REPEALS) {
    return relation.granularity === null && !relation.targetIsDocument
      ? {
          operation: O.REMOVE_PROVISION,
          oldText: null,
          newText: null,
          replacementContent: null,
        }
      : null;
  }
  if (relation.kind !== K.AMENDS || relation.granularity !== G.PHRASE)
    return null;
  const evidence = relation.evidenceText.replace(/\s+/gu, " ");
  const pairs = [...evidence.matchAll(REPLACEMENT_PAIR)];
  if (pairs.length === 0) {
    const deletions = [...evidence.matchAll(PHRASE_DELETION)];
    return deletions.length === 1
      ? {
          operation: O.REPLACE_TEXT,
          oldText: deletions[0][1].trim(),
          newText: "",
          replacementContent: null,
        }
      : null;
  }
  if (pairs.length !== 1) return null;
  return {
    operation: O.REPLACE_TEXT,
    oldText: pairs[0][1].trim(),
    newText: pairs[0][2].trim(),
    replacementContent: null,
  };
}

/** The evaluated relation fields needed to turn a relation into an amendment operation. */
export interface EvaluatedAmendmentRelation {
  id: string;
  kind: LegalRelationKind;
  granularity: LegalRelationGranularity | null;
  reviewState: LegalRelationReviewState;
  fromNodeId: string;
  toNodeId: string | null;
  evidenceText: string;
  actingEffectiveDate: Date | null;
}

/**
 * Business purpose: Turn the evaluated relations of a version into the amendments the effective-provision
 * resolver can act on, keeping each one's review state and acting date so the resolver decides whether it applies.
 *
 * Business rules:
 * - A relation without a resolved target node cannot rewrite anything and is skipped.
 * - A relation whose wording change cannot be read exactly is skipped; it stays an informational relation.
 * - Review state and acting effective date are copied unchanged; this function never confirms anything.
 *
 * Execution flow:
 * 1. Drop relations with no target node.
 * 2. Read each remaining relation's operation from its evidence, knowing whether its target is a whole document.
 * 3. Return the readable ones as resolver inputs.
 *
 * Failure cases:
 * - Nothing is thrown; unreadable relations are omitted.
 *
 * Side effects:
 * - None: pure mapping.
 */
export function buildAmendmentOperations(
  relations: ReadonlyArray<EvaluatedAmendmentRelation>,
  documentNodeIds: ReadonlySet<string>,
): AmendmentOperationInput[] {
  const operations: AmendmentOperationInput[] = [];
  for (const relation of relations) {
    if (relation.toNodeId === null) continue;
    const extracted = extractAmendmentOperation({
      kind: relation.kind,
      granularity: relation.granularity,
      targetIsDocument: documentNodeIds.has(relation.toNodeId),
      evidenceText: relation.evidenceText,
    });
    if (!extracted) continue;
    operations.push({
      relationId: relation.id,
      targetNodeId: relation.toNodeId,
      sourceNodeId: relation.fromNodeId,
      reviewState: relation.reviewState,
      actingEffectiveDate: relation.actingEffectiveDate,
      ...extracted,
    });
  }
  return operations;
}
