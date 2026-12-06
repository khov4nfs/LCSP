import { sha256Ref } from "../../../legal-source/application/services/legal-source-structure.js";

export interface PinnedProvenanceChunkInput {
  legalSourceVersionId: string;
  documentId: string;
  locator: string;
  contentSha256: string;
  chunk: {
    legalSourceVersionId: string;
    documentId: string;
    locator: string;
    content: string;
    contentSha256: string;
    hierarchy?: unknown;
    sourceDocument: {
      id: string;
      legalSourceVersionId: string;
      documentId: string;
      title: string;
      sourceUrl: string | null;
      sourceSha256: string | null;
      sourceEffectStatus: string | null;
      effectiveDate: Date | null;
      originalFileName: string | null;
      blobSha256: string | null;
    };
  };
}

export interface VerifiedParentContext {
  locator: string;
  content: string;
}

export interface VerifiedPinnedCitationProjection {
  documentId: string;
  documentTitle: string;
  documentNumber: string | null;
  documentRowId: string | null;
  legalSourceVersionId: string;
  locator: string;
  sourceUrl: string | null;
  effectiveStatus: string | null;
  effectiveDate: string | null;
  hasOriginal: boolean;
  rawContent: string | null;
  parentContexts: VerifiedParentContext[];
  articleHeading?: string | null;
  contentSha256: string;
  sourceSha256: string | null;
  provenanceVerified: boolean;
}

/**
 * Business purpose:
 * Format canonical statutory document numbers from Vietnamese legal document slugs or titles.
 *
 * Business rules:
 * - Recognizes law (`luat-so-...`), decree (`nghi-dinh-so-...`), circular (`thong-tu-so-...`), and compact (`<number>-<year>-QH<term>`) forms.
 *   (Keep JSDoc examples generic without citing a specific legislative term so runtime code stays source-agnostic.)
 * - Returns null when no recognized statutory pattern matches rather than fabricating a number.
 *
 * Execution flow:
 * 1. Match compact law/decree/circular patterns in `documentId` first.
 * 2. Fall back to slash-separated statutory numbers in `title`.
 * 3. Return the formatted statutory number or null.
 *
 * Failure cases:
 * - Unrecognized identifiers return null.
 *
 * Side effects:
 * - Pure formatting helper; no I/O or state mutation.
 */
export function formatStatutoryDocumentNumber(
  documentId: string,
  title: string,
): string | null {
  const compactLaw = documentId.match(/^(\d+)-(\d+)-QH(\d+)$/iu);
  if (compactLaw) return `${compactLaw[1]}/${compactLaw[2]}/QH${compactLaw[3]}`;
  const compactDecree = documentId.match(/^(\d+)-(\d+)-(?:ND|NĐ)-CP$/iu);
  if (compactDecree) return `${compactDecree[1]}/${compactDecree[2]}/NĐ-CP`;
  const lawSlug = documentId.match(/^luat-so-(\d+)-(\d+)-qh(\d+)\b/iu);
  if (lawSlug) return `${lawSlug[1]}/${lawSlug[2]}/QH${lawSlug[3]}`;
  const decreeSlug = documentId.match(/^nghi-dinh-so-(\d+)-(\d+)-nd-cp\b/iu);
  if (decreeSlug) return `${decreeSlug[1]}/${decreeSlug[2]}/NĐ-CP`;
  const titleMatch = title.match(/\b(\d+)\/(\d+)\/([A-ZĐa-zđ0-9-]+)\b/u);
  if (titleMatch) {
    return `${titleMatch[1]}/${titleMatch[2]}/${titleMatch[3].toUpperCase().replace("ND-CP", "NĐ-CP")}`;
  }
  return null;
}

/**
 * Business purpose: Compute ordered ancestor locators (e.g. `art-20`, `art-20::cl-6`) for a multi-segment canonical locator.
 * Business rules:
 * - Preserves statutory document hierarchy order from outermost ancestor down to the immediate parent of the cited segment.
 * - Single-segment locators have no ancestors and return an empty array.
 * Execution flow:
 * 1. Split `locator` by `::` and trim blank segments cleanly.
 * 2. Build cumulative prefixes for all segments except the trailing leaf segment.
 * Failure cases:
 * - Empty or single-segment locators return `[]`.
 * Side effects:
 * - Pure deterministic helper; no I/O or state mutation.
 */
export function ancestorLocatorsOf(locator: string): string[] {
  const parts = locator
    .split("::")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length <= 1) {
    return [];
  }
  return parts.slice(0, -1).map((_, idx) => parts.slice(0, idx + 1).join("::"));
}

/**
 * Business purpose: Resolve verified parent statutory provisions (`Điều`, `Khoản`) for a multi-segment citation without fabricating unverified text.
 * Business rules:
 * - Fail closed: returns `[]` whenever `provenanceVerified` is false.
 * - Prefers exact scoped ancestor chunk wording when present and falls back only to verified metadata embedded in the cited leaf's `hierarchy`.
 * Execution flow:
 * 1. Return `[]` if `provenanceVerified` is false or `locator` has no ancestors.
 * 2. Extract optional article and clause headings/lead-ins from verified leaf `hierarchy`.
 * 3. For each ancestor locator in document order, pick exact chunk content or verified leaf metadata and omit empty ancestors.
 * Failure cases:
 * - Missing ancestor chunk and absent hierarchy metadata simply omits that parent level instead of inventing wording.
 * Side effects:
 * - Pure projection helper; no database queries or state mutation.
 */
export function resolveVerifiedParentContexts(input: {
  locator: string;
  provenanceVerified: boolean;
  leafHierarchy?: unknown;
  ancestorContentByLocator?: ReadonlyMap<string, string>;
}): VerifiedParentContext[] {
  // Invariant: Unverified or mismatched provenance never exposes statutory text at any level.
  if (!input.provenanceVerified) {
    return [];
  }
  const ancestors = ancestorLocatorsOf(input.locator);
  if (ancestors.length === 0) {
    return [];
  }

  const h =
    input.leafHierarchy && typeof input.leafHierarchy === "object"
      ? (input.leafHierarchy as Record<string, unknown>)
      : {};
  const readTrimmed = (key: string): string =>
    typeof h[key] === "string" ? h[key].trim() : "";

  const articleHeading = readTrimmed("articleHeading");
  const articleTitle = readTrimmed("articleTitle");
  const articleLeadIn = readTrimmed("articleLeadIn");
  const primaryArticle = articleHeading || articleTitle;
  const articleFallback =
    articleLeadIn && primaryArticle && !primaryArticle.includes(articleLeadIn)
      ? `${primaryArticle}\n${articleLeadIn}`
      : primaryArticle || articleLeadIn;

  const clauseHeading = readTrimmed("clauseHeading");
  const clauseLeadIn = readTrimmed("clauseLeadIn");
  const clauseFallback =
    clauseLeadIn && clauseHeading && !clauseHeading.includes(clauseLeadIn)
      ? `${clauseHeading}\n${clauseLeadIn}`
      : clauseHeading || clauseLeadIn;

  const resolved: VerifiedParentContext[] = [];
  for (const parentLocator of ancestors) {
    const leafPart = parentLocator.split("::").at(-1) ?? parentLocator;
    const chunkText =
      input.ancestorContentByLocator?.get(parentLocator)?.trim() ?? "";
    const hierarchyText = leafPart.startsWith("art-")
      ? articleFallback
      : leafPart.startsWith("cl-")
        ? clauseFallback
        : "";
    const content = chunkText || hierarchyText;
    if (content.length > 0) {
      resolved.push({ locator: parentLocator, content });
    }
  }
  return resolved;
}

/**
 * Business purpose:
 * Verify pinned legal chunk integrity against provenance and project a canonical citation payload for HITL and Findings.
 *
 * Business rules:
 * - Fail closed: `provenanceVerified` is true only when `chunk.content` SHA-256 equals `prov.contentSha256`,
 *   all required chunk fields (`contentSha256`, `legalSourceVersionId`, `documentId`, `locator`) are non-empty and match `prov`,
 *   and `sourceDocument.documentId` + `sourceDocument.legalSourceVersionId` also match `prov`.
 * - No optional bypass of missing chunk or sourceDocument identity fields is permitted.
 * - When verification fails, `rawContent` is always null while `provenanceVerified: false` remains explicitly distinct.
 *
 * Execution flow:
 * 1. Compute UTF-8 SHA-256 digest of `prov.chunk.content`.
 * 2. Check strict equality across provenance, chunk, and sourceDocument identities and digests.
 * 3. Return the projected citation with `rawContent` populated only when `provenanceVerified` is true.
 *
 * Failure cases:
 * - Any digest mismatch or missing/mismatched identity field sets `provenanceVerified: false` and `rawContent: null`.
 *
 * Side effects:
 * - Pure cryptographic verification helper; no database writes or external calls.
 */
export function verifyAndProjectPinnedChunk(
  prov: PinnedProvenanceChunkInput,
  ancestorContentByLocator?: ReadonlyMap<string, string>,
): VerifiedPinnedCitationProjection {
  const chunk = prov.chunk;
  const srcDoc = chunk.sourceDocument;
  // Use the canonical sha256Ref (`sha256:${hex}`) contract from legal-source ingestion.
  const computedSha = sha256Ref(chunk.content);

  const sourceDocMatches =
    Boolean(srcDoc.documentId) &&
    Boolean(srcDoc.legalSourceVersionId) &&
    srcDoc.documentId === prov.documentId &&
    srcDoc.legalSourceVersionId === prov.legalSourceVersionId;

  // Strict fail-closed verification: require all chunk and sourceDocument identity fields
  // without optional bypasses so a mismatched document or version can never appear verified.
  const provenanceVerified =
    Boolean(prov.contentSha256) &&
    Boolean(chunk.contentSha256) &&
    Boolean(chunk.legalSourceVersionId) &&
    Boolean(chunk.documentId) &&
    Boolean(chunk.locator) &&
    sourceDocMatches &&
    computedSha === prov.contentSha256 &&
    chunk.contentSha256 === prov.contentSha256 &&
    chunk.legalSourceVersionId === prov.legalSourceVersionId &&
    chunk.documentId === prov.documentId &&
    chunk.locator === prov.locator;

  const rawHeading =
    provenanceVerified &&
    chunk.hierarchy &&
    typeof chunk.hierarchy === "object" &&
    "articleHeading" in chunk.hierarchy &&
    typeof (chunk.hierarchy as { articleHeading?: unknown }).articleHeading ===
      "string"
      ? (chunk.hierarchy as { articleHeading: string }).articleHeading.trim() ||
        null
      : null;

  // Withhold sourceDocument links/metadata when sourceDoc identity does not match provenance
  // so another document is never presented as the original legal authority.
  return {
    documentId: prov.documentId,
    documentTitle: sourceDocMatches
      ? srcDoc.title || prov.documentId
      : prov.documentId,
    ...(rawHeading ? { articleHeading: rawHeading } : {}),
    documentNumber: formatStatutoryDocumentNumber(
      prov.documentId,
      sourceDocMatches ? srcDoc.title : "",
    ),
    documentRowId: sourceDocMatches ? srcDoc.id : null,
    legalSourceVersionId: prov.legalSourceVersionId,
    locator: prov.locator,
    sourceUrl:
      provenanceVerified && sourceDocMatches
        ? (srcDoc.sourceUrl ?? null)
        : null,
    effectiveStatus: sourceDocMatches
      ? (srcDoc.sourceEffectStatus ?? null)
      : null,
    effectiveDate:
      sourceDocMatches && srcDoc.effectiveDate
        ? srcDoc.effectiveDate.toISOString().slice(0, 10)
        : null,
    hasOriginal:
      sourceDocMatches && Boolean(srcDoc.blobSha256 || srcDoc.originalFileName),
    rawContent: provenanceVerified ? chunk.content : null,
    parentContexts: resolveVerifiedParentContexts({
      locator: prov.locator,
      provenanceVerified,
      leafHierarchy: chunk.hierarchy,
      ancestorContentByLocator,
    }),
    contentSha256: prov.contentSha256,
    sourceSha256: sourceDocMatches ? (srcDoc.sourceSha256 ?? null) : null,
    provenanceVerified,
  };
}
