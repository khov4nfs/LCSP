import { Injectable, Logger } from "@nestjs/common";
import { LegalSourceLifecycleStatus } from "@prisma/client";
import { AUDIT_DECISIONS, AUDIT_EVENT_TYPES } from "@lcsp/contracts/audit";
import {
  LEGAL_DISCOVERY_CANDIDATE_STATUSES as STATUS,
  LEGAL_DISCOVERY_REFERENCE_REASON,
  LEGAL_DISCOVERY_SYSTEM_ACTOR,
} from "@lcsp/contracts/legal-discovery";

import { fromPrismaLegalRelationKind } from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import {
  LEGAL_DISCOVERY_REFERENCE_PRIORITIES as P,
  referencePriorityOf,
  referencedCandidateKeys,
  type LegalDiscoveryReferencePriority,
} from "../../domain/discovery-priority.js";
import { isCandidatePresentInLibrary } from "../../domain/legal-document-number.js";
import {
  fromPrismaCandidateStatus,
  toPrismaCandidateStatus,
} from "../../infrastructure/discovery-status.mapper.js";

export interface ReferenceSurfaceResult {
  /** Distinct cited laws the library lacks and that matter for obligations. */
  referenced: number;
  promoted: number;
  annotated: number;
  /** Candidate keys of cited laws that discovery has not found yet. */
  missing: string[];
}

/** Connects the references the legal document graph could not resolve with the candidates discovery already holds. */
@Injectable()
export class LegalDiscoveryReferenceService {
  private readonly logger = new Logger(LegalDiscoveryReferenceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditWriterService,
  ) {}

  /**
   * Business purpose: Make a law that a library document depends on easy to find in the review queue, so the
   * legal knowledge graph grows toward the laws it already points at without importing anything unreviewed.
   *
   * Business rules:
   * - Only references that no library document resolves count, read from the latest graph of every draft and
   *   active library version.
   * - A law that implements, amends, repeals or replaces a cited document (HIGH) may be brought from FILTERED_OUT
   *   into PENDING_REVIEW; a plain citation (LOW) only labels a candidate already waiting; a legal basis is ignored.
   * - A law the library already holds is left alone.
   * - A dismissed, approved, imported or failed candidate is never reopened: the administrator's decision stands.
   * - Nothing is imported; an administrator still approves, and the reference resolves after the normal import.
   * - A cited law that discovery has not found stays reported as missing; there is no search outside discovery.
   * - Running again changes nothing that is already labelled.
   *
   * Execution flow:
   * 1. Read the unresolved references of the latest graph per draft or active version and rank each cited law.
   * 2. Drop laws the library holds and load the candidates for the rest.
   * 3. Promote or label each eligible candidate with a conditional update and audit every promotion.
   * 4. Report counts and the cited laws still missing.
   *
   * Failure cases:
   * - Database errors propagate; a candidate whose status changed meanwhile is skipped by the conditional update.
   *
   * Side effects:
   * - Updates candidate status and matched reasons and writes one audit event (actor `legal-discovery`) per promotion.
   */
  async surfaceReferencedCandidates(
    correlationId: string,
  ): Promise<ReferenceSurfaceResult> {
    const ranked = await this.rankUnresolvedReferences();
    const library = await this.prisma.legalSourceDocument.findMany({
      select: { title: true, documentId: true, sourceUrl: true },
    });
    const wanted = [...ranked].filter(
      ([key]) =>
        !isCandidatePresentInLibrary({ candidateKey: key, urls: [] }, library),
    );
    const result: ReferenceSurfaceResult = {
      referenced: wanted.length,
      promoted: 0,
      annotated: 0,
      missing: [],
    };
    if (wanted.length === 0) return result;
    const candidates = await this.prisma.legalDiscoveryCandidate.findMany({
      where: { candidateKey: { in: wanted.map(([key]) => key) } },
      select: {
        id: true,
        candidateKey: true,
        status: true,
        matchedReasons: true,
      },
    });
    const byKey = new Map(candidates.map((row) => [row.candidateKey, row]));
    for (const [key, priority] of wanted) {
      const row = byKey.get(key);
      if (!row) {
        result.missing.push(key);
        continue;
      }
      const reasons = row.matchedReasons as string[];
      if (reasons.includes(LEGAL_DISCOVERY_REFERENCE_REASON)) continue;
      const status = fromPrismaCandidateStatus(row.status);
      const promote = status === STATUS.filteredOut && priority === P.HIGH;
      if (status !== STATUS.pendingReview && !promote) continue;
      // The conditional update keeps a decision an administrator made meanwhile.
      const changed = await this.prisma.legalDiscoveryCandidate.updateMany({
        where: { id: row.id, status: row.status },
        data: {
          ...(promote
            ? { status: toPrismaCandidateStatus(STATUS.pendingReview) }
            : {}),
          matchedReasons: [...reasons, LEGAL_DISCOVERY_REFERENCE_REASON],
        },
      });
      if (changed.count === 0) continue;
      if (promote) {
        result.promoted += 1;
        await this.audit.write({
          eventType: AUDIT_EVENT_TYPES.legalDiscoveryCandidatePromoted,
          actorId: LEGAL_DISCOVERY_SYSTEM_ACTOR,
          resourceId: row.id,
          decision: AUDIT_DECISIONS.allow,
          correlationId,
          payload: {
            candidateKey: key,
            reason: LEGAL_DISCOVERY_REFERENCE_REASON,
          },
        });
      } else {
        result.annotated += 1;
      }
    }
    if (result.promoted + result.annotated + result.missing.length > 0)
      this.logger.log(
        `Reference discovery: ${result.referenced} cited, ${result.promoted} promoted, ${result.annotated} labelled, ${result.missing.length} not yet discovered`,
      );
    return result;
  }

  /**
   * Business purpose: Rank the laws that library documents cite without the library holding them, so the most
   * dependency-relevant ones are surfaced first.
   *
   * Business rules:
   * - Only the newest graph of each draft or active version counts; older graphs are stale.
   * - A reference with no resolved target document is unresolved; a cited law keeps its strongest priority.
   * - References with no priority (a legal basis) and numbers that cannot name one candidate are dropped.
   *
   * Execution flow:
   * 1. Pick the newest materialization per draft or active version.
   * 2. Read their relations with no target document and rank each cited candidate key.
   *
   * Failure cases:
   * - Database errors propagate; no references yields an empty ranking.
   *
   * Side effects:
   * - None: read-only queries.
   */
  private async rankUnresolvedReferences(): Promise<
    Map<string, LegalDiscoveryReferencePriority>
  > {
    const materializations =
      await this.prisma.legalDocumentMaterialization.findMany({
        where: {
          legalSourceVersion: {
            status: {
              in: [
                LegalSourceLifecycleStatus.DRAFT,
                LegalSourceLifecycleStatus.ACTIVE,
              ],
            },
          },
        },
        orderBy: { createdAt: "desc" },
        select: { id: true, legalSourceVersionId: true },
      });
    const newest = new Map<string, string>();
    for (const row of materializations)
      if (!newest.has(row.legalSourceVersionId))
        newest.set(row.legalSourceVersionId, row.id);
    const ranked = new Map<string, LegalDiscoveryReferencePriority>();
    if (newest.size === 0) return ranked;
    const relations = await this.prisma.legalDocumentRelation.findMany({
      where: {
        materializationId: { in: [...newest.values()] },
        toDocumentId: null,
      },
      select: { kind: true, targetText: true },
    });
    for (const relation of relations) {
      const priority = referencePriorityOf(
        fromPrismaLegalRelationKind(relation.kind),
      );
      if (priority === P.NONE) continue;
      for (const key of referencedCandidateKeys(relation.targetText))
        if (ranked.get(key) !== P.HIGH) ranked.set(key, priority);
    }
    return ranked;
  }
}
