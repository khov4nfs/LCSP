import { createHash } from "node:crypto";

import {
  LEGAL_DOCUMENT_NODE_TYPES as N,
  type LegalDocumentNode,
} from "@lcsp/contracts/legal-source";

import {
  extractDocumentHeaderText,
  legalDocumentIdentifiers,
} from "./document-graph.js";

export interface RelationMatchKeyParts {
  kind: string;
  granularity: string | null;
  fromDocumentNumber: string;
  fromLocator: string | null;
  evidenceSha256: string;
  toDocumentNumber: string | null;
  toLocator: string | null;
}

/**
 * Business purpose: Give a relation an identity that survives graph rebuilds and carries into the next library
 * version, so an administrator's confirm or reject decision is matched only to the same legal statement.
 *
 * Business rules:
 * - The key is built from the citing document's number and structural position, the exact evidence hash, and
 *   the cited document's number and structural position; it never includes the version or materialization.
 * - Any change to one of these parts yields a different key, so a changed statement is reviewed again.
 *
 * Execution flow:
 * 1. Serialize the parts as an ordered JSON array so values cannot shift between fields.
 * 2. Hash the serialization with SHA-256.
 *
 * Failure cases:
 * - None: unresolved targets are encoded as null parts.
 *
 * Side effects:
 * - None: pure hashing.
 */
export function relationMatchKey(parts: RelationMatchKeyParts): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        parts.kind,
        parts.granularity,
        parts.fromDocumentNumber,
        parts.fromLocator,
        parts.evidenceSha256,
        parts.toDocumentNumber,
        parts.toLocator,
      ]),
    )
    .digest("hex");
}

/**
 * Business purpose: Recognize a previously rejected legal relation after its evidence changes.
 *
 * Business rules:
 * - Use the relation kind, official document numbers and structural locators.
 * - Exclude evidence and granularity. Only the exact match key can apply a review decision.
 *
 * Execution flow:
 * 1. Serialize the kind and citing and cited document positions in a fixed order.
 * 2. Hash the ordered parts with SHA-256.
 *
 * Failure cases:
 * - Unresolved positions are encoded as null. A changed locator yields a different key.
 *
 * Side effects:
 * - None. This function only computes a key.
 */
export function relationLooseKey(parts: RelationMatchKeyParts): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        parts.kind,
        parts.fromDocumentNumber,
        parts.fromLocator,
        parts.toDocumentNumber,
        parts.toLocator,
      ]),
    )
    .digest("hex");
}

/**
 * Business purpose: Name a document by its official instrument number so the same law keeps the same
 * identity across library versions even when its stored document id changes.
 *
 * Business rules:
 * - The number comes from the document title or its own header (never from cited instruments); the first one wins.
 * - A document without a recognizable number falls back to its stored document id.
 *
 * Execution flow:
 * 1. Look for an instrument number in the title, then in the header text above the preamble.
 * 2. Return it, or the document id when none is found.
 *
 * Failure cases:
 * - A document without a recognizable number does not fail; it is named by its stored document id.
 *
 * Side effects:
 * - None: pure string inspection.
 */
export function documentNumberOf(documentNode: LegalDocumentNode): string {
  if (documentNode.nodeType !== N.DOCUMENT) return documentNode.documentId;
  return (
    legalDocumentIdentifiers(documentNode.title)[0] ??
    legalDocumentIdentifiers(
      extractDocumentHeaderText(documentNode.content),
    )[0] ??
    documentNode.documentId
  );
}

/**
 * Business purpose: Name a node's structural position without its document id so the same provision is recognised in another version.
 *
 * Business rules:
 * - The leading /document/<id> segment is removed; a node that is only the document becomes "/".
 *
 * Execution flow:
 * 1. Strip the document prefix from the structural path.
 * 2. Fall back to "/" when nothing remains.
 *
 * Failure cases:
 * - A path without a document prefix is returned unchanged; an empty remainder becomes "/" instead of an empty string.
 *
 * Side effects:
 * - None: pure string transformation.
 */
export function relationLocator(structuralPath: string): string {
  return structuralPath.replace(/^\/document\/[^/]+/u, "") || "/";
}
