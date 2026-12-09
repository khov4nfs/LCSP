import type { LegalDiscoverySource } from "@lcsp/contracts/legal-discovery";

import { legalDocumentIdentifiers } from "../../legal-source/domain/document-graph.js";

/** `<number>[-<year>]-<ISSUER-SUFFIX>` once normalized; the year is absent for decisions such as QĐ-TTg. */
const NORMALIZED_NUMBER = /^\d+-(?:\d{4}-)?[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*$/u;
const HAS_YEAR = /^\d+-\d{4}-/u;
const YEAR_SEPARATOR = "@";

/**
 * Business purpose: Give one legal document number a single spelling, so the same law found in Công báo, VBPL
 * or the library is recognised as one document.
 *
 * Business rules:
 * - Diacritics are removed (Đ becomes D), the text is upper-cased, and slashes and spaces become dashes, so
 *   `428/2026/NĐ-CP` and the URL slug `428-2026-nd-cp` normalize alike.
 * - The leading number loses zero padding, so `05/2026/TT-BKHCN` equals `5/2026/TT-BKHCN`.
 * - A valid number is `<number>[-<year>]-<issuer suffix>`; a year is optional because Prime Minister decisions
 *   carry none.
 *
 * Execution flow:
 * 1. Fold diacritics and case, then turn separators into single dashes.
 * 2. Validate the shape and strip leading zeros from the number.
 *
 * Failure cases:
 * - Returns null for text that is not a legal document number (empty, a title, a number without an issuer
 *   suffix); the caller then falls back to a source-and-id identity.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network; the result depends only on the inputs.
 */
export function normalizeLegalDocumentNumber(raw: string): string | null {
  const folded = raw
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/[đĐ]/gu, "d")
    .toUpperCase()
    .trim();
  const dashed = folded
    .replace(/[\s/]+/gu, "-")
    .replace(/-{2,}/gu, "-")
    .replace(/^-+|-+$/gu, "");
  if (!NORMALIZED_NUMBER.test(dashed)) return null;
  return dashed.replace(/^0+(?=\d)/u, "");
}

/**
 * Business purpose: Decide the identity under which a discovered document is stored, so repeated discovery and
 * the second source's copy of the same law land on one candidate.
 *
 * Business rules:
 * - A readable number is the identity; a number without a year gets the issue year appended so numbers that
 *   restart each year (QĐ-TTg) do not collide across years.
 * - Without a readable number the identity is `<SOURCE>:<externalId>`, never dropped and never merged by guess.
 *
 * Execution flow:
 * 1. Normalize the number when there is one.
 * 2. Append the issue year to a yearless number when the year is known; otherwise use the source fallback.
 *
 * Failure cases:
 * - None thrown; an unreadable number yields the fallback identity.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network; the result depends only on the inputs.
 */
export function candidateKeyFor(input: {
  source: LegalDiscoverySource;
  externalId: string;
  documentNumber: string | null;
  issuedDate: string | null;
}): string {
  const number =
    input.documentNumber === null
      ? null
      : normalizeLegalDocumentNumber(input.documentNumber);
  if (number === null) return `${input.source}:${input.externalId}`;
  if (HAS_YEAR.test(number)) return number;
  const year = /^\d{4}/u.exec(input.issuedDate ?? "")?.[0];
  return year ? `${number}${YEAR_SEPARATOR}${year}` : number;
}

/**
 * Business purpose: Derive the number used to look for a candidate inside the library, ignoring the issue year
 * that only disambiguates yearless numbers between candidates.
 *
 * Business rules:
 * - A source-and-id fallback key carries no number, so it can never be matched against the library by number.
 *
 * Execution flow:
 * 1. Return null for a fallback key; otherwise drop the `@year` suffix.
 *
 * Failure cases:
 * - Nothing is thrown: a fallback key simply yields null, meaning the candidate cannot be matched by number.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network; the result depends only on the inputs.
 */
export function candidateMatchKey(candidateKey: string): string | null {
  if (candidateKey.includes(":")) return null;
  return candidateKey.split(YEAR_SEPARATOR)[0] ?? null;
}

/**
 * Business purpose: Avoid proposing a law the library already holds, so administrators do not review and
 * import duplicates.
 *
 * Business rules:
 * - A library document counts as the candidate when it was imported from one of the candidate's URLs, when its
 *   title states the same number, or when the number appears as whole dash-separated tokens in its documentId
 *   or source URL (a documentId is a slug of the title, not a number, so it cannot be compared directly).
 * - A longer number that merely contains the digits (`1428` vs `428`) is not a match.
 * - A candidate without a readable number is matched by URL only.
 *
 * Execution flow:
 * 1. Match any candidate URL against library source URLs.
 * 2. Derive the number key; for each library document compare its title numbers, then the slug tokens of its
 *    documentId and source URL.
 *
 * Failure cases:
 * - None thrown; a miss means the candidate is proposed and an administrator can dismiss a duplicate.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network; the result depends only on the inputs.
 */
export function isCandidatePresentInLibrary(
  candidate: { candidateKey: string; urls: readonly string[] },
  library: ReadonlyArray<{
    title: string;
    documentId: string;
    sourceUrl: string;
  }>,
): boolean {
  const urls = new Set(candidate.urls);
  if (library.some((doc) => urls.has(doc.sourceUrl))) return true;
  const matchKey = candidateMatchKey(candidate.candidateKey);
  if (matchKey === null) return false;
  const slugPattern = new RegExp(
    `(?<![a-z0-9])${matchKey.toLowerCase().replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?![a-z0-9])`,
    "u",
  );
  return library.some((doc) => {
    const titleNumbers = legalDocumentIdentifiers(doc.title)
      .map(normalizeLegalDocumentNumber)
      .filter((value): value is string => value !== null);
    if (titleNumbers.includes(matchKey)) return true;
    return slugPattern.test(`${doc.documentId} ${doc.sourceUrl}`.toLowerCase());
  });
}
