import {
  LEGAL_RELATION_KINDS as K,
  type LegalRelationKind,
} from "@lcsp/contracts/legal-source";

import { legalDocumentIdentifiers } from "../../legal-source/domain/document-graph.js";
import { normalizeLegalDocumentNumber } from "./legal-document-number.js";

/** How much a reference to a missing law matters for the obligations of the documents that cite it. */
export const LEGAL_DISCOVERY_REFERENCE_PRIORITIES = {
  HIGH: "HIGH",
  LOW: "LOW",
  NONE: "NONE",
} as const;
export type LegalDiscoveryReferencePriority =
  (typeof LEGAL_DISCOVERY_REFERENCE_PRIORITIES)[keyof typeof LEGAL_DISCOVERY_REFERENCE_PRIORITIES];

const P = LEGAL_DISCOVERY_REFERENCE_PRIORITIES;
const HAS_YEAR = /^\d+-\d{4}-/u;

/**
 * Business purpose: Tell a dependency that really shapes obligations from a reference that only states why a
 * document was issued, so discovery does not chase every cited law.
 *
 * Business rules:
 * - A document that implements, amends, repeals or replaces another depends on it for its meaning: HIGH.
 * - A plain citation inside operative text may or may not matter: LOW.
 * - A preamble legal basis explains the issuing authority only and never changes an obligation: NONE.
 *
 * Execution flow:
 * 1. Map the relation kind to its priority.
 *
 * Failure cases:
 * - An unknown kind is NONE; nothing is thrown.
 *
 * Side effects:
 * - None: pure decision.
 */
export function referencePriorityOf(
  kind: LegalRelationKind,
): LegalDiscoveryReferencePriority {
  switch (kind) {
    case K.IMPLEMENTS:
    case K.AMENDS:
    case K.REPEALS:
    case K.REPLACES:
      return P.HIGH;
    case K.CITES:
      return P.LOW;
    default:
      return P.NONE;
  }
}

/**
 * Business purpose: Name the discovery candidates a reference points at, so a reference to a law the library
 * lacks can be matched to a candidate discovery already found.
 *
 * Business rules:
 * - Every distinct instrument number in the reference text becomes one candidate key, in order of appearance.
 * - A number without a year is skipped: such numbers restart each year, so they cannot identify one candidate.
 * - The key uses the same spelling as `candidateKeyFor`, so the lookup is an exact match.
 *
 * Execution flow:
 * 1. Read the instrument numbers printed in the text.
 * 2. Normalize each, keep those carrying a year and drop repeats.
 *
 * Failure cases:
 * - Text without a usable number returns an empty list; nothing is guessed.
 *
 * Side effects:
 * - None: pure text inspection.
 */
export function referencedCandidateKeys(targetText: string): string[] {
  const keys: string[] = [];
  for (const identifier of legalDocumentIdentifiers(targetText)) {
    const key = normalizeLegalDocumentNumber(identifier);
    if (key !== null && HAS_YEAR.test(key) && !keys.includes(key))
      keys.push(key);
  }
  return keys;
}
