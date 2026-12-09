import type { LegalDiscoverySource } from "@lcsp/contracts/legal-discovery";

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

/** Words that may precede a document's own number in its title or slug (diacritics folded, lower case). */
const TYPE_WORDS =
  "(?:van ban hop nhat )?(?:luat|bo luat|nghi dinh|thong tu lien tich|thong tu|quyet dinh|nghi quyet|phap lenh|chi thi)";
const TYPE_SLUG =
  "(?:van-ban-hop-nhat-)?(?:luat|bo-luat|nghi-dinh|thong-tu-lien-tich|thong-tu|quyet-dinh|nghi-quyet|phap-lenh|chi-thi)";
const OWN_TITLE_NUMBER = new RegExp(
  String.raw`^(?:${TYPE_WORDS}\s+)?(?:so\s+)?(\d+\s*/\s*(?:\d{4}\s*/\s*)?[a-z][a-z0-9]*(?:\s*-\s*[a-z0-9]+)*)`,
  "u",
);

/**
 * Business purpose: Compare Vietnamese titles regardless of accents, case and spacing, so a title typed with or
 * without diacritics still reveals the number it opens with.
 *
 * Business rules:
 * - Diacritics and the letter đ are folded to ASCII, case is lowered and whitespace collapsed.
 *
 * Execution flow:
 * 1. Decompose accents and drop them, map đ to d, lowercase, collapse whitespace.
 *
 * Failure cases:
 * - None thrown; an empty string folds to an empty string.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function foldText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/[đĐ]/gu, "d")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * Business purpose: Read the number a library document's title announces as its own, so a title that merely
 * cites another law ("Thông tư hướng dẫn Nghị định số 428/2026/NĐ-CP") is not mistaken for that law.
 *
 * Business rules:
 * - Only a number that opens the title (optionally after the document type and "số") counts as the document's
 *   own number.
 *
 * Execution flow:
 * 1. Fold the title and match the leading "<type> số <number>" shape.
 * 2. Normalize the captured number.
 *
 * Failure cases:
 * - Returns null when the title does not open with a number.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function ownTitleNumber(title: string): string | null {
  const captured = OWN_TITLE_NUMBER.exec(foldText(title))?.[1];
  return captured ? normalizeLegalDocumentNumber(captured) : null;
}

/**
 * Business purpose: Tell whether a slug (a documentId, or the last part of a source URL) begins with the given
 * number as its own, so a slug that merely mentions another law's number does not count.
 *
 * Business rules:
 * - The number must open the slug, optionally after the document type and "so"; leading zeros are ignored and
 *   the number must end at a dash so `428` never matches inside `1428`.
 *
 * Execution flow:
 * 1. Build an anchored pattern from the number and test the slug.
 *
 * Failure cases:
 * - None thrown; a miss returns false.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function slugOpensWithNumber(slug: string, matchKey: string): boolean {
  const number = matchKey.toLowerCase().replace(/^0+(?=\d)/u, "");
  const escaped = number.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(
    `^(?:${TYPE_SLUG}-)?(?:so-)?0*${escaped}(?![a-z0-9])`,
    "u",
  ).test(slug.toLowerCase());
}

/**
 * Business purpose: Reduce a source URL to the slug that names the document, for matching against numbers.
 *
 * Business rules:
 * - Only the last path segment, without extension or query, is the slug.
 *
 * Execution flow:
 * 1. Parse the URL, take the last non-empty path segment and strip its extension.
 *
 * Failure cases:
 * - Returns an empty slug for an unparseable URL.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function urlSlug(url: string): string {
  try {
    const segment =
      new URL(url).pathname.split("/").filter(Boolean).pop() ?? "";
    return decodeURIComponent(segment).replace(/\.[a-z0-9]{1,5}$/iu, "");
  } catch {
    return "";
  }
}

/**
 * Business purpose: Avoid proposing a law the library already holds, without ever hiding a different law that
 * only shares a number or is merely cited by a library document.
 *
 * Business rules:
 * - A library document counts as the candidate when it was imported from one of the candidate's URLs, or when
 *   its own number (the number its title opens with, or the number its documentId or source URL slug opens
 *   with) equals the candidate's. A documentId is a slug of the title, not a number, so it cannot be compared
 *   directly.
 * - A number that merely appears later in a title or slug (a cited law) never counts, and `428` does not match
 *   inside `1428`.
 * - A number without a year (Prime Minister decisions restart every year) proves nothing on its own and is
 *   matched by URL only; a candidate without a readable number is matched by URL only.
 * - A wrongly proposed duplicate costs an administrator one click; a wrongly hidden law is never seen, so every
 *   uncertain case proposes the candidate.
 *
 * Execution flow:
 * 1. Match any candidate URL against library source URLs.
 * 2. Derive the number key; stop unless it carries a year.
 * 3. Compare the library document's own title number, then the slugs of its documentId and source URL.
 *
 * Failure cases:
 * - None thrown; a miss means the candidate is proposed and an administrator can dismiss a duplicate.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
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
  if (matchKey === null || !HAS_YEAR.test(matchKey)) return false;
  return library.some(
    (doc) =>
      ownTitleNumber(doc.title) === matchKey ||
      slugOpensWithNumber(doc.documentId, matchKey) ||
      slugOpensWithNumber(urlSlug(doc.sourceUrl), matchKey),
  );
}
