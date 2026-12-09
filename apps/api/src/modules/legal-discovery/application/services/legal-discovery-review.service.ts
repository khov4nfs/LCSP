import { randomUUID } from "node:crypto";

import { HttpException, HttpStatus, Injectable, Logger } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { AUDIT_DECISIONS, AUDIT_EVENT_TYPES } from "@lcsp/contracts/audit";
import {
  LEGAL_DISCOVERY_ALERT_STATUSES,
  LEGAL_DISCOVERY_CANDIDATE_STATUSES as STATUS,
  LEGAL_DISCOVERY_ERROR_CODES as Errors,
  type AlertList,
  type AlertListQuery,
  type AlertView,
  type CandidateList,
  type CandidateListQuery,
  type CandidateView,
  type LegalDiscoveryCandidateStatus,
} from "@lcsp/contracts/legal-discovery";
import {
  LEGAL_SOURCE_LIFECYCLE_STATUSES,
  importLegalSourceDocumentRequestSchema,
} from "@lcsp/contracts/legal-source";

import { toPrismaLegalSourceLifecycleStatus } from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { LegalSourceDocumentService } from "../../../legal-source/application/services/legal-source-document.service.js";
import { LegalSourceManagementService } from "../../../legal-source/application/services/legal-source-management.service.js";
import {
  fromPrismaAlertReason,
  fromPrismaAlertStatus,
  fromPrismaCandidateStatus,
  toPrismaAlertStatus,
  toPrismaCandidateStatus,
} from "../../infrastructure/discovery-status.mapper.js";

type Actor = { actorId: string; correlationId: string };
type CandidateRow = Prisma.LegalDiscoveryCandidateGetPayload<object>;
type AlertRow = Prisma.LegalDocumentUpdateAlertGetPayload<object>;

/** States from which an administrator may approve or dismiss a candidate. */
const DECIDABLE: readonly LegalDiscoveryCandidateStatus[] = [
  STATUS.pendingReview,
  STATUS.filteredOut,
  STATUS.importFailed,
];

/**
 * An APPROVED candidate is an import in flight. If it has sat that long the worker process died mid-import, and
 * an administrator may take it over (retry or dismiss) instead of leaving it stuck forever.
 */
const STALE_APPROVAL_MS = 15 * 60_000;

/** Administrator decisions on discovered candidates and alerts. Approval reuses the existing document import. */
@Injectable()
export class LegalDiscoveryReviewService {
  private readonly logger = new Logger(LegalDiscoveryReviewService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditWriterService,
    private readonly management: LegalSourceManagementService,
    private readonly documents: LegalSourceDocumentService,
  ) {}

  /**
   * Business purpose: Show administrators the candidates found by discovery, newest first, so they can decide.
   *
   * Business rules:
   * - Optional status and source filters (a candidate matches a source when any of its references is from it);
   *   the default review queue is chosen by the caller (the UI asks for PENDING_REVIEW).
   * - Paging is keyset-based on discovery time so new candidates never shift an open page.
   *
   * Execution flow:
   * 1. Decode the cursor, query one more row than the page size, and map rows to the contract view.
   * 2. Return the page and a cursor when more rows exist.
   *
   * Failure cases:
   * - A malformed cursor is rejected with REQUEST_INVALID (HTTP 422).
   *
   * Side effects:
   * - Read-only database query.
   */
  async listCandidates(
    query: Pick<CandidateListQuery, "status" | "source" | "limit" | "cursor">,
  ): Promise<CandidateList> {
    const cursor = decodeCursor(query.cursor);
    const rows = await this.prisma.legalDiscoveryCandidate.findMany({
      where: {
        ...(query.status
          ? { status: toPrismaCandidateStatus(query.status) }
          : {}),
        ...(query.source
          ? { sourceRefs: { array_contains: [{ source: query.source }] } }
          : {}),
        ...(cursor ? keysetWhere("discoveredAt", cursor) : {}),
      },
      orderBy: [{ discoveredAt: "desc" }, { id: "desc" }],
      take: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    return {
      items: page.map(toCandidateView),
      nextCursor:
        rows.length > query.limit && last
          ? encodeCursor(last.discoveredAt, last.id)
          : null,
    };
  }

  /**
   * Business purpose: Let an administrator accept a discovered law into the legal library's open draft, without
   * ever activating a version.
   *
   * Business rules:
   * - Only PENDING_REVIEW, FILTERED_OUT or a previously failed (IMPORT_FAILED) candidate can be approved; the
   *   claim is a conditional update, so a double click or two admins cannot import it twice.
   * - An APPROVED candidate (import in flight) can be taken over only after 15 minutes, meaning the import
   *   died; a fresh one is refused so a running import is never doubled.
   * - The target is the library's open DRAFT, created from the default base when none exists; getting or
   *   creating it goes through the library's draft lock, so concurrent approvals share one draft.
   * - The existing document import runs with the candidate's import URL; its URL and size policies apply
   *   unchanged. A failed import leaves the candidate IMPORT_FAILED with the reason, and it can be retried.
   * - Approval records who decided and writes an audit event; it never activates a version.
   *
   * Execution flow:
   * 1. Claim the candidate (state check and move to APPROVED in one conditional update).
   * 2. Get or create the open DRAFT and import the candidate's URL into it.
   * 3. Store IMPORTED with the document and draft ids, or IMPORT_FAILED with the failure code, then audit.
   *
   * Failure cases:
   * - Unknown candidate: CANDIDATE_NOT_FOUND (404); wrong state: CANDIDATE_STATE_INVALID (409).
   * - Import or draft failures do not raise; they are returned as an IMPORT_FAILED candidate.
   *
   * Side effects:
   * - Updates the candidate, may create a draft version, imports one document into it (queuing its ingestion),
   *   and writes an audit event with the administrator as actor.
   */
  async approve(
    input: Actor & { candidateId: string },
  ): Promise<CandidateView> {
    const claimed = await this.claim(
      input,
      DECIDABLE,
      STATUS.approved,
      { decidedBy: input.actorId, decidedAt: new Date(), failureCode: null },
      true,
    );
    let draftId: string | null = null;
    let documentRowId: string | null = null;
    let failureCode: string | null = null;
    try {
      const draft = await this.management.createNextVersion({
        actorId: input.actorId,
        correlationId: input.correlationId,
        request: {},
      });
      draftId = draft.id;
      const document = await this.documents.importFromUrl({
        versionId: draft.id,
        actorId: input.actorId,
        correlationId: input.correlationId,
        request: importLegalSourceDocumentRequestSchema.parse({
          url: claimed.importUrl,
        }),
      });
      documentRowId = document.id;
    } catch (error) {
      failureCode = importFailureCode(error);
      this.logger.warn(
        `Approval import failed for candidate ${claimed.id}: ${failureCode}`,
      );
    }
    const settled = await this.prisma.legalDiscoveryCandidate.update({
      where: { id: claimed.id },
      data: {
        status: toPrismaCandidateStatus(
          failureCode === null ? STATUS.imported : STATUS.importFailed,
        ),
        importedDocumentRowId: documentRowId,
        targetDraftVersionId: draftId,
        failureCode,
      },
    });
    await this.auditDecision(
      AUDIT_EVENT_TYPES.legalDiscoveryCandidateApproved,
      input,
      claimed.id,
      {
        candidateKey: claimed.candidateKey,
        targetDraftVersionId: draftId,
        failureCode,
      },
    );
    return toCandidateView(settled);
  }

  /**
   * Business purpose: Let an administrator drop a candidate they do not want in the library.
   *
   * Business rules:
   * - Only an undecided or failed candidate can be dismissed (or one whose approval stalled for over 15
   *   minutes); discovery will not reopen a dismissed candidate.
   * - The decision records who decided and is audited.
   *
   * Execution flow:
   * 1. Claim the candidate into DISMISSED with a conditional update.
   * 2. Write the audit event and return the updated view.
   *
   * Failure cases:
   * - CANDIDATE_NOT_FOUND (404) for an unknown id, CANDIDATE_STATE_INVALID (409) otherwise.
   *
   * Side effects:
   * - Updates the candidate and writes an audit event with the administrator as actor.
   */
  async dismiss(
    input: Actor & { candidateId: string },
  ): Promise<CandidateView> {
    const row = await this.claim(
      input,
      DECIDABLE,
      STATUS.dismissed,
      { decidedBy: input.actorId, decidedAt: new Date() },
      true,
    );
    await this.auditDecision(
      AUDIT_EVENT_TYPES.legalDiscoveryCandidateDismissed,
      input,
      row.id,
      { candidateKey: row.candidateKey },
    );
    return toCandidateView(row);
  }

  /**
   * Business purpose: Let an administrator pull a filtered-out candidate into the review queue when the
   * relevance filter was too strict.
   *
   * Business rules:
   * - Only a FILTERED_OUT candidate can be promoted; it becomes PENDING_REVIEW and is not yet approved.
   *
   * Execution flow:
   * 1. Claim the candidate into PENDING_REVIEW with a conditional update.
   * 2. Write the audit event and return the updated view.
   *
   * Failure cases:
   * - CANDIDATE_NOT_FOUND (404) for an unknown id, CANDIDATE_STATE_INVALID (409) for any other state.
   *
   * Side effects:
   * - Updates the candidate and writes an audit event with the administrator as actor.
   */
  async promote(
    input: Actor & { candidateId: string },
  ): Promise<CandidateView> {
    const row = await this.claim(
      input,
      [STATUS.filteredOut],
      STATUS.pendingReview,
      {},
    );
    await this.auditDecision(
      AUDIT_EVENT_TYPES.legalDiscoveryCandidatePromoted,
      input,
      row.id,
      { candidateKey: row.candidateKey },
    );
    return toCandidateView(row);
  }

  /**
   * Business purpose: Show administrators which library documents need attention because their legal effect or
   * text changed at the official source.
   *
   * Business rules:
   * - Newest first, with an optional status filter (the UI asks for OPEN).
   *
   * Execution flow:
   * 1. Decode the cursor, query one extra row, map rows to the contract view.
   *
   * Failure cases:
   * - A malformed cursor is rejected with REQUEST_INVALID (HTTP 422).
   *
   * Side effects:
   * - Read-only database query.
   */
  async listAlerts(
    query: Pick<AlertListQuery, "status" | "limit" | "cursor">,
  ): Promise<AlertList> {
    const cursor = decodeCursor(query.cursor);
    const rows = await this.prisma.legalDocumentUpdateAlert.findMany({
      where: {
        ...(query.status ? { status: toPrismaAlertStatus(query.status) } : {}),
        ...(cursor ? keysetWhere("createdAt", cursor) : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);
    const titles = await this.documentTitles(page.map((row) => row.documentId));
    const last = page[page.length - 1];
    return {
      items: page.map((row) =>
        toAlertView(row, titles.get(row.documentId) ?? null),
      ),
      nextCursor:
        rows.length > query.limit && last
          ? encodeCursor(last.createdAt, last.id)
          : null,
    };
  }

  /**
   * Business purpose: Let an administrator mark an update alert as seen so it leaves the open list.
   *
   * Business rules:
   * - Acknowledging is idempotent: an already acknowledged alert is returned unchanged and not re-audited.
   * - An alert never changes the library document it refers to.
   *
   * Execution flow:
   * 1. Move an OPEN alert to ACKNOWLEDGED with a conditional update.
   * 2. Read the alert; audit only when this call changed it.
   *
   * Failure cases:
   * - ALERT_NOT_FOUND (404) for an unknown id.
   *
   * Side effects:
   * - Updates the alert and, when it changed, writes an audit event with the administrator as actor.
   */
  async acknowledgeAlert(
    input: Actor & { alertId: string },
  ): Promise<AlertView> {
    const changed = await this.prisma.legalDocumentUpdateAlert.updateMany({
      where: {
        id: input.alertId,
        status: toPrismaAlertStatus(LEGAL_DISCOVERY_ALERT_STATUSES.open),
      },
      data: {
        status: toPrismaAlertStatus(
          LEGAL_DISCOVERY_ALERT_STATUSES.acknowledged,
        ),
        acknowledgedBy: input.actorId,
        acknowledgedAt: new Date(),
      },
    });
    const row = await this.prisma.legalDocumentUpdateAlert.findUnique({
      where: { id: input.alertId },
    });
    if (!row) {
      throw problemException(Errors.ALERT_NOT_FOUND, input.correlationId, {
        status: HttpStatus.NOT_FOUND,
      });
    }
    if (changed.count > 0) {
      await this.auditDecision(
        AUDIT_EVENT_TYPES.legalDiscoveryAlertAcknowledged,
        input,
        row.id,
        { documentId: row.documentId },
      );
    }
    const titles = await this.documentTitles([row.documentId]);
    return toAlertView(row, titles.get(row.documentId) ?? null);
  }

  /**
   * Business purpose: Let an alert show the library document by its title, never by its technical id.
   *
   * Business rules:
   * - Only documents of the ACTIVE library version are looked up, because alerts concern that corpus; a
   *   document that left it has no title (the UI then shows a generic label).
   *
   * Execution flow:
   * 1. Query the ACTIVE version's documents for the given document ids and index them by id.
   *
   * Failure cases:
   * - Database errors propagate.
   *
   * Side effects:
   * - Read-only database query.
   */
  private async documentTitles(
    documentIds: readonly string[],
  ): Promise<Map<string, string>> {
    if (documentIds.length === 0) return new Map();
    const documents = await this.prisma.legalSourceDocument.findMany({
      where: {
        documentId: { in: [...documentIds] },
        legalSourceVersion: {
          status: toPrismaLegalSourceLifecycleStatus(
            LEGAL_SOURCE_LIFECYCLE_STATUSES.active,
          ),
        },
      },
      select: { documentId: true, title: true },
    });
    return new Map(documents.map((doc) => [doc.documentId, doc.title]));
  }

  /**
   * Business purpose: Move a candidate between review states exactly once, so two administrators or a double
   * click cannot decide the same candidate twice.
   *
   * Business rules:
   * - The transition happens only from one of the allowed states, enforced by a conditional update.
   * - When the caller opts in, an APPROVED candidate also counts as allowed once its approval is older than the
   *   stale window; promotion never opts in.
   *
   * Execution flow:
   * 1. Update the candidate where its status is allowed.
   * 2. When no row changed, tell a missing candidate from a wrong state; otherwise return the updated row.
   *
   * Failure cases:
   * - CANDIDATE_NOT_FOUND (404) when the id does not exist, CANDIDATE_STATE_INVALID (409) otherwise.
   *
   * Side effects:
   * - Updates one candidate row.
   */
  private async claim(
    input: Actor & { candidateId: string },
    allowed: readonly LegalDiscoveryCandidateStatus[],
    target: LegalDiscoveryCandidateStatus,
    data: Prisma.LegalDiscoveryCandidateUpdateManyMutationInput,
    takeOverStaleApproval = false,
  ): Promise<CandidateRow> {
    const changed = await this.prisma.legalDiscoveryCandidate.updateMany({
      where: {
        id: input.candidateId,
        OR: [
          { status: { in: allowed.map(toPrismaCandidateStatus) } },
          ...(takeOverStaleApproval
            ? [
                {
                  status: toPrismaCandidateStatus(STATUS.approved),
                  decidedAt: { lt: new Date(Date.now() - STALE_APPROVAL_MS) },
                },
              ]
            : []),
        ],
      },
      data: { ...data, status: toPrismaCandidateStatus(target) },
    });
    const row = await this.prisma.legalDiscoveryCandidate.findUnique({
      where: { id: input.candidateId },
    });
    if (!row) {
      throw problemException(Errors.CANDIDATE_NOT_FOUND, input.correlationId, {
        status: HttpStatus.NOT_FOUND,
      });
    }
    if (changed.count === 0) {
      throw problemException(
        Errors.CANDIDATE_STATE_INVALID,
        input.correlationId,
        {
          status: HttpStatus.CONFLICT,
        },
      );
    }
    return row;
  }

  /**
   * Business purpose: Keep an audit trail of every administrator decision on discovery.
   *
   * Business rules:
   * - The administrator is the actor; the audited resource is the candidate or alert id.
   *
   * Execution flow:
   * 1. Write one audit event with the decision payload.
   *
   * Failure cases:
   * - An audit failure propagates to the caller.
   *
   * Side effects:
   * - Inserts one audit event.
   */
  private async auditDecision(
    eventType: string,
    input: Actor,
    resourceId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.write({
      eventType,
      actorId: input.actorId,
      resourceId,
      decision: AUDIT_DECISIONS.allow,
      correlationId: input.correlationId,
      payload,
    });
  }
}

/**
 * Business purpose: Reduce an import or draft failure to a short stable code the administrator can act on.
 *
 * Business rules:
 * - A rejection reason from the import policy (for example HOST_IS_ADDRESS) wins over the problem code.
 * - Anything unrecognised becomes IMPORT_FAILED so no internal detail leaks.
 *
 * Execution flow:
 * 1. Read the problem body of an HTTP exception for `meta.reason`, else `code`.
 * 2. Fall back to IMPORT_FAILED.
 *
 * Failure cases:
 * - Nothing is thrown.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function importFailureCode(error: unknown): string {
  if (error instanceof HttpException) {
    const body = error.getResponse() as {
      problem?: { code?: unknown; meta?: { reason?: unknown } };
    };
    const reason = body.problem?.meta?.reason;
    if (typeof reason === "string" && reason !== "") return reason;
    const code = body.problem?.code;
    if (typeof code === "string" && code !== "") return code;
  }
  return "IMPORT_FAILED";
}

/**
 * Business purpose: Encode a position in a newest-first list so the next page starts exactly after it.
 *
 * Business rules:
 * - The cursor combines the timestamp and the row id, so rows sharing a timestamp are neither skipped nor
 *   repeated.
 *
 * Execution flow:
 * 1. Join the ISO timestamp and id and base64url-encode them.
 *
 * Failure cases:
 * - Nothing is thrown.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${at.toISOString()}|${id}`).toString("base64url");
}

/**
 * Business purpose: Read a paging cursor back, rejecting one that was not issued by this API.
 *
 * Business rules:
 * - A missing cursor means the first page; a malformed one is a client error, never a silent restart.
 *
 * Execution flow:
 * 1. Decode and split the cursor, validating the timestamp.
 *
 * Failure cases:
 * - Raises REQUEST_INVALID with HTTP 422 for a malformed cursor.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function decodeCursor(
  cursor: string | undefined,
): { at: Date; id: string } | null {
  if (cursor === undefined) return null;
  const [iso, id] = Buffer.from(cursor, "base64url")
    .toString("utf8")
    .split("|");
  const at = iso ? new Date(iso) : null;
  if (!at || Number.isNaN(at.getTime()) || !id) {
    throw problemException(Errors.REQUEST_INVALID, randomUUID(), {
      status: HttpStatus.UNPROCESSABLE_ENTITY,
    });
  }
  return { at, id };
}

/**
 * Business purpose: Build the "strictly after this position" filter for newest-first keyset paging.
 *
 * Business rules:
 * - Rows are older than the cursor timestamp, or share it and have a smaller id.
 *
 * Execution flow:
 * 1. Return the OR condition for the named timestamp column.
 *
 * Failure cases:
 * - Nothing is thrown.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function keysetWhere(
  column: "discoveredAt" | "createdAt",
  cursor: { at: Date; id: string },
) {
  return {
    OR: [
      { [column]: { lt: cursor.at } },
      { [column]: cursor.at, id: { lt: cursor.id } },
    ],
  };
}

/**
 * Business purpose: Present a stored candidate in the contract shape the admin page renders.
 *
 * Business rules:
 * - Stored JSON columns are returned as typed arrays; dates become ISO strings; the status is translated at
 *   this persistence boundary.
 *
 * Execution flow:
 * 1. Map every column to its contract field.
 *
 * Failure cases:
 * - Nothing is thrown.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function toCandidateView(row: CandidateRow): CandidateView {
  return {
    id: row.id,
    candidateKey: row.candidateKey,
    status: fromPrismaCandidateStatus(row.status),
    title: row.title,
    documentNumber: row.documentNumber,
    documentType: row.documentType,
    issuingBody: row.issuingBody,
    issuedDate: row.issuedDate,
    effectiveDate: row.effectiveDate,
    importUrl: row.importUrl,
    sourceRefs: row.sourceRefs as CandidateView["sourceRefs"],
    relevanceScore: row.relevanceScore,
    matchedReasons: row.matchedReasons as string[],
    failureCode: row.failureCode,
    discoveredAt: row.discoveredAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    importedDocumentRowId: row.importedDocumentRowId,
    targetDraftVersionId: row.targetDraftVersionId,
  };
}

/**
 * Business purpose: Present a stored update alert in the contract shape the admin page renders.
 *
 * Business rules:
 * - Reason and status are translated at this persistence boundary; dates become ISO strings.
 *
 * Execution flow:
 * 1. Map every column to its contract field.
 *
 * Failure cases:
 * - Nothing is thrown.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function toAlertView(row: AlertRow, documentTitle: string | null): AlertView {
  return {
    id: row.id,
    documentId: row.documentId,
    documentTitle,
    reason: fromPrismaAlertReason(row.reason),
    status: fromPrismaAlertStatus(row.status),
    detail: row.detail as Record<string, unknown>,
    createdAt: row.createdAt.toISOString(),
    acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
  };
}
