import {
  AUDIT_ACTOR_TYPES,
  AUDIT_DECISIONS,
  AUDIT_REDACTION_STATUSES,
  AUDIT_RESOURCE_TYPES,
} from "@lcsp/contracts/audit";
import { AGENTIC_TOOL_STATUSES } from "@lcsp/contracts/evidence";
import {
  LEGAL_DOCUMENT_GRAPH,
  LEGAL_SOURCE_MANAGEMENT_ERROR_CODES as Errors,
  LEGAL_SOURCE_CHUNK_STATUSES,
  LEGAL_SOURCE_DOCUMENT_CORPUS_ROLES,
  LEGAL_SOURCE_DOCUMENT_INGEST_COMMAND,
  LEGAL_SOURCE_EVENT_TYPES,
  LEGAL_SOURCE_INGESTION_OUTCOMES,
  LEGAL_SOURCE_LIMITS,
  LEGAL_SOURCE_STRUCTURAL_INDEX,
  LEGAL_SOURCE_STRUCTURE_PROFILES,
  matchesLegalChunkSearch,
  LEGAL_SOURCE_LIFECYCLE_STATUSES as Lifecycle,
  LEGAL_SOURCE_DOCUMENT_ORIGINS as Origins,
  LEGAL_SOURCE_IMPORT_REJECTION_REASONS as Reasons,
  LEGAL_SOURCE_DOCUMENT_INGESTION_STATES as States,
  type ImportLegalSourceDocumentRequest,
  type LegalSourceChunkPage,
  type LegalSourceChunkQuery,
  type LegalSourceDocumentCorpusRole,
  type LegalSourceDocumentView,
  type LegalSourceIngestionResult,
  type UpdateLegalSourceDocumentCorpusRole,
  type UpdateLegalSourceDocumentEffect,
  type UploadLegalSourceDocumentMetadata,
} from "@lcsp/contracts/legal-source";
import {
  buildOutboxMessageInput,
  OUTBOX_AGGREGATE_TYPES,
} from "@lcsp/contracts/outbox";
import { HttpStatus, Injectable, Optional } from "@nestjs/common";
import {
  LegalEffectStatus,
  LegalRetrievalIndexStatus,
  Prisma,
} from "@prisma/client";
import {
  identifyOfficialLegalDocument,
  resolveOfficialLegalDocument,
  verifiedOfficialPublicationMetadata,
} from "../../domain/official-legal-authority.js";
import { discardDraftDocumentGraphs } from "./discard-draft-document-graph.js";
import {
  VbplDocumentError,
  buildVbplSnapshot,
  parseVbplPortalUrl,
} from "../../domain/vbpl-document.js";
import { extractDocumentHeaderTitle } from "../../domain/legal-source-document-title.js";
import {
  dateBasedDocumentEffectStatus,
  extractDocumentCommencement,
  UNSTATED_DOCUMENT_EFFECT_STATUS,
} from "../../domain/legal-source-document-commencement.js";

import {
  toPrismaLegalSourceDocumentCorpusRole,
  toPrismaLegalSourceDocumentIngestionState,
  toPrismaLegalSourceDocumentOrigin,
  toPrismaLegalSourceLifecycleStatus,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import {
  cleanFileName,
  detectMediaType,
  documentIdFrom,
} from "./document-media-type.js";
import { LegalDocumentGraphService } from "./legal-document-graph.service.js";
import { LegalRelationEffectsService } from "./legal-relation-effects.service.js";
import { resolveChunkReferenceContexts } from "./legal-source-chunk-references.js";
import {
  managedChunkId,
  sha256Ref,
  STRUCTURAL_CONFIG_HASH,
  structuralIndexVersion,
  structuralValidationRef,
  validateStructure,
} from "./legal-source-structure.js";
import { toDocumentView } from "./legal-source-views.js";
import {
  ImportRejectedError,
  SafeUrlFetcherService,
  type FetchedDocument,
} from "./safe-url-fetcher.service.js";

const MAX_CHUNK_CONTENT = 200_000;
const PERSISTED_CHUNK_BATCH = 500;
/** Re-applying legal-relation effects rebuilds the draft graph, which outlasts Prisma's 5 s default. */
const LONG_DRAFT_TRANSACTION = { maxWait: 10000, timeout: 120000 } as const;

type Tx = Prisma.TransactionClient;
interface LockedVersion {
  id: string;
  status: string;
  version: string;
}

interface NewDocument {
  corpusRole?: LegalSourceDocumentCorpusRole;
  versionId: string;
  actorId: string;
  correlationId: string;
  bytes: Buffer;
  fileName: string;
  declaredType: string | null;
  origin: typeof Origins.UPLOAD | typeof Origins.URL_IMPORT;
  sourceUrl: string;
  provenance: Prisma.InputJsonObject;
  title?: string;
  structureProfile: string;
  sourceEffectStatus?: string;
  effectiveDate?: string;
}

/**
 * Business purpose: Read the document provenance used to preserve reviews and track ingestion intent.
 * Business rules:
 * - Only a stored JSON object can carry legal-effect metadata or a fenced rechunk request.
 * Execution flow:
 * 1. Check the stored JSON shape and return an object.
 * Failure cases:
 * - Null and legacy non-object provenance yield an empty object.
 * Side effects:
 * - Pure read. Callers copy the object before changing it.
 */
function readDocumentProvenance(value: Prisma.JsonValue): Prisma.JsonObject {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}

/**
 * Documents of a Legal Source Version: adding (upload or URL import), the ingestion hand-off to
 * the runtime, the runtime's result, and the structural validation that makes a version
 * activatable. Original bytes are stored once, content-addressed and immutable; only a DRAFT
 * version ever changes.
 */
@Injectable()
export class LegalSourceDocumentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxRepository,
    private readonly audit: AuditWriterService,
    private readonly fetcher: SafeUrlFetcherService,
    @Optional() private readonly graphs?: LegalDocumentGraphService,
    @Optional() private readonly effects?: LegalRelationEffectsService,
  ) {}

  /**
   * Business purpose: Read publication metadata for document references in a pinned legal plan.
   * Business rules:
   * - Resolve only requested document identities inside the supplied Legal Source Version.
   * Execution flow:
   * 1. Load the matching documents and their recorded provenance.
   * 2. Return the known publication number and effective day.
   * Failure cases:
   * - A missing document is absent from the result. Unrecorded metadata remains null.
   * Side effects:
   * - Read-only. No document content, origin URL or ingestion metadata is returned.
   */
  async readDocumentFacts(legalSourceVersionId: string, documentIds: string[]) {
    const rows = await this.prisma.legalSourceDocument.findMany({
      where: { legalSourceVersionId, documentId: { in: documentIds } },
      select: { documentId: true, provenance: true, effectiveDate: true },
    });
    return new Map(
      rows.map((row) => {
        const number = readDocumentProvenance(row.provenance).documentNumber;
        return [
          row.documentId,
          {
            documentNumberRef:
              typeof number === "string" && number.trim()
                ? number.trim()
                : null,
            effectiveDate:
              row.effectiveDate?.toISOString().slice(0, 10) ?? null,
          },
        ] as const;
      }),
    );
  }

  /**
   * Business purpose: Snapshot an uploaded legal document into a draft legal-source version.
   *
   * Business rules:
   * - Sanitize the uploaded filename, preserve submitted effect/structure metadata and identify the origin as UPLOAD; shared admission enforces draft and document limits.
   *
   * Execution flow:
   * 1. Normalize filename and upload provenance.
   * 2. Delegate immutable byte storage, ingestion enqueue and audit to addDocument.
   *
   * Failure cases:
   * - Empty, oversized, unsupported, duplicate or non-draft documents are rejected by the shared admission path; no partial upload is acknowledged.
   *
   * Side effects:
   * - May persist a content-addressed blob/document and transactionally enqueue ingestion and audit through addDocument.
   */
  async addUpload(input: {
    versionId: string;
    actorId: string;
    correlationId: string;
    bytes: Buffer;
    declaredType: string | null;
    metadata: UploadLegalSourceDocumentMetadata;
  }): Promise<LegalSourceDocumentView> {
    const fileName = cleanFileName(input.metadata.fileName);
    return this.addDocument({
      versionId: input.versionId,
      actorId: input.actorId,
      correlationId: input.correlationId,
      bytes: input.bytes,
      fileName,
      declaredType: input.declaredType,
      origin: Origins.UPLOAD,
      sourceUrl: `upload://${encodeURIComponent(fileName)}`,
      provenance: {
        uploadedFileName: fileName,
        provisionStatuses: input.metadata.provisionStatuses ?? {},
      },
      corpusRole: input.metadata.corpusRole,
      title: input.metadata.title,
      structureProfile: input.metadata.structureProfile,
      sourceEffectStatus: input.metadata.sourceEffectStatus,
      effectiveDate: input.metadata.effectiveDate,
    });
  }

  /**
   * Imports one public document. The bytes are fetched once, hashed and stored as a snapshot; the
   * version never depends on the live URL again.
   */
  /**
   * Business purpose: Import a public legal document once so later use depends on pinned bytes, not the live URL.
   *
   * Business rules:
   * - Precheck draft eligibility before network fetch and recheck under the add-document transaction lock.
   * - Use SafeUrlFetcher and preserve redirect/retrieval provenance without treating the URL as immutable source content.
   * - A national legal database (VBPL) document page is imported from its gateway data instead of the page: the text
   *   becomes one fixed HTML snapshot that keeps the portal address as the document's source and VBPL's own effect
   *   status and effective date, so the library re-check recognizes it; a caller-supplied status or date wins.
   *
   * Execution flow:
   * 1. Verify draft status and fetch through the public-URL safety boundary (VBPL: the gateway JSON, then build the snapshot).
   * 2. Normalize imported metadata and persist the returned byte snapshot through addDocument.
   *
   * Failure cases:
   * - ImportRejectedError becomes importUrlRejected with 422 and its safe reason; other fetch failures propagate and draft/byte constraints remain enforced.
   *
   * Side effects:
   * - Fetches a public URL and may persist its immutable snapshot, ingestion outbox command and audit record.
   */
  async importFromUrl(input: {
    versionId: string;
    actorId: string;
    correlationId: string;
    request: ImportLegalSourceDocumentRequest;
  }): Promise<LegalSourceDocumentView> {
    await this.requireDraft(input.versionId, input.correlationId);
    const vbpl = parseVbplPortalUrl(input.request.url);
    if (vbpl) return this.importVbplDocument(input, vbpl);
    // A known publication page resolves directly to the pinned original PDF.
    // The generic fetcher retains its network and redirect safety checks.
    const official = resolveOfficialLegalDocument(input.request.url);
    let fetched: FetchedDocument;
    try {
      fetched = await this.fetcher.fetch(
        official?.downloadUrl ?? input.request.url,
      );
    } catch (error) {
      if (error instanceof ImportRejectedError) {
        throw problemException(Errors.importUrlRejected, input.correlationId, {
          status: HttpStatus.UNPROCESSABLE_ENTITY,
          meta: { reason: error.reason },
        });
      }
      throw error;
    }
    // Reject a changed or substituted original before storing any bytes.
    if (
      official &&
      identifyOfficialLegalDocument(sha256Ref(fetched.bytes)) !== official
    ) {
      throw problemException(Errors.importUrlRejected, input.correlationId, {
        status: HttpStatus.UNPROCESSABLE_ENTITY,
      });
    }
    return this.addDocument({
      versionId: input.versionId,
      actorId: input.actorId,
      correlationId: input.correlationId,
      bytes: fetched.bytes,
      fileName: cleanFileName(fetched.fileName ?? "imported-document"),
      declaredType: fetched.contentType,
      origin: Origins.URL_IMPORT,
      sourceUrl: official?.sourcePage ?? fetched.finalUrl,
      provenance: {
        requestedUrl: input.request.url,
        finalUrl: fetched.finalUrl,
        retrievedAt: fetched.retrievedAt.toISOString(),
        httpStatus: fetched.status,
        redirects: fetched.redirects,
        etag: fetched.etag,
        lastModified: fetched.lastModified,
        declaredContentType: fetched.contentType,
        provisionStatuses: input.request.provisionStatuses ?? {},
      },
      corpusRole: input.request.corpusRole,
      title: input.request.title,
      structureProfile: input.request.structureProfile,
      sourceEffectStatus: input.request.sourceEffectStatus,
      effectiveDate: input.request.effectiveDate,
    });
  }

  /**
   * Business purpose: Import a law from the national legal database without a PDF, so the library holds exactly
   * the text and effect status VBPL showed at the time of import.
   *
   * Business rules:
   * - The data comes from the VBPL gateway through the same public-URL safety boundary as any import; only that
   *   fetch may return JSON.
   * - The stored document is one fixed HTML snapshot; its source address is the portal page so duplicate detection
   *   and the library re-check find it; the provenance records the portal address, the gateway address and the
   *   retrieval time.
   * - VBPL's effect status and effective date are kept unless the caller supplied its own; a snapshot over the
   *   library's size limit fails as too large and is never cut.
   *
   * Execution flow:
   * 1. Fetch the gateway JSON and parse it.
   * 2. Build the snapshot; map a bad or empty answer to an import rejection.
   * 3. Add the snapshot as a URL-import document of the draft.
   *
   * Failure cases:
   * - A rejected fetch, invalid JSON, an unexpected shape or empty text become importUrlRejected (422) with the
   *   safe reason; size, duplicate and limit failures are the usual document errors.
   *
   * Side effects:
   * - Fetches one public URL and may persist the snapshot, its ingestion outbox command and an audit record.
   */
  private async importVbplDocument(
    input: {
      versionId: string;
      actorId: string;
      correlationId: string;
      request: ImportLegalSourceDocumentRequest;
    },
    vbpl: { gatewayId: string; gatewayUrl: string; slug: string },
  ): Promise<LegalSourceDocumentView> {
    let fetched: FetchedDocument;
    let snapshot: ReturnType<typeof buildVbplSnapshot>;
    try {
      fetched = await this.fetcher.fetch(vbpl.gatewayUrl, {
        additionalContentTypes: ["application/json"],
      });
      let body: unknown;
      try {
        body = JSON.parse(fetched.bytes.toString("utf8"));
      } catch {
        throw new VbplDocumentError(Reasons.SOURCE_RESPONSE_INVALID);
      }
      snapshot = buildVbplSnapshot(body, input.request.url);
    } catch (error) {
      const reason =
        error instanceof ImportRejectedError ||
        error instanceof VbplDocumentError
          ? error.reason
          : null;
      if (reason === null) throw error;
      throw problemException(Errors.importUrlRejected, input.correlationId, {
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        meta: { reason },
      });
    }
    return this.addDocument({
      versionId: input.versionId,
      actorId: input.actorId,
      correlationId: input.correlationId,
      bytes: Buffer.from(snapshot.html, "utf8"),
      fileName: cleanFileName(`${vbpl.slug}.html`),
      declaredType: "text/html",
      origin: Origins.URL_IMPORT,
      sourceUrl: input.request.url,
      provenance: {
        requestedUrl: input.request.url,
        finalUrl: fetched.finalUrl,
        retrievedAt: fetched.retrievedAt.toISOString(),
        httpStatus: fetched.status,
        redirects: fetched.redirects,
        etag: fetched.etag,
        lastModified: fetched.lastModified,
        declaredContentType: fetched.contentType,
        provisionStatuses: input.request.provisionStatuses ?? {},
      },
      corpusRole: input.request.corpusRole,
      title: input.request.title ?? snapshot.title,
      structureProfile: input.request.structureProfile,
      sourceEffectStatus:
        input.request.sourceEffectStatus ?? snapshot.effectStatus ?? undefined,
      effectiveDate:
        input.request.effectiveDate ?? snapshot.effectiveDate ?? undefined,
    });
  }

  /**
   * Business purpose: Start a new fenced ingestion attempt for an eligible draft legal document.
   *
   * Business rules:
   * - Lock the DRAFT version and require a document with original blob/media metadata; READY documents cannot be retried.
   * - Incrementing ingestionAttempt makes older worker results stale.
   *
   * Execution flow:
   * 1. Validate version/document eligibility under transaction lock.
   * 2. Invalidate derived graph/index/chunks and reset extraction state to PENDING.
   * 3. Enqueue the new attempt, audit the retry and return the refreshed document view.
   *
   * Failure cases:
   * - Missing document/version or immutable version rejects; documentNotRetryable returns 409 for READY or missing-source documents; transaction failure rolls back all writes.
   *
   * Side effects:
   * - Deletes stale derived data, updates ingestion attempt/state, and transactionally writes outbox and audit records.
   */
  async retry(input: {
    versionId: string;
    documentRowId: string;
    actorId: string;
    correlationId: string;
  }): Promise<LegalSourceDocumentView> {
    return this.prisma.$transaction(async (tx) => {
      const version = await this.lockDraft(
        tx,
        input.versionId,
        input.correlationId,
      );
      const document = await this.findDocument(
        tx,
        input.versionId,
        input.documentRowId,
        input.correlationId,
      );
      if (
        document.ingestionState ===
        toPrismaLegalSourceDocumentIngestionState(States.READY)
      ) {
        throw problemException(
          Errors.documentNotRetryable,
          input.correlationId,
          {
            status: HttpStatus.CONFLICT,
          },
        );
      }
      if (!document.blobSha256 || !document.mediaType) {
        throw problemException(
          Errors.documentNotRetryable,
          input.correlationId,
          {
            status: HttpStatus.CONFLICT,
          },
        );
      }
      return this.restartIngestion(
        tx,
        version,
        document,
        input,
        "LEGAL_SOURCE_DOCUMENT_RETRIED",
      );
      // Waiting on the draft version lock and clearing derived chunks can exceed Prisma's 5 s default.
    }, LONG_DRAFT_TRANSACTION);
  }

  /**
   * Business purpose: Let an Admin re-run chunking for a document that already finished ingestion, so improved extraction/chunking rules apply to the stored original without re-uploading it.
   *
   * Business rules:
   * - Only a READY document of a DRAFT version with a stored original blob and media type is eligible; non-READY documents use retry instead.
   * - Keep the original and corpus role. Replace the reviewed document date and default status only when the current attempt obtains an unambiguous or officially verified commencement.
   * - Incrementing ingestionAttempt makes any in-flight result from the previous attempt stale.
   *
   * Execution flow:
   * 1. Lock the DRAFT version and load the document under the same transaction.
   * 2. Reject documents that are not READY or lack a stored original.
   * 3. Invalidate derived chunks/index, record the new attempt's permission to refresh effect, and enqueue ingestion.
   * 4. Audit the re-chunk request and return the refreshed document view.
   *
   * Failure cases:
   * - Missing document/version or immutable version rejects; documentNotRetryable returns 409 for non-READY or missing-source documents; transaction failure rolls back all writes.
   *
   * Side effects:
   * - Deletes derived chunks and structural index, updates ingestion attempt/state, and transactionally writes outbox and LEGAL_SOURCE_DOCUMENT_RECHUNKED audit records.
   */
  async rechunk(input: {
    versionId: string;
    documentRowId: string;
    actorId: string;
    correlationId: string;
  }): Promise<LegalSourceDocumentView> {
    return this.prisma.$transaction(async (tx) => {
      const version = await this.lockDraft(
        tx,
        input.versionId,
        input.correlationId,
      );
      const document = await this.findDocument(
        tx,
        input.versionId,
        input.documentRowId,
        input.correlationId,
      );
      if (
        document.ingestionState !==
          toPrismaLegalSourceDocumentIngestionState(States.READY) ||
        !document.blobSha256 ||
        !document.mediaType
      ) {
        throw problemException(
          Errors.documentNotRetryable,
          input.correlationId,
          {
            status: HttpStatus.CONFLICT,
          },
        );
      }
      return this.restartIngestion(
        tx,
        version,
        document,
        input,
        "LEGAL_SOURCE_DOCUMENT_RECHUNKED",
        true,
      );
      // Waiting on the draft version lock and dropping derived chunks can exceed Prisma's 5 s default.
    }, LONG_DRAFT_TRANSACTION);
  }

  /**
   * Business purpose: Start a fresh fenced ingestion attempt for a document whose eligibility the caller has already decided, shared by failure retry and READY re-chunk.
   *
   * Business rules:
   * - The caller must hold the DRAFT version lock and have verified the document is eligible for its own use case.
   * - Derived structure is never reused across attempts; the new attempt number fences out older worker results.
   * - Only explicit rechunk refreshes date and effect. A retry of that same unfinished attempt carries its intent forward.
   *
   * Execution flow:
   * 1. Drop the version's structural index and the document's chunks.
   * 2. Reset the document to PENDING with the next attempt and cleared extraction/failure data.
   * 3. Enqueue ingestion and write the use-case-specific audit event.
   * 4. Return the refreshed document view.
   *
   * Failure cases:
   * - Any write failure propagates and rolls back the caller's transaction, leaving the previous chunks intact.
   *
   * Side effects:
   * - Deletes derived chunks/index, updates the document row, and writes outbox and audit records in the caller's transaction.
   */
  private async restartIngestion(
    tx: Tx,
    version: LockedVersion,
    document: Prisma.LegalSourceDocumentGetPayload<object>,
    input: { actorId: string; correlationId: string },
    auditEventType: string,
    refreshEffect = false,
  ): Promise<LegalSourceDocumentView> {
    const attempt = document.ingestionAttempt + 1;
    const provenance = readDocumentProvenance(document.provenance);
    // Bind overwrite permission to the next attempt before enqueueing the worker.
    const refreshOnResult =
      refreshEffect ||
      provenance.rechunkEffectAttempt === document.ingestionAttempt;
    await this.dropStructuralIndex(tx, version);
    await tx.legalDocumentChunk.deleteMany({
      where: { legalSourceDocumentId: document.id },
    });
    await tx.legalSourceDocument.update({
      where: { id: document.id },
      data: {
        ingestionState: toPrismaLegalSourceDocumentIngestionState(
          States.PENDING,
        ),
        ingestionFailureCode: null,
        ingestionAttempt: attempt,
        extraction: Prisma.DbNull,
        ingestedAt: null,
        ...(refreshOnResult
          ? { provenance: { ...provenance, rechunkEffectAttempt: attempt } }
          : {}),
      },
    });
    await this.enqueueIngestion(tx, {
      version,
      document,
      attempt,
      actorId: input.actorId,
      correlationId: input.correlationId,
    });
    await this.record(tx, auditEventType, input, version.id, {
      documentRowId: document.id,
      documentId: document.documentId,
      attempt,
      ...(refreshOnResult ? { refreshEffect: true } : {}),
    });
    return this.view(tx, document.id, true);
  }

  /**
   * Business purpose: Remove a document and its now-invalid derived authority from a draft legal-source version.
   *
   * Business rules:
   * - Require a locked DRAFT version and a document belonging to it; original blobs are removed only when no document references them.
   *
   * Execution flow:
   * 1. Lock and locate the draft document.
   * 2. Drop derived structural authority, delete the document and collect an orphan blob.
   * 3. Record the removal audit in the same transaction.
   *
   * Failure cases:
   * - Missing or immutable version/document rejects; transaction failure prevents partial durable removal.
   *
   * Side effects:
   * - Deletes the draft document/derived graph/index, may remove an unreferenced blob, and writes audit evidence.
   */
  async remove(input: {
    versionId: string;
    documentRowId: string;
    actorId: string;
    correlationId: string;
  }): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const version = await this.lockDraft(
        tx,
        input.versionId,
        input.correlationId,
      );
      const document = await this.findDocument(
        tx,
        input.versionId,
        input.documentRowId,
        input.correlationId,
      );
      await this.dropStructuralIndex(tx, version);
      await tx.legalSourceDocument.delete({ where: { id: document.id } });
      // A repeal whose acting document is gone must stop acting; its targets return to their recorded status.
      await this.applyRelationEffects(tx, version.id);
      await this.deleteOrphanBlobs(tx, document.blobSha256);
      await this.record(
        tx,
        "LEGAL_SOURCE_DOCUMENT_REMOVED",
        input,
        version.id,
        {
          documentRowId: document.id,
          documentId: document.documentId,
          sourceSha256: document.sourceSha256,
        },
      );
    }, LONG_DRAFT_TRANSACTION);
  }

  /**
   * Business purpose: Change whether a draft legal document contributes primary review or reference-only context without altering pinned Preparation denominators.
   *
   * Business rules:
   * - Require a locked DRAFT version; any existing Preparation run, including diagnostics, blocks corpus-role changes.
   * - Return the current view without mutation when the eligible document already has the requested role.
   *
   * Execution flow:
   * 1. Lock the version and reject pinned Preparation use.
   * 2. Locate the document and compare its mapped role.
   * 3. Persist a changed role, discard derived graphs and audit the update.
   *
   * Failure cases:
   * - A version in use returns versionInUse 409; missing/immutable targets reject; transaction failures roll back role and derived-graph writes.
   *
   * Side effects:
   * - May update document corpus role, discard draft graph materializations and write audit evidence; no source bytes change.
   */
  async updateCorpusRole(input: {
    versionId: string;
    documentRowId: string;
    actorId: string;
    correlationId: string;
    request: UpdateLegalSourceDocumentCorpusRole;
  }): Promise<LegalSourceDocumentView> {
    return this.prisma.$transaction(
      async (tx) => {
        const version = await this.lockDraft(
          tx,
          input.versionId,
          input.correlationId,
        );
        // A diagnostic can pin a DRAFT; changing its denominator would invalidate the persisted frontier.
        if (
          await tx.ruleSetPreparationRun.count({
            where: { legalSourceVersionId: version.id },
          })
        )
          throw problemException(Errors.versionInUse, input.correlationId, {
            status: HttpStatus.CONFLICT,
          });
        const document = await this.findDocument(
          tx,
          version.id,
          input.documentRowId,
          input.correlationId,
        );
        const role = toPrismaLegalSourceDocumentCorpusRole(
          input.request.corpusRole,
        );
        if (document.corpusRole === role)
          return this.view(tx, document.id, true);
        await tx.legalSourceDocument.update({
          where: { id: document.id },
          data: { corpusRole: role },
        });
        await this.applyRelationEffects(tx, version.id);
        await discardDraftDocumentGraphs(tx, version.id);
        await this.record(
          tx,
          LEGAL_SOURCE_EVENT_TYPES.documentCorpusRoleUpdated,
          input,
          version.id,
          {
            documentRowId: document.id,
            documentId: document.documentId,
            corpusRole: input.request.corpusRole,
          },
        );
        return this.view(tx, document.id, true);
        // Discarding a full draft materialization (thousands of nodes) outlasts Prisma's 5 s default.
      },
      { maxWait: 10000, timeout: 120000 },
    );
  }

  /**
   * Business purpose: Record declared legal-effect metadata for a READY document in a draft source version.
   *
   * Business rules:
   * - Require a locked DRAFT version and READY document; provision overrides must cite existing chunk locators.
   * - Stored metadata is a declaration, not an independent legal-effect determination.
   * - A verified original commencement date cannot be replaced by a conflicting administrator declaration.
   *
   * Execution flow:
   * 1. Validate target document and override locators.
   * 2. Apply the document default effect to all chunks, then grouped provision overrides, then confirmed legal-relation effects.
   * 3. Update provenance and any reviewed date, invalidate derived graphs, rebuild structural index and audit the change.
   *
   * Failure cases:
   * - Missing/non-READY document returns 404, immutable version conflicts, unknown override locator returns ingestionResultInvalid 422; transaction failure rolls back the metadata changes.
   *
   * Side effects:
   * - Updates document/chunk effect provenance, replaces derived authority and writes an audit record in one transaction.
   */
  async updateEffect(input: {
    versionId: string;
    documentRowId: string;
    actorId: string;
    correlationId: string;
    request: UpdateLegalSourceDocumentEffect;
  }): Promise<LegalSourceDocumentView> {
    return this.prisma.$transaction(async (tx) => {
      const version = await this.lockDraft(
        tx,
        input.versionId,
        input.correlationId,
      );
      const document = await tx.legalSourceDocument.findFirst({
        where: {
          id: input.documentRowId,
          legalSourceVersionId: version.id,
          ingestionState: toPrismaLegalSourceDocumentIngestionState(
            States.READY,
          ),
        },
        include: { chunks: { select: { locator: true } } },
      });
      if (!document) {
        throw problemException(Errors.documentNotFound, input.correlationId, {
          status: HttpStatus.NOT_FOUND,
        });
      }
      // Keep statutory commencement separate from current/provision effect overrides.
      const publication = verifiedOfficialPublicationMetadata(
        document.blobSha256 ?? "",
      );
      if (
        publication &&
        input.request.effectiveDate !== undefined &&
        input.request.effectiveDate !== publication.effectiveDate
      ) {
        throw problemException(
          Errors.ingestionResultInvalid,
          input.correlationId,
          {
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            meta: { reason: "OFFICIAL_COMMENCEMENT_DATE_MISMATCH" },
          },
        );
      }
      const locators = new Set(document.chunks.map((chunk) => chunk.locator));
      if (
        Object.keys(input.request.provisionStatuses).some(
          (locator) => !locators.has(locator),
        )
      ) {
        throw problemException(
          Errors.ingestionResultInvalid,
          input.correlationId,
          {
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            meta: { reason: "STATUS_LOCATOR_NOT_FOUND" },
          },
        );
      }

      await tx.legalDocumentChunk.updateMany({
        where: { legalSourceDocumentId: document.id },
        // The document default is a base status: it clears any recorded override and relation effect.
        data: {
          legalEffectStatus: input.request.status,
          legalStatusSourceRef: input.request.sourceRef ?? null,
          recordedLegalEffectStatus: null,
          legalEffectRelationId: null,
          recordedLegalStatusSourceRef: null,
        },
      });
      const overrideGroups = new Map<
        string,
        {
          status: LegalEffectStatus;
          sourceRef: string | null;
          locators: string[];
        }
      >();
      for (const [locator, entry] of Object.entries(
        input.request.provisionStatuses,
      )) {
        const status = entry.status;
        const sourceRef = entry.sourceRef ?? null;
        const key = JSON.stringify([status, sourceRef]);
        const group = overrideGroups.get(key) ?? {
          status,
          sourceRef,
          locators: [],
        };
        group.locators.push(locator);
        overrideGroups.set(key, group);
      }
      for (const group of overrideGroups.values()) {
        await tx.legalDocumentChunk.updateMany({
          where: {
            legalSourceDocumentId: document.id,
            locator: { in: group.locators },
          },
          // A provision override is an administrator's explicit ruling: it is recorded so relations never override it.
          data: {
            legalEffectStatus: group.status,
            legalStatusSourceRef: group.sourceRef,
            recordedLegalEffectStatus: group.status,
            legalEffectRelationId: null,
            recordedLegalStatusSourceRef: null,
          },
        });
      }
      const previous = readDocumentProvenance(document.provenance);
      // An explicit date decision (including clearing the date) supersedes automated evidence.
      // Status-only edits retain the evidence explaining a previously extracted date.
      const reviewedProvenance = { ...previous };
      if (input.request.effectiveDate !== undefined) {
        delete reviewedProvenance.extractedCommencement;
      }
      await tx.legalSourceDocument.update({
        where: { id: document.id },
        data: {
          sourceEffectStatus: input.request.status,
          ...(input.request.effectiveDate !== undefined
            ? {
                effectiveDate: input.request.effectiveDate
                  ? new Date(`${input.request.effectiveDate}T00:00:00.000Z`)
                  : null,
              }
            : {}),
          provenance: {
            ...reviewedProvenance,
            provisionStatuses: input.request.provisionStatuses,
            legalEffectMetadata: {
              status: input.request.status,
              sourceRef: input.request.sourceRef ?? null,
            },
          },
        },
      });
      // Re-apply confirmed relation effects on top of the new base statuses and the new effective date.
      await this.applyRelationEffects(tx, version.id);
      await discardDraftDocumentGraphs(tx, version.id);
      await this.ensureStructuralIndex(tx, version);
      await this.record(
        tx,
        LEGAL_SOURCE_EVENT_TYPES.documentEffectUpdated,
        input,
        version.id,
        {
          documentRowId: document.id,
          documentId: document.documentId,
          status: input.request.status,
          statusOverrideCount: Object.keys(input.request.provisionStatuses)
            .length,
        },
      );
      return this.view(tx, document.id, true);
    }, LONG_DRAFT_TRANSACTION);
  }

  /**
   * Business purpose: Download the stored original bytes of a legal document within the supplied version/active scope.
   *
   * Business rules:
   * - Require matching scope, a stored blob and media type; use the blob's immutable hash and original filename where available.
   *
   * Execution flow:
   * 1. Find the document and blob under scope filters.
   * 2. Return copied bytes with media type, filename and hash.
   *
   * Failure cases:
   * - Missing/out-of-scope document, absent blob or absent media type returns documentNotFound 404.
   *
   * Side effects:
   * - Read-only database access; never refetches or changes the original source.
   */
  async readOriginal(
    documentRowId: string,
    scope: { versionId?: string; activeOnly?: boolean },
    correlationId: string,
  ): Promise<{
    bytes: Buffer;
    mediaType: string;
    fileName: string;
    sha256: string;
  }> {
    const document = await this.prisma.legalSourceDocument.findFirst({
      where: {
        id: documentRowId,
        ...(scope.versionId ? { legalSourceVersionId: scope.versionId } : {}),
        ...(scope.activeOnly
          ? {
              legalSourceVersion: {
                status: toPrismaLegalSourceLifecycleStatus(Lifecycle.active),
              },
            }
          : {}),
      },
      include: { blob: true },
    });
    if (!document?.blob || !document.mediaType) {
      throw problemException(Errors.documentNotFound, correlationId, {
        status: HttpStatus.NOT_FOUND,
      });
    }
    return {
      bytes: Buffer.from(document.blob.bytes),
      mediaType: document.mediaType,
      fileName: document.originalFileName ?? `${document.documentId}`,
      sha256: document.blob.sha256,
    };
  }

  /**
   * Business purpose: Return a paginated view of persisted legal-document chunks within the caller's selected source scope, supporting optional full-document search across provisions.
   *
   * Business rules:
   * - Apply supplied version and active-only filters before exposing chunks; preserve page and chunk-hash/effect provenance.
   * - When `query.search` is provided, filter across all ordered chunks of the authorized document using `matchesLegalChunkSearch` before applying pagination so provisions outside page 1 remain discoverable.
   * - Reference previews use the deployed parser and graph revisions within the same source version.
   *
   * Execution flow:
   * 1. Find the scoped document or reject it.
   * 2. If `query.search` is supplied, evaluate matching chunks across the entire document and load the requested slice; otherwise count and paginate directly via Prisma.
   * 3. Load or materialize the current derived graph for a nonempty page and resolve reference previews.
   * 4. Return the chunk content, provenance and requested pagination.
   *
   * Failure cases:
   * - A missing/out-of-scope document returns documentNotFound 404; query failures propagate rather than return a successful empty document.
   * - If on-demand graph construction fails, return the requested page without reference previews.
   *
   * Side effects:
   * - May persist a derived graph for the selected version. Stored chunks and source lifecycle data stay intact.
   */
  async listChunks(input: {
    documentRowId: string;
    versionId?: string;
    activeOnly?: boolean;
    query: LegalSourceChunkQuery;
    correlationId: string;
  }): Promise<LegalSourceChunkPage> {
    const document = await this.prisma.legalSourceDocument.findFirst({
      where: {
        id: input.documentRowId,
        ...(input.versionId ? { legalSourceVersionId: input.versionId } : {}),
        ...(input.activeOnly
          ? {
              legalSourceVersion: {
                status: toPrismaLegalSourceLifecycleStatus(Lifecycle.active),
              },
            }
          : {}),
      },
      select: { id: true, legalSourceVersionId: true },
    });
    if (!document) {
      throw problemException(Errors.documentNotFound, input.correlationId, {
        status: HttpStatus.NOT_FOUND,
      });
    }
    // Keep the exact locator constrained to the document that passed the version and access guards.
    const where = {
      legalSourceDocumentId: document.id,
      ...(input.query.locator ? { locator: input.query.locator } : {}),
    };
    const skip = (input.query.page - 1) * input.query.pageSize;
    const searchTerm = input.query.search?.trim();

    let total: number;
    let rows: Awaited<
      ReturnType<typeof this.prisma.legalDocumentChunk.findMany>
    >;
    if (searchTerm) {
      // Why: Searching provisions in the reader must inspect the whole document (not only page 1),
      // including canonical/human Vietnamese locators ("Điều 27, Khoản 1") and hierarchy metadata.
      // How: Load ordered lightweight fields for the already-authorized document, match via the shared
      // contract helper, paginate matching IDs, then load full chunk rows for that slice only.
      const candidates = await this.prisma.legalDocumentChunk.findMany({
        where,
        orderBy: [{ pageStart: "asc" }, { id: "asc" }],
        select: { id: true, locator: true, content: true, hierarchy: true },
      });
      const matchedIds = candidates
        .filter((candidate) => matchesLegalChunkSearch(candidate, searchTerm))
        .map((candidate) => candidate.id);
      total = matchedIds.length;
      const pageIds = matchedIds.slice(skip, skip + input.query.pageSize);
      if (pageIds.length === 0) {
        rows = [];
      } else {
        const fetched = await this.prisma.legalDocumentChunk.findMany({
          where: { id: { in: pageIds } },
          orderBy: [{ pageStart: "asc" }, { id: "asc" }],
        });
        const positionById = new Map(
          pageIds.map((id, index) => [id, index] as const),
        );
        rows = [...fetched].sort(
          (left, right) =>
            (positionById.get(left.id) ?? 0) -
            (positionById.get(right.id) ?? 0),
        );
      }
    } else {
      [total, rows] = await Promise.all([
        this.prisma.legalDocumentChunk.count({ where }),
        this.prisma.legalDocumentChunk.findMany({
          where,
          orderBy: [{ pageStart: "asc" }, { id: "asc" }],
          skip,
          take: input.query.pageSize,
        }),
      ]);
    }

    // An older graph can outlive a deployment. Use current revisions so saved
    // chunks receive the updated links through the existing on-demand rebuild.
    const chunkIds = rows.map((row) => row.id);
    let graph =
      chunkIds.length > 0 &&
      typeof this.prisma.legalDocumentMaterialization?.findFirst === "function"
        ? await this.prisma.legalDocumentMaterialization.findFirst({
            where: {
              legalSourceVersionId: document.legalSourceVersionId,
              parserRevision: LEGAL_DOCUMENT_GRAPH.parserRevision,
              materializationRevision:
                LEGAL_DOCUMENT_GRAPH.materializationRevision,
            },
            orderBy: { createdAt: "desc" },
            select: { id: true },
          })
        : null;
    if (!graph && chunkIds.length > 0 && this.graphs) {
      const materialized = await this.graphs
        .materialize(document.legalSourceVersionId)
        .catch(() => null);
      if (materialized) graph = { id: materialized.materializationId };
    }
    const referenceContexts =
      graph &&
      typeof this.prisma.legalDocumentChunkNode?.findMany === "function" &&
      typeof this.prisma.legalDocumentReference?.findMany === "function" &&
      typeof this.prisma.legalDocumentNode?.findMany === "function"
        ? await (async () => {
            const scope = {
              materializationId: graph.id,
              legalSourceVersionId: document.legalSourceVersionId,
            };
            const [chunkMappings, references, nodes] = await Promise.all([
              this.prisma.legalDocumentChunkNode.findMany({
                where: { ...scope, chunkId: { in: chunkIds } },
                select: { chunkId: true, legalDocumentNodeId: true },
              }),
              this.prisma.legalDocumentReference.findMany({
                where: scope,
                select: {
                  referenceId: true,
                  text: true,
                  charStart: true,
                  fromNodeId: true,
                  toNodeId: true,
                  resolutionState: true,
                },
              }),
              this.prisma.legalDocumentNode.findMany({
                where: scope,
                select: {
                  nodeId: true,
                  documentId: true,
                  nodeType: true,
                  parentNodeId: true,
                  ordinal: true,
                  structuralPath: true,
                  title: true,
                  content: true,
                },
              }),
            ]);
            return resolveChunkReferenceContexts({
              chunkIds,
              chunkMappings,
              references,
              nodes,
            });
          })()
        : (new Map() as ReturnType<typeof resolveChunkReferenceContexts>);

    return {
      items: rows.map((row) => {
        const refs = referenceContexts.get(row.id);
        return {
          id: row.id,
          locator: row.locator,
          content: row.content,
          contentSha256: row.contentSha256,
          hierarchy: (row.hierarchy ?? {}) as Record<string, unknown>,
          legalEffectStatus: row.legalEffectStatus,
          legalStatusSourceRef: row.legalStatusSourceRef,
          pageStart: row.pageStart,
          pageEnd: row.pageEnd,
          ...(refs?.length ? { referenceContext: refs } : {}),
        };
      }),
      total,
      page: input.query.page,
      pageSize: input.query.pageSize,
    };
  }

  /** Runtime picks up a document: returns what to extract and marks the attempt as running. */
  /**
   * Business purpose: Provide the worker the exact stored bytes for the current draft document ingestion attempt.
   *
   * Business rules:
   * - Require a stored blob and media type, a DRAFT version and matching attempt; only PENDING transitions to PROCESSING.
   *
   * Execution flow:
   * 1. Load the document/blob and lock its version.
   * 2. Verify attempt/version eligibility and advance pending work to PROCESSING.
   * 3. Return original bytes, media type, structure profile and blob hash.
   *
   * Failure cases:
   * - Missing source returns documentNotFound 404; immutable version or stale attempt returns documentNotRetryable 409; transaction failures roll back the state change.
   *
   * Side effects:
   * - May update ingestion state to PROCESSING; returns stored immutable bytes without fetching the source URL.
   */
  async beginIngestion(input: {
    documentRowId: string;
    attempt: number;
    correlationId: string;
  }): Promise<{
    bytes: Buffer;
    mediaType: string;
    structureProfile: string;
    sha256: string;
  }> {
    return this.prisma.$transaction(
      async (tx) => {
        // Why: Only version identity, media type, and blob existence are needed to acquire the version lock;
        // fetching blob.bytes before the lock wastes transaction time and transfers multi-MB binaries twice.
        // How: Select only lightweight metadata pre-lock and load blob.bytes once after the lock succeeds.
        // Invariant: Eligibility and returned original bytes still come solely from the post-lock reload.
        const initialDocument = await tx.legalSourceDocument.findUnique({
          where: { id: input.documentRowId },
          select: {
            legalSourceVersionId: true,
            mediaType: true,
            blob: { select: { sha256: true } },
          },
        });
        if (!initialDocument?.blob || !initialDocument.mediaType) {
          throw problemException(Errors.documentNotFound, input.correlationId, {
            status: HttpStatus.NOT_FOUND,
          });
        }
        const version = await this.lockVersion(
          tx,
          initialDocument.legalSourceVersionId,
          input.correlationId,
        );
        // Why: A retry can replace the ingestion attempt while this worker waits for the version lock.
        // How: Reload the document after locking and use only that row for eligibility and returned bytes.
        // Invariant: A stale attempt cannot start processing or read the newer attempt's source payload.
        const document = await tx.legalSourceDocument.findUnique({
          where: { id: input.documentRowId },
          include: { blob: true },
        });
        if (!document?.blob || !document.mediaType) {
          throw problemException(Errors.documentNotFound, input.correlationId, {
            status: HttpStatus.NOT_FOUND,
          });
        }
        if (
          version.status !== Lifecycle.draft ||
          document.legalSourceVersionId !== version.id ||
          document.ingestionAttempt !== input.attempt
        ) {
          throw problemException(
            Errors.documentNotRetryable,
            input.correlationId,
            {
              status: HttpStatus.CONFLICT,
            },
          );
        }
        if (
          document.ingestionState ===
          toPrismaLegalSourceDocumentIngestionState(States.PENDING)
        ) {
          await tx.legalSourceDocument.update({
            where: { id: document.id },
            data: {
              ingestionState: toPrismaLegalSourceDocumentIngestionState(
                States.PROCESSING,
              ),
            },
          });
        }
        return {
          bytes: Buffer.from(document.blob.bytes),
          mediaType: document.mediaType,
          structureProfile:
            document.structureProfile ?? LEGAL_SOURCE_STRUCTURE_PROFILES.AUTO,
          sha256: document.blob.sha256,
        };
      },
      // Waiting on the draft version lock and transferring stored original bytes can exceed Prisma's 5 s default.
      LONG_DRAFT_TRANSACTION,
    );
  }

  /**
   * Stores what the runtime produced. A result for a stale attempt or a frozen version is
   * ignored, so a slow or duplicated delivery can never overwrite a newer outcome.
   */
  /**
   * Business purpose: Apply a current worker extraction result while preserving original-source and chunk integrity.
   *
   * Business rules:
   * - Ignore stale attempts, non-draft versions and already READY documents; failed outcomes cannot become successful extraction.
   * - Accepted pages/chunks require matching hashes, unique locators, bounded content and valid status-override locators.
   * - Initial ingestion fills an unreviewed missing date. Any ingestion of an unreviewed document that has a start date (extracted or already stored) defaults its chunks to FUTURE or EFFECTIVE by that date instead of UNKNOWN, citing the commencement evidence or the stored date. A fenced rechunk may replace a reviewed default with an unambiguous or officially verified date and recalculate the chunk default, preserving provision overrides.
   * - A usable official heading replaces a file-name title or a legacy masthead in an accepted extraction.
   *
   * Execution flow:
   * 1. Lock and recheck document/attempt eligibility.
   * 2. Persist failure state or validate extracted text and all chunks before replacing derived data.
   * 3. Resolve any authorized date and effect refresh, write chunks in bounded batches, and save commencement evidence with READY before applying confirmed relations and rebuilding the index.
   *
   * Failure cases:
   * - Missing document returns 404; invalid text/chunk hash, duplicate locator, oversized/NUL content or unknown status locator returns ingestionResultInvalid 422; transaction errors roll back writes.
   *
   * Side effects:
   * - Updates ingestion state, extraction and eligible titles, replaces chunks and draft graph/index authority; stale callbacks return applied:false without those mutations.
   */
  async recordIngestionResult(input: {
    documentRowId: string;
    result: LegalSourceIngestionResult;
    correlationId: string;
  }): Promise<{ applied: boolean; state: string }> {
    const outcome = await this.prisma.$transaction(async (tx) => {
      const found = await tx.legalSourceDocument.findUnique({
        where: { id: input.documentRowId },
      });
      if (!found) {
        throw problemException(Errors.documentNotFound, input.correlationId, {
          status: HttpStatus.NOT_FOUND,
        });
      }
      const version = await this.lockVersion(
        tx,
        found.legalSourceVersionId,
        input.correlationId,
      );
      const document = await tx.legalSourceDocument.findUniqueOrThrow({
        where: { id: found.id },
      });
      if (
        version.status !== Lifecycle.draft ||
        document.ingestionAttempt !== input.result.attempt ||
        document.ingestionState ===
          toPrismaLegalSourceDocumentIngestionState(States.READY)
      ) {
        return { applied: false, state: document.ingestionState };
      }

      if (input.result.outcome === LEGAL_SOURCE_INGESTION_OUTCOMES.FAILED) {
        await tx.legalSourceDocument.update({
          where: { id: document.id },
          data: {
            ingestionState: toPrismaLegalSourceDocumentIngestionState(
              States.FAILED,
            ),
            ingestionFailureCode: input.result.failureCode,
          },
        });
        await this.dropStructuralIndex(tx, version);
        return { applied: true, state: States.FAILED };
      }

      const chunks = input.result.chunks;
      const pages = input.result.extraction.pages;
      if (
        pages &&
        (pages.some((page) => page.includes("\u0000")) ||
          sha256Ref(pages.join("\n")) !== input.result.extraction.textSha256)
      ) {
        throw problemException(
          Errors.ingestionResultInvalid,
          input.correlationId,
          {
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            meta: { reason: "EXTRACTED_TEXT_HASH_MISMATCH" },
          },
        );
      }
      const locators = new Set<string>();
      for (const chunk of chunks) {
        const unique = !locators.has(chunk.locator);
        locators.add(chunk.locator);
        if (
          !unique ||
          chunk.content.length > MAX_CHUNK_CONTENT ||
          chunk.content.includes("\u0000") ||
          sha256Ref(chunk.content) !== chunk.contentSha256
        ) {
          throw problemException(
            Errors.ingestionResultInvalid,
            input.correlationId,
            {
              status: HttpStatus.UNPROCESSABLE_ENTITY,
              meta: { reason: unique ? "CHUNK_INVALID" : "DUPLICATE_LOCATOR" },
            },
          );
        }
      }
      const nextProvenance = { ...readDocumentProvenance(document.provenance) };
      const provenance = nextProvenance as {
        rechunkEffectAttempt?: number;
        extractedCommencement?: { date: string };
        legalEffectMetadata?: {
          status?: LegalEffectStatus;
          sourceRef?: string | null;
        };
        provisionStatuses?: Record<
          string,
          { status: LegalEffectStatus; sourceRef?: string }
        >;
      };
      const provisionStatuses = provenance.provisionStatuses ?? {};
      if (
        Object.keys(provisionStatuses).some((locator) => !locators.has(locator))
      ) {
        throw problemException(
          Errors.ingestionResultInvalid,
          input.correlationId,
          {
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            meta: { reason: "STATUS_LOCATOR_NOT_FOUND" },
          },
        );
      }

      // A caller's rechunk permission applies only to the accepted attempt. The
      // old decision stays in force unless a usable date is actually obtained.
      const refreshEffect =
        provenance.rechunkEffectAttempt === input.result.attempt;
      const official = verifiedOfficialPublicationMetadata(
        document.blobSha256 ?? "",
      );
      const candidate =
        pages &&
        !input.result.extraction.gaps?.length &&
        !official &&
        (refreshEffect ||
          (!provenance.legalEffectMetadata &&
            (!document.effectiveDate ||
              Boolean(provenance.extractedCommencement))))
          ? extractDocumentCommencement(pages, chunks)
          : undefined;
      const commencement =
        candidate &&
        (refreshEffect ||
          !document.effectiveDate ||
          document.effectiveDate.toISOString().slice(0, 10) === candidate.date)
          ? candidate
          : undefined;
      // Older pending uploads may predate the verified publication. Fill a
      // missing date without replacing a review outside its fenced refresh.
      const verifiedDate =
        refreshEffect ||
        (!document.effectiveDate && !provenance.legalEffectMetadata)
          ? official?.effectiveDate
          : undefined;
      const date = verifiedDate ?? commencement?.date;
      const extractedEffectiveDate = date
        ? new Date(`${date}T00:00:00.000Z`)
        : undefined;
      // A document that already carries a start date, but no administrator decision, still gets a
      // date-based default on first ingestion instead of remaining UNKNOWN.
      const storedEffectiveDate =
        !extractedEffectiveDate && !provenance.legalEffectMetadata
          ? (document.effectiveDate ?? undefined)
          : undefined;
      const effectiveDate = extractedEffectiveDate ?? storedEffectiveDate;
      const ingestedAt = new Date();
      const refreshedStatus = effectiveDate
        ? dateBasedDocumentEffectStatus(effectiveDate, ingestedAt)
        : undefined;
      const defaultEffectStatus =
        refreshedStatus ??
        provenance.legalEffectMetadata?.status ??
        LEGAL_SOURCE_CHUNK_STATUSES.UNKNOWN;
      const defaultEffectSourceRef = refreshedStatus
        ? commencement
          ? [commencement.excerpt, commencement.signingDateSource?.excerpt]
              .filter(Boolean)
              .join(" ")
          : (official?.sourcePage ??
            identifyOfficialLegalDocument(document.blobSha256 ?? "")
              ?.sourcePage ??
            // Non-UNKNOWN chunk status must cite its provenance for rule-set integrity validation.
            (storedEffectiveDate
              ? `legal-source-document-effective-date:${storedEffectiveDate.toISOString().slice(0, 10)}`
              : null))
        : (provenance.legalEffectMetadata?.sourceRef ?? null);

      // Consume the intent on success, even if the file had no usable date.
      // Retaining a separate extracted citation lets the document view advance
      // from FUTURE at midnight without turning the default into a manual review.
      if (refreshEffect) delete nextProvenance.rechunkEffectAttempt;
      if (refreshedStatus && refreshEffect) {
        delete nextProvenance.legalEffectMetadata;
        delete nextProvenance.extractedCommencement;
      }
      if (commencement) nextProvenance.extractedCommencement = commencement;
      // Keep the original scanned text and the independent publication citation separate.
      if (verifiedDate && official)
        nextProvenance.verifiedPublicationMetadata = official;

      await discardDraftDocumentGraphs(tx, version.id);
      await tx.legalDocumentChunk.deleteMany({
        where: { legalSourceDocumentId: document.id },
      });
      for (
        let start = 0;
        start < chunks.length;
        start += PERSISTED_CHUNK_BATCH
      ) {
        await tx.legalDocumentChunk.createMany({
          data: chunks
            .slice(start, start + PERSISTED_CHUNK_BATCH)
            .map((chunk) => {
              // A locator-level review must remain explicit when relations are rebuilt.
              const override = Object.hasOwn(provisionStatuses, chunk.locator)
                ? provisionStatuses[chunk.locator]
                : undefined;
              return {
                id: managedChunkId(
                  version.id,
                  document.documentId,
                  chunk.locator,
                ),
                legalSourceVersionId: version.id,
                legalSourceDocumentId: document.id,
                documentId: document.documentId,
                locator: chunk.locator,
                content: chunk.content,
                contentSha256: chunk.contentSha256,
                hierarchy: chunk.hierarchy as Prisma.InputJsonObject,
                legalStatus: "UNKNOWN",
                legalEffectStatus: override?.status ?? defaultEffectStatus,
                recordedLegalEffectStatus: override?.status ?? null,
                legalStatusSourceRef: override
                  ? (override.sourceRef ?? null)
                  : defaultEffectSourceRef,
                pageStart: chunk.pageStart,
                pageEnd: chunk.pageEnd,
              };
            }),
        });
      }
      const extractedTitle = extractDocumentHeaderTitle(
        document.title,
        (input.result.extraction as { pages?: unknown }).pages,
      );
      await tx.legalSourceDocument.update({
        where: { id: document.id },
        data: {
          ingestionState: toPrismaLegalSourceDocumentIngestionState(
            States.READY,
          ),
          ingestionFailureCode: null,
          ingestedAt,
          structureProfile: input.result.extraction.structureProfile,
          extraction: input.result.extraction,
          // Commit the date and its citation together before relation effects and index rebuild.
          ...(effectiveDate ? { effectiveDate } : {}),
          ...(refreshEffect || commencement || verifiedDate
            ? { provenance: nextProvenance }
            : {}),
          ...(refreshedStatus && extractedEffectiveDate
            ? { sourceEffectStatus: UNSTATED_DOCUMENT_EFFECT_STATUS }
            : {}),
          // Persist the extracted header title once during ingestion so UI queries read it directly from DB.
          ...(extractedTitle !== document.title
            ? { title: extractedTitle }
            : {}),
        },
      });
      // New chunks arrive with base statuses; confirmed relation effects are re-applied before the index is rebuilt.
      await this.applyRelationEffects(tx, version.id);
      await this.ensureStructuralIndex(tx, version);
      return { applied: true, state: States.READY, versionId: version.id };
    }, LONG_DRAFT_TRANSACTION);
    // Eagerly rebuild the draft version graph in the background once ingestion commits so
    // chunk inspection and missing-document banners respond immediately without blocking GET requests.
    if (
      outcome.applied &&
      outcome.state === States.READY &&
      "versionId" in outcome &&
      typeof outcome.versionId === "string" &&
      this.graphs
    ) {
      void this.graphs.materialize(outcome.versionId).catch(() => null);
    }
    return { applied: outcome.applied, state: outcome.state };
  }

  /**
   * Validates a version and records the result as its retrieval index. Idempotent: an unchanged
   * content hash keeps the existing row; changed content replaces it. Returns null when a document
   * is not READY or validation fails (the version then has no valid index).
   */
  /**
   * Business purpose: Publish a structural retrieval index only when the version's complete document collection is READY and structurally valid.
   *
   * Business rules:
   * - Empty collections or any non-READY document cannot retain the structural index; structural validation does not establish semantic legal compliance.
   *
   * Execution flow:
   * 1. Read all version documents and chunks and remove stale index records.
   * 2. Validate the complete structure when all documents are READY.
   * 3. Persist VALID index provenance and return its manifest/hash, or return null when ineligible/invalid.
   *
   * Failure cases:
   * - Incomplete or structurally invalid collections return null after invalidating stale index records; database/validation exceptions propagate to the transaction.
   *
   * Side effects:
   * - Replaces derived structural retrieval-index records with canonical content/config hashes and validation time when eligible.
   */
  async ensureStructuralIndex(
    tx: Tx,
    version: LockedVersion,
  ): Promise<{ validationRef: string; contentHash: string } | null> {
    const documents = await tx.legalSourceDocument.findMany({
      where: { legalSourceVersionId: version.id },
      include: { chunks: true },
    });
    const indexVersion = structuralIndexVersion(version.version);
    if (
      documents.length === 0 ||
      documents.some(
        (document) =>
          document.ingestionState !==
          toPrismaLegalSourceDocumentIngestionState(States.READY),
      )
    ) {
      await tx.legalRetrievalIndex.deleteMany({
        where: { version: indexVersion },
      });
      return null;
    }
    const validation = validateStructure(
      documents.map((document) => ({
        documentId: document.documentId,
        chunks: document.chunks,
      })),
    );
    await tx.legalRetrievalIndex.deleteMany({
      where: { version: indexVersion },
    });
    if (!validation.valid) return null;
    const validationRef = structuralValidationRef(validation.contentHash);
    await tx.legalRetrievalIndex.create({
      data: {
        legalSourceVersionId: version.id,
        version: indexVersion,
        status: LegalRetrievalIndexStatus.VALID,
        configHash: STRUCTURAL_CONFIG_HASH,
        contentHash: validation.contentHash,
        validationManifestRef: validationRef,
        validatedAt: new Date(),
      },
    });
    return { validationRef, contentHash: validation.contentHash };
  }

  // -- internals -------------------------------------------------------------------------

  /**
   * Business purpose: Atomically admit a legal document's immutable bytes and create its first ingestion work item.
   *
   * Business rules:
   * - Reject empty/oversized/unsupported content and enforce per-version count and duplicate-byte limits under a DRAFT version lock.
   * - Store blobs by SHA-256, allocate a collision-free document ID and preserve provided source provenance.
   * - Use verified publication title and commencement date when the immutable original has checked metadata; do not infer current effect.
   *
   * Execution flow:
   * 1. Validate bytes and detected media type, then hash the original content.
   * 2. Lock the draft, enforce collection constraints and create/reuse the blob plus PENDING document.
   * 3. Invalidate derived authority, enqueue attempt one, audit the origin and return the document view.
   *
   * Failure cases:
   * - Document validation yields the shared empty/too-large/unsupported/limit/duplicate errors; missing or immutable version rejects; all transaction writes roll back together on failure.
   *
   * Side effects:
   * - Creates blob/document metadata including the requested corpus role (legacy omission defaults to OPERATIVE), discards stale graphs/index and writes ingestion outbox plus audit records transactionally. Purpose is not official-source admission.
   */
  private async addDocument(
    input: NewDocument,
  ): Promise<LegalSourceDocumentView> {
    if (input.bytes.byteLength === 0) {
      throw problemException(Errors.documentEmpty, input.correlationId, {
        status: HttpStatus.UNPROCESSABLE_ENTITY,
      });
    }
    if (input.bytes.byteLength > LEGAL_SOURCE_LIMITS.maxDocumentBytes) {
      throw problemException(Errors.documentTooLarge, input.correlationId, {
        status: HttpStatus.PAYLOAD_TOO_LARGE,
      });
    }
    const mediaType = detectMediaType({
      bytes: input.bytes,
      declaredType: input.declaredType,
      fileName: input.fileName,
    });
    if (!mediaType) {
      throw problemException(
        Errors.documentUnsupportedMediaType,
        input.correlationId,
        { status: HttpStatus.UNSUPPORTED_MEDIA_TYPE },
      );
    }
    const sha256 = sha256Ref(input.bytes).slice("sha256:".length);
    // Recognize a known original even when an Admin uploads the PDF directly.
    // Unknown draft bytes are not assigned an official authority identity.
    const official = identifyOfficialLegalDocument(sha256);
    // The pinned original, not a manually entered title/date, identifies the law.
    const publication = verifiedOfficialPublicationMetadata(sha256);
    const effectiveDate = publication?.effectiveDate ?? input.effectiveDate;

    return this.prisma.$transaction(async (tx) => {
      const version = await this.lockDraft(
        tx,
        input.versionId,
        input.correlationId,
      );
      const existing = await tx.legalSourceDocument.findMany({
        where: { legalSourceVersionId: version.id },
        select: { documentId: true, blobSha256: true },
      });
      if (existing.length >= LEGAL_SOURCE_LIMITS.maxDocumentsPerVersion) {
        throw problemException(
          Errors.documentLimitReached,
          input.correlationId,
          {
            status: HttpStatus.CONFLICT,
          },
        );
      }
      if (existing.some((document) => document.blobSha256 === sha256)) {
        throw problemException(Errors.documentDuplicate, input.correlationId, {
          status: HttpStatus.CONFLICT,
        });
      }
      await tx.legalSourceDocumentBlob.createMany({
        data: [
          {
            sha256,
            byteLength: input.bytes.byteLength,
            bytes: new Uint8Array(input.bytes),
          },
        ],
        skipDuplicates: true,
      });

      const title =
        publication?.title ??
        input.title ??
        input.fileName.replace(/\.[A-Za-z0-9]{1,8}$/u, "");
      const taken = new Set(existing.map((document) => document.documentId));
      const base = documentIdFrom(title);
      let documentId = base;
      for (let n = 2; taken.has(documentId); n += 1)
        documentId = `${base}-${n}`;

      const created = await tx.legalSourceDocument.create({
        data: {
          legalSourceVersionId: version.id,
          documentId,
          corpusRole: toPrismaLegalSourceDocumentCorpusRole(
            input.corpusRole ?? LEGAL_SOURCE_DOCUMENT_CORPUS_ROLES.OPERATIVE,
          ),
          title,
          // A commencement citation does not identify the bytes of a legacy upload.
          sourceUrl: official?.sourcePage ?? input.sourceUrl,
          sourceSha256: `sha256:${sha256}`,
          // An absent declared status remains eligible for a date-based display projection.
          sourceEffectStatus:
            input.sourceEffectStatus ?? UNSTATED_DOCUMENT_EFFECT_STATUS,
          effectiveDate: effectiveDate
            ? new Date(`${effectiveDate}T00:00:00.000Z`)
            : null,
          origin: toPrismaLegalSourceDocumentOrigin(input.origin),
          ingestionState: toPrismaLegalSourceDocumentIngestionState(
            States.PENDING,
          ),
          ingestionAttempt: 1,
          mediaType,
          originalFileName: input.fileName,
          byteLength: input.bytes.byteLength,
          blobSha256: sha256,
          structureProfile: input.structureProfile,
          provenance: {
            ...input.provenance,
            ...(official
              ? {
                  officialPublication: official.sourcePage,
                  originalDownload: official.downloadUrl,
                  documentNumber: official.number,
                }
              : {}),
            // Publication dates can be verified independently of corpus admission.
            ...(publication
              ? { verifiedPublicationMetadata: publication }
              : {}),
          },
          createdBy: input.actorId,
        },
      });
      await this.dropStructuralIndex(tx, version);
      await this.enqueueIngestion(tx, {
        version,
        document: created,
        attempt: 1,
        actorId: input.actorId,
        correlationId: input.correlationId,
      });
      await this.record(
        tx,
        input.origin === Origins.UPLOAD
          ? "LEGAL_SOURCE_DOCUMENT_UPLOADED"
          : "LEGAL_SOURCE_DOCUMENT_IMPORTED",
        input,
        version.id,
        {
          documentRowId: created.id,
          documentId,
          mediaType,
          corpusRole:
            input.corpusRole ?? LEGAL_SOURCE_DOCUMENT_CORPUS_ROLES.OPERATIVE,
          byteLength: input.bytes.byteLength,
          sourceSha256: `sha256:${sha256}`,
        },
      );
      return this.view(tx, created.id, true);
      // Locking the draft version and persisting large document blobs can exceed Prisma's 5 s default.
    }, LONG_DRAFT_TRANSACTION);
  }

  /**
   * Business purpose: Durably hand one legal-document ingestion attempt to the runtime through the existing outbox.
   *
   * Business rules:
   * - Bind version/document/blob/media/profile provenance and use document ID plus attempt for idempotency; inherit the caller's transaction and actor/correlation.
   *
   * Execution flow:
   * 1. Build the canonical ingestion command envelope.
   * 2. Enqueue it in the supplied transaction under the legal-source version aggregate.
   *
   * Failure cases:
   * - Outbox persistence errors abort the caller's transaction; this method does not dispatch or independently retry the worker.
   *
   * Side effects:
   * - Writes one idempotent outbox message in the caller's transaction.
   */
  private async enqueueIngestion(
    tx: Tx,
    input: {
      version: LockedVersion;
      document: {
        id: string;
        documentId: string;
        blobSha256: string | null;
        mediaType: string | null;
        structureProfile: string | null;
        byteLength: number | null;
      };
      attempt: number;
      actorId: string;
      correlationId: string;
    },
  ): Promise<void> {
    await this.outbox.enqueue(
      buildOutboxMessageInput({
        aggregateType: OUTBOX_AGGREGATE_TYPES.legalSourceVersion,
        aggregateId: input.version.id,
        eventType: LEGAL_SOURCE_DOCUMENT_INGEST_COMMAND,
        correlationId: input.correlationId,
        causationId: input.document.id,
        actor: { id: input.actorId, type: AUDIT_ACTOR_TYPES.user },
        result: AGENTIC_TOOL_STATUSES.ready,
        redactionStatus: AUDIT_REDACTION_STATUSES.none,
        idempotencyKey: `${input.document.id}:ingest:${input.attempt}`,
        payload: {
          legalSourceVersionId: input.version.id,
          documentRowId: input.document.id,
          documentId: input.document.documentId,
          attempt: input.attempt,
          blobSha256: input.document.blobSha256,
          mediaType: input.document.mediaType,
          structureProfile: input.document.structureProfile,
          byteLength: input.document.byteLength,
        },
      }),
      tx,
    );
  }

  /**
   * Business purpose: Keep the legal effect stored on a draft's chunks in step with the administrator's confirmed
   * relation decisions after a draft document, status, date or role changes.
   *
   * Business rules:
   * - Only a DRAFT version is touched, and only when it holds at least two documents or a relation-set chunk.
   * - Repeals and replacements are auto-confirmed unless an administrator rejected them; an amendment acts only after an administrator confirms it.
   * - Effect is evaluated at the moment of the change, using the transaction's own uncommitted rows.
   *
   * Execution flow:
   * 1. Delegate to the legal-relation effects service with the current time.
   *
   * Failure cases:
   * - Database errors propagate and roll back the mutation that called this; without the service nothing happens.
   *
   * Side effects:
   * - May update chunk effect columns and discard the derived graph through the supplied transaction.
   */
  private async applyRelationEffects(tx: Tx, versionId: string) {
    await this.effects?.apply(tx, {
      legalSourceVersionId: versionId,
      evaluatedAt: new Date(),
    });
  }

  /**
   * Business purpose: Invalidate derived draft source authority after document content or membership changes.
   *
   * Business rules:
   * - Discard draft document graphs and remove only this version's named structural retrieval index.
   *
   * Execution flow:
   * 1. Discard draft graph materializations.
   * 2. Delete the matching structural index for the locked source version.
   *
   * Failure cases:
   * - Database errors propagate to the enclosing transaction; stale derived authority is not acknowledged as valid.
   *
   * Side effects:
   * - Deletes derived graph/index records within the supplied transaction; original bytes remain unchanged.
   */
  private async dropStructuralIndex(tx: Tx, version: LockedVersion) {
    await discardDraftDocumentGraphs(tx, version.id);
    await tx.legalRetrievalIndex.deleteMany({
      where: {
        legalSourceVersionId: version.id,
        version: structuralIndexVersion(version.version),
      },
    });
  }

  /**
   * Business purpose: Remove original document bytes only when no legal document still references them.
   *
   * Business rules:
   * - An absent hash is a no-op; deletion requires the exact hash and an empty referencing-document relation.
   *
   * Execution flow:
   * 1. Return when no blob identity exists.
   * 2. Delete only the unreferenced content-addressed blob matching that hash.
   *
   * Failure cases:
   * - Referenced or already-absent blobs produce no deletion; database failures propagate to the caller transaction.
   *
   * Side effects:
   * - May delete one unreferenced blob in the supplied transaction; shared source blobs remain preserved.
   */
  private async deleteOrphanBlobs(tx: Tx, sha256: string | null) {
    if (!sha256) return;
    await tx.legalSourceDocumentBlob.deleteMany({
      where: { sha256, documents: { none: {} } },
    });
  }

  /**
   * Business purpose: Audit an accepted legal-source document operation with the affected version and actor lineage.
   *
   * Business rules:
   * - Use the legal-source-version resource, ALLOW decision and caller transaction/correlation; include the structural index tool provenance.
   *
   * Execution flow:
   * 1. Combine event-specific payload with index-tool metadata.
   * 2. Write the audit event in the same transaction as the document operation.
   *
   * Failure cases:
   * - Audit persistence failure aborts the caller's transaction; no unaudited successful mutation is acknowledged.
   *
   * Side effects:
   * - Writes a transactional audit event; no separate model or notification dispatch.
   */
  private async record(
    tx: Tx,
    eventType: string,
    input: { actorId: string; correlationId: string },
    versionId: string,
    payload: Record<string, unknown>,
  ) {
    await this.audit.writeInTx(
      {
        eventType,
        actorId: input.actorId,
        resourceType: AUDIT_RESOURCE_TYPES.legalSourceVersion,
        resourceId: versionId,
        decision: AUDIT_DECISIONS.allow,
        correlationId: input.correlationId,
        payload: {
          indexTool: LEGAL_SOURCE_STRUCTURAL_INDEX.tool,
          ...payload,
        },
      },
      tx,
    );
  }

  /**
   * Business purpose: Return the canonical legal-document projection after a transaction's accepted operation.
   *
   * Business rules:
   * - Include persisted chunk count and apply the caller's draft capability flag through the shared mapper.
   *
   * Execution flow:
   * 1. Read the document with its chunk count.
   * 2. Map it to the shared LegalSourceDocumentView.
   *
   * Failure cases:
   * - A missing expected row propagates findUniqueOrThrow failure and aborts the enclosing transaction.
   *
   * Side effects:
   * - Read-only projection from the current transaction state.
   */
  private async view(
    tx: Tx,
    documentRowId: string,
    draft: boolean,
  ): Promise<LegalSourceDocumentView> {
    const row = await tx.legalSourceDocument.findUniqueOrThrow({
      where: { id: documentRowId },
      include: { _count: { select: { chunks: true } } },
    });
    return toDocumentView(row, draft);
  }

  /**
   * Business purpose: Prevent a document operation from crossing its selected legal-source version.
   *
   * Business rules:
   * - Both document row ID and owning version ID must match before returning a mutable document record.
   *
   * Execution flow:
   * 1. Find the document under the exact version scope.
   * 2. Return it or raise the shared document-not-found problem.
   *
   * Failure cases:
   * - Missing/out-of-scope document returns documentNotFound 404; persistence errors propagate.
   *
   * Side effects:
   * - Read-only lookup inside the caller's transaction.
   */
  private async findDocument(
    tx: Tx,
    versionId: string,
    documentRowId: string,
    correlationId: string,
  ) {
    const document = await tx.legalSourceDocument.findFirst({
      where: { id: documentRowId, legalSourceVersionId: versionId },
    });
    if (!document) {
      throw problemException(Errors.documentNotFound, correlationId, {
        status: HttpStatus.NOT_FOUND,
      });
    }
    return document;
  }

  /**
   * Business purpose: Reject an ineligible legal-source URL import before performing its external fetch.
   *
   * Business rules:
   * - A source version must exist and currently be DRAFT; the later mutation still rechecks eligibility under lock.
   *
   * Execution flow:
   * 1. Read version lifecycle status.
   * 2. Reject a missing or immutable version and otherwise allow fetch preparation.
   *
   * Failure cases:
   * - Missing version returns sourceNotFound 404; non-draft version returns versionImmutable 409.
   *
   * Side effects:
   * - Read-only database precheck; no row lock, external fetch or persistence here.
   */
  private async requireDraft(versionId: string, correlationId: string) {
    const version = await this.prisma.legalSourceVersion.findUnique({
      where: { id: versionId },
      select: { status: true },
    });
    if (!version) {
      throw problemException(Errors.sourceNotFound, correlationId, {
        status: HttpStatus.NOT_FOUND,
      });
    }
    if (
      version.status !== toPrismaLegalSourceLifecycleStatus(Lifecycle.draft)
    ) {
      throw problemException(Errors.versionImmutable, correlationId, {
        status: HttpStatus.CONFLICT,
      });
    }
  }

  /**
   * Business purpose: Serialize legal-document lifecycle operations on their owning source version.
   *
   * Business rules:
   * - Lock the exact version row for update within the supplied transaction and preserve its stored status/version.
   *
   * Execution flow:
   * 1. Select the source version with a parameterized FOR UPDATE query.
   * 2. Return the locked identity or reject absence.
   *
   * Failure cases:
   * - Missing version returns sourceNotFound 404; database lock/query failures propagate to the transaction.
   *
   * Side effects:
   * - Acquires a version row lock; does not change lifecycle or source data.
   */
  private async lockVersion(
    tx: Tx,
    versionId: string,
    correlationId: string,
  ): Promise<LockedVersion> {
    const rows = await tx.$queryRaw<LockedVersion[]>(
      Prisma.sql`SELECT id, status::text AS status, version FROM "LegalSourceVersion" WHERE id = ${versionId} FOR UPDATE`,
    );
    if (!rows[0]) {
      throw problemException(Errors.sourceNotFound, correlationId, {
        status: HttpStatus.NOT_FOUND,
      });
    }
    return rows[0];
  }

  /**
   * Business purpose: Serialize a document mutation against the source version's immutable lifecycle boundary.
   *
   * Business rules:
   * - The locked version must be DRAFT before mutation; no active/archived version is writable through this guard.
   *
   * Execution flow:
   * 1. Acquire the version row lock.
   * 2. Reject non-draft status or return the locked version identity.
   *
   * Failure cases:
   * - Missing version returns sourceNotFound 404; immutable version returns versionImmutable 409.
   *
   * Side effects:
   * - Acquires a database row lock in the caller's transaction; makes no data mutation itself.
   */
  private async lockDraft(
    tx: Tx,
    versionId: string,
    correlationId: string,
  ): Promise<LockedVersion> {
    const version = await this.lockVersion(tx, versionId, correlationId);
    if (version.status !== Lifecycle.draft) {
      throw problemException(Errors.versionImmutable, correlationId, {
        status: HttpStatus.CONFLICT,
      });
    }
    return version;
  }
}
