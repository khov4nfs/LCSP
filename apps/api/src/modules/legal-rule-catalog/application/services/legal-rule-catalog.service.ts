import { Injectable } from "@nestjs/common";
import {
  Prisma,
  AgentExecutionState,
  LegalSourceLifecycleStatus,
  LegalSourceDocumentIngestionState,
  LegalRetrievalIndexStatus,
  LegalEffectStatus,
} from "@prisma/client";
import { z } from "zod";
import {
  ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
  LEGAL_RULE_CATALOG_ERRORS as E,
  LEGAL_RULE_CATALOG_EVENTS as EVENTS,
  LEGAL_RULE_PREPARATION_STATES as S,
  LEGAL_RULE_INELIGIBILITY_REASONS as R,
  LEGAL_RULE_SELECTION_MODES as MODES,
  LEGAL_RULE_LIMITS,
  LEGAL_RULE_SOURCE_PROVISION_LIMITATIONS,
  legalRuleCitationSchema,
  legalRuleListItemSchema,
  preparationRuleInputSchema,
  preparationRuleOutputSchema,
  type LegalRuleWrite,
  type LegalRuleFilter,
  type LegalRuleList,
  type LegalRuleListItem,
  type LegalRuleSelection,
  type PreparationRuleInput,
  type LegalRuleSourceProvisionBatchImport,
  type LegalRuleSourceProvisionIdentityQuery,
  type LegalRuleSourceProvisionImport,
  type LegalRuleSourceProvisionQuery,
  type LegalRuleSourceProvision,
  type LegalRuleSourceProvisionLimitation,
  type LegalRuleCatalogExportStructure,
} from "@lcsp/contracts/legal-rule-catalog";
import { RULE_CATALOG_GROUP_IDS } from "@lcsp/contracts/assessment-domain";
import { AUDIT_RESOURCE_TYPES, AUDIT_DECISIONS } from "@lcsp/contracts/audit";
import { RULE_SET_PREPARATION_UNRESOLVED_STATES } from "@lcsp/contracts/compliance-rule-set";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { LegalSourceAuthorityService } from "../../../legal-source/application/services/legal-source-authority.service.js";
import { LegalDocumentGraphService } from "../../../legal-source/application/services/legal-document-graph.service.js";
import {
  attachLegalRuleReferenceContext,
  fullPreparationReferences,
  previewReferencesForChunks,
} from "./legal-rule-reference-context.js";
import {
  canonicalJson,
  sha256Hex,
} from "../../../assessment/domain/domain-ids.js";

import {
  composeLegalSourceProvisions,
  baseLocator,
  parseProvisionLocator,
  type SourceProvisionChunk,
} from "../../domain/legal-source-provision-composer.js";
import { orderLegalRuleIdsBySource } from "../../domain/legal-rule-source-order.js";
import {
  catalogFailure,
  IMPORTED_RULE_RUN_KEY_PREFIX,
  isCompatibleReferenceContext,
  isEligibleLegalChunkStatus,
  preparationInputFingerprint,
  matchesCurrentPreparationInput,
  DRAFT_PREPARATION_TRANSACTION,
  type CatalogClient,
} from "./legal-rule-catalog-shared.js";
import type { LegalRuleProjectionWindow } from "../types/legal-rule-projection-window.js";

// Why: Each list projection must cap retained rule and citation state while preserving exact totals.
// How: Process at most 2,000 ordered rules per database read inside one snapshot.
// Invariant: The shared 10,000-rule catalog cap is still checked across all batches.
const LIST_PROJECTION_BATCH_SIZE = 2000;

// Drafts may supply internal Preparation inputs after index validation. Publication and imports use the existing lifecycle gate.
const PUBLISHABLE_SOURCE_STATUSES: readonly LegalSourceLifecycleStatus[] = [
  LegalSourceLifecycleStatus.ACTIVE,
  LegalSourceLifecycleStatus.SUPERSEDED,
];
const PREPARATION_SOURCE_STATUSES = [
  ...PUBLISHABLE_SOURCE_STATUSES,
  LegalSourceLifecycleStatus.DRAFT,
];

// Creation and individual imports need the same persisted wording and hierarchy to produce identical rules.
const SOURCE_PROVISION_CHUNK_SELECT = {
  id: true,
  documentId: true,
  locator: true,
  content: true,
  contentSha256: true,
  hierarchy: true,
  legalEffectStatus: true,
} satisfies Prisma.LegalDocumentChunkSelect;

/**
 * Business purpose: Resolve exact structural ancestors of a selected legal citation.
 * Business rules:
 * - Use only unambiguous supported locator paths; duplicate structural identities must not be guessed.
 * - A transport part is not a legal level. Siblings and descendants are never inferred.
 * Execution flow:
 * 1. Parse the persisted provision locator. 2. Return each strict ancestor locator.
 * Failure cases:
 * - Unsupported or ambiguous paths return no inferred ancestors.
 * Side effects:
 * - Pure projection; no source or catalog data changes.
 */
function preparationAncestorLocators(locator: string): string[] {
  const parsed = parseProvisionLocator(locator);
  if (!parsed || parsed.identityLocator !== parsed.segments.join("::"))
    return [];
  return parsed.segments
    .slice(0, -1)
    .map((_, index) => parsed.segments.slice(0, index + 1).join("::"));
}

export {
  composeLegalSourceProvisions,
  catalogFailure,
  IMPORTED_RULE_RUN_KEY_PREFIX,
  isEligibleLegalChunkStatus,
  preparationInputFingerprint,
  type SourceProvisionChunk,
  type CatalogClient,
};

@Injectable()
export class LegalRuleCatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditWriterService,
    // The versioned graph owns reference resolution for the picker.
    private readonly documentGraph: LegalDocumentGraphService,
    private readonly authority: LegalSourceAuthorityService = new LegalSourceAuthorityService(),
  ) {}

  /**
   * Business purpose: Browse editable development catalogs without inventing approved status.
   * Business rules:
   * - Admin authorization belongs to the HTTP boundary; catalog rows are human supplied.
   * Execution flow:
   * 1. Read the newest catalog identities and their source pins.
   * Failure cases:
   * - Database failures propagate; no fallback catalog is generated.
   * Side effects:
   * - Reads catalog metadata only, without changing any catalog or run state.
   */
  async catalogs() {
    return this.prisma.legalRuleCatalogVersion.findMany({
      where: { deletedAt: null },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
  }

  /**
   * Business purpose: Resolve one complete persisted document into eligible hierarchical source provisions.
   * Business rules:
   * - READY draft documents can supply catalog rules before activation. ACTIVE and SUPERSEDED sources still require a validated index.
   * - The document and all its chunks are loaded from the requested pinned version; the browser page never supplies ancestor content.
   * Execution flow:
   * 1. Validate source lifecycle and require an index for published sources.
   * 2. Resolve the exact document, require completed ingestion for drafts, and read its stored chunks.
   * 3. Compose Article–Clause–Point leaves from persisted wording and hierarchy metadata.
   * Failure cases:
   * - Missing versions or documents return NOT_FOUND; ineligible sources, unfinished draft documents or missing required indexes return INELIGIBLE.
   * Side effects:
   * - Reads immutable source rows only and creates no catalog or LegalRule.
   */
  private async sourceProvisionProjection(
    sourceVersionId: string,
    documentId: string,
    cid: string,
  ) {
    const source = await this.prisma.legalSourceVersion.findUnique({
      where: { id: sourceVersionId },
      include: {
        retrievalIndexes: {
          where: {
            status: LegalRetrievalIndexStatus.VALID,
            validatedAt: { not: null },
            validationManifestRef: { not: null },
          },
          take: 1,
        },
      },
    });
    if (!source) catalogFailure(E.NOT_FOUND, cid, 404);
    if (
      source.status !== LegalSourceLifecycleStatus.DRAFT &&
      ((source.status !== LegalSourceLifecycleStatus.ACTIVE &&
        source.status !== LegalSourceLifecycleStatus.SUPERSEDED) ||
        !source.retrievalIndexes.length)
    )
      catalogFailure(E.INELIGIBLE, cid);

    const document = await this.prisma.legalSourceDocument.findUnique({
      where: {
        legalSourceVersionId_documentId: {
          legalSourceVersionId: source.id,
          documentId,
        },
      },
      select: { id: true, documentId: true, title: true, ingestionState: true },
    });
    if (!document) catalogFailure(E.NOT_FOUND, cid, 404);
    // Drafts can change during ingestion, so only completed documents supply selectable leaves.
    if (
      source.status === LegalSourceLifecycleStatus.DRAFT &&
      document.ingestionState !== LegalSourceDocumentIngestionState.READY
    )
      catalogFailure(E.INELIGIBLE, cid);

    const chunks = await this.prisma.legalDocumentChunk.findMany({
      where: {
        legalSourceVersionId: source.id,
        documentId: document.documentId,
      },
      orderBy: { locator: "asc" },
      select: SOURCE_PROVISION_CHUNK_SELECT,
    });
    // Keep exact persisted locator-to-chunk identity available for graph evidence.
    return {
      ...composeLegalSourceProvisions({
        sourceVersionId: source.id,
        documentId: document.documentId,
        documentTitle: document.title,
        chunks,
      }),
      chunkIdsByLocator: new Map(
        chunks.map(({ locator, id }) => [locator, id]),
      ),
    };
  }

  /**
   * Business purpose: Keep the source picker focused on rules still to add by hiding leaves the catalog already holds.
   * Business rules:
   * - Only rules saved in the named catalog are hidden; without a catalog the projection is returned untouched.
   * - Identity is the source-version-scoped legalRuleId, so a rule saved from another source version never hides a leaf here.
   * Execution flow:
   * 1. Skip the lookup when no catalog is named or nothing is offered.
   * 2. Read which of the offered rule ids the catalog already stores, in one query.
   * 3. Return the remaining leaves and how many were hidden.
   * Failure cases:
   * - An unknown catalog holds no rules, so nothing is hidden; database failures propagate.
   * Side effects:
   * - Read-only; no rule, catalog or audit row changes.
   */
  private async excludeCatalogRules<T extends { legalRuleId: string }>(
    items: T[],
    catalogId: string | undefined,
  ): Promise<{ items: T[]; alreadyInCatalogCount: number }> {
    if (!catalogId || !items.length) return { items, alreadyInCatalogCount: 0 };
    const held = new Set(
      (
        await this.prisma.legalRule.findMany({
          where: {
            catalogVersionId: catalogId,
            legalRuleId: { in: items.map((item) => item.legalRuleId) },
          },
          select: { legalRuleId: true },
        })
      ).map((row) => row.legalRuleId),
    );
    return {
      items: items.filter((item) => !held.has(item.legalRuleId)),
      alreadyInCatalogCount: held.size,
    };
  }

  /**
   * Business purpose: Browse server-composed legal provision leaves for the source picker.
   * Business rules:
   * - Pagination is applied after the complete document hierarchy has been resolved, so parent context is independent of the current page.
   * - Unclassified, structurally incomplete and non-EFFECTIVE text is never returned as an importable provision.
   * Execution flow:
   * 1. Load and compose the requested pinned source document.
   * 2. When a catalog is named, drop leaves it already holds so the Admin only sees rules still to add.
   * 3. Select a bounded page and attach direct reference previews using the pinned source graph.
   * 4. Return the enriched page, the hidden-leaf count and all explicit classification limitations.
   * Failure cases:
   * - Missing or ineligible source material is rejected by the shared projection authority.
   * Side effects:
   * - May materialize a missing derived graph; no persisted chunk or LegalRule is changed.
   */
  async sourceProvisions(query: LegalRuleSourceProvisionQuery, cid: string) {
    const projection = await this.sourceProvisionProjection(
      query.sourceVersionId,
      query.documentId,
      cid,
    );
    const offered = await this.excludeCatalogRules(
      projection.items,
      query.catalogId,
    );
    const start = (query.page - 1) * query.pageSize;
    const items = offered.items.slice(start, start + query.pageSize);
    // Only map chunk IDs from the requested page to the reused source graph.
    const chunkIds = new Set(
      items.flatMap((item) =>
        item.citationLocatorRefs.flatMap(({ locator }) => {
          const id = projection.chunkIdsByLocator.get(locator);
          return id ? [id] : [];
        }),
      ),
    );
    const graph = items.length
      ? await this.documentGraph.referenceEvidence(
          query.sourceVersionId,
          query.documentId,
          [...chunkIds],
        )
      : null;
    return {
      sourceVersionId: query.sourceVersionId,
      documentId: query.documentId,
      total: offered.items.length,
      alreadyInCatalogCount: offered.alreadyInCatalogCount,
      page: query.page,
      pageSize: query.pageSize,
      items: graph
        ? attachLegalRuleReferenceContext(
            items,
            projection.chunkIdsByLocator,
            graph,
          )
        : items,
      limitations: projection.limitations,
    };
  }

  /**
   * Business purpose: Let an Admin select every eligible leaf of the open source document without paging through it.
   * Business rules:
   * - Only identities from the same server projection that import uses are returned, so a selection can never name an ineligible leaf.
   * - Descriptions and reference previews are excluded; the import recomposes them from the pinned source.
   * Execution flow:
   * 1. Load and compose the requested pinned source document once.
   * 2. When a catalog is named, drop leaves it already holds so a repeat "select all" never re-adds them.
   * 3. Return each remaining leaf's stable rule id and locator in reading order.
   * Failure cases:
   * - Missing versions or documents return NOT_FOUND; ineligible sources, unfinished draft documents or missing required indexes return INELIGIBLE.
   * Side effects:
   * - Read-only; no catalog, LegalRule or graph is created or changed.
   */
  async sourceProvisionIdentities(
    query: LegalRuleSourceProvisionIdentityQuery,
    cid: string,
  ) {
    const projection = await this.sourceProvisionProjection(
      query.sourceVersionId,
      query.documentId,
      cid,
    );
    const offered = await this.excludeCatalogRules(
      projection.items,
      query.catalogId,
    );
    return {
      sourceVersionId: query.sourceVersionId,
      documentId: query.documentId,
      total: offered.items.length,
      alreadyInCatalogCount: offered.alreadyInCatalogCount,
      items: offered.items.map(({ legalRuleId, locator }) => ({
        legalRuleId,
        locator,
      })),
    };
  }

  /**
   * Business purpose: Import many selected source leaves as LegalRules in one fast, all-or-nothing step.
   * Business rules:
   * - The catalog's pinned source is authoritative; clients send only document/locator identities and the catalog revision they saw.
   * - Every named leaf must be a currently eligible projected leaf; one ineligible leaf rejects the whole batch.
   * - The batch consumes a single catalog revision, so concurrent Admin edits still conflict as stale.
   * Execution flow:
   * 1. Resolve the target catalog and its pinned source version.
   * 2. Compose each distinct document once and resolve every requested locator against that projection.
   * 3. Write all resolved rules in one transaction through the shared batch writer.
   * Failure cases:
   * - Missing catalogs return NOT_FOUND; missing or ineligible leaves return INELIGIBLE (or SOURCE_CONTEXT_TOO_LARGE) before any write; stale revisions and citation failures roll back.
   * Side effects:
   * - Upserts the LegalRules, advances the catalog revision once and writes one audit receipt for the batch.
   */
  async importSourceProvisions(
    catalogId: string,
    input: LegalRuleSourceProvisionBatchImport,
    actor: string,
    cid: string,
  ) {
    const catalog = await this.prisma.legalRuleCatalogVersion.findUnique({
      where: { id: catalogId, deletedAt: null },
      select: { id: true, legalSourceVersionId: true },
    });
    if (!catalog) catalogFailure(E.NOT_FOUND, cid, 404);
    const projections = new Map<
      string,
      {
        byLocator: Map<string, LegalRuleSourceProvision>;
        limitations: LegalRuleSourceProvisionLimitation[];
      }
    >();
    const drafts = new Map<string, Omit<LegalRuleWrite, "expectedRevision">>();
    for (const item of input.items) {
      let projected = projections.get(item.documentId);
      if (!projected) {
        const projection = await this.sourceProvisionProjection(
          catalog.legalSourceVersionId,
          item.documentId,
          cid,
        );
        projected = {
          byLocator: new Map(
            projection.items.map((provision) => [provision.locator, provision]),
          ),
          limitations: projection.limitations,
        };
        projections.set(item.documentId, projected);
      }
      const provision = projected.byLocator.get(item.locator);
      if (!provision) {
        if (
          projected.limitations.some(
            (limitation) =>
              limitation.locator === item.locator &&
              limitation.reason ===
                LEGAL_RULE_SOURCE_PROVISION_LIMITATIONS.CONTEXT_TOO_LARGE,
          )
        )
          catalogFailure(E.SOURCE_CONTEXT_TOO_LARGE, cid, 422);
        catalogFailure(E.INELIGIBLE, cid, 422);
      }
      // A repeated identity collapses to one rule instead of failing the batch.
      drafts.set(provision.legalRuleId, {
        legalRuleId: provision.legalRuleId,
        title: provision.title,
        description: provision.description,
        citationLocatorRefs: provision.citationLocatorRefs,
      });
    }
    return this.saveRules(
      catalogId,
      [...drafts.values()],
      input.expectedRevision,
      actor,
      cid,
    );
  }

  /**
   * Business purpose: Import one authoritative source leaf as a LegalRule with its deterministic hierarchical description.
   * Business rules:
   * - The catalog's exact source-version pin is authoritative; clients cannot supply composed text, citations, or a rule identity.
   * - Only a currently eligible projected leaf may be imported, and the existing saveRule path rechecks every citation and catalog revision.
   * Execution flow:
   * 1. Resolve the target catalog and its pinned source version.
   * 2. Recompute the complete source projection and locate the requested document/leaf identity.
   * 3. Save the server-created rule fields through the existing catalog authority.
   * Failure cases:
   * - Missing or ineligible leaves reject; excessive source context returns a typed SOURCE_CONTEXT_TOO_LARGE problem.
   * Side effects:
   * - Upserts one LegalRule and writes the existing catalog audit event through saveRule.
   */
  async importSourceProvision(
    catalogId: string,
    input: LegalRuleSourceProvisionImport,
    actor: string,
    cid: string,
  ) {
    const catalog = await this.prisma.legalRuleCatalogVersion.findUnique({
      where: { id: catalogId, deletedAt: null },
      select: { id: true, legalSourceVersionId: true },
    });
    if (!catalog) catalogFailure(E.NOT_FOUND, cid, 404);
    const projection = await this.sourceProvisionProjection(
      catalog.legalSourceVersionId,
      input.documentId,
      cid,
    );
    const provision = projection.items.find(
      (item) => item.locator === input.locator,
    );
    if (!provision) {
      if (
        projection.limitations.some(
          (limitation) =>
            limitation.locator === input.locator &&
            limitation.reason ===
              LEGAL_RULE_SOURCE_PROVISION_LIMITATIONS.CONTEXT_TOO_LARGE,
        )
      )
        catalogFailure(E.SOURCE_CONTEXT_TOO_LARGE, cid, 422);
      catalogFailure(E.INELIGIBLE, cid, 422);
    }
    return this.saveRule(
      catalogId,
      {
        legalRuleId: provision.legalRuleId,
        title: provision.title,
        description: provision.description,
        citationLocatorRefs: provision.citationLocatorRefs,
        expectedRevision: input.expectedRevision,
      },
      actor,
      cid,
      { fromSourceProvision: true },
    );
  }

  /**
   * Business purpose: Create an editable canonical catalog populated from the chosen library version.
   * Business rules:
   * - An Admin pins one version. Drafts must have completed ingestion; published versions also require a validated index.
   * - Only eligible provision leaves become rules, using the same projection as source imports.
   * - A version name is unique among live catalogs only. The catalog rule limit applies to initialization.
   * Execution flow:
   * 1. Lock the chosen library version against concurrent ingestion and check source eligibility.
   * 2. Reject a live duplicate and compose rules from each source document.
   * 3. Insert the catalog, rules and audit together at the initial revision.
   * Failure cases:
   * - Ineligible versions, unfinished ingestion or zero eligible rules return INELIGIBLE. A catalog over the cap returns TOO_LARGE.
   * - A live duplicate name returns 409 VERSION_EXISTS, including a concurrent winner. Persistence failures roll back all writes.
   * Side effects:
   * - Creates one catalog, its source-derived rules and one audit event. Preparation remains an explicit action.
   */
  async create(
    input: { version: string; legalSourceVersionId: string },
    actor: string,
    cid: string,
  ) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Source mutations lock this same row. Hold it while projecting so a draft cannot change underneath the seed.
        await tx.$queryRaw`SELECT id FROM "LegalSourceVersion" WHERE id = ${input.legalSourceVersionId} FOR UPDATE`;
        const source = await tx.legalSourceVersion.findUnique({
          where: {
            id: input.legalSourceVersionId,
            status: { not: LegalSourceLifecycleStatus.INVALID },
          },
          include: {
            retrievalIndexes: {
              where: {
                status: LegalRetrievalIndexStatus.VALID,
                validatedAt: { not: null },
                validationManifestRef: { not: null },
              },
              take: 1,
            },
          },
        });
        if (
          !source ||
          (source.status !== LegalSourceLifecycleStatus.DRAFT &&
            ((source.status !== LegalSourceLifecycleStatus.ACTIVE &&
              source.status !== LegalSourceLifecycleStatus.SUPERSEDED) ||
              source.retrievalIndexes.length === 0))
        )
          catalogFailure(E.INELIGIBLE, cid);
        if (
          await tx.legalRuleCatalogVersion.findFirst({
            where: { version: input.version, deletedAt: null },
            select: { id: true },
          })
        )
          catalogFailure(E.VERSION_EXISTS, cid, 409);
        // Reject unfinished documents before creating anything so the catalog represents the whole chosen version.
        const documents = await tx.legalSourceDocument.findMany({
          where: { legalSourceVersionId: source.id },
          orderBy: { documentId: "asc" },
          select: { documentId: true, title: true, ingestionState: true },
        });
        if (
          documents.some(
            ({ ingestionState }) =>
              ingestionState !== LegalSourceDocumentIngestionState.READY,
          )
        )
          catalogFailure(E.INELIGIBLE, cid);

        // Project one complete document at a time so hierarchy is preserved and the rule cap never silently truncates.
        const rules: LegalRuleSourceProvision[] = [];
        for (const document of documents) {
          const chunks = await tx.legalDocumentChunk.findMany({
            where: {
              legalSourceVersionId: source.id,
              documentId: document.documentId,
            },
            orderBy: { locator: "asc" },
            select: SOURCE_PROVISION_CHUNK_SELECT,
          });
          const { items } = composeLegalSourceProvisions({
            sourceVersionId: source.id,
            documentId: document.documentId,
            documentTitle: document.title,
            chunks,
          });
          if (rules.length + items.length > LEGAL_RULE_LIMITS.catalogRules)
            catalogFailure(E.TOO_LARGE, cid);
          for (const item of items) rules.push(item);
        }
        if (rules.length === 0) catalogFailure(E.INELIGIBLE, cid);

        const catalog = await tx.legalRuleCatalogVersion.create({
          data: { ...input, createdBy: actor, updatedBy: actor },
        });
        // Persist only canonical rule fields with exact source citations. Initialization owns the first revision.
        await tx.legalRule.createMany({
          data: rules.map(
            ({ legalRuleId, title, description, citationLocatorRefs }) => ({
              catalogVersionId: catalog.id,
              legalRuleId,
              title,
              description,
              citationLocatorRefs,
              authoredBy: actor,
              updatedBy: actor,
            }),
          ),
        });
        await this.record(tx, EVENTS.SAVED, catalog.id, actor, cid, {
          revision: catalog.revision,
          legalSourceVersionId: source.id,
          importedCount: rules.length,
        });
        return catalog;
      });
    } catch (error) {
      // A concurrent create can pass the pre-check and lose at the partial unique index.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002"
      )
        catalogFailure(E.VERSION_EXISTS, cid, 409);
      throw error;
    }
  }

  /**
   * Business purpose: Delete an idle LegalRule catalog so an Admin can start over, including after
   * a preparation attempt failed.
   * Business rules:
   * - Cannot delete a catalog while associated rule preparation runs are queued or active.
   * - Preparation results and confirmed selections are immutable history (database triggers reject
   *   their deletion), so a catalog that owns any is archived (hidden, name released), never purged.
   * - A catalog with no history is removed permanently together with its rules.
   * Execution flow:
   * 1. Load the live catalog row and verify existence.
   * 2. Ensure no active preparation runs are in flight.
   * 3. Archive when immutable history exists, otherwise delete rules and the catalog.
   * 4. Record audit trail evidence.
   * Failure cases:
   * - Missing or already archived catalogs return 404; active runs return 409 conflict.
   * Side effects:
   * - Sets deletedAt (history kept) or removes the catalog and child records atomically, and writes
   *   an audit event.
   */
  async deleteCatalog(catalogId: string, actor: string, cid: string) {
    return this.prisma.$transaction(async (tx) => {
      // Why: A selected-rule submit can create a run after an unlocked deletion check.
      // How: Serialize deletion with the same catalog row lock taken by submit/import.
      // Invariant: The unresolved-run query observes all earlier creators before deleting descendants.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "LegalRuleCatalogVersion" WHERE "id" = ${catalogId} FOR UPDATE
      `;
      if (!locked.length) catalogFailure(E.NOT_FOUND, cid, 404);
      const catalog = await tx.legalRuleCatalogVersion.findUnique({
        where: { id: catalogId, deletedAt: null },
      });
      if (!catalog) catalogFailure(E.NOT_FOUND, cid, 404);

      const activeRuns = await tx.preparationRuleResult.findFirst({
        where: {
          preparationRule: {
            legalRule: {
              catalogVersionId: catalogId,
            },
          },
          preparationRun: {
            executionState: {
              // Why: Native cancellation can remain in progress after the Admin request commits.
              // How: Use the canonical unresolved set for the deletion fence.
              // Invariant: Catalog rows cannot be removed while a selected-rule run may still publish.
              in: RULE_SET_PREPARATION_UNRESOLVED_STATES.map(
                (state) => state as AgentExecutionState,
              ),
            },
          },
        },
      });
      if (activeRuns) catalogFailure(E.CONFLICT, cid, 409);

      const hasHistory =
        (await tx.preparationRuleResult.findFirst({
          where: {
            preparationRule: { legalRule: { catalogVersionId: catalogId } },
          },
          select: { id: true },
        })) !== null ||
        (await tx.preparationRuleSelection.findFirst({
          where: { catalogVersionId: catalogId },
          select: { id: true },
        })) !== null;

      if (hasHistory) {
        await tx.legalRuleCatalogVersion.update({
          where: { id: catalogId },
          data: { deletedAt: new Date(), updatedBy: actor },
        });
      } else {
        await tx.preparationRule.deleteMany({
          where: { legalRule: { catalogVersionId: catalogId } },
        });
        await tx.legalRule.deleteMany({
          where: { catalogVersionId: catalogId },
        });
        await tx.legalRuleCatalogVersion.delete({
          where: { id: catalogId },
        });
      }

      await this.record(tx, EVENTS.DELETED, catalogId, actor, cid, {
        version: catalog.version,
        disposition: hasHistory ? "ARCHIVED" : "DELETED",
      });

      return { id: catalogId, deleted: true as const };
    });
  }

  /**
   * Business purpose: Serialize catalog edits and selection against one explicit revision.
   * Business rules:
   * - A stale page cannot overwrite concurrent Admin edits.
   * Execution flow:
   * 1. Lock the catalog row
   * 2. Require its expected revision.
   * Failure cases:
   * - Missing catalogs return 404; mismatched revisions return conflict.
   * Side effects:
   * - Holds the row lock until the caller transaction ends.
   */
  async lock(
    tx: CatalogClient,
    id: string,
    // Omitted when the caller accepts whatever revision the catalog currently has.
    revision: number | undefined,
    cid: string,
  ) {
    const rows = await tx.$queryRaw<
      Array<{ revision: number }>
    >`SELECT "revision" FROM "LegalRuleCatalogVersion" WHERE "id" = ${id} AND "deletedAt" IS NULL FOR UPDATE`;
    if (!rows.length) catalogFailure(E.NOT_FOUND, cid, 404);
    if (revision !== undefined && rows[0].revision !== revision)
      catalogFailure(E.STALE, cid);
  }

  /**
   * Business purpose: Save an explicitly authored LegalRule while keeping downstream artifacts separate.
   * Business rules:
   * - References must resolve to eligible chunks of the pinned source. Only an import projected from a READY draft document can save before the source is indexed.
   * Execution flow:
   * 1. Lock revision
   * 2. Resolve citations
   * 3. Upsert the rule and increment revision
   * 4. Audit.
   * Failure cases:
   * - Stale revisions, unresolved citations, unavailable indexes or catalog overflow roll back.
   * Side effects:
   * - Updates the editable catalog and audit only; never runs extraction or preparation.
   */
  async saveRule(
    catalogId: string,
    input: LegalRuleWrite,
    actor: string,
    cid: string,
    options?: { fromSourceProvision: boolean },
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, catalogId, input.expectedRevision, cid);
      const catalog = await tx.legalRuleCatalogVersion.findUniqueOrThrow({
        where: { id: catalogId },
      });
      const source = await tx.legalSourceVersion.findUniqueOrThrow({
        where: { id: catalog.legalSourceVersionId },
        include: {
          retrievalIndexes: {
            where: {
              status: LegalRetrievalIndexStatus.VALID,
              validatedAt: { not: null },
              validationManifestRef: { not: null },
            },
            take: 1,
          },
        },
      });
      // Only the server-projected import path can write a draft citation without an index.
      if (
        !(
          options?.fromSourceProvision &&
          source.status === LegalSourceLifecycleStatus.DRAFT
        ) &&
        ((source.status !== LegalSourceLifecycleStatus.ACTIVE &&
          source.status !== LegalSourceLifecycleStatus.SUPERSEDED) ||
          !source.retrievalIndexes.length)
      )
        catalogFailure(E.INELIGIBLE, cid);
      const citations = await tx.legalDocumentChunk.findMany({
        where: {
          legalSourceVersionId: source.id,
          OR: input.citationLocatorRefs,
        },
        select: { documentId: true, locator: true, legalEffectStatus: true },
      });
      if (
        input.citationLocatorRefs.some(
          (ref) =>
            !citations.some(
              (chunk) =>
                chunk.documentId === ref.documentId &&
                chunk.locator === ref.locator &&
                isEligibleLegalChunkStatus(chunk.legalEffectStatus),
            ),
        )
      )
        catalogFailure(E.INELIGIBLE, cid);
      const existing = await tx.legalRule.findUnique({
        where: {
          catalogVersionId_legalRuleId: {
            catalogVersionId: catalogId,
            legalRuleId: input.legalRuleId,
          },
        },
      });
      if (
        !existing &&
        (await tx.legalRule.count({
          where: { catalogVersionId: catalogId },
        })) >= LEGAL_RULE_LIMITS.catalogRules
      )
        catalogFailure(E.TOO_LARGE, cid);
      const data = {
        title: input.title,
        description: input.description,
        citationLocatorRefs: input.citationLocatorRefs,
        updatedBy: actor,
      };
      const rule = await tx.legalRule.upsert({
        where: {
          catalogVersionId_legalRuleId: {
            catalogVersionId: catalogId,
            legalRuleId: input.legalRuleId,
          },
        },
        update: data,
        create: {
          ...data,
          catalogVersionId: catalogId,
          legalRuleId: input.legalRuleId,
          authoredBy: actor,
        },
      });
      const updated = await tx.legalRuleCatalogVersion.update({
        where: { id: catalogId },
        data: { revision: { increment: 1 }, updatedBy: actor },
      });
      await this.record(tx, EVENTS.SAVED, rule.id, actor, cid, {
        catalogVersionId: catalogId,
        revision: updated.revision,
      });
      return { rule, catalogRevision: updated.revision };
    });
  }

  /**
   * Business purpose: Save several source-derived LegalRules together so a large selection costs one catalog revision.
   * Business rules:
   * - Batch imports use projected READY draft documents or an indexed ACTIVE or SUPERSEDED source. All citations must remain eligible and the batch advances the revision once.
   * - The catalog rule cap counts only rules that do not already exist.
   * Execution flow:
   * 1. Lock the catalog at the expected revision and check its pinned source lifecycle and applicable index requirement.
   * 2. Resolve every distinct citation in one query.
   * 3. Create new rules in bulk, update existing ones, and increment the revision once.
   * 4. Write one audit receipt naming the saved rule ids.
   * Failure cases:
   * - Stale revisions, unresolved citations, unavailable indexes or catalog overflow roll back the entire batch.
   * Side effects:
   * - Updates the editable catalog and audit only; never runs extraction or preparation.
   */
  async saveRules(
    catalogId: string,
    drafts: Array<Omit<LegalRuleWrite, "expectedRevision">>,
    expectedRevision: number,
    actor: string,
    cid: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lock(tx, catalogId, expectedRevision, cid);
      const catalog = await tx.legalRuleCatalogVersion.findUniqueOrThrow({
        where: { id: catalogId },
      });
      const source = await tx.legalSourceVersion.findUniqueOrThrow({
        where: { id: catalog.legalSourceVersionId },
        include: {
          retrievalIndexes: {
            where: {
              status: LegalRetrievalIndexStatus.VALID,
              validatedAt: { not: null },
              validationManifestRef: { not: null },
            },
            take: 1,
          },
        },
      });
      if (
        // Batch imports already project READY draft documents and recheck citations below.
        source.status !== LegalSourceLifecycleStatus.DRAFT &&
        ((source.status !== LegalSourceLifecycleStatus.ACTIVE &&
          source.status !== LegalSourceLifecycleStatus.SUPERSEDED) ||
          !source.retrievalIndexes.length)
      )
        catalogFailure(E.INELIGIBLE, cid);
      // One OR query covers every distinct citation of the batch.
      const distinctRefs = [
        ...new Map(
          drafts
            .flatMap((draft) => draft.citationLocatorRefs)
            .map((ref) => [`${ref.documentId}\u0000${ref.locator}`, ref]),
        ).values(),
      ];
      const citations = await tx.legalDocumentChunk.findMany({
        where: { legalSourceVersionId: source.id, OR: distinctRefs },
        select: { documentId: true, locator: true, legalEffectStatus: true },
      });
      const eligibleRefs = new Set(
        citations
          .filter((chunk) =>
            isEligibleLegalChunkStatus(chunk.legalEffectStatus),
          )
          .map((chunk) => `${chunk.documentId}\u0000${chunk.locator}`),
      );
      if (
        distinctRefs.some(
          (ref) => !eligibleRefs.has(`${ref.documentId}\u0000${ref.locator}`),
        )
      )
        catalogFailure(E.INELIGIBLE, cid);
      const existingRows = await tx.legalRule.findMany({
        where: {
          catalogVersionId: catalogId,
          legalRuleId: { in: drafts.map((draft) => draft.legalRuleId) },
        },
        select: { legalRuleId: true },
      });
      const existingIds = new Set(existingRows.map((row) => row.legalRuleId));
      const created = drafts.filter(
        (draft) => !existingIds.has(draft.legalRuleId),
      );
      if (
        created.length &&
        (await tx.legalRule.count({ where: { catalogVersionId: catalogId } })) +
          created.length >
          LEGAL_RULE_LIMITS.catalogRules
      )
        catalogFailure(E.TOO_LARGE, cid);
      if (created.length)
        await tx.legalRule.createMany({
          data: created.map((draft) => ({
            catalogVersionId: catalogId,
            legalRuleId: draft.legalRuleId,
            title: draft.title,
            description: draft.description,
            citationLocatorRefs: draft.citationLocatorRefs,
            authoredBy: actor,
            updatedBy: actor,
          })),
        });
      for (const draft of drafts.filter((item) =>
        existingIds.has(item.legalRuleId),
      ))
        await tx.legalRule.update({
          where: {
            catalogVersionId_legalRuleId: {
              catalogVersionId: catalogId,
              legalRuleId: draft.legalRuleId,
            },
          },
          data: {
            title: draft.title,
            description: draft.description,
            citationLocatorRefs: draft.citationLocatorRefs,
            updatedBy: actor,
          },
        });
      const updated = await tx.legalRuleCatalogVersion.update({
        where: { id: catalogId },
        data: { revision: { increment: 1 }, updatedBy: actor },
      });
      await this.record(tx, EVENTS.SAVED, catalogId, actor, cid, {
        catalogVersionId: catalogId,
        revision: updated.revision,
        legalRuleIds: drafts.map((draft) => draft.legalRuleId),
      });
      return {
        importedCount: drafts.length,
        catalogRevision: updated.revision,
      };
    });
  }

  /**
   * Business purpose: Project eligibility and preparation freshness from canonical rows.
   * Business rules:
   * - No model calls; a VALID index and every exact citation are required. A list window preserves its requested rule order. Counts reflect the latest parseable persisted output; PREPARED additionally requires a successful run and a matching current input snapshot, source pin, and fingerprint.
   * - Draft eligibility is explicit for internal preparation and browsing. Publication projections require an ACTIVE or SUPERSEDED source.
   * - Model-free imports count validated Assessment Rules without investigation goals. Worker results must carry an explicit goal to count.
   * Execution flow:
   * 1. Read catalog/rules/latest results
   * 2. Resolve chunk metadata in one query
   * 3. Compute pins and state.
   * Failure cases:
   * - Missing catalogs reject; unavailable sources and citations remain visible as ineligible.
   * Side effects:
   * - Read-only transaction queries.
   */
  async entries(
    tx: CatalogClient,
    catalogId: string,
    cid: string,
    options: Partial<LegalRuleProjectionWindow> & {
      allowDraftSource?: boolean;
      includeReferenceContext?: boolean;
    } = {},
  ) {
    const {
      ruleIds,
      allowDraftSource,
      includeReferenceContext = true,
    } = options;
    const allowedSourceStatuses = allowDraftSource
      ? PREPARATION_SOURCE_STATUSES
      : PUBLISHABLE_SOURCE_STATUSES;
    const catalog = await tx.legalRuleCatalogVersion.findUnique({
      where: { id: catalogId, deletedAt: null },
      include: {
        legalSourceVersion: {
          include: {
            retrievalIndexes: {
              where: {
                status: LegalRetrievalIndexStatus.VALID,
                validatedAt: { not: null },
                validationManifestRef: { not: null },
              },
              orderBy: { createdAt: "desc" },
              take: 1,
            },
          },
        },
        rules: {
          // List callers provide an ordered ID window; existing selection callers still read the full catalog.
          where: ruleIds ? { id: { in: [...ruleIds] } } : undefined,
          orderBy: { legalRuleId: "asc" },
          take: ruleIds ? undefined : LEGAL_RULE_LIMITS.catalogRules + 1,
          include: {
            preparation: {
              include: {
                results: {
                  orderBy: { revision: "desc" },
                  take: 1,
                  include: { preparationRun: true },
                },
              },
            },
          },
        },
      },
    });
    if (!catalog) catalogFailure(E.NOT_FOUND, cid, 404);
    if (!ruleIds && catalog.rules.length > LEGAL_RULE_LIMITS.catalogRules)
      catalogFailure(E.TOO_LARGE, cid);
    if (ruleIds) {
      // Database IN predicates do not preserve input order. Restore the page order inside the same snapshot.
      const position = new Map(ruleIds.map((id, index) => [id, index]));
      catalog.rules.sort(
        (left, right) => position.get(left.id)! - position.get(right.id)!,
      );
    }
    const source = catalog.legalSourceVersion;
    const index = source.retrievalIndexes[0];
    const refs = [
      ...new Map(
        catalog.rules
          .flatMap((rule) =>
            z.array(legalRuleCitationSchema).parse(rule.citationLocatorRefs),
          )
          .map((ref) => [canonicalJson(ref), ref]),
      ).values(),
    ];
    // Fetch exact ancestors and their transport parts, even for older manually selected leaf refs.
    // All queries remain scoped to the same immutable source version and document.
    const ancestorRefs = [
      ...new Map(
        refs
          .flatMap((ref) =>
            preparationAncestorLocators(ref.locator).map((locator) => ({
              documentId: ref.documentId,
              locator,
            })),
          )
          .map((ref) => [canonicalJson(ref), ref]),
      ).values(),
    ];
    const chunks = refs.length
      ? await tx.legalDocumentChunk.findMany({
          where: {
            legalSourceVersionId: source.id,
            OR: [
              ...refs,
              ...ancestorRefs,
              ...ancestorRefs.map((ref) => ({
                documentId: ref.documentId,
                locator: { startsWith: `${ref.locator}::part-` },
              })),
            ],
          },
          select: {
            id: true,
            documentId: true,
            locator: true,
            contentSha256: true,
            legalEffectStatus: true,
            hierarchy: true,
          },
        })
      : [];
    const byLocator = new Map(
      chunks.map((chunk) => [
        canonicalJson([chunk.documentId, chunk.locator]),
        chunk,
      ]),
    );
    // Index only exact ancestor locators; do not treat other prefix matches as legal context.
    const byProvision = new Map<string, typeof chunks>();
    for (const chunk of chunks) {
      const key = canonicalJson([chunk.documentId, baseLocator(chunk.locator)]);
      const group = byProvision.get(key) ?? [];
      group.push(chunk);
      byProvision.set(key, group);
    }
    // Preload reference graphs once per document so list items can surface cross-references
    // (e.g. "khoản 1 Điều này") on the rule-selection screen without altering preparation input.
    // Callers that never inspect referenceContext (e.g. activation) opt out to skip graph queries.
    const listReferenceGraphs = new Map<
      string,
      Awaited<ReturnType<LegalDocumentGraphService["referenceEvidence"]>>
    >();
    if (
      includeReferenceContext &&
      chunks.length > 0 &&
      typeof this.documentGraph?.referenceEvidence === "function"
    ) {
      const chunksByDoc = new Map<string, string[]>();
      for (const chunk of chunks) {
        const ids = chunksByDoc.get(chunk.documentId) ?? [];
        ids.push(chunk.id);
        chunksByDoc.set(chunk.documentId, ids);
      }
      for (const [docId, docChunkIds] of chunksByDoc) {
        try {
          listReferenceGraphs.set(
            docId,
            await this.documentGraph.referenceEvidence(
              source.id,
              docId,
              docChunkIds,
              {
                tx,
              },
            ),
          );
        } catch {
          // Do not fail catalog listing if a source version has no materialized reference graph yet.
        }
      }
    }
    const items = catalog.rules.map((rule) => {
      const explicitRefs = z
        .array(legalRuleCitationSchema)
        .parse(rule.citationLocatorRefs);
      const citations = explicitRefs.map((ref) =>
        byLocator.get(canonicalJson([ref.documentId, ref.locator])),
      );
      const seen = new Set(
        citations.flatMap((chunk) => (chunk ? [chunk.id] : [])),
      );
      for (const ref of explicitRefs) {
        for (const locator of preparationAncestorLocators(ref.locator)) {
          const parents =
            byProvision.get(canonicalJson([ref.documentId, locator])) ?? [];
          // Only complete effective parent groups contribute operative context; missing parents
          // remain missing (metadata must not be promoted into a synthetic citation).
          if (
            !parents.every(
              (chunk) =>
                chunk.legalEffectStatus === LegalEffectStatus.EFFECTIVE,
            )
          )
            continue;
          for (const parent of [...parents].sort((a, b) =>
            a.locator.localeCompare(b.locator, "en", { numeric: true }),
          )) {
            if (!seen.has(parent.id)) {
              citations.push(parent);
              seen.add(parent.id);
            }
          }
        }
      }
      const reason = !allowedSourceStatuses.includes(source.status)
        ? R.SOURCE_UNAVAILABLE
        : !index
          ? R.INDEX_UNAVAILABLE
          : !citations.length ||
              citations.length > 64 ||
              citations.some(
                (ref) =>
                  !ref || !isEligibleLegalChunkStatus(ref.legalEffectStatus),
              )
            ? R.CITATION_INVALID
            : null;
      const input: PreparationRuleInput | null =
        reason || !citations.length
          ? null
          : {
              ruleId: rule.id,
              legalRuleId: rule.legalRuleId,
              title: rule.title,
              description: rule.description,
              catalogVersionId: catalog.id,
              catalogVersion: catalog.version,
              catalogRevision: catalog.revision,
              legalSourceVersionId: source.id,
              sourceVersion: source.version,
              indexId: index.id,
              indexContentHash: index.contentHash,
              citations: citations.map((chunk) => ({
                chunkId: chunk!.id,
                documentId: chunk!.documentId,
                locator: chunk!.locator,
                contentSha256: chunk!.contentSha256,
                content: "",
                // Preserve all source hierarchy metadata verbatim, not a fixed field subset.
                ...(chunk!.hierarchy !== undefined
                  ? { hierarchy: z.json().parse(chunk!.hierarchy) }
                  : {}),
              })),
            };
      const last = rule.preparation?.results[0] ?? null;
      const currentResult = Boolean(
        last &&
        input &&
        last.preparationRun.legalSourceVersionId === source.id &&
        matchesCurrentPreparationInput(last, input),
      );
      // Why: Pending native cancellation is an unresolved run, not a failed/stale catalog result.
      // How: Project every canonical unresolved execution state to the existing in-progress UI state.
      // Invariant: Admin status remains pending until durable cancellation reaches a terminal state.
      const state = reason
        ? S.INELIGIBLE
        : !last
          ? S.NOT_PREPARED
          : RULE_SET_PREPARATION_UNRESOLVED_STATES.some(
                (unresolved) =>
                  unresolved === last.preparationRun.executionState,
              )
            ? S.RUNNING
            : !currentResult
              ? S.STALE
              : last.preparationRun.executionState ===
                  AgentExecutionState.SUCCEEDED
                ? S.PREPARED
                : S.FAILED;
      const parsedOutput = last?.output
        ? preparationRuleOutputSchema.safeParse(last.output)
        : null;
      // The import contract omits worker goals. Check the server-generated run key
      // so stored imports count and worker outputs still require an explicit goal.
      const isImportedResult =
        last?.preparationRun.idempotencyKey ===
        `${IMPORTED_RULE_RUN_KEY_PREFIX}${last?.preparationRuleId}:${last?.revision}`;
      const rawAssessmentRules =
        last?.output &&
        typeof last.output === "object" &&
        !Array.isArray(last.output) &&
        Array.isArray((last.output as Record<string, unknown>).assessmentRules)
          ? ((last.output as Record<string, unknown>)
              .assessmentRules as unknown[])
          : [];
      const assessmentRuleCount =
        state === S.PREPARED && parsedOutput?.success
          ? isImportedResult
            ? parsedOutput.data.assessmentRules.length
            : rawAssessmentRules.filter((rule) => {
                if (!rule || typeof rule !== "object" || Array.isArray(rule))
                  return false;
                const goals = (rule as Record<string, unknown>)
                  .investigationGoals;
                return (
                  Array.isArray(goals) &&
                  goals.some(
                    (goal) =>
                      typeof goal === "string" && goal.trim().length > 0,
                  )
                );
              }).length
          : 0;
      // Collect resolved cross-reference previews for this rule's citations when available.
      const listRefs: NonNullable<LegalRuleListItem["referenceContext"]> = [];
      const seenRefIds = new Set<string>();
      for (const docId of new Set(
        citations.flatMap((chunk) => (chunk ? [chunk.documentId] : [])),
      )) {
        const graph = listReferenceGraphs.get(docId);
        if (!graph) continue;
        const docChunkIds = citations
          .filter((chunk): chunk is NonNullable<typeof chunk> =>
            Boolean(chunk && chunk.documentId === docId),
          )
          .map((chunk) => chunk.id);
        for (const ref of previewReferencesForChunks(graph, docChunkIds)) {
          if (!seenRefIds.has(ref.referenceId)) {
            seenRefIds.add(ref.referenceId);
            listRefs.push(ref);
          }
        }
      }
      return {
        id: rule.id,
        legalRuleId: rule.legalRuleId,
        title: rule.title,
        description: rule.description,
        // Use validated locators so the list and selection can match exact source document IDs.
        citationLocatorRefs: explicitRefs,
        state,
        ineligibleReason: reason,
        lastResultId: last?.id ?? null,
        lastRunId: last?.preparationRunId ?? null,
        lastResultRevision: last?.revision ?? null,
        lastOutcome: last?.preparationRun.executionState ?? null,
        assessmentRuleCount,
        ...(listRefs.length ? { referenceContext: listRefs } : {}),
        input,
      };
    });
    return { catalog, items };
  }

  /**
   * Business purpose: Page searchable rule eligibility on the server, independently of browser selection.
   * Business rules:
   * - Filtering never changes a previously persisted selection. Pages follow the pinned source's document and provision order. Ordinary and file-only browsing hydrate only the requested page.
   * - Normal browsing shows draft Preparation results. The prepared-with-Assessment-Rules filter supplies Activation candidates and excludes drafts.
   * Execution flow:
   * 1. Read and order only rule IDs and citation metadata under RepeatableRead.
   * 2. For ordinary or file-only browsing, count eligible rules in PostgreSQL and project the requested page.
   * 3. For search and derived filters, read ordered rules in bounded windows and retain only the requested page.
   * Failure cases:
   * - Missing/oversized catalogs reject without an invented empty result.
   * Side effects:
   * - Read-only repeatable-read transaction.
   */
  async list(catalogId: string, query: LegalRuleList, cid: string) {
    // Why: State and eligibility depend on source pins and output fingerprints that cannot safely be counted by a plain SQL predicate.
    // How: Fold fixed-size ordered projections into totals and retain only the requested page.
    // Invariant: RepeatableRead prevents catalog changes from shifting offset windows during one response.
    return this.prisma.$transaction(
      async (tx) => {
        // Resolve the complete order from compact metadata before requesting any rule content or preparation results.
        const sourceOrder = await tx.legalRuleCatalogVersion.findUnique({
          where: { id: catalogId, deletedAt: null },
          select: {
            id: true,
            version: true,
            revision: true,
            legalSourceVersionId: true,
            legalSourceVersion: {
              select: {
                documents: {
                  orderBy: [{ createdAt: "asc" }, { documentId: "asc" }],
                  select: { documentId: true },
                },
              },
            },
            rules: {
              take: LEGAL_RULE_LIMITS.catalogRules + 1,
              select: {
                id: true,
                legalRuleId: true,
                citationLocatorRefs: true,
              },
            },
          },
        });
        if (!sourceOrder) catalogFailure(E.NOT_FOUND, cid, 404);
        if (sourceOrder.rules.length > LEGAL_RULE_LIMITS.catalogRules)
          catalogFailure(E.TOO_LARGE, cid);
        const ids = orderLegalRuleIdsBySource(
          sourceOrder.rules,
          sourceOrder.legalSourceVersion.documents,
          query.documentId,
        );
        const pageStart = (query.page - 1) * query.limit;
        if (!query.search && !query.state && !query.withAssessmentRules) {
          // Why: Browsing without a derived-state filter does not need to hydrate every rule to count them.
          // How: Count catalog membership and source/citation eligibility in PostgreSQL, then project only the requested page.
          // Invariant: The same pinned source, VALID index and EFFECTIVE/UNKNOWN chunk rules decide eligibility as entries().
          const page = await this.entries(tx, catalogId, cid, {
            ruleIds: ids.slice(pageStart, pageStart + query.limit),
            allowDraftSource: true,
          });
          const eligibleRows = await tx.$queryRaw<Array<{ eligible: bigint }>>(
            Prisma.sql`
              SELECT COUNT(*)::bigint AS eligible
              FROM "LegalRule" AS rule
              JOIN "LegalRuleCatalogVersion" AS catalog ON catalog."id" = rule."catalogVersionId"
              JOIN "LegalSourceVersion" AS source ON source."id" = catalog."legalSourceVersionId"
              WHERE catalog."id" = ${catalogId}
                ${
                  query.documentId
                    ? Prisma.sql`
                  AND rule."citationLocatorRefs" @> jsonb_build_array(
                    jsonb_build_object('documentId', ${query.documentId}::text)
                  )
                `
                    : Prisma.empty
                }
                AND source."status"::text IN (${Prisma.join(PREPARATION_SOURCE_STATUSES)})
                AND EXISTS (
                  SELECT 1 FROM "LegalRetrievalIndex" AS index_row
                  WHERE index_row."legalSourceVersionId" = source."id"
                    AND index_row."status"::text = ${LegalRetrievalIndexStatus.VALID}
                    AND index_row."validatedAt" IS NOT NULL
                    AND index_row."validationManifestRef" IS NOT NULL
                )
                AND jsonb_typeof(rule."citationLocatorRefs") = 'array'
                AND jsonb_array_length(
                  CASE WHEN jsonb_typeof(rule."citationLocatorRefs") = 'array'
                    THEN rule."citationLocatorRefs" ELSE '[]'::jsonb END
                ) > 0
                AND NOT EXISTS (
                  SELECT 1
                  FROM jsonb_array_elements(
                    CASE WHEN jsonb_typeof(rule."citationLocatorRefs") = 'array'
                      THEN rule."citationLocatorRefs" ELSE '[]'::jsonb END
                  ) AS citation(ref)
                  WHERE NOT EXISTS (
                    SELECT 1 FROM "LegalDocumentChunk" AS chunk
                    WHERE chunk."legalSourceVersionId" = source."id"
                      AND chunk."documentId" = citation.ref->>'documentId'
                      AND chunk."locator" = citation.ref->>'locator'
                      AND chunk."legalEffectStatus"::text IN (${LegalEffectStatus.EFFECTIVE}, ${LegalEffectStatus.UNKNOWN})
                  )
                )
            `,
          );
          return {
            catalogVersionId: page.catalog.id,
            catalogVersion: page.catalog.version,
            catalogRevision: page.catalog.revision,
            legalSourceVersionId: page.catalog.legalSourceVersionId,
            total: ids.length,
            eligibleTotal: Number(eligibleRows[0]?.eligible ?? 0),
            page: query.page,
            limit: query.limit,
            items: page.items.map((item) =>
              legalRuleListItemSchema.parse(item),
            ),
          };
        }
        let total = 0;
        let eligibleTotal = 0;
        const pageItems: ReturnType<LegalRuleCatalogService["filter"]> = [];
        // Catalog metadata was read with the sort keys, so an empty file needs no rule projection.
        for (
          let start = 0;
          start < ids.length;
          start += LIST_PROJECTION_BATCH_SIZE
        ) {
          const batch = await this.entries(tx, catalogId, cid, {
            ruleIds: ids.slice(start, start + LIST_PROJECTION_BATCH_SIZE),
            allowDraftSource: !query.withAssessmentRules,
          });
          const matching = this.filter(batch.items, query);
          for (const item of matching) {
            if (!item.ineligibleReason) eligibleTotal += 1;
            if (total >= pageStart && pageItems.length < query.limit)
              pageItems.push(item);
            total += 1;
          }
        }
        return {
          catalogVersionId: sourceOrder.id,
          catalogVersion: sourceOrder.version,
          catalogRevision: sourceOrder.revision,
          legalSourceVersionId: sourceOrder.legalSourceVersionId,
          total,
          eligibleTotal,
          page: query.page,
          limit: query.limit,
          items: pageItems.map((item) => legalRuleListItemSchema.parse(item)),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  /**
   * Business purpose: Apply the same server filter to page reads and Select all matching.
   * Business rules:
   * - Search spans stable identity, title, description and citation text; state and cited-document filtering are exact. A rule citing several documents belongs to each. Assessment Rule filtering requires a current PREPARED result with a non-zero persisted rule count.
   * Execution flow:
   * 1. Normalize search
   * 2. Retain matching entries.
   * Failure cases:
   * - Boundary schemas reject invalid filters before this pure operation.
   * Side effects:
   * - Returns matching rows without mutating catalog, selection or run state.
   */
  filter<
    T extends {
      legalRuleId: string;
      title: string;
      description: string;
      citationLocatorRefs: LegalRuleListItem["citationLocatorRefs"];
      state: string;
      assessmentRuleCount: number;
    },
  >(items: T[], query: LegalRuleFilter): T[] {
    const search = query.search.toLocaleLowerCase("en-US");
    return items.filter(
      (item) =>
        (!query.state || item.state === query.state) &&
        // Match explicit citations only; references discovered during preparation do not refile a rule.
        (!query.documentId ||
          item.citationLocatorRefs.some(
            (ref) => ref.documentId === query.documentId,
          )) &&
        (!query.withAssessmentRules ||
          (item.state === S.PREPARED && item.assessmentRuleCount > 0)) &&
        (!search ||
          `${item.legalRuleId} ${item.title} ${item.description} ${JSON.stringify(item.citationLocatorRefs)}`
            .toLocaleLowerCase("en-US")
            .includes(search)),
    );
  }

  /**
   * Business purpose: Freeze the exact explicit or all-matching eligible selection before confirmation.
   * Business rules:
   * - Empty/foreign/ineligible IDs reject; all-matching spans the server result, never the visible page. Only this actor may submit it.
   * - Indexed drafts may be selected for internal Preparation under the same citation and original-source admission rules.
   * Execution flow:
   * 1. Lock catalog revision
   * 2. Resolve selected entries and exact content
   * 3. Save scope, inputs and fingerprint atomically.
   * Failure cases:
   * - Invalid, stale, empty, ineligible or oversized selections roll back without dispatch.
   * Side effects:
   * - Persists a selection preview and audit. Materializes missing draft reference evidence when needed. Creates no Preparation Rule or model work.
   */
  async select(request: LegalRuleSelection, actor: string, cid: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lock(
        tx,
        request.catalogVersionId,
        request.expectedRevision,
        cid,
      );
      // The selection is used by Prepare. Publication reads its own strict source projection.
      const { items } = await this.entries(tx, request.catalogVersionId, cid, {
        allowDraftSource: true,
      });
      const ids = new Set(request.ruleIds);
      const selected =
        request.mode === MODES.ALL_MATCHING
          ? this.filter(items, request.filters).filter(
              (item) => !item.ineligibleReason,
            )
          : items.filter((item) => ids.has(item.id));
      if (request.mode === MODES.EXPLICIT && ids.size !== selected.length)
        catalogFailure(E.INELIGIBLE, cid);
      if (!selected.length) catalogFailure(E.EMPTY, cid, 422);
      if (
        request.mode === MODES.EXPLICIT &&
        (ids.size !== selected.length || selected.some((item) => !item.input))
      )
        catalogFailure(E.INELIGIBLE, cid);
      const inputs = await this.hydrate(
        tx,
        selected.map((item) => item.input!),
        cid,
        { allowDraftSource: true, includeReferenceContext: true },
      );
      if (Buffer.byteLength(JSON.stringify(inputs), "utf8") > 16 * 1024 * 1024)
        catalogFailure(E.TOO_LARGE, cid, 422);
      const fingerprint = sha256Hex(
        canonicalJson(inputs.map(preparationInputFingerprint)),
      );
      const selection = await tx.preparationRuleSelection.create({
        data: {
          catalogVersionId: request.catalogVersionId,
          catalogRevision: request.expectedRevision,
          createdBy: actor,
          scope: request,
          inputs: inputs,
          fingerprint,
        },
      });
      await this.record(tx, EVENTS.SELECTED, selection.id, actor, cid, {
        selectedCount: inputs.length,
        fingerprint,
      });
      return {
        selectionId: selection.id,
        selectedCount: inputs.length,
        ruleIds: inputs.map((input) => input.ruleId),
        catalogRevision: selection.catalogRevision,
        scope: request,
        fingerprint,
      };
    }, DRAFT_PREPARATION_TRANSACTION);
  }

  /**
   * Business purpose: Pin exact source bytes for selected rule execution.
   * Business rules:
   * - Every chunk/hash and any pinned hierarchy metadata must still match; content is loaded only for selected inputs and never synthesized.
   * - New selections pin full reference hierarchies; existing reference snapshots must match their original graph before execution.
   * - New selected preparation, regeneration, model-free import and publication use admitted official originals.
   * - Only internal Preparation callers opt in to draft source hydration. Every caller still requires the same validated index and exact content pins.
   * Execution flow:
   * 1. Require source admission, then read selected chunks
   * 2. Verify stored and computed hashes
   * 3. Resolve full reference hierarchies and validate complete snapshots without truncating them.
   * Failure cases:
   * - Missing/changed/empty source content, unavailable graph evidence or oversized context rejects before dispatch.
   * Side effects:
   * - Returns source content for durable pinning and may persist a missing graph for a new draft snapshot.
   */
  async hydrate(
    tx: CatalogClient,
    inputs: PreparationRuleInput[],
    cid: string,
    { includeReferenceContext = false, allowDraftSource = false } = {},
  ) {
    // All selected authoring paths enter here before writing results or dispatching agents.
    // Keep historical browsing independent of admission for new work.
    for (const versionId of new Set(
      inputs.map((input) => input.legalSourceVersionId),
    )) {
      await this.authority.requireVersion(tx, versionId, cid);
    }
    const indexes = await tx.legalRetrievalIndex.findMany({
      where: {
        id: { in: [...new Set(inputs.map((input) => input.indexId))] },
        status: LegalRetrievalIndexStatus.VALID,
        validatedAt: { not: null },
        validationManifestRef: { not: null },
      },
      include: { legalSourceVersion: { select: { status: true } } },
    });
    const byIndex = new Map(indexes.map((index) => [index.id, index]));
    // Draft Preparation uses the same live index checks as publication, with its own allowed source states.
    const allowedSourceStatuses = allowDraftSource
      ? PREPARATION_SOURCE_STATUSES
      : PUBLISHABLE_SOURCE_STATUSES;
    for (const input of inputs) {
      const index = byIndex.get(input.indexId);
      if (
        !index ||
        index.legalSourceVersionId !== input.legalSourceVersionId ||
        index.contentHash !== input.indexContentHash ||
        !allowedSourceStatuses.includes(index.legalSourceVersion.status)
      )
        catalogFailure(E.INELIGIBLE, cid);
    }
    const chunks = await tx.legalDocumentChunk.findMany({
      where: {
        id: {
          in: [
            ...new Set(
              inputs.flatMap((input) =>
                input.citations.map((ref) => ref.chunkId),
              ),
            ),
          ],
        },
      },
    });
    const byId = new Map(chunks.map((chunk) => [chunk.id, chunk]));
    const hydrated = inputs.map((input) =>
      preparationRuleInputSchema.parse({
        ...input,
        citations: input.citations.map((ref) => {
          const chunk = byId.get(ref.chunkId);
          // Why: Windows CRLF and Unix LF newlines must produce identical hash verification to avoid false rejections.
          // How: Normalize carriage returns (\r\n to \n) before computing sha256Hex for chunk verification.
          // Invariant: Pinned canonical source hashes remain compatible across OS environments.
          const normalizedContent = chunk
            ? chunk.content.replace(/\r\n/gu, "\n")
            : "";
          const expectedHash = ref.contentSha256.replace(/^sha256:/u, "");
          const matchesHash =
            chunk &&
            (chunk.contentSha256 === ref.contentSha256 ||
              chunk.contentSha256.replace(/^sha256:/u, "") === expectedHash) &&
            (sha256Hex(chunk.content) === expectedHash ||
              sha256Hex(normalizedContent) === expectedHash);

          if (
            !chunk ||
            !chunk.content.trim() ||
            chunk.legalSourceVersionId !== input.legalSourceVersionId ||
            chunk.documentId !== ref.documentId ||
            chunk.locator !== ref.locator ||
            !matchesHash ||
            // Historical snapshots without metadata retain their original pins. New inputs bind it exactly.
            (ref.hierarchy !== undefined &&
              canonicalJson(ref.hierarchy) !==
                canonicalJson(chunk.hierarchy)) ||
            !isEligibleLegalChunkStatus(chunk.legalEffectStatus)
          )
            catalogFailure(E.INELIGIBLE, cid);
          return { ...ref, content: chunk.content };
        }),
      }),
    );

    // New selections pin complete reference context; historical snapshots keep their
    // original bytes. Batch graph reads by document/version/materialization, not rule.
    const requests = new Map<
      string,
      {
        versionId: string;
        documentId: string;
        materializationId?: string;
        draft: boolean;
        chunkIds: Set<string>;
      }
    >();
    for (const input of hydrated) {
      if (!includeReferenceContext && !input.referenceContext) continue;
      for (const ref of input.citations) {
        const key = canonicalJson([
          input.legalSourceVersionId,
          ref.documentId,
          input.referenceContext?.materializationId ?? null,
        ]);
        const request = requests.get(key) ?? {
          versionId: input.legalSourceVersionId,
          documentId: ref.documentId,
          materializationId: input.referenceContext?.materializationId,
          draft:
            byIndex.get(input.indexId)?.legalSourceVersion.status ===
            LegalSourceLifecycleStatus.DRAFT,
          chunkIds: new Set<string>(),
        };
        request.chunkIds.add(ref.chunkId);
        requests.set(key, request);
      }
    }
    const graphs = new Map<
      string,
      Awaited<ReturnType<LegalDocumentGraphService["referenceEvidence"]>>
    >();
    for (const [key, request] of requests) {
      graphs.set(
        key,
        await this.documentGraph.referenceEvidence(
          request.versionId,
          request.documentId,
          [...request.chunkIds],
          {
            tx,
            materializationId: request.materializationId,
            // Only a new validated draft snapshot can build missing reference evidence. Existing pins must still resolve as recorded.
            materializeIfMissing: request.draft && !request.materializationId,
          },
        ),
      );
    }
    const enriched = hydrated.map((input) => {
      if (!includeReferenceContext && !input.referenceContext) return input;
      let materializationId: string | undefined;
      const references = new Map<
        string,
        NonNullable<
          PreparationRuleInput["referenceContext"]
        >["references"][number]
      >();
      for (const documentId of new Set(
        input.citations.map((ref) => ref.documentId),
      )) {
        const graph = graphs.get(
          canonicalJson([
            input.legalSourceVersionId,
            documentId,
            input.referenceContext?.materializationId ?? null,
          ]),
        );
        if (
          !graph ||
          (materializationId && materializationId !== graph.materializationId)
        )
          catalogFailure(E.INELIGIBLE, cid);
        materializationId = graph.materializationId;
        const chunkIds = input.citations
          .filter((ref) => ref.documentId === documentId)
          .map((ref) => ref.chunkId);
        const mapped = new Set(
          graph.chunkMappings.map((mapping) => mapping.chunkId),
        );
        if (chunkIds.some((chunkId) => !mapped.has(chunkId)))
          catalogFailure(E.INELIGIBLE, cid);
        for (const reference of fullPreparationReferences(graph, chunkIds)) {
          if (reference.resolutionState === "RESOLVED" && !reference.target)
            catalogFailure(E.INELIGIBLE, cid);
          references.set(reference.referenceId, reference);
        }
      }
      if (!materializationId) catalogFailure(E.INELIGIBLE, cid);
      const referenceContext = {
        materializationId,
        references: [...references.values()].sort((a, b) =>
          a.referenceId.localeCompare(b.referenceId),
        ),
      };
      // Why: Earlier prepared results on the same materialization may have pinned 1-hop references before
      // transitive multi-hop expansion; accept them whenever the materializationId matches and every
      // previously pinned reference is still identically present in the current referenceContext.
      if (
        input.referenceContext &&
        !isCompatibleReferenceContext(input.referenceContext, referenceContext)
      )
        catalogFailure(E.STALE, cid);
      return preparationRuleInputSchema.parse({
        ...input,
        referenceContext: input.referenceContext ?? referenceContext,
      });
    });
    // Never silently trim a provision to fit an authoring request.
    if (Buffer.byteLength(JSON.stringify(enriched), "utf8") > 16 * 1024 * 1024)
      catalogFailure(E.TOO_LARGE, cid, 422);
    return enriched;
  }

  /**
   * Business purpose: Export the full pinned legal source structure, catalog rules, and an import-ready JSON template for external rule preparation.
   *
   * Business rules:
   * - Requires an existing catalog; only reads persisted documents, chunks, and rules bound to the catalog's pinned legalSourceVersionId.
   * - Exposes exact documentId, locator, contentSha256, ruleId, and allowedMainGroups so externally prepared rules import without locator drift.
   *
   * Execution flow:
   * 1. Load the catalog metadata or fail with 404 when not found.
   * 2. Load all version documents with their ordered chunks and all catalog rules with their citationLocatorRefs.
   * 3. Return the full structure plus a dry-run importTemplate pre-populated with exact rule and sourceRef identities.
   *
   * Failure cases:
   * - Missing catalog throws NOT_FOUND via catalogFailure.
   *
   * Side effects:
   * - None: read-only export query.
   */
  async exportStructure(
    catalogId: string,
    cid: string,
  ): Promise<LegalRuleCatalogExportStructure> {
    const catalog = await this.prisma.legalRuleCatalogVersion.findUnique({
      where: { id: catalogId },
      select: {
        id: true,
        version: true,
        revision: true,
        legalSourceVersionId: true,
      },
    });
    if (!catalog) catalogFailure(E.NOT_FOUND, cid, 404);

    const [docs, rules] = await Promise.all([
      this.prisma.legalSourceDocument.findMany({
        where: { legalSourceVersionId: catalog.legalSourceVersionId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          documentId: true,
          title: true,
          corpusRole: true,
          sourceEffectStatus: true,
          effectiveDate: true,
          chunks: {
            orderBy: [{ pageStart: "asc" }, { id: "asc" }],
            select: {
              locator: true,
              contentSha256: true,
              hierarchy: true,
              content: true,
              pageStart: true,
              pageEnd: true,
            },
          },
        },
      }),
      this.prisma.legalRule.findMany({
        where: { catalogVersionId: catalog.id },
        orderBy: [{ legalRuleId: "asc" }, { id: "asc" }],
        select: {
          id: true,
          legalRuleId: true,
          title: true,
          description: true,
          citationLocatorRefs: true,
        },
      }),
    ]);

    // Index chunk digests by documentId + locator so importTemplate carries exact sourceRef digests.
    const chunkShaByKey = new Map<string, string>();
    for (const doc of docs) {
      for (const chunk of doc.chunks) {
        chunkShaByKey.set(
          `${doc.documentId}::${chunk.locator}`,
          chunk.contentSha256,
        );
      }
    }

    const catalogRules = rules.map((rule) => ({
      ruleId: rule.id,
      legalRuleId: rule.legalRuleId,
      title: rule.title,
      description: rule.description,
      citationLocatorRefs: z
        .array(legalRuleCitationSchema)
        .parse(rule.citationLocatorRefs),
    }));

    return {
      schemaVersion: ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      catalogVersionId: catalog.id,
      catalogVersion: catalog.version,
      expectedCatalogRevision: catalog.revision,
      legalSourceVersionId: catalog.legalSourceVersionId,
      allowedMainGroups: Object.values(RULE_CATALOG_GROUP_IDS),
      documents: docs.map((doc) => ({
        id: doc.id,
        documentId: doc.documentId,
        title: doc.title,
        corpusRole: doc.corpusRole,
        sourceEffectStatus: doc.sourceEffectStatus,
        effectiveDate: doc.effectiveDate
          ? doc.effectiveDate.toISOString()
          : null,
        chunks: doc.chunks.map((chunk) => ({
          locator: chunk.locator,
          contentSha256: chunk.contentSha256,
          hierarchy: (chunk.hierarchy ?? {}) as Record<string, unknown>,
          content: chunk.content,
          pageStart: chunk.pageStart,
          pageEnd: chunk.pageEnd,
        })),
      })),
      catalogRules,
      importTemplate: {
        schemaVersion: ASSESSMENT_RULE_IMPORT_SCHEMA_VERSION,
        catalogVersionId: catalog.id,
        expectedCatalogRevision: catalog.revision,
        legalSourceVersionId: catalog.legalSourceVersionId,
        dryRun: true,
        items: catalogRules.map((rule) => ({
          ruleId: rule.ruleId,
          legalRuleId: rule.legalRuleId,
          title: rule.title,
          description: rule.description,
          sourceRefs: rule.citationLocatorRefs.map(
            ({ documentId, locator }) => ({
              documentId,
              locator,
              contentSha256:
                chunkShaByKey.get(`${documentId}::${locator}`) ?? "",
            }),
          ),
          legalRequirements: [],
          contextRelations: [],
          assessmentRules: [],
        })),
        excludedItems: [],
      },
    };
  }

  /**
   * Business purpose: Keep catalog and preparation actions in the existing audit journal.
   * Business rules:
   * - Caller's transaction owns audit atomicity; source text is never copied into audit payloads.
   * - A supplied idempotency identity preserves one receipt for an identical import replay.
   * Execution flow:
   * 1. Delegate safe identities and scalar metadata to the canonical writer.
   * Failure cases:
   * - Audit persistence failure rolls back the caller mutation.
   * Side effects:
   * - Inserts an AuditEvent in the current transaction.
   */
  async record(
    tx: CatalogClient,
    eventType: string,
    resourceId: string,
    actor: string,
    cid: string,
    payload: Record<string, unknown>,
    idempotencyKey?: string,
  ) {
    await this.audit.writeInTx(
      {
        eventType,
        actorId: actor,
        resourceType: AUDIT_RESOURCE_TYPES.httpRoute,
        resourceId,
        correlationId: cid,
        decision: AUDIT_DECISIONS.allow,
        payload,
        // Reuse the audit writer's stable identity for import receipts only.
        ...(idempotencyKey ? { idempotencyKey } : {}),
      },
      tx,
    );
  }
}
