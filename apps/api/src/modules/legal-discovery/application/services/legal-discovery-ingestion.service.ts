import { createHash } from "node:crypto";

import { Injectable } from "@nestjs/common";
import type {
  LegalDiscoveryRunState as PrismaRunState,
  Prisma,
} from "@prisma/client";
import {
  AUDIT_ACTOR_TYPES,
  AUDIT_DECISIONS,
  AUDIT_EVENT_TYPES,
  AUDIT_REDACTION_STATUSES,
} from "@lcsp/contracts/audit";
import { AUTH_USER_ROLES, USER_ACCESS_STATUSES } from "@lcsp/contracts/auth";
import {
  LEGAL_DISCOVERY_CANDIDATE_STATUSES,
  LEGAL_DISCOVERY_EFFECT_STATES,
  LEGAL_DISCOVERY_JOB_KINDS,
  LEGAL_DISCOVERY_OUTBOX_EVENT_TYPES,
  LEGAL_DISCOVERY_RUN_STATES,
  LEGAL_DISCOVERY_SOURCES,
  LEGAL_DISCOVERY_SYSTEM_ACTOR,
  backfillProgressSchema,
  legalDiscoveryEmailOutboxPayloadSchema,
  type BackfillBatchProgress,
  type JobState,
  type LegalDiscoveryEffectState,
  type LegalDiscoveryJobKind,
  type LegalDiscoverySource,
  type LibraryDocumentForCheck,
  type RawCandidate,
} from "@lcsp/contracts/legal-discovery";
import { LEGAL_SOURCE_LIFECYCLE_STATUSES } from "@lcsp/contracts/legal-source";
import {
  buildOutboxMessageInput,
  OUTBOX_AGGREGATE_TYPES,
} from "@lcsp/contracts/outbox";

import {
  toPrismaAuthUserRole,
  toPrismaLegalSourceLifecycleStatus,
  toPrismaUserAccessStatus,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import {
  candidateKeyFor,
  isCandidatePresentInLibrary,
} from "../../domain/legal-document-number.js";
import { classifyEffectStatus } from "../../domain/effect-state.js";
import { LegalDiscoveryBackfillService } from "./legal-discovery-backfill.service.js";
import { LEGAL_DISCOVERY_JOB_DEFINITIONS } from "../../config/legal-discovery-jobs.config.js";
import {
  fromPrismaJobKind,
  fromPrismaRunState,
  fromPrismaSource,
  toPrismaCandidateStatus,
  toPrismaJobKind,
  toPrismaSource,
} from "../../infrastructure/discovery-status.mapper.js";

type SourceRef = {
  source: LegalDiscoverySource;
  externalId: string;
  url: string;
};

/** URL prefixes by which a library document is recognised as cited from an official source. */
const SOURCE_URL_PREFIXES: Record<LegalDiscoverySource, readonly string[]> = {
  [LEGAL_DISCOVERY_SOURCES.congBao]: [
    "https://congbao.chinhphu.vn/",
    "https://congbaocdn.chinhphu.vn/",
  ],
  [LEGAL_DISCOVERY_SOURCES.vbpl]: ["https://vbpl.vn/"],
};

const STATUS = LEGAL_DISCOVERY_CANDIDATE_STATUSES;

/** What one discovered document did to the store; `reviewableCandidateId` is set when an administrator can now review it. */
type CandidateResult = {
  outcome: "created" | "merged" | "skipped";
  reviewableCandidateId?: string;
};

/** Persists what the discovery worker found: candidates, job cursors and failures; never touches the library. */
@Injectable()
export class LegalDiscoveryIngestionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditWriterService,
    private readonly backfill: LegalDiscoveryBackfillService,
    private readonly outbox: OutboxRepository,
  ) {}

  /**
   * Business purpose: Save one page of newly published official documents as reviewable candidates and move the
   * job cursor forward only together with them, so a crash can never skip documents an administrator should see.
   *
   * Business rules:
   * - A candidate's identity is its normalized document number (see `candidateKeyFor`); the same law arriving
   *   from the second source merges into that candidate, and the VBPL address becomes its import URL because
   *   only a VBPL import carries the official effect status and the link the library re-check needs.
   * - A VBPL backfill item that states its effect status is proposed only when the law is in force, partly
   *   expired or not yet in force; expired, suspended, no-longer-applicable and unrecognized statuses are
   *   skipped and never stored. An item that states no status (Công báo) is never filtered this way.
   * - A law already in the legal library (any version) is not proposed again.
   * - A decided candidate (dismissed, approved, imported, import-failed) is never reopened by discovery; a
   *   filtered-out candidate becomes reviewable when a later copy passes the relevance filter.
   * - Below-threshold items are stored as FILTERED_OUT so the filter can be tuned and they are not re-scored.
   * - Posting the same page twice changes nothing.
   * - A non-backfill page that makes at least one candidate newly reviewable (created as PENDING_REVIEW, or promoted
   *   from FILTERED_OUT) queues one email per ACTIVE administrator inside the same transaction; a backfill page never does.
   * - A Gazette baseline page is persisted once and leaves the RSS date cursor intact.
   * - A backfill page names the cursor its batch started from. The job row is locked first, so two posts of the
   *   same page are handled one after the other, and a page whose starting cursor is no longer the stored one (a
   *   repeat, a late post or a page from an earlier run) is stale: its candidates are kept (saving them is
   *   idempotent) but the cursor, totals and the next command are left alone.
   *
   * Execution flow:
   * 1. In one transaction (locking the backfill job row first) read the library documents once.
   * 2. For each candidate: merge into an existing row, skip if already in the library, otherwise create it.
   * 3. Unless the backfill, queue the administrator emails for the newly reviewable candidates.
   * 4. Unless the page is stale, advance the job cursor and last-success time; write one audit event with the counts.
   *
   * Failure cases:
   * - Any failure (including the audit write) rolls back candidates and cursor together, so the worker re-posts
   *   the same page on its next run.
   *
   * Side effects:
   * - Writes candidates, the job state, one audit event (actor `legal-discovery`) and one outbox email row per active
   *   administrator in a single transaction.
   */
  async recordPage(input: {
    source: LegalDiscoverySource;
    jobKind: LegalDiscoveryJobKind;
    candidates: readonly RawCandidate[];
    nextCursor: string | null;
    progress?: BackfillBatchProgress;
    finished?: boolean;
    fromCursor?: string | null;
    bootstrapCompleted?: true;
    correlationId: string;
  }): Promise<{ created: number; merged: number; skipped: number }> {
    return this.prisma.$transaction(async (tx) => {
      const isBackfill = input.jobKind === LEGAL_DISCOVERY_JOB_KINDS.backfill;
      const isGazetteDiscovery =
        input.source === LEGAL_DISCOVERY_SOURCES.congBao &&
        input.jobKind === LEGAL_DISCOVERY_JOB_KINDS.discover;
      const isBootstrap = isGazetteDiscovery && input.bootstrapCompleted;
      // RSS creates the Gazette job row before bootstrap; the shared row lock serializes its page writers.
      if (isBackfill || isGazetteDiscovery)
        await lockJobRow(tx, input.source, input.jobKind);
      const previous =
        isBackfill || isBootstrap
          ? await tx.legalDiscoveryJobState.findUnique({
              where: {
                source_jobKind: {
                  source: toPrismaSource(input.source),
                  jobKind: toPrismaJobKind(input.jobKind),
                },
              },
            })
          : null;
      if (isBootstrap && previous?.bootstrapCompletedAt)
        return { created: 0, merged: 0, skipped: input.candidates.length };
      const library = await tx.legalSourceDocument.findMany({
        select: { title: true, documentId: true, sourceUrl: true },
      });
      const counts = { created: 0, merged: 0, skipped: 0 };
      const reviewableCandidateIds: string[] = [];
      for (const item of input.candidates) {
        const result = await this.recordCandidate(tx, item, library);
        counts[result.outcome] += 1;
        if (result.reviewableCandidateId)
          reviewableCandidateIds.push(result.reviewableCandidateId);
      }
      if (!isBackfill)
        await this.enqueueAdminEmails(tx, {
          source: input.source,
          candidateIds: reviewableCandidateIds,
          correlationId: input.correlationId,
        });
      const stale =
        isBackfill &&
        input.fromCursor !== undefined &&
        (previous?.cursor ?? null) !== input.fromCursor;
      const now = new Date();
      const source = toPrismaSource(input.source);
      const jobKind = toPrismaJobKind(input.jobKind);
      if (!stale)
        await tx.legalDiscoveryJobState.upsert({
          where: { source_jobKind: { source, jobKind } },
          create: {
            source,
            jobKind,
            cursor: input.nextCursor,
            lastSuccessAt: now,
            bootstrapCompletedAt: isBootstrap ? now : undefined,
          },
          // A page that found nothing new keeps the existing cursor.
          // Commit the marker with the reviewed candidates and leave the RSS cursor alone.
          update: {
            cursor: isBootstrap ? undefined : (input.nextCursor ?? undefined),
            lastSuccessAt: now,
            bootstrapCompletedAt: isBootstrap ? now : undefined,
          },
        });
      if (isBackfill && !stale)
        await this.backfill.afterPage(tx, {
          previousCursor: previous?.cursor ?? null,
          nextCursor: input.nextCursor,
          finished: input.finished ?? false,
          progress: input.progress,
          created: counts.created,
          correlationId: input.correlationId,
        });
      await this.audit.writeInTx(
        {
          eventType: AUDIT_EVENT_TYPES.legalDiscoveryPageRecorded,
          actorId: LEGAL_DISCOVERY_SYSTEM_ACTOR,
          decision: AUDIT_DECISIONS.allow,
          correlationId: input.correlationId,
          payload: {
            source: input.source,
            jobKind: input.jobKind,
            ...counts,
            ...(stale ? { stale: true } : {}),
          },
        },
        tx,
      );
      return counts;
    });
  }

  /**
   * Business purpose: Make sure administrators hear, by email, about legal documents this run made newly reviewable, without the email ever being lost or held up by SMTP.
   *
   * Business rules:
   * - Only candidates an administrator can review now count: created as PENDING_REVIEW, or promoted from FILTERED_OUT. Filtered-out, merged-only and skipped items never trigger email.
   * - Every ACTIVE administrator gets their own outbox row, so a failed send retries for that administrator only. Customers and suspended administrators get nothing.
   * - No reviewable candidates or no active administrator means no row and no error.
   * - Rows are written in the page transaction, so the email exists exactly when the candidates do; a repeated page creates no new candidates and therefore no new rows. The row identity is the administrator plus the set of candidates, so pages that share a request id are still each emailed.
   *
   * Execution flow:
   * 1. Return when the run produced no reviewable candidate.
   * 2. Read the ACTIVE administrators.
   * 3. Enqueue one `newCandidatesEmail` outbox row per administrator carrying only opaque ids.
   *
   * Failure cases:
   * - Any database error propagates and rolls back the whole page, so the worker re-posts it.
   *
   * Side effects:
   * - Writes outbox rows inside the caller's transaction; delivery (preference, locale, SMTP) happens later in the outbox publisher.
   */
  private async enqueueAdminEmails(
    tx: Prisma.TransactionClient,
    input: {
      source: LegalDiscoverySource;
      candidateIds: readonly string[];
      correlationId: string;
    },
  ): Promise<void> {
    if (input.candidateIds.length === 0) return;
    const admins = await tx.user.findMany({
      where: {
        role: toPrismaAuthUserRole(AUTH_USER_ROLES.admin),
        accessStatus: toPrismaUserAccessStatus(USER_ACCESS_STATUSES.active),
      },
      select: { id: true },
    });
    // Keyed by content, not by request id: two pages of one run may share a correlation id yet must each be emailed,
    // while the same set of candidates can only ever be queued once per administrator.
    const candidateSetDigest = createHash("sha256")
      .update([...input.candidateIds].sort().join(","))
      .digest("hex");
    for (const admin of admins) {
      const payload = legalDiscoveryEmailOutboxPayloadSchema.parse({
        recipientUserId: admin.id,
        source: input.source,
        candidateIds: [...input.candidateIds],
        correlationId: input.correlationId,
      });
      await this.outbox.enqueue(
        buildOutboxMessageInput({
          aggregateType: OUTBOX_AGGREGATE_TYPES.legalSource,
          aggregateId: input.source,
          eventType: LEGAL_DISCOVERY_OUTBOX_EVENT_TYPES.newCandidatesEmail,
          correlationId: input.correlationId,
          causationId: input.correlationId,
          actor: {
            id: LEGAL_DISCOVERY_SYSTEM_ACTOR,
            type: AUDIT_ACTOR_TYPES.service,
          },
          result: "NEW_CANDIDATES",
          redactionStatus: AUDIT_REDACTION_STATUSES.redacted,
          idempotencyKey: `legal-discovery-email:${admin.id}:${candidateSetDigest}`,
          payload,
        }),
        tx,
      );
    }
  }

  /**
   * Business purpose: Decide what a single discovered document means for the candidate store.
   *
   * Business rules:
   * - Merge into an existing candidate when the key matches; otherwise skip a law already in the library; else
   *   create a candidate (PENDING_REVIEW when the filter passed, FILTERED_OUT when not).
   * - A merge only counts when it adds a new source reference.
   * - Reports the candidate id when an administrator can now review it (created passing the filter, or promoted).
   *
   * Execution flow:
   * 1. Compute the candidate key and source reference.
   * 2. Update, skip or create accordingly and report which one happened.
   *
   * Failure cases:
   * - Database errors propagate and roll back the page transaction.
   *
   * Side effects:
   * - Creates or updates one candidate row inside the caller's transaction.
   */
  private async recordCandidate(
    tx: Prisma.TransactionClient,
    item: RawCandidate,
    library: ReadonlyArray<{
      title: string;
      documentId: string;
      sourceUrl: string;
    }>,
  ): Promise<CandidateResult> {
    if (item.effectStatus !== null && !isProposableEffect(item.effectStatus))
      return { outcome: "skipped" };
    const candidateKey = candidateKeyFor(item);
    const ref: SourceRef = {
      source: item.source,
      externalId: item.externalId,
      url: item.sourceUrl,
    };
    const existing = await tx.legalDiscoveryCandidate.findUnique({
      where: { candidateKey },
    });
    if (existing) return this.mergeIntoExisting(tx, existing, item, ref);
    if (
      isCandidatePresentInLibrary(
        { candidateKey, urls: [item.sourceUrl] },
        library,
      )
    )
      return { outcome: "skipped" };
    const created = await tx.legalDiscoveryCandidate.create({
      data: {
        candidateKey,
        status: toPrismaCandidateStatus(
          item.passedFilter ? STATUS.pendingReview : STATUS.filteredOut,
        ),
        title: item.title,
        documentNumber: item.documentNumber,
        documentType: item.documentType,
        issuingBody: item.issuingBody,
        issuedDate: item.issuedDate,
        effectiveDate: item.effectiveDate,
        importUrl: item.sourceUrl,
        sourceRefs: [ref],
        relevanceScore: item.relevanceScore,
        matchedReasons: item.matchedReasons,
      },
    });
    return {
      outcome: "created",
      ...(item.passedFilter ? { reviewableCandidateId: created.id } : {}),
    };
  }

  /**
   * Business purpose: Fold a second sighting of the same law into its candidate without reopening decisions.
   *
   * Business rules:
   * - Only a new source reference changes the row: it is added, the VBPL address becomes (and stays) the import
   *   URL, a Công báo address is used only while no VBPL reference exists, missing
   *   metadata is filled, the higher relevance score is kept, and a FILTERED_OUT candidate that now passes the
   *   filter becomes PENDING_REVIEW.
   * - Candidates already decided keep their status; an identical sighting is a no-op.
   *
   * Execution flow:
   * 1. Return skipped when the reference is already recorded.
   * 2. Otherwise update the row and return merged, naming the candidate when it was promoted to PENDING_REVIEW.
   *
   * Failure cases:
   * - Database errors propagate and roll back the page transaction.
   *
   * Side effects:
   * - Updates one candidate row inside the caller's transaction.
   */
  private async mergeIntoExisting(
    tx: Prisma.TransactionClient,
    existing: {
      id: string;
      candidateKey: string;
      status: string;
      importUrl: string;
      sourceRefs: Prisma.JsonValue;
      relevanceScore: number;
      documentNumber: string | null;
      documentType: string | null;
      issuingBody: string | null;
      issuedDate: string | null;
      effectiveDate: string | null;
    },
    item: RawCandidate,
    ref: SourceRef,
  ): Promise<CandidateResult> {
    const refs = (existing.sourceRefs as SourceRef[]) ?? [];
    if (
      refs.some(
        (r) => r.source === ref.source && r.externalId === ref.externalId,
      )
    )
      return { outcome: "skipped" };
    const reopen =
      existing.status === toPrismaCandidateStatus(STATUS.filteredOut) &&
      item.passedFilter;
    await tx.legalDiscoveryCandidate.update({
      where: { candidateKey: existing.candidateKey },
      data: {
        sourceRefs: [...refs, ref],
        importUrl: preferredImportUrl(existing.importUrl, refs, item),
        relevanceScore: Math.max(existing.relevanceScore, item.relevanceScore),
        documentNumber: existing.documentNumber ?? item.documentNumber,
        documentType: existing.documentType ?? item.documentType,
        issuingBody: existing.issuingBody ?? item.issuingBody,
        issuedDate: existing.issuedDate ?? item.issuedDate,
        effectiveDate: existing.effectiveDate ?? item.effectiveDate,
        ...(reopen
          ? { status: toPrismaCandidateStatus(STATUS.pendingReview) }
          : {}),
      },
    });
    return {
      outcome: "merged",
      ...(reopen ? { reviewableCandidateId: existing.id } : {}),
    };
  }

  /**
   * Business purpose: Show administrators which official source last failed and why, without losing the place
   * the job should resume from.
   *
   * Business rules:
   * - A failure never moves the cursor or the last-success time.
   *
   * Execution flow:
   * 1. Upsert the job state with the failure time and code.
   *
   * Failure cases:
   * - Database errors propagate to the worker, which logs and ignores them.
   *
   * Side effects:
   * - Writes one job-state row.
   */
  async recordFailure(input: {
    source: LegalDiscoverySource;
    jobKind: LegalDiscoveryJobKind;
    failureCode: string;
  }): Promise<void> {
    const source = toPrismaSource(input.source);
    const jobKind = toPrismaJobKind(input.jobKind);
    const now = new Date();
    await this.prisma.legalDiscoveryJobState.upsert({
      where: { source_jobKind: { source, jobKind } },
      create: {
        source,
        jobKind,
        lastFailureAt: now,
        lastFailureCode: input.failureCode,
      },
      update: { lastFailureAt: now, lastFailureCode: input.failureCode },
    });
    if (input.jobKind === LEGAL_DISCOVERY_JOB_KINDS.backfill)
      await this.backfill.haltAfterFailure();
  }

  /**
   * Business purpose: Let administrators see that a job ran and found nothing to report (for example a library
   * check where every document is unchanged), so a quiet healthy source is not mistaken for a stalled one.
   *
   * Business rules:
   * - A success never moves the cursor and never clears the last failure, which stays visible as history.
   *
   * Execution flow:
   * 1. Upsert the job state with the current time as last success.
   *
   * Failure cases:
   * - Database errors propagate to the worker, which logs and ignores them.
   *
   * Side effects:
   * - Writes one job-state row.
   */
  async recordSuccess(input: {
    source: LegalDiscoverySource;
    jobKind: LegalDiscoveryJobKind;
  }): Promise<void> {
    const source = toPrismaSource(input.source);
    const jobKind = toPrismaJobKind(input.jobKind);
    const now = new Date();
    await this.prisma.legalDiscoveryJobState.upsert({
      where: { source_jobKind: { source, jobKind } },
      create: { source, jobKind, lastSuccessAt: now },
      update: { lastSuccessAt: now },
    });
  }

  /**
   * Business purpose: Tell the worker where its job should resume, and let the admin page show source health.
   *
   * Business rules:
   * - A job that never ran has an empty state (no cursor), meaning "start from the beginning".
   * - The Gazette worker receives a separate marker so an existing RSS cursor does not skip baseline discovery.
   *
   * Execution flow:
   * 1. Read the job-state row and map it to the contract shape, defaulting to an empty state.
   *
   * Failure cases:
   * - Database errors propagate.
   *
   * Side effects:
   * - Read-only: database reads only, no writes and no audit event.
   */
  async getJobState(
    source: LegalDiscoverySource,
    jobKind: LegalDiscoveryJobKind,
  ): Promise<JobState> {
    const row = await this.prisma.legalDiscoveryJobState.findUnique({
      where: {
        source_jobKind: {
          source: toPrismaSource(source),
          jobKind: toPrismaJobKind(jobKind),
        },
      },
    });
    const state = toJobState(source, jobKind, row);
    if (
      source === LEGAL_DISCOVERY_SOURCES.congBao &&
      jobKind === LEGAL_DISCOVERY_JOB_KINDS.discover
    ) {
      return {
        ...state,
        bootstrapCompletedAt: row?.bootstrapCompletedAt?.toISOString() ?? null,
      };
    }
    // A deployment that switched the backfill off must not keep a scan going: the worker sees it as stopped.
    return jobKind === LEGAL_DISCOVERY_JOB_KINDS.backfill &&
      state.runState === LEGAL_DISCOVERY_RUN_STATES.running &&
      !this.backfill.isEnabled()
      ? { ...state, runState: LEGAL_DISCOVERY_RUN_STATES.stopped }
      : state;
  }

  /**
   * Business purpose: Show the health of every discovery job on the admin page.
   *
   * Business rules:
   * - Every job the source can perform appears, with an empty state when it never ran; a job the source cannot
   *   perform (see the job definitions) appears only once it has recorded a run or a failure, so the page never
   *   shows a job that cannot work as "not run yet".
   * - The VBPL backfill (never scheduled, so not in the job definitions) is listed when the deployment enables it
   *   or once it has a row.
   *
   * Execution flow:
   * 1. Read all job-state rows and keep each supported job plus every job that has a row, with empty states for
   *    supported jobs that never ran.
   *
   * Failure cases:
   * - Database errors propagate.
   *
   * Side effects:
   * - Read-only: database reads only, no writes and no audit event.
   */
  async listJobStates(
    options: { includeBackfill?: boolean } = {},
  ): Promise<{ items: JobState[] }> {
    const rows = await this.prisma.legalDiscoveryJobState.findMany();
    const items: JobState[] = [];
    for (const definition of LEGAL_DISCOVERY_JOB_DEFINITIONS) {
      const row = rows.find(
        (r) =>
          fromPrismaSource(r.source) === definition.source &&
          fromPrismaJobKind(r.jobKind) === definition.jobKind,
      );
      if (!definition.supported && !row) continue;
      items.push(
        toJobState(definition.source, definition.jobKind, row ?? null),
      );
    }
    const backfillRow = rows.find(
      (r) =>
        fromPrismaJobKind(r.jobKind) === LEGAL_DISCOVERY_JOB_KINDS.backfill,
    );
    if (backfillRow || options.includeBackfill)
      items.push(
        toJobState(
          LEGAL_DISCOVERY_SOURCES.vbpl,
          LEGAL_DISCOVERY_JOB_KINDS.backfill,
          backfillRow ?? null,
        ),
      );
    return { items };
  }

  /**
   * Business purpose: Tell the worker which library documents to re-check against their official source.
   *
   * Business rules:
   * - Only documents of the ACTIVE version are considered, because that is the corpus the platform relies on.
   * - A document belongs to a source when its source URL is an https URL on that source's hosts.
   *
   * Execution flow:
   * 1. Find the ACTIVE version, then its documents whose source URL starts with a host prefix of the source.
   *
   * Failure cases:
   * - No ACTIVE version yields an empty list.
   *
   * Side effects:
   * - Read-only: database reads only, no writes and no audit event.
   */
  async listLibraryDocumentsForCheck(
    source: LegalDiscoverySource,
  ): Promise<{ items: LibraryDocumentForCheck[] }> {
    const active = await this.prisma.legalSourceVersion.findFirst({
      where: {
        status: toPrismaLegalSourceLifecycleStatus(
          LEGAL_SOURCE_LIFECYCLE_STATUSES.active,
        ),
      },
      orderBy: [{ activatedAt: "desc" }, { createdAt: "desc" }],
      select: { id: true },
    });
    if (!active) return { items: [] };
    const documents = await this.prisma.legalSourceDocument.findMany({
      where: {
        legalSourceVersionId: active.id,
        OR: SOURCE_URL_PREFIXES[source].map((prefix) => ({
          sourceUrl: { startsWith: prefix },
        })),
      },
      select: { documentId: true, sourceUrl: true, sourceEffectStatus: true },
      orderBy: { documentId: "asc" },
    });
    return {
      items: documents.map((doc) => ({ ...doc, source })),
    };
  }
}

/**
 * Business purpose: Present a stored job state (or the absence of one) in the shape administrators and the
 * worker see.
 *
 * Business rules:
 * - A job that never ran is reported with no cursor and no timestamps; times are ISO strings.
 *
 * Execution flow:
 * 1. Copy the cursor, failure and (backfill only) run-state and progress fields and convert dates to ISO strings,
 *    defaulting every field to null.
 *
 * Failure cases:
 * - Nothing is thrown; a missing row is the normal "never ran" case.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function toJobState(
  source: LegalDiscoverySource,
  jobKind: LegalDiscoveryJobKind,
  row: {
    cursor: string | null;
    lastSuccessAt: Date | null;
    lastFailureAt: Date | null;
    lastFailureCode: string | null;
    runState?: PrismaRunState | null;
    runStartedAt?: Date | null;
    progress?: Prisma.JsonValue | null;
    progressAt?: Date | null;
  } | null,
): JobState {
  return {
    source,
    jobKind,
    cursor: row?.cursor ?? null,
    lastSuccessAt: row?.lastSuccessAt?.toISOString() ?? null,
    lastFailureAt: row?.lastFailureAt?.toISOString() ?? null,
    lastFailureCode: row?.lastFailureCode ?? null,
    runState: row?.runState ? fromPrismaRunState(row.runState) : null,
    progress: backfillProgressSchema
      .nullable()
      .catch(null)
      .parse(row?.progress ?? null),
    progressAt: row?.progressAt?.toISOString() ?? null,
    runStartedAt: row?.runStartedAt?.toISOString() ?? null,
  };
}

/** The effect states a backfilled VBPL law may be proposed in; the rest are of no use as a starting library. */
const PROPOSABLE_EFFECT_STATES: readonly LegalDiscoveryEffectState[] = [
  LEGAL_DISCOVERY_EFFECT_STATES.inForce,
  LEGAL_DISCOVERY_EFFECT_STATES.partlyExpired,
  LEGAL_DISCOVERY_EFFECT_STATES.notYetInForce,
];

/**
 * Business purpose: Decide whether a law a source calls by a given effect status is worth proposing to administrators.
 *
 * Business rules:
 * - In force, partly expired and not yet in force are proposed; every other state, and any status text the
 *   classifier does not recognize, is not.
 *
 * Execution flow:
 * 1. Classify the source's status text and test it against the proposable states.
 *
 * Failure cases:
 * - None thrown; an unrecognized status is simply not proposable.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function isProposableEffect(effectStatus: string): boolean {
  const state = classifyEffectStatus(effectStatus);
  return state !== null && PROPOSABLE_EFFECT_STATES.includes(state);
}

/**
 * Business purpose: Choose the address a candidate is imported from when the same law is seen in a second place.
 *
 * Business rules:
 * - A VBPL address always wins and then stays; a Công báo address replaces the current one only while the
 *   candidate has no VBPL reference.
 *
 * Execution flow:
 * 1. Return the new address for a VBPL item, keep the current one when a VBPL reference exists, else take the
 *   new Công báo address.
 *
 * Failure cases:
 * - None thrown; a source other than VBPL or Công báo leaves the current address unchanged.
 *
 * Side effects:
 * - Pure: no I/O, persistence or network.
 */
function preferredImportUrl(
  current: string,
  refs: readonly SourceRef[],
  item: RawCandidate,
): string {
  if (item.source === LEGAL_DISCOVERY_SOURCES.vbpl) return item.sourceUrl;
  if (refs.some((ref) => ref.source === LEGAL_DISCOVERY_SOURCES.vbpl))
    return current;
  return item.source === LEGAL_DISCOVERY_SOURCES.congBao
    ? item.sourceUrl
    : current;
}

/**
 * Business purpose: Make concurrent posts for the same backfill handled one after the other, so two copies of a
 * page can never both count their totals or both queue the next batch.
 *
 * Business rules:
 * - The job row is locked until the surrounding transaction ends; a job that has no row needs no lock.
 *
 * Execution flow:
 * 1. Select the job-state row for update by its source and job kind.
 *
 * Failure cases:
 * - Database errors propagate and roll the page back.
 *
 * Side effects:
 * - Takes a row lock for the rest of the caller's transaction.
 */
async function lockJobRow(
  tx: Prisma.TransactionClient,
  source: LegalDiscoverySource,
  jobKind: LegalDiscoveryJobKind,
): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "LegalDiscoveryJobState" WHERE "source" = ${toPrismaSource(source)}::"LegalDiscoverySource" AND "jobKind" = ${toPrismaJobKind(jobKind)}::"LegalDiscoveryJobKind" FOR UPDATE`;
}
