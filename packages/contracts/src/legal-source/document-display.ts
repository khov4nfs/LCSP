/**
 * Business purpose:
 * Give report readers a document name grounded in pinned Legal Source metadata.
 *
 * Business rules:
 * - Prefer the title stored on the pinned LegalSourceDocument.
 * - Format a number only from recognized Legal Source identifier conventions.
 * - Use a neutral fallback for unknown identifiers.
 *
 * Execution flow:
 * 1. Read the document identifier and optional pinned title.
 * 2. Return the verified title with its number when available, otherwise a recognized number or fallback.
 *
 * Failure cases:
 * - Missing or unrecognized metadata never produces an invented legal title.
 *
 * Side effects:
 * - None; this is a deterministic presentation helper.
 */
export function legalDocumentDisplayName(
  documentId: string,
  verifiedDocumentTitle?: string,
): string {
  const law = documentId.match(/^luat-so-(\d+)-(\d+)-qh(\d+)\b/u);
  if (law) {
    const number = `${law[1]}/${law[2]}/QH${law[3]}`;
    if (verifiedDocumentTitle) {
      return verifiedDocumentTitle.includes(number)
        ? verifiedDocumentTitle
        : `${verifiedDocumentTitle} số ${number}`;
    }
    return `Luật số ${number}`;
  }

  const decree = documentId.match(/^nghi-dinh-so-(\d+)-(\d+)-nd-cp\b/u);
  if (decree) {
    const number = `${decree[1]}/${decree[2]}/NĐ-CP`;
    if (verifiedDocumentTitle) {
      return verifiedDocumentTitle.includes(number)
        ? verifiedDocumentTitle
        : `${verifiedDocumentTitle} số ${number}`;
    }
    return `Nghị định số ${number}`;
  }

  return verifiedDocumentTitle || "Tài liệu pháp lý";
}

const CANONICAL_SEARCH_LOCATOR_PATTERNS = {
  part: /^part-(\d+|[ivxlcdm]+)$/iu,
  art: /^art-(\d+[a-z]?)$/iu,
  cl: /^cl-(\d+[a-z]?)$/iu,
  pt: /^pt-([a-zđ]|\d+)$/iu,
} as const;

/**
 * Business purpose:
 * Translate a canonical legal locator (`art-27::cl-1::pt-b`) into its searchable Vietnamese statutory address (`Điều 27, Khoản 1, Điểm b`).
 *
 * Business rules:
 * - Preserves canonical Vietnamese statutory address labels (`Phần`, `Điều`, `Khoản`, `Điểm`) for deterministic full-document search.
 * - Unknown or custom segments are retained verbatim in segment order rather than fabricated.
 *
 * Execution flow:
 * 1. Split the trimmed locator on `::`.
 * 2. Map recognized `part-`, `art-`, `cl-`, and `pt-` segments into their Vietnamese labels.
 * 3. Join all segments with `, `.
 *
 * Failure cases:
 * - Empty input returns an empty string without throwing.
 *
 * Side effects:
 * - None; pure deterministic string formatting helper.
 */
export function formatLegalProvisionAddress(locator: string): string {
  const trimmed = locator.trim();
  if (!trimmed) return "";
  return trimmed
    .split("::")
    .map((segment) => {
      const part = segment.match(CANONICAL_SEARCH_LOCATOR_PATTERNS.part);
      if (part) return `Phần ${part[1]}`;
      const art = segment.match(CANONICAL_SEARCH_LOCATOR_PATTERNS.art);
      if (art) return `Điều ${art[1]}`;
      const cl = segment.match(CANONICAL_SEARCH_LOCATOR_PATTERNS.cl);
      if (cl) return `Khoản ${cl[1]}`;
      const pt = segment.match(CANONICAL_SEARCH_LOCATOR_PATTERNS.pt);
      if (pt) return `Điểm ${pt[1]}`;
      return segment;
    })
    .join(", ");
}

/**
 * Business purpose:
 * Fold Vietnamese diacritics and `đ`/`Đ` to ASCII equivalents for tolerant statutory address search.
 *
 * Business rules:
 * - Preserves digits and punctuation while removing combining diacritical marks after NFD normalization.
 * - Intended solely for matching canonical Vietnamese provision labels (e.g., `dieu 27` -> `Điều 27`).
 *
 * Execution flow:
 * 1. Normalize input to Unicode NFD form and strip combining diacritics.
 * 2. Map `đ`/`Đ` to `d`/`D` and lowercase the result.
 *
 * Failure cases:
 * - Empty string returns an empty string cleanly without throwing.
 *
 * Side effects:
 * - None; pure string normalization helper.
 */
function foldVietnameseAccents(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/đ/gu, "d")
    .replace(/Đ/gu, "D")
    .toLowerCase();
}

/**
 * Business purpose:
 * Collect printable string values from a chunk's hierarchy JSON metadata for full-document search.
 *
 * Business rules:
 * - Extracts only non-empty trimmed string values from nested objects and arrays; JSON property keys are ignored.
 *
 * Execution flow:
 * 1. Push trimmed non-empty strings directly into `output`.
 * 2. Recursively traverse arrays and plain objects to extract nested hierarchy strings.
 *
 * Failure cases:
 * - Null, primitive non-strings, or malformed values are skipped safely without throwing.
 *
 * Side effects:
 * - Appends matched strings to the caller-provided `output` array; does not mutate `value`.
 */
function collectHierarchyValues(value: unknown, output: string[]): void {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed) output.push(trimmed);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectHierarchyValues(item, output);
    return;
  }
  if (value && typeof value === "object") {
    for (const entry of Object.values(value)) {
      collectHierarchyValues(entry, output);
    }
  }
}

/**
 * Business purpose:
 * Match a persisted legal document chunk against a user's provision search query across both canonical locators and human-readable Vietnamese legal text.
 *
 * Business rules:
 * - Case- and NFKC-insensitive substring matching across `locator`, Vietnamese address (`Điều / Khoản / Điểm`), `hierarchy` labels, and `content`.
 * - Supports comma-less and accent-insensitive Vietnamese address queries (e.g. `dieu 27 khoan 1`) against the formatted locator address while preserving diacritic precision for general body text.
 * - Shared between API and Web so paginated backend filtering and immediate client filtering cannot disagree.
 *
 * Execution flow:
 * 1. Normalize `query`; return `true` when blank.
 * 2. Check canonical `locator`, formatted Vietnamese address (with and without commas, including accent-folded), `hierarchy` values, and `content`.
 *
 * Failure cases:
 * - Nullish or non-object `hierarchy` is ignored safely without throwing.
 *
 * Side effects:
 * - None; pure read-only predicate.
 */
export function matchesLegalChunkSearch(
  chunk: {
    locator: string;
    content: string;
    hierarchy?: unknown;
  },
  query: string,
): boolean {
  const term = query.normalize("NFKC").trim().toLowerCase();
  if (!term) return true;

  if (chunk.locator.normalize("NFKC").toLowerCase().includes(term)) {
    return true;
  }

  const humanAddress = formatLegalProvisionAddress(chunk.locator);
  const normalizedAddress = humanAddress.normalize("NFKC").toLowerCase();
  const compactAddress = normalizedAddress.replace(/,/g, "").replace(/\s+/g, " ");
  const compactTerm = term.replace(/,/g, "").replace(/\s+/g, " ");
  if (
    normalizedAddress.includes(term) ||
    compactAddress.includes(compactTerm) ||
    foldVietnameseAccents(compactAddress).includes(
      foldVietnameseAccents(compactTerm),
    )
  ) {
    return true;
  }

  if (chunk.content.normalize("NFKC").toLowerCase().includes(term)) {
    return true;
  }

  const hierarchyValues: string[] = [];
  collectHierarchyValues(chunk.hierarchy, hierarchyValues);
  return hierarchyValues.some((entry) =>
    entry.normalize("NFKC").toLowerCase().includes(term),
  );
}
