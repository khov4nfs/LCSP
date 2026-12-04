import { randomUUID } from "node:crypto";
import { resolveRequiredInstrumentLabel } from "../../domain/document-graph.js";
import { discardDraftDocumentGraphs } from "./discard-draft-document-graph.js";

import {
  AUDIT_DECISIONS,
  AUDIT_EVENT_TYPES,
  AUDIT_RESOURCE_TYPES,
} from "@lcsp/contracts/audit";
import {
  LEGAL_SOURCE_VERSION_BLOCKERS as Blockers,
  LEGAL_SOURCE_MANAGEMENT_ERROR_CODES as Errors,
  LEGAL_SOURCE_LIFECYCLE_STATUSES as Lifecycle,
  LEGAL_REFERENCE_RESOLUTION_STATES as ReferenceStates,
  LEGAL_SOURCE_DOCUMENT_INGESTION_STATES as States,
  type ActiveLegalLibrary,
  type CreateLegalSourceVersionRequest,
  type LegalLibraryVersionList,
  type LegalSourceVersionDetail,
} from "@lcsp/contracts/legal-source";
import { HttpStatus, Injectable, Optional } from "@nestjs/common";
import { LegalRetrievalIndexStatus, Prisma } from "@prisma/client";

import {
  fromPrismaLegalSourceLifecycleStatus,
  toPrismaLegalSourceDocumentIngestionState,
  toPrismaLegalSourceLifecycleStatus,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import {
  chooseDefaultBaseVersionId,
  nextLibraryVersionLabel,
} from "../../domain/legal-library-version-policy.js";
import { countRelationEffectStates } from "../../domain/legal-relation-effects.js";
import { LegalDocumentGraphService } from "./legal-document-graph.service.js";
import { LegalRelationEffectsService } from "./legal-relation-effects.service.js";
import { isDraftCreationRace } from "./legal-library-draft-constraint.js";
import { LegalSourceDocumentService } from "./legal-source-document.service.js";
import {
  managedChunkId,
  structuralIndexVersion,
  structuralIntegrityRef,
} from "./legal-source-structure.js";
import {
  toDocumentView,
  toVersionDetail,
  toVersionSummary,
  versionBlockers,
} from "./legal-source-views.js";
import { LegalSourceService } from "./legal-source.service.js";

const VERSION_INCLUDE = {
  documents: { select: { ingestionState: true } },
  _count: { select: { chunks: true } },
} as const;

/** Finalisation re-applies legal-relation effects, which rebuilds the draft graph and outlasts Prisma's 5 s default. */
const ACTIVATION_TRANSACTION = { maxWait: 10000, timeout: 120000 } as const;

const BASE_VERSION_INCLUDE = {
  documents: { include: { chunks: true } },
} as const;

type BaseVersion = Prisma.LegalSourceVersionGetPayload<{
  include: typeof BASE_VERSION_INCLUDE;
}>;

@Injectable()
export class LegalSourceManagementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditWriterService,
    private readonly documents: LegalSourceDocumentService,
    private readonly legalSource: LegalSourceService,
    @Optional() private readonly graphs?: LegalDocumentGraphService,
    @Optional() private readonly effects?: LegalRelationEffectsService,
  ) {}

  /**
   * Business purpose: List every version of the single legal library so administrators see its whole history and whether a new draft can be started.
   *
   * Business rules:
   * - All versions are listed regardless of lifecycle state, newest first, through the shared version summary mapper.
   * - At most one draft is open in the library; while one exists `canCreateVersion` is false and `openDraftVersionId` names it.
   * - This method does not filter by actor; the admin route guard controls who may read the library.
   *
   * Execution flow:
   * 1. Load all versions with the document-readiness and chunk-count fields their summaries need, newest first.
   * 2. Map each row to a version summary.
   * 3. Find the open DRAFT and derive `canCreateVersion` and `openDraftVersionId` from it.
   *
   * Failure cases:
   * - Prisma read errors and invalid stored lifecycle values propagate; there is no partial list.
   * - An empty library is valid and returns no items with `canCreateVersion` true.
   *
   * Side effects:
   * - None: read-only Prisma access and in-memory projection.
   */
  async listVersions(): Promise<LegalLibraryVersionList> {
    const rows = await this.prisma.legalSourceVersion.findMany({
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: VERSION_INCLUDE,
    });
    const items = rows.map(toVersionSummary);
    const openDraft = items.find((item) => item.status === Lifecycle.draft);
    return {
      items,
      canCreateVersion: openDraft === undefined,
      openDraftVersionId: openDraft?.id ?? null,
    };
  }

  /**
   * Business purpose: Start the next draft of the single legal library, carrying over the ready content of the version administrators rely on so curated documents are never dropped silently.
   *
   * Business rules:
   * - Drafts are serialized library-wide by a blocking transaction-scoped advisory lock (`lcsp:legal-library-draft`), separate from the activation try-lock so a concurrent activation is not failed by draft creation.
   * - At most one draft is open; when one exists it is returned unchanged, even when the request names a different base.
   * - The base is the explicitly requested version (any existing version), else the ACTIVE version, else the newest SUPERSEDED version; with none the draft starts empty.
   * - The label is `legal-library.v<N>` with the first unused ordinal from the version count plus one, keeping labels globally unique.
   * - Only READY base documents and their chunks are copied; the library has no parent legal source to name.
   *
   * Execution flow:
   * 1. Take the draft advisory lock and return the open DRAFT when one exists.
   * 2. Resolve the base version (explicit or default) and choose the next free library label.
   * 3. Create the DRAFT with its base reference, copy READY base content, ensure its structural index when a base exists, and audit the creation.
   * 4. Return the committed version detail; if a concurrent request won a unique-constraint race, re-read and return its open draft.
   *
   * Failure cases:
   * - An explicit base that does not exist raises `sourceNotFound` with HTTP 404 and nothing is created.
   * - Any copy, index, or audit failure rolls back the whole transaction.
   * - A draft or version-label conflict with no open draft to re-read is rethrown unchanged.
   *
   * Side effects:
   * - Creates the draft, copied document and chunk rows, its structural index, and a `LEGAL_SOURCE_VERSION_CREATED` audit event in one Prisma transaction.
   */
  async createNextVersion(input: {
    actorId: string;
    correlationId: string;
    request: CreateLegalSourceVersionRequest;
  }): Promise<LegalSourceVersionDetail> {
    let versionId: string;
    try {
      versionId = await this.prisma.$transaction(async (tx) => {
        // Why: Without a parent row to lock, two requests could each see no draft and both create one.
        // How: A blocking library-wide advisory lock makes the second request wait and then find the first's draft.
        // Invariant: The lock key differs from the activation try-lock, so drafts never make activation fail.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('lcsp:legal-library-draft'))`;
        const draft = await this.findOpenDraftId(tx);
        if (draft) return draft;

        const versions = await tx.legalSourceVersion.findMany({
          select: { id: true, version: true, status: true, createdAt: true },
        });
        const baseId =
          input.request.basedOnVersionId ??
          chooseDefaultBaseVersionId(
            versions.map((version) => ({
              id: version.id,
              status: fromPrismaLegalSourceLifecycleStatus(version.status),
              createdAt: version.createdAt,
            })),
          );
        const base = baseId
          ? await tx.legalSourceVersion.findUnique({
              where: { id: baseId },
              include: BASE_VERSION_INCLUDE,
            })
          : null;
        if (baseId && !base) throw this.notFound(input.correlationId);

        const taken = new Set(versions.map((version) => version.version));
        const label = nextLibraryVersionLabel(
          versions.length + 1,
          (candidate) => taken.has(candidate),
        );
        const created = await tx.legalSourceVersion.create({
          data: {
            version: label,
            status: toPrismaLegalSourceLifecycleStatus(Lifecycle.draft),
            sourceManifest: {
              managed: true,
              reviewRequired: false,
              basedOnVersionId: base?.id ?? null,
            },
            basedOnVersionId: base?.id ?? null,
            createdBy: input.actorId,
          },
        });
        await this.seedDraftFromBase(tx, {
          draft: created,
          base,
          actorId: input.actorId,
          correlationId: input.correlationId,
        });
        return created.id;
      });
    } catch (error) {
      // Re-read outside the rolled-back transaction only when the version constraint names the race.
      if (!isDraftCreationRace(error)) throw error;
      const winner = await this.findOpenDraftId(this.prisma);
      if (!winner) throw error;
      versionId = winner;
    }
    return this.getVersion(versionId, input.correlationId);
  }

  /**
   * Business purpose: Return one library version's document, readiness, index, and Rule Set Preparation reference details.
   *
   * Business rules:
   * - The version is the library resource; persisted status values are translated at the Prisma boundary.
   * - The current structural-index revision is preferred; when absent, the newest stored retrieval index is shown.
   * - Rule Set and Preparation references both prevent a version from being presented as freely discardable.
   *
   * Execution flow:
   * 1. Load the version and its retrieval-index history.
   * 2. Load documents, Rule Set count, and Preparation-run count concurrently.
   * 3. Select the matching or newest index and project the management detail.
   *
   * Failure cases:
   * - A missing version raises `sourceNotFound` with HTTP 404; database or mapping failures propagate.
   *
   * Side effects:
   * - None beyond read-only Prisma queries and in-memory view mapping.
   */
  async getVersion(
    versionId: string,
    correlationId: string,
  ): Promise<LegalSourceVersionDetail> {
    // Version detail depends on the version and its references.
    const version = await this.prisma.legalSourceVersion.findUnique({
      where: { id: versionId },
      include: {
        ...VERSION_INCLUDE,
        retrievalIndexes: true,
      },
    });
    if (!version) throw this.notFound(correlationId);
    const [documents, ruleSetCount, preparationRuns] = await Promise.all([
      this.prisma.legalSourceDocument.findMany({
        where: { legalSourceVersionId: versionId },
        include: { _count: { select: { chunks: true } } },
      }),
      this.prisma.complianceRuleSetVersion.count({
        where: { legalSourceVersionId: versionId },
      }),
      this.prisma.ruleSetPreparationRun.count({
        where: { legalSourceVersionId: versionId },
      }),
    ]);
    const index =
      version.retrievalIndexes.find(
        (item) => item.version === structuralIndexVersion(version.version),
      ) ??
      [...version.retrievalIndexes].sort(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
      )[0] ??
      null;
    const missingReferencedInstruments =
      await this.findMissingReferencedInstruments(versionId, documents);
    return toVersionDetail({
      version,
      documents,
      index,
      structuralValid: index?.status === LegalRetrievalIndexStatus.VALID,
      ruleSetCount: ruleSetCount + preparationRuns,
      missingReferencedInstruments,
    });
  }

  /**
   * Business purpose: Collect external legal instruments referenced in this version that are not yet included among its documents.
   *
   * Business rules:
   * - Inspect only the latest graph materialization for the version when available.
   * - Deduplicate and sort missing instrument labels (e.g. a referenced instrument title) for display on the Documents tab.
   *
   * Execution flow:
   * 1. Load the latest materialization for the version; return empty if none exists.
   * 2. Fetch its UNRESOLVED references and graph nodes, resolve required instrument labels, and deduplicate.
   *
   * Failure cases:
   * - Missing materializations or mocked Prisma clients without graph delegates return an empty array.
   *
   * Side effects:
   * - None: read-only query.
   */
  private async findMissingReferencedInstruments(
    versionId: string,
    versionDocuments: ReadonlyArray<{ title: string; ingestionState: string }>,
  ): Promise<string[]> {
    if (
      typeof this.prisma.legalDocumentMaterialization?.findFirst !==
        "function" ||
      typeof this.prisma.legalDocumentReference?.findMany !== "function" ||
      typeof this.prisma.legalDocumentNode?.findMany !== "function"
    ) {
      return [];
    }
    let graph = await this.prisma.legalDocumentMaterialization.findFirst({
      where: { legalSourceVersionId: versionId },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    const allReady =
      versionDocuments.length > 0 &&
      versionDocuments.every(
        (doc) =>
          doc.ingestionState ===
          toPrismaLegalSourceDocumentIngestionState(States.READY),
      );
    if (!graph && this.graphs && allReady) {
      const materialized = await this.graphs
        .materialize(versionId)
        .catch(() => null);
      if (materialized) graph = { id: materialized.materializationId };
    }
    if (!graph) return [];
    const scope = {
      materializationId: graph.id,
      legalSourceVersionId: versionId,
    };
    const [unresolvedRefs, nodes] = await Promise.all([
      this.prisma.legalDocumentReference.findMany({
        where: { ...scope, resolutionState: ReferenceStates.UNRESOLVED },
        select: { fromNodeId: true, charStart: true, text: true },
      }),
      this.prisma.legalDocumentNode.findMany({
        where: scope,
        select: {
          nodeId: true,
          documentId: true,
          nodeType: true,
          parentNodeId: true,
          title: true,
          content: true,
        },
      }),
    ]);
    if (!unresolvedRefs.length || !nodes.length) return [];
    const nodeMap = new Map(nodes.map((node) => [node.nodeId, node]));
    const presentDocTitles = versionDocuments.map((d) =>
      d.title.normalize("NFC").toLocaleLowerCase("vi"),
    );
    const missing = new Set<string>();
    for (const ref of unresolvedRefs) {
      const label = resolveRequiredInstrumentLabel({
        fromNodeId: ref.fromNodeId,
        charStart: ref.charStart,
        text: ref.text,
        nodes: nodeMap,
      });
      if (!label) continue;
      // Do not warn that a document is missing if a document with the same name or identifier is already uploaded.
      const normalizedLabel = label.normalize("NFC").toLocaleLowerCase("vi");
      const baseName = normalizedLabel.split(/\s+số\s+/u, 1)[0]?.trim() ?? "";
      const idMatch = /\b([0-9]+\/[0-9]{4}\/[a-zđ0-9-]+)\b/iu
        .exec(label)?.[1]
        ?.toLocaleLowerCase("vi");
      const alreadyPresent = presentDocTitles.some(
        (title) =>
          (idMatch && title.includes(idMatch)) ||
          (baseName && title.startsWith(baseName)),
      );
      if (!alreadyPresent) missing.add(label);
    }
    return [...missing].sort((a, b) => a.localeCompare(b, "vi"));
  }

  /**
   * Business purpose: Promote a structurally valid draft into the active Legal Source Version used by downstream preparation and assessment.
   *
   * Business rules:
   * - An already ACTIVE version is idempotently returned; only a DRAFT can be newly activated.
   * - Every document must be READY, the version must contain documents, and its deterministic structural index must validate.
   * - The existing activation lifecycle supersedes the prior active version and starts preparation for this version; legal meaning is not decided here.
   *
   * Execution flow:
   * 1. Lock the requested version; return immediately from validation when it is already ACTIVE.
   * 2. Apply auto-confirmed relation effects and audit how many act, wait for a date or are blocked, then count READY
   *    documents, ensure the structural index, and reject any activation blockers.
   * 3. Pass the index integrity and retrieval validation references to the governed activation lifecycle.
   * 4. Reload and return the version detail after activation.
   *
   * Failure cases:
   * - A missing version raises `sourceNotFound`; a non-DRAFT immutable version raises `versionImmutable` with HTTP 409.
   * - Missing documents, incomplete ingestion, or invalid structure raises `versionNotReady` with HTTP 409 and blocker metadata.
   * - Index, activation lifecycle, and reload failures propagate without substituting a successful state.
   *
   * Side effects:
   * - May update draft chunk effect statuses, write one relation-effects audit event, create a structural index and invokes the audited activation lifecycle, which changes active-version state and emits its governed preparation work.
   */
  async activate(input: {
    versionId: string;
    actorId: string;
    correlationId: string;
  }): Promise<LegalSourceVersionDetail> {
    const prepared = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        Array<{ id: string; status: string; version: string }>
      >(
        Prisma.sql`SELECT id, status::text AS status, version FROM "LegalSourceVersion" WHERE id = ${input.versionId} FOR UPDATE`,
      );
      const version = rows[0];
      if (!version) throw this.notFound(input.correlationId);
      if (version.status === Lifecycle.active)
        return { alreadyActive: true as const };
      if (version.status !== Lifecycle.draft) {
        throw problemException(Errors.versionImmutable, input.correlationId, {
          status: HttpStatus.CONFLICT,
        });
      }
      const documents = await tx.legalSourceDocument.findMany({
        where: { legalSourceVersionId: version.id },
        select: { ingestionState: true },
      });
      const ready = documents.filter(
        (document) =>
          document.ingestionState ===
          toPrismaLegalSourceDocumentIngestionState(States.READY),
      ).length;
      // Finalisation moment: auto-confirmed repeals whose acting document is now in force take effect on the draft.
      const appliedEffects = await this.effects?.apply(tx, {
        legalSourceVersionId: version.id,
        evaluatedAt: new Date(),
      });
      // Repeals now act without an administrator click, so the outcome is audited with the draft's finalisation.
      const effectCounts = countRelationEffectStates(
        appliedEffects?.states ?? new Map(),
      );
      if (
        effectCounts.active +
          effectCounts.pendingEffectiveDate +
          effectCounts.blockedByManualStatus >
        0
      )
        await this.audit.writeInTx(
          {
            eventType: AUDIT_EVENT_TYPES.legalSourceRelationEffectsApplied,
            actorId: input.actorId,
            resourceType: AUDIT_RESOURCE_TYPES.legalSourceVersion,
            resourceId: version.id,
            decision: AUDIT_DECISIONS.allow,
            correlationId: input.correlationId,
            payload: { ...effectCounts },
          },
          tx,
        );
      const index = await this.documents.ensureStructuralIndex(tx, version);
      const blockers = versionBlockers({
        status: Lifecycle.draft,
        documentCount: documents.length,
        readyDocumentCount: ready,
        structuralValid: index !== null,
      });
      if (blockers.length > 0 || !index) {
        throw problemException(Errors.versionNotReady, input.correlationId, {
          status: HttpStatus.CONFLICT,
          meta: {
            blockers: (blockers.length > 0
              ? blockers
              : [Blockers.INDEX_NOT_VALID]
            ).join(","),
          },
        });
      }
      return { alreadyActive: false as const, index };
    }, ACTIVATION_TRANSACTION);

    if (!prepared.alreadyActive) {
      await this.legalSource.activateValidatedLegalSourceVersion({
        legalSourceVersionId: input.versionId,
        integrityManifestRef: structuralIntegrityRef(
          prepared.index.contentHash,
        ),
        retrievalValidationRef: prepared.index.validationRef,
        idempotencyKey: `admin-activate:${input.versionId}`,
        scopeDescription: "Activated by an administrator",
        comments: null,
        correlationId: input.correlationId,
        initiatingAdminActorId: input.actorId,
      });
    }
    return this.getVersion(input.versionId, input.correlationId);
  }

  /**
   * Business purpose: Discard an unused draft source version and its unreferenced derived and blob storage.
   *
   * Business rules:
   * - Only a DRAFT version can be discarded.
   * - Any Rule Set, Preparation run, or activation record reference makes the version immutable for discard.
   * - Shared source blobs are deleted only after the version is gone and no documents reference them.
   *
   * Execution flow:
   * 1. Lock the version and confirm that it remains DRAFT.
   * 2. Count durable Rule Set, Preparation, and activation references; reject a referenced version.
   * 3. Capture blob candidates, remove derived graph rows and the version, then delete newly orphaned blobs.
   * 4. Write the discard audit event against the version identity in the same transaction.
   *
   * Failure cases:
   * - A missing version raises `sourceNotFound`; a non-draft version raises `versionImmutable`; referenced versions raise `versionInUse` (HTTP 409).
   * - Database, foreign-key, or audit failures roll back all transactional deletions.
   *
   * Side effects:
   * - Deletes draft/version graph data and any unreferenced blobs, and records `LEGAL_SOURCE_VERSION_DISCARDED` atomically.
   */
  async discard(input: {
    versionId: string;
    actorId: string;
    correlationId: string;
  }): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      // Lock only the version row so concurrent activation cannot race the discard decision.
      const rows = await tx.$queryRaw<Array<{ id: string; status: string }>>(
        Prisma.sql`SELECT id, status::text AS status FROM "LegalSourceVersion" WHERE id = ${input.versionId} FOR UPDATE`,
      );
      const version = rows[0];
      if (!version) throw this.notFound(input.correlationId);
      if (version.status !== Lifecycle.draft) {
        throw problemException(Errors.versionImmutable, input.correlationId, {
          status: HttpStatus.CONFLICT,
        });
      }
      const [ruleSets, runs, activations] = await Promise.all([
        tx.complianceRuleSetVersion.count({
          where: { legalSourceVersionId: version.id },
        }),
        tx.ruleSetPreparationRun.count({
          where: { legalSourceVersionId: version.id },
        }),
        tx.legalSourceActivationRecord.count({
          where: { legalSourceVersionId: version.id },
        }),
      ]);
      if (ruleSets + runs + activations > 0) {
        throw problemException(Errors.versionInUse, input.correlationId, {
          status: HttpStatus.CONFLICT,
        });
      }
      const blobs = await tx.legalSourceDocument.findMany({
        where: { legalSourceVersionId: version.id },
        select: { blobSha256: true },
      });
      await discardDraftDocumentGraphs(tx, version.id);
      await tx.legalSourceVersion.delete({ where: { id: version.id } });
      const orphanCandidates = blobs
        .map((blob) => blob.blobSha256)
        .filter((sha): sha is string => sha !== null);
      if (orphanCandidates.length > 0) {
        await tx.legalSourceDocumentBlob.deleteMany({
          where: { sha256: { in: orphanCandidates }, documents: { none: {} } },
        });
      }
      await this.audit.writeInTx(
        {
          eventType: AUDIT_EVENT_TYPES.legalSourceVersionDiscarded,
          actorId: input.actorId,
          resourceType: AUDIT_RESOURCE_TYPES.legalSourceVersion,
          resourceId: version.id,
          decision: AUDIT_DECISIONS.allow,
          correlationId: input.correlationId,
        },
        tx,
      );
    });
  }

  /**
   * Business purpose: Expose the active legal-source version and its document summary to customer-facing library views.
   *
   * Business rules:
   * - The active version is selected by ACTIVE status, preferring the latest activation and then creation timestamp.
   * - Only the active version's document summary fields are returned; draft metadata and raw contents are excluded.
   *
   * Execution flow:
   * 1. Load the latest active version, which supplies the library's display label.
   * 2. Load its documents in creation order and map the customer-facing document fields.
   * 3. Return the active version identity, activation time, and document summaries.
   *
   * Failure cases:
   * - When no active version exists, raise `sourceNotFound` with HTTP 404.
   * - Database read or projection errors propagate.
   *
   * Side effects:
   * - None beyond read-only Prisma access and in-memory projection.
   */
  async getActiveLibrary(correlationId: string): Promise<ActiveLegalLibrary> {
    // The public library label comes from the active version itself, so its lookup needs no parent relation.
    const version = await this.prisma.legalSourceVersion.findFirst({
      where: { status: toPrismaLegalSourceLifecycleStatus(Lifecycle.active) },
      orderBy: [{ activatedAt: "desc" }, { createdAt: "desc" }],
    });
    if (!version) {
      throw problemException(Errors.sourceNotFound, correlationId, {
        status: HttpStatus.NOT_FOUND,
      });
    }
    const documents = await this.prisma.legalSourceDocument.findMany({
      where: { legalSourceVersionId: version.id },
      include: { _count: { select: { chunks: true } } },
      orderBy: { createdAt: "asc" },
    });
    return {
      versionId: version.id,
      version: version.version,
      activatedAt: version.activatedAt?.toISOString() ?? null,
      documents: documents.map((document) => {
        const view = toDocumentView(document, false);
        return {
          id: view.id,
          documentId: view.documentId,
          title: view.title,
          sourceUrl: view.sourceUrl,
          sourceEffectStatus: view.sourceEffectStatus,
          effectiveDate: view.effectiveDate,
          chunkCount: view.chunkCount,
          mediaType: view.mediaType,
          hasOriginal: view.hasOriginal,
        };
      }),
    };
  }

  /**
   * Business purpose: Find the library's open draft so a create request returns it instead of starting a second one.
   *
   * Business rules:
   * - The single legal library has at most one DRAFT version; any one found is the open draft.
   *
   * Execution flow:
   * 1. Look up a DRAFT version through the supplied client (a transaction or the root client).
   * 2. Return its identifier, or null when no draft is open.
   *
   * Failure cases:
   * - Prisma read errors propagate.
   *
   * Side effects:
   * - None: read-only.
   */
  private async findOpenDraftId(
    client: Prisma.TransactionClient,
  ): Promise<string | null> {
    const draft = await client.legalSourceVersion.findFirst({
      where: { status: toPrismaLegalSourceLifecycleStatus(Lifecycle.draft) },
      select: { id: true },
    });
    return draft?.id ?? null;
  }

  /**
   * Business purpose: Fill a newly created draft with the ready content of its base version and record who created it, so a new version starts from curated, already-validated legal text.
   *
   * Business rules:
   * - Only READY base documents are copied, with their chunks under new version-qualified chunk ids; the base version is never changed.
   * - Copied relation decisions keep exact keys and optional loose keys for rejection warnings in the new draft.
   * - The structural index is ensured only when a base exists; an empty draft has nothing to index.
   * - Every draft creation writes one `LEGAL_SOURCE_VERSION_CREATED` audit event naming the actor, label and base; no parent legal source is recorded because the library has none.
   *
   * Execution flow:
   * 1. Copy each READY base document onto the draft, then copy that document's chunks.
   * 2. Carry relation decisions and their keys into the draft, then ensure its structural index when a base was used.
   * 3. Write the version-created audit event in the same transaction.
   *
   * Failure cases:
   * - Any copy, index, or audit failure propagates and rolls back the caller's transaction, so no partially seeded draft remains.
   *
   * Side effects:
   * - Inserts document, chunk, relation decision, retrieval-index, and audit rows inside the caller's transaction.
   */
  private async seedDraftFromBase(
    tx: Prisma.TransactionClient,
    input: {
      draft: { id: string; version: string };
      base: BaseVersion | null;
      actorId: string;
      correlationId: string;
    },
  ): Promise<void> {
    const { draft, base } = input;
    for (const document of base?.documents ?? []) {
      if (
        document.ingestionState !==
        toPrismaLegalSourceDocumentIngestionState(States.READY)
      )
        continue;
      const copy = await tx.legalSourceDocument.create({
        data: {
          legalSourceVersionId: draft.id,
          documentId: document.documentId,
          title: document.title,
          sourceUrl: document.sourceUrl,
          sourceSha256: document.sourceSha256,
          effectiveDate: document.effectiveDate,
          sourceEffectStatus: document.sourceEffectStatus,
          corpusRole: document.corpusRole,
          snapshotPath: document.snapshotPath,
          origin: document.origin,
          ingestionState: document.ingestionState,
          ingestionAttempt: document.ingestionAttempt,
          mediaType: document.mediaType,
          originalFileName: document.originalFileName,
          byteLength: document.byteLength,
          blobSha256: document.blobSha256,
          structureProfile: document.structureProfile,
          provenance: document.provenance ?? Prisma.DbNull,
          extraction: document.extraction ?? Prisma.DbNull,
          createdBy: input.actorId,
          ingestedAt: document.ingestedAt,
        },
      });
      await tx.legalDocumentChunk.createMany({
        data: document.chunks.map((chunk) => ({
          id: managedChunkId(draft.id, document.documentId, chunk.locator),
          legalSourceVersionId: draft.id,
          legalSourceDocumentId: copy.id,
          documentId: document.documentId,
          locator: chunk.locator,
          content: chunk.content,
          contentSha256: chunk.contentSha256,
          hierarchy: chunk.hierarchy as Prisma.InputJsonObject,
          legalStatus: chunk.legalStatus,
          legalEffectStatus: chunk.legalEffectStatus,
          recordedLegalEffectStatus: chunk.recordedLegalEffectStatus,
          legalEffectRelationId: chunk.legalEffectRelationId,
          recordedLegalStatusSourceRef: chunk.recordedLegalStatusSourceRef,
          legalStatusSourceRef: chunk.legalStatusSourceRef,
          pageStart: chunk.pageStart,
          pageEnd: chunk.pageEnd,
        })),
      });
    }
    if (base) {
      // Reviewer decisions about legal relations carry forward; a relation whose statement changed no longer matches
      // its key and is shown for review again.
      const decisions = await tx.legalDocumentRelationDecision.findMany({
        where: { legalSourceVersionId: base.id },
      });
      if (decisions.length > 0)
        await tx.legalDocumentRelationDecision.createMany({
          data: decisions.map((decision) => ({
            legalSourceVersionId: draft.id,
            matchKey: decision.matchKey,
            // A prior rejection must stay discoverable across drafts even if the evidence changes.
            looseKey: decision.looseKey,
            decision: decision.decision,
            decidedBy: decision.decidedBy,
            decidedAt: decision.decidedAt,
          })),
        });
      await this.documents.ensureStructuralIndex(tx, {
        id: draft.id,
        version: draft.version,
        status: Lifecycle.draft,
      });
    }
    await this.audit.writeInTx(
      {
        eventType: AUDIT_EVENT_TYPES.legalSourceVersionCreated,
        actorId: input.actorId,
        resourceType: AUDIT_RESOURCE_TYPES.legalSourceVersion,
        resourceId: draft.id,
        decision: AUDIT_DECISIONS.allow,
        correlationId: input.correlationId,
        payload: {
          version: draft.version,
          basedOnVersionId: base?.id ?? null,
        },
      },
      tx,
    );
  }

  /**
   * Business purpose: Create the standard not-found problem for legal-source management lookups.
   *
   * Business rules:
   * - Every missing-source/version response uses the shared `sourceNotFound` code and HTTP 404 status.
   * - An absent correlation identifier receives a generated identifier so the problem remains traceable.
   *
   * Execution flow:
   * 1. Use the supplied correlation identifier when present, otherwise generate a UUID.
   * 2. Build the shared legal-source not-found problem exception.
   *
   * Failure cases:
   * - The helper does not catch problem-factory failures; they propagate to the HTTP boundary.
   *
   * Side effects:
   * - None: it constructs an exception and does not read or write legal-source records.
   */
  private notFound(correlationId: string) {
    return problemException(
      Errors.sourceNotFound,
      correlationId || randomUUID(),
      {
        status: HttpStatus.NOT_FOUND,
      },
    );
  }
}
