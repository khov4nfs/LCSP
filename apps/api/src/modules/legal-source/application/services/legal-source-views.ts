import { isOfficialCorpusAdmitted } from "../../domain/official-legal-authority.js";
import { extractDocumentHeaderTitle } from "../../domain/legal-source-document-title.js";
import { projectDocumentEffectStatus } from "../../domain/legal-source-document-commencement.js";
import type {
  LegalRetrievalIndex,
  LegalSourceDocument,
  LegalSourceVersion,
} from "@prisma/client";
import {
  LEGAL_SOURCE_DOCUMENT_INGESTION_STATES as States,
  LEGAL_SOURCE_LIFECYCLE_STATUSES as Lifecycle,
  LEGAL_SOURCE_LIMITS,
  LEGAL_SOURCE_VERSION_BLOCKERS as Blockers,
  type LegalSourceDocumentView,
  type LegalSourceVersionDetail,
  type LegalSourceVersionBlocker,
  type LegalSourceVersionSummary,
} from "@lcsp/contracts/legal-source";

import {
  fromPrismaLegalSourceDocumentIngestionState,
  fromPrismaLegalSourceDocumentCorpusRole,
  fromPrismaLegalSourceDocumentOrigin,
  fromPrismaLegalSourceLifecycleStatus,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";

export type DocumentRow = LegalSourceDocument & { _count: { chunks: number } };
export type VersionRow = LegalSourceVersion & {
  documents: Array<Pick<LegalSourceDocument, "ingestionState">>;
  _count: { chunks: number };
};

/**
 * Business purpose: Represent optional database timestamps in the legal-source API's ISO date format.
 *
 * Business rules:
 * - A missing timestamp remains null rather than being replaced with a fabricated date.
 * - Present dates use JavaScript's UTC ISO representation.
 *
 * Execution flow:
 * 1. Return null for a null timestamp.
 * 2. Convert a present Date to its ISO string.
 *
 * Failure cases:
 * - An invalid Date propagates `toISOString()`'s error instead of returning an invalid contract value.
 *
 * Side effects:
 * - None: this value conversion does not alter the Date or persist state.
 */
const iso = (date: Date | null): string | null => date?.toISOString() ?? null;

/**
 * Business purpose: Expose persisted JSON metadata only when it has an object shape accepted by legal-source views.
 *
 * Business rules:
 * - Arrays, null, and primitive JSON values are not presented as metadata records.
 * - The helper checks shape only; it does not claim that the record's contents satisfy a deeper schema.
 *
 * Execution flow:
 * 1. Check that the value is a non-null object and is not an array.
 * 2. Return the object as a record, or null when the shape is not a record.
 *
 * Failure cases:
 * - Unsupported JSON shapes return null without throwing.
 *
 * Side effects:
 * - None: the helper returns the existing in-memory value without persistence or mutation.
 */
const asRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/**
 * Business purpose: Project one stored source document into the API view and its lifecycle-dependent management capabilities.
 *
 * Business rules:
 * - Persisted Prisma status, origin, and corpus-role values are translated through the shared contract mappers.
 * - Retry is available only for a draft document that is not READY; removal is available only while its version is a draft.
 * - A source blob is reported as present only when the document has a blob digest.
 * - An eligible legacy title is resolved from retained page-one text without rewriting the document or its chunks.
 * - An unreviewed date supplies the default status for the document display, changing from FUTURE to EFFECTIVE on the start day in Vietnam.
 *
 * Execution flow:
 * 1. Resolve the display title and map persisted lifecycle and provenance fields into the legal-source document contract.
 * 2. Derive chunk count, original availability, and draft-only retry/removal capabilities.
 *
 * Failure cases:
 * - Invalid persisted enum values fail through the shared mapper rather than being emitted as an invented contract value.
 *
 * Side effects:
 * - None: the view is derived from the row and does not mutate persistence.
 */
export function toDocumentView(
  row: DocumentRow,
  versionIsDraft: boolean,
  now = new Date(),
): LegalSourceDocumentView {
  const state = fromPrismaLegalSourceDocumentIngestionState(row.ingestionState);
  const extraction = asRecord(row.extraction);
  const provenance = asRecord(row.provenance);
  return {
    id: row.id,
    // Use the activation predicate so clients never guess from filenames or displayed dates.
    officialOriginalAdmitted: isOfficialCorpusAdmitted([row]),
    documentId: row.documentId,
    // Existing versions can display the corrected title without changing pinned source data.
    title: extractDocumentHeaderTitle(row.title, extraction?.pages),
    origin: fromPrismaLegalSourceDocumentOrigin(row.origin),
    ingestionState: state,
    failureCode: row.ingestionFailureCode,
    attempt: row.ingestionAttempt,
    mediaType: row.mediaType,
    originalFileName: row.originalFileName,
    byteLength: row.byteLength,
    sourceUrl: row.sourceUrl,
    sourceSha256: row.sourceSha256,
    // Project the start day at read time so the display never freezes on FUTURE.
    sourceEffectStatus: projectDocumentEffectStatus(
      row.sourceEffectStatus,
      row.effectiveDate,
      asRecord(provenance?.legalEffectMetadata) !== null,
      now,
    ),
    corpusRole: fromPrismaLegalSourceDocumentCorpusRole(row.corpusRole),
    effectiveDate: iso(row.effectiveDate),
    structureProfile: row.structureProfile,
    chunkCount: row._count.chunks,
    provenance,
    extraction,
    createdAt: row.createdAt.toISOString(),
    ingestedAt: iso(row.ingestedAt),
    hasOriginal: row.blobSha256 !== null,
    canRetry: versionIsDraft && state !== States.READY,
    // Re-chunking re-runs ingestion over the stored original, so it needs a READY draft document with that original.
    canRechunk:
      versionIsDraft && state === States.READY && row.blobSha256 !== null,
    canRemove: versionIsDraft,
  };
}

/**
 * Business purpose: Summarize a legal-source version with its document readiness and stored chunk counts.
 *
 * Business rules:
 * - Version lifecycle state is translated at the Prisma boundary.
 * - A document counts as ready only when the shared ingestion-state mapper resolves it to READY.
 *
 * Execution flow:
 * 1. Map the version lifecycle and timestamps.
 * 2. Count included documents and those in READY state, then attach the persisted chunk count.
 *
 * Failure cases:
 * - Invalid stored lifecycle or ingestion values propagate mapper failures rather than producing a guessed summary.
 *
 * Side effects:
 * - None: this summary reads the supplied database projection only.
 */
export function toVersionSummary(row: VersionRow): LegalSourceVersionSummary {
  return {
    id: row.id,
    version: row.version,
    status: fromPrismaLegalSourceLifecycleStatus(row.status),
    basedOnVersionId: row.basedOnVersionId,
    createdAt: row.createdAt.toISOString(),
    activatedAt: iso(row.activatedAt),
    documentCount: row.documents.length,
    readyDocumentCount: row.documents.filter(
      (document) =>
        fromPrismaLegalSourceDocumentIngestionState(document.ingestionState) ===
        States.READY,
    ).length,
    chunkCount: row._count.chunks,
  };
}

/**
 * Business purpose: Report the stored-state blockers that prevent a legal-source version from activation.
 *
 * Business rules:
 * - Only DRAFT versions are eligible for activation checks.
 * - Eligible versions need at least one document, every document READY, and a valid structural index once all documents are ready.
 * - This projection evaluates readiness and configured original identity; it does not determine legal content or effect.
 *
 * Execution flow:
 * 1. Return VERSION_NOT_DRAFT immediately for any non-draft lifecycle state.
 * 2. Add the no-documents and not-ready blockers where applicable.
 * 3. Add the invalid-index blocker only when the version has documents and all are ready but structure is invalid.
 * 4. If document identity was evaluated and is unadmitted, add the corpus blocker.
 *
 * Failure cases:
 * - No exception is raised for an ineligible or incomplete version; its blockers are returned as contract values.
 *
 * Side effects:
 * - None: blockers are derived from the supplied summary and structural-validity flag.
 */
export function versionBlockers(input: {
  status: LegalSourceVersionSummary["status"];
  documentCount: number;
  readyDocumentCount: number;
  structuralValid: boolean;
  officialCorpusAdmitted?: boolean;
}): LegalSourceVersionBlocker[] {
  if (input.status !== Lifecycle.draft) return [Blockers.VERSION_NOT_DRAFT];
  const blockers: LegalSourceVersionBlocker[] = [];
  if (input.documentCount === 0) blockers.push(Blockers.NO_DOCUMENTS);
  if (input.readyDocumentCount < input.documentCount)
    blockers.push(Blockers.DOCUMENT_NOT_READY);
  if (
    input.documentCount > 0 &&
    input.readyDocumentCount === input.documentCount &&
    !input.structuralValid
  )
    blockers.push(Blockers.INDEX_NOT_VALID);
  // Keep structural readiness and normative source admission independent.
  if (input.documentCount > 0 && input.officialCorpusAdmitted === false)
    blockers.push(Blockers.OFFICIAL_CORPUS_REQUIRED);
  return blockers;
}

/**
 * Business purpose: Build the management view that tells administrators what a version contains and whether lifecycle actions are available.
 *
 * Business rules:
 * - The version summary supplies the management identity after parent source retirement.
 * - Activation is allowed only when the stored-state blocker list is empty.
 * - Documents can be added only to a DRAFT version below the configured document limit.
 * - A version can be discarded only while it is DRAFT and has no Rule Set or Preparation references.
 *
 * Execution flow:
 * 1. Map the version summary and derive activation blockers.
 * 2. Sort and map document rows, then project the selected retrieval-index metadata.
 * 3. Calculate add, activate, and discard capabilities from lifecycle, counts, index validity, and reference counts.
 *
 * Failure cases:
 * - Invalid stored enum values propagate through the shared mapping functions; missing index data is represented as null.
 *
 * Side effects:
 * - None in persistence; the supplied `documents` array is sorted in place by creation time while constructing the response.
 */
export function toVersionDetail(input: {
  version: VersionRow;
  documents: DocumentRow[];
  index: LegalRetrievalIndex | null;
  structuralValid: boolean;
  ruleSetCount: number;
  missingReferencedInstruments?: string[];
}): LegalSourceVersionDetail {
  const summary = toVersionSummary(input.version);
  const isDraft = summary.status === Lifecycle.draft;
  const blockers = versionBlockers({
    status: summary.status,
    documentCount: summary.documentCount,
    readyDocumentCount: summary.readyDocumentCount,
    structuralValid: input.structuralValid,
    officialCorpusAdmitted: isOfficialCorpusAdmitted(input.documents),
  });
  return {
    // The shared summary carries the version identity and counts required by the strict detail contract.
    ...summary,
    documents: input.documents
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((document) => toDocumentView(document, isDraft)),
    index: input.index
      ? {
          version: input.index.version,
          status: input.index.status,
          contentHash: input.index.contentHash,
          validatedAt: iso(input.index.validatedAt),
        }
      : null,
    blockers,
    canAddDocuments:
      isDraft &&
      summary.documentCount < LEGAL_SOURCE_LIMITS.maxDocumentsPerVersion,
    canActivate: blockers.length === 0,
    canDiscard: isDraft && input.ruleSetCount === 0,
    ruleSetCount: input.ruleSetCount,
    ...(input.missingReferencedInstruments?.length
      ? { missingReferencedInstruments: input.missingReferencedInstruments }
      : {}),
  };
}
