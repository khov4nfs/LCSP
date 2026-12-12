import { z } from "zod";

import {
  LEGAL_DISCOVERY_ALERT_REASONS,
  LEGAL_DISCOVERY_ALERT_STATUSES,
  LEGAL_DISCOVERY_CANDIDATE_STATUSES,
  LEGAL_DISCOVERY_JOB_KINDS,
  LEGAL_DISCOVERY_RUN_STATES,
  LEGAL_DISCOVERY_SOURCES,
} from "./constants.ts";

const sourceSchema = z.enum(LEGAL_DISCOVERY_SOURCES);
const jobKindSchema = z.enum(LEGAL_DISCOVERY_JOB_KINDS);
const candidateStatusSchema = z.enum(LEGAL_DISCOVERY_CANDIDATE_STATUSES);
const alertStatusSchema = z.enum(LEGAL_DISCOVERY_ALERT_STATUSES);
const alertReasonSchema = z.enum(LEGAL_DISCOVERY_ALERT_REASONS);
const runStateSchema = z.enum(LEGAL_DISCOVERY_RUN_STATES);

const httpsUrlSchema = z
  .url()
  .max(2048)
  .refine((value) => value.startsWith("https://"), {
    message: "Only https URLs are accepted",
  });
const isoDateSchema = z.string().min(1).max(40);
const sha256Schema = z.string().regex(/^sha256:[a-f0-9]{64}$/);

/** One document a source adapter found, after the relevance filter has scored it. */
export const rawCandidateSchema = z.object({
  source: sourceSchema,
  externalId: z.string().min(1).max(200),
  documentNumber: z.string().min(1).max(200).nullable(),
  title: z.string().min(1).max(2000),
  documentType: z.string().max(200).nullable(),
  issuingBody: z.string().max(300).nullable(),
  issuedDate: isoDateSchema.nullable(),
  effectiveDate: isoDateSchema.nullable(),
  sourceUrl: httpsUrlSchema,
  /** The official effect status as the source states it (VBPL backfill); null when the source does not say. */
  effectStatus: z.string().max(200).nullable().default(null),
  relevanceScore: z.number().min(0).max(1),
  matchedReasons: z.array(z.string().max(100)).max(50),
  passedFilter: z.boolean(),
});
export type RawCandidate = z.infer<typeof rawCandidateSchema>;

/** Candidates and the next cursor travel together so the cursor never advances past unsaved work. */
/** What one backfill batch scanned, added to the running totals by the API. */
export const backfillBatchProgressSchema = z.object({
  scannedUrls: z.number().int().min(0),
  gatewayReads: z.number().int().min(0),
  skippedDocuments: z.number().int().min(0),
});
export type BackfillBatchProgress = z.infer<typeof backfillBatchProgressSchema>;

/** Running totals of a backfill, shown to the administrator. `fileIndex` is the sitemap file being read (1 to 4). */
export const backfillProgressSchema = backfillBatchProgressSchema.extend({
  candidatesFound: z.number().int().min(0),
  fileIndex: z.number().int().min(1).max(4),
});
export type BackfillProgress = z.infer<typeof backfillProgressSchema>;

export const discoveryPageRequestSchema = z
  .object({
    source: sourceSchema,
    jobKind: jobKindSchema,
    candidates: z.array(rawCandidateSchema).max(500),
    nextCursor: z.string().max(500).nullable(),
    /** A verified Gazette baseline page commits its own marker without moving the RSS cursor. */
    bootstrapCompleted: z.literal(true).optional(),
    /** Backfill only: totals for this batch. */
    progress: backfillBatchProgressSchema.optional(),
    /** Backfill only: true when the last sitemap file has been read to its end. */
    finished: z.boolean().default(false),
    /**
     * Backfill only: the cursor the batch started from (null for the first batch). A page whose starting cursor is
     * no longer the stored one is stale (a repeat, a late post or an older run): its candidates are kept but the
     * cursor, totals and the next command are not touched. Omitted by the scheduled jobs.
     */
    fromCursor: z.string().max(500).nullable().optional(),
  })
  .refine(
    (page) =>
      !page.bootstrapCompleted ||
      (page.source === LEGAL_DISCOVERY_SOURCES.congBao &&
        page.jobKind === LEGAL_DISCOVERY_JOB_KINDS.discover &&
        page.nextCursor === null &&
        page.candidates.length > 0 &&
        page.candidates.every(
          (candidate) =>
            candidate.source === page.source && candidate.passedFilter,
        )),
    {
      path: ["bootstrapCompleted"],
      message: "Expected a verified Gazette baseline page",
    },
  );
export type DiscoveryPageRequest = z.infer<typeof discoveryPageRequestSchema>;

export const jobFailureRequestSchema = z.object({
  source: sourceSchema,
  jobKind: jobKindSchema,
  failureCode: z.string().min(1).max(100),
});
export type JobFailureRequest = z.infer<typeof jobFailureRequestSchema>;

export const jobSuccessRequestSchema = z.object({
  source: sourceSchema,
  jobKind: jobKindSchema,
});
export type JobSuccessRequest = z.infer<typeof jobSuccessRequestSchema>;

export const jobStateSchema = z.object({
  source: sourceSchema,
  jobKind: jobKindSchema,
  cursor: z.string().nullable(),
  lastSuccessAt: z.string().nullable(),
  lastFailureAt: z.string().nullable(),
  lastFailureCode: z.string().nullable(),
  /** Gazette discovery only; absent on older APIs and null while the baseline is pending. */
  bootstrapCompletedAt: z.string().nullable().optional(),
  /** Backfill only; null for the scheduled jobs. */
  runState: runStateSchema.nullable().default(null),
  progress: backfillProgressSchema.nullable().default(null),
  progressAt: z.string().nullable().default(null),
  /** Backfill only: when the current run began; a queued command from an earlier run is stale. */
  runStartedAt: z.string().nullable().default(null),
});
export type JobState = z.infer<typeof jobStateSchema>;

export const sourceStatusListSchema = z.object({
  items: z.array(jobStateSchema),
  /** Whether the VBPL backfill is switched on in this deployment. */
  backfillEnabled: z.boolean().default(false),
});
export type SourceStatusList = z.infer<typeof sourceStatusListSchema>;

/** A library document the worker should re-check against its official source. */
export const libraryDocumentForCheckSchema = z.object({
  documentId: z.string().min(1),
  sourceUrl: httpsUrlSchema,
  sourceEffectStatus: z.string().min(1),
  source: sourceSchema,
});
export type LibraryDocumentForCheck = z.infer<
  typeof libraryDocumentForCheckSchema
>;

export const observationRequestSchema = z.object({
  documentId: z.string().min(1),
  source: sourceSchema,
  effectStatus: z.string().min(1).max(200),
  contentSha256: sha256Schema,
});
export type ObservationRequest = z.infer<typeof observationRequestSchema>;

export const runCommandPayloadSchema = z.object({
  source: sourceSchema,
  jobKind: jobKindSchema,
  /** Backfill only: the run this command belongs to and the cursor it continues from; the worker drops a stale one. */
  runStartedAt: z.string().optional(),
  fromCursor: z.string().nullable().optional(),
});
export type RunCommandPayload = z.infer<typeof runCommandPayloadSchema>;

const sourceRefSchema = z.object({
  source: sourceSchema,
  externalId: z.string(),
  url: httpsUrlSchema,
});

export const candidateViewSchema = z.object({
  id: z.uuid(),
  candidateKey: z.string(),
  status: candidateStatusSchema,
  title: z.string(),
  documentNumber: z.string().nullable(),
  documentType: z.string().nullable(),
  issuingBody: z.string().nullable(),
  issuedDate: z.string().nullable(),
  effectiveDate: z.string().nullable(),
  importUrl: httpsUrlSchema,
  sourceRefs: z.array(sourceRefSchema),
  relevanceScore: z.number(),
  matchedReasons: z.array(z.string()),
  failureCode: z.string().nullable(),
  discoveredAt: z.string(),
  decidedAt: z.string().nullable(),
  importedDocumentRowId: z.string().nullable(),
  targetDraftVersionId: z.string().nullable(),
});
export type CandidateView = z.infer<typeof candidateViewSchema>;

export const candidateListSchema = z.object({
  items: z.array(candidateViewSchema),
  nextCursor: z.string().nullable(),
});
export type CandidateList = z.infer<typeof candidateListSchema>;

export const alertViewSchema = z.object({
  id: z.uuid(),
  documentId: z.string(),
  /** Title of the library document, so the UI never shows its technical id; null when it left the library. */
  documentTitle: z.string().nullable(),
  reason: alertReasonSchema,
  status: alertStatusSchema,
  detail: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  acknowledgedAt: z.string().nullable(),
});
export type AlertView = z.infer<typeof alertViewSchema>;

export const alertListSchema = z.object({
  items: z.array(alertViewSchema),
  nextCursor: z.string().nullable(),
});
export type AlertList = z.infer<typeof alertListSchema>;

export const candidateListQuerySchema = z.object({
  status: candidateStatusSchema.optional(),
  source: sourceSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(500).optional(),
});
export type CandidateListQuery = z.infer<typeof candidateListQuerySchema>;

export const alertListQuerySchema = z.object({
  status: alertStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(500).optional(),
});
export type AlertListQuery = z.infer<typeof alertListQuerySchema>;

export const jobStateQuerySchema = z.strictObject({
  source: sourceSchema,
  jobKind: jobKindSchema,
});
export type JobStateQuery = z.infer<typeof jobStateQuerySchema>;

export const libraryDocumentsQuerySchema = z.strictObject({
  source: sourceSchema,
});
export type LibraryDocumentsQuery = z.infer<typeof libraryDocumentsQuerySchema>;

/** Outbox payload for the per-administrator "new legal documents to review" email; opaque ids only, never titles. */
export const legalDiscoveryEmailOutboxPayloadSchema = z.object({
  recipientUserId: z.string().min(1),
  source: sourceSchema,
  candidateIds: z.array(z.string().min(1)).min(1),
  correlationId: z.string().min(1),
});
export type LegalDiscoveryEmailOutboxPayload = z.infer<
  typeof legalDiscoveryEmailOutboxPayloadSchema
>;
