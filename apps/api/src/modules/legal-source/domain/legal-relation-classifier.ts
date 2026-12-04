import { createHash } from "node:crypto";

import {
  LEGAL_DOCUMENT_NODE_TYPES as N,
  LEGAL_REFERENCE_RESOLUTION_STATES as R,
  LEGAL_RELATION_GRANULARITIES as G,
  LEGAL_RELATION_KINDS as K,
  type LegalDocumentGraph,
  type LegalDocumentNode,
  type LegalRelationGranularity,
  type LegalRelationKind,
} from "@lcsp/contracts/legal-source";

import {
  extractDocumentHeaderText,
  extractPreambleInstrumentDeclarations,
  legalDocumentIdentifiers,
  resolveRequiredInstrumentLabel,
} from "./document-graph.js";
import { LEGAL_RELATION_RULES as RULES } from "./legal-relation-rules.config.js";

export interface ClassifiedRelation {
  /** Id of the syntactic reference the relation was read from; null for preamble and whole-instrument relations. */
  referenceId: string | null;
  kind: LegalRelationKind;
  granularity: LegalRelationGranularity | null;
  fromNodeId: string;
  fromDocumentId: string;
  toNodeId: string | null;
  toDocumentId: string | null;
  targetText: string;
  evidenceText: string;
  evidenceSha256: string;
}

type Draft = ClassifiedRelation & { position: number };
type Verb = {
  kind: LegalRelationKind;
  granularity: LegalRelationGranularity | null;
  evidence: string;
};

/**
 * Business purpose: Normalize extracted legal text so evidence and target names compare and display consistently.
 *
 * Business rules:
 * - Every run of whitespace, including PDF line breaks, becomes one space and the ends are trimmed.
 *
 * Execution flow:
 * 1. Replace whitespace runs with a single space.
 * 2. Trim the result.
 *
 * Failure cases:
 * - None: any string is accepted.
 *
 * Side effects:
 * - None: pure string transformation.
 */
const collapse = (text: string) => text.replace(/\s+/gu, " ").trim();
/**
 * Business purpose: Fingerprint the evidence text of a relation so a changed statement is recognised as a different relation.
 *
 * Business rules:
 * - The digest is lowercase SHA-256 hex over the exact evidence string.
 *
 * Execution flow:
 * 1. Hash the evidence with SHA-256.
 * 2. Return the hex digest.
 *
 * Failure cases:
 * - Any string, including an empty one, is hashed; no input is rejected.
 *
 * Side effects:
 * - None: pure hashing.
 */
const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/**
 * Business purpose: Find the amendment or repeal verb that governs a position in a node's text, so a cited
 * provision is read as repealed, amended or merely cited.
 *
 * Business rules:
 * - Only a verb that opens a sentence, list item or line counts; "đã được sửa đổi" never does.
 * - The verb must lie within the configured distance before the position; the last such verb wins.
 * - Wording substitutions ("cụm từ") are phrase amendments, never repeals.
 *
 * Execution flow:
 * 1. Scan the text before the position for sentence-initial verbs.
 * 2. Keep the last verb inside the distance and classify it as repeal, provision amendment or phrase amendment.
 *
 * Failure cases:
 * - No qualifying verb returns null; nothing is thrown.
 *
 * Side effects:
 * - None: pure text inspection.
 */
function governingVerb(text: string, position: number): Verb | null {
  const before = text.slice(0, position);
  let found: Verb | null = null;
  for (const match of before.matchAll(RULES.amendmentVerbPattern)) {
    const at = match.index ?? 0;
    const lead = before.slice(0, at);
    const opensSentence =
      /(^|\n)[ \t]*$/u.test(lead) || /[.;:)]\s*$/u.test(lead);
    if (!opensSentence || position - at > RULES.verbMaxDistance) continue;
    const verb = collapse(match[1]);
    const phrase = RULES.phrasePattern.test(text.slice(at, at + 60));
    found = {
      kind:
        !phrase && RULES.repealVerbPattern.test(verb) ? K.REPEALS : K.AMENDS,
      granularity: phrase
        ? G.PHRASE
        : RULES.repealVerbPattern.test(verb)
          ? null
          : G.PROVISION,
      evidence: collapse(text.slice(at, position)),
    };
  }
  return found;
}

/**
 * Business purpose: Show a reviewer the whole sentence that announces an instrument's expiry, including the
 * qualifier before the instrument name ("Kể từ ngày …", "Chương II của …"), not just the cited instrument.
 *
 * Business rules:
 * - The evidence starts after the previous full stop, semicolon or colon (or at the start of the text) and ends
 *   with the matched formula.
 *
 * Execution flow:
 * 1. Find the last sentence boundary before the match.
 * 2. Return the text from that boundary to the end of the match.
 *
 * Failure cases:
 * - Text without a boundary returns everything from its start; nothing is rejected.
 *
 * Side effects:
 * - None: pure string slicing.
 */
function sentenceEvidence(text: string, at: number, length: number): string {
  let start = 0;
  for (const boundary of text
    .slice(0, at)
    .matchAll(RULES.sentenceBoundaryPattern))
    start = (boundary.index ?? 0) + boundary[0].length;
  return text.slice(start, at + length);
}

/**
 * Business purpose: Return the text a node introduces for its children so a verb in a lead-in can govern the list items below it.
 *
 * Business rules:
 * - The lead-in is everything before the first list item (a letter or number label at the start of a line).
 *
 * Execution flow:
 * 1. Split the content before the first labelled list item.
 * 2. Return the first part.
 *
 * Failure cases:
 * - Content without list items is returned whole.
 *
 * Side effects:
 * - None: pure string inspection.
 */
function leadIn(content: string): string {
  return content.split(/\n(?=\s*(?:[a-zđ]\)|\d+[.)])\s)/u)[0];
}

/**
 * Business purpose: Turn the syntactic cross-document references, preamble citations and whole-instrument
 * expiries of one legal-library version into typed relations that an administrator can review.
 *
 * Business rules:
 * - Classification is deterministic and uses only document structure and fixed Vietnamese formulas; no model is involved.
 * - Order: preamble citation is LEGAL_BASIS; a provision enumerated in the first article of an implementing
 *   document is IMPLEMENTS; a governing repeal, amendment or phrase-amendment verb decides REPEALS or AMENDS;
 *   anything else is CITES.
 * - Only references whose target lies in another document, or names an instrument absent from the version,
 *   become relations; unresolved targets keep a null target and are never invented.
 * - A relation never carries legal effect by itself; effect needs an administrator's confirmation elsewhere.
 *
 * Execution flow:
 * 1. Index nodes and the instrument identifiers of every document.
 * 2. Emit LEGAL_BASIS relations from each document's preamble declarations.
 * 3. Classify every cross-document reference by the ordered rules above.
 * 4. Emit REPLACES relations for whole-instrument "thay thế" or "hết hiệu lực" sentences.
 * 5. Sort the result by source document, node and position so it is stable.
 *
 * Failure cases:
 * - Unclassifiable mentions fall back to CITES; unresolved or ambiguous targets keep null target fields.
 * - Malformed graph data propagates ordinary errors rather than producing guessed relations.
 *
 * Side effects:
 * - None: pure, read-only transformation of the supplied graph.
 */
export function classifyLegalRelations(
  graph: LegalDocumentGraph,
): ClassifiedRelation[] {
  const nodes = new Map(graph.nodes.map((node) => [node.nodeId, node]));
  const documentNodes = graph.nodes.filter((n) => n.nodeType === N.DOCUMENT);
  const headerOf = new Map(
    documentNodes.map((n) => [
      n.documentId,
      extractDocumentHeaderText(n.content),
    ]),
  );
  const identifiersOf = new Map(
    documentNodes.map((n) => [
      n.documentId,
      new Set([
        ...legalDocumentIdentifiers(n.title),
        ...legalDocumentIdentifiers(headerOf.get(n.documentId) ?? ""),
      ]),
    ]),
  );
  /**
   * Business purpose: Find the library document that carries an instrument number so citations can name a target.
   *
   * Business rules:
   * - A document matches only by an identifier found in its own title or header, never by a number it merely cites.
   *
   * Execution flow:
   * 1. Look through the DOCUMENT nodes for one whose own identifiers include the number.
   *
   * Failure cases:
   * - An unknown number returns undefined and the relation keeps a null target.
   *
   * Side effects:
   * - None: read-only lookup.
   */
  const documentByIdentifier = (identifier: string) =>
    documentNodes.find((n) => identifiersOf.get(n.documentId)!.has(identifier));
  const drafts: Draft[] = [];
  /**
   * Business purpose: Record one classified relation together with the fingerprint of its evidence.
   *
   * Business rules:
   * - Evidence longer than the configured limit keeps its tail, which contains the cited provision.
   * - The fingerprint is computed from the stored (truncated) evidence so it matches what reviewers see.
   *
   * Execution flow:
   * 1. Truncate the evidence text.
   * 2. Hash it and append the draft to the result list.
   *
   * Failure cases:
   * - Nothing is validated here; an empty evidence text is still recorded with the hash of the empty string.
   *
   * Side effects:
   * - Appends to the in-memory result list only.
   */
  const push = (draft: Omit<Draft, "evidenceSha256">) =>
    drafts.push({
      ...draft,
      evidenceText: draft.evidenceText.slice(-RULES.evidenceMaxCharacters),
      evidenceSha256: sha256(
        draft.evidenceText.slice(-RULES.evidenceMaxCharacters),
      ),
    });

  for (const documentNode of documentNodes) {
    const content = documentNode.content;
    const end = content.search(RULES.preambleEndPattern);
    const preamble = end > 0 ? content.slice(0, end) : content;
    for (const declaration of extractPreambleInstrumentDeclarations(
      preamble,
    ).values()) {
      const target = documentByIdentifier(declaration.identifier);
      if (target?.documentId === documentNode.documentId) continue;
      push({
        referenceId: null,
        kind: K.LEGAL_BASIS,
        granularity: null,
        fromNodeId: documentNode.nodeId,
        fromDocumentId: documentNode.documentId,
        toNodeId: target?.nodeId ?? null,
        toDocumentId: target?.documentId ?? null,
        targetText: declaration.label,
        evidenceText: `Căn cứ ${declaration.label}`,
        position: -1,
      });
    }
  }

  /**
   * Business purpose: Tell whether a node sits in the first article of its document, where an implementing
   * decree lists the provisions it details.
   *
   * Business rules:
   * - The nearest enclosing ARTICLE decides; only the article with the configured scope label counts.
   *
   * Execution flow:
   * 1. Walk up from the node to its enclosing article.
   * 2. Return it only when its label is the scope article label.
   *
   * Failure cases:
   * - A node outside any article returns null.
   *
   * Side effects:
   * - None: read-only walk over the graph nodes.
   */
  const firstArticleOf = (
    node: LegalDocumentNode,
  ): LegalDocumentNode | null => {
    let current: LegalDocumentNode | undefined = node;
    while (current && current.nodeType !== N.ARTICLE)
      current = current.parentNodeId
        ? nodes.get(current.parentNodeId)
        : undefined;
    return current?.label === RULES.scopeArticleLabel ? current : null;
  };

  for (const reference of graph.references) {
    const from = nodes.get(reference.fromNodeId);
    if (!from) continue;
    const target = reference.toNodeId ? nodes.get(reference.toNodeId) : null;
    const crossDocument = target
      ? target.documentId !== from.documentId
      : reference.resolutionState !== R.RESOLVED &&
        resolveRequiredInstrumentLabel({
          fromNodeId: from.nodeId,
          charStart: reference.charStart,
          text: reference.text,
          nodes,
        }) !== undefined;
    if (!crossDocument) continue;

    let kind: LegalRelationKind = K.CITES;
    let granularity: LegalRelationGranularity | null = null;
    let evidence = collapse(from.content.slice(0, reference.charEnd));
    const implementing =
      firstArticleOf(from) !== null &&
      RULES.implementingHeaderPattern.test(headerOf.get(from.documentId) ?? "");
    if (implementing) {
      kind = K.IMPLEMENTS;
    } else {
      let verb = governingVerb(from.content, reference.charStart);
      let ancestor = from.parentNodeId ? nodes.get(from.parentNodeId) : null;
      while (!verb && ancestor && ancestor.nodeType !== N.DOCUMENT) {
        const lead = leadIn(ancestor.content);
        verb = governingVerb(lead, lead.length);
        if (verb)
          verb = { ...verb, evidence: `${verb.evidence} … ${evidence}` };
        ancestor = ancestor.parentNodeId
          ? nodes.get(ancestor.parentNodeId)
          : null;
      }
      if (verb) {
        kind = verb.kind;
        granularity = verb.granularity;
        evidence = verb.evidence.includes(" … ")
          ? verb.evidence
          : collapse(`${verb.evidence} ${reference.text}`);
      }
    }
    push({
      referenceId: reference.referenceId,
      kind,
      granularity,
      fromNodeId: from.nodeId,
      fromDocumentId: from.documentId,
      toNodeId: target?.nodeId ?? null,
      toDocumentId: target?.documentId ?? null,
      targetText: collapse(reference.text),
      evidenceText: evidence,
      position: reference.charStart,
    });
  }

  for (const node of graph.nodes) {
    if (node.nodeType === N.DOCUMENT) continue;
    const text = collapse(node.content);
    for (const pattern of RULES.replaceInstrumentPatterns) {
      const match = pattern.exec(text);
      if (!match) continue;
      const before = text.slice(0, match.index + match[0].indexOf(match[1]));
      if (RULES.provisionPrefixPattern.test(before)) continue;
      const [identifier] = legalDocumentIdentifiers(match[2]);
      const targetDocument = identifier
        ? documentByIdentifier(identifier)
        : undefined;
      if (targetDocument?.documentId === node.documentId) continue;
      push({
        referenceId: null,
        kind: K.REPLACES,
        granularity: null,
        fromNodeId: node.nodeId,
        fromDocumentId: node.documentId,
        toNodeId: targetDocument?.nodeId ?? null,
        toDocumentId: targetDocument?.documentId ?? null,
        targetText: match[1],
        evidenceText: sentenceEvidence(text, match.index, match[0].length),
        position: match.index,
      });
      break;
    }
  }

  return drafts
    .sort(
      (a, b) =>
        a.fromDocumentId.localeCompare(b.fromDocumentId, "en") ||
        a.fromNodeId.localeCompare(b.fromNodeId, "en") ||
        a.position - b.position ||
        a.kind.localeCompare(b.kind, "en"),
    )
    .map((draft): ClassifiedRelation => ({
      referenceId: draft.referenceId,
      kind: draft.kind,
      granularity: draft.granularity,
      fromNodeId: draft.fromNodeId,
      fromDocumentId: draft.fromDocumentId,
      toNodeId: draft.toNodeId,
      toDocumentId: draft.toDocumentId,
      targetText: draft.targetText,
      evidenceText: draft.evidenceText,
      evidenceSha256: draft.evidenceSha256,
    }));
}
