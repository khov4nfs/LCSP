import { describe, expect, it } from "@jest/globals";
import {
  LEGAL_DISCOVERY_ALERT_REASONS,
  LEGAL_DISCOVERY_ALERT_STATUSES,
  LEGAL_DISCOVERY_CANDIDATE_STATUSES,
  LEGAL_DISCOVERY_ERROR_CODES,
  LEGAL_DISCOVERY_JOB_KINDS,
  LEGAL_DISCOVERY_RUN_COMMAND,
  LEGAL_DISCOVERY_RUN_STATES,
  LEGAL_DISCOVERY_SOURCES,
  LEGAL_DISCOVERY_SYSTEM_ACTOR,
  backfillProgressSchema,
  candidateListQuerySchema,
  discoveryPageRequestSchema,
  jobStateSchema,
  observationRequestSchema,
  rawCandidateSchema,
  runCommandPayloadSchema,
  sourceStatusListSchema,
} from "../src/legal-discovery/index.ts";

const candidate = {
  source: LEGAL_DISCOVERY_SOURCES.congBao,
  externalId: "472057",
  documentNumber: "428/2026/NĐ-CP",
  title: "Về kinh doanh casino",
  documentType: "Nghị định",
  issuingBody: null,
  issuedDate: "2026-11-30",
  effectiveDate: null,
  sourceUrl:
    "https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-428-2026-nd-cp-472057.htm",
  relevanceScore: 0.5,
  matchedReasons: ["technology"],
  passedFilter: true,
};

const SCREAMING_SNAKE = /^[A-Z][A-Z0-9_]*$/;

describe("legal discovery contract", () => {
  it("only acknowledges a nonempty Gazette baseline page without an RSS cursor", () => {
    // The completion flag and review candidates must travel together.
    const baseline = {
      source: LEGAL_DISCOVERY_SOURCES.congBao,
      jobKind: LEGAL_DISCOVERY_JOB_KINDS.discover,
      candidates: [candidate],
      nextCursor: null,
      bootstrapCompleted: true,
    };
    expect(discoveryPageRequestSchema.safeParse(baseline).success).toBe(true);
    expect(
      discoveryPageRequestSchema.safeParse({ ...baseline, candidates: [] })
        .success,
    ).toBe(false);
    expect(
      discoveryPageRequestSchema.safeParse({
        ...baseline,
        nextCursor: "2026-12-01",
      }).success,
    ).toBe(false);
    expect(
      discoveryPageRequestSchema.safeParse({
        ...baseline,
        candidates: [{ ...candidate, passedFilter: false }],
      }).success,
    ).toBe(false);
  });

  it("accepts a candidate with a null documentNumber", () => {
    expect(
      rawCandidateSchema.safeParse({ ...candidate, documentNumber: null })
        .success,
    ).toBe(true);
  });

  it("rejects a non-https sourceUrl", () => {
    expect(
      rawCandidateSchema.safeParse({
        ...candidate,
        sourceUrl: "http://congbao.chinhphu.vn/van-ban/x-1.htm",
      }).success,
    ).toBe(false);
  });

  it("rejects an unknown source in a discovery page", () => {
    expect(
      discoveryPageRequestSchema.safeParse({
        source: "EUR_LEX",
        jobKind: LEGAL_DISCOVERY_JOB_KINDS.discover,
        candidates: [],
        nextCursor: null,
      }).success,
    ).toBe(false);
  });

  it("accepts a discovery page for a known source with a null cursor", () => {
    expect(
      discoveryPageRequestSchema.safeParse({
        source: LEGAL_DISCOVERY_SOURCES.congBao,
        jobKind: LEGAL_DISCOVERY_JOB_KINDS.discover,
        candidates: [candidate],
        nextCursor: null,
      }).success,
    ).toBe(true);
  });

  it("rejects a relevance score outside 0..1", () => {
    expect(
      rawCandidateSchema.safeParse({ ...candidate, relevanceScore: 1.5 })
        .success,
    ).toBe(false);
  });

  it("requires a sha256-shaped content hash on an observation", () => {
    const base = {
      documentId: "nghi-dinh-428",
      source: LEGAL_DISCOVERY_SOURCES.vbpl,
      effectStatus: "Còn hiệu lực",
    };
    expect(
      observationRequestSchema.safeParse({ ...base, contentSha256: "abc" })
        .success,
    ).toBe(false);
    expect(
      observationRequestSchema.safeParse({
        ...base,
        contentSha256: `sha256:${"a".repeat(64)}`,
      }).success,
    ).toBe(true);
  });

  it("parses the scheduler command payload", () => {
    expect(
      runCommandPayloadSchema.parse({
        source: LEGAL_DISCOVERY_SOURCES.congBao,
        jobKind: LEGAL_DISCOVERY_JOB_KINDS.discover,
      }),
    ).toEqual({ source: "CONG_BAO", jobKind: "DISCOVER" });
  });

  it("names the command and system actor from the spec", () => {
    expect(LEGAL_DISCOVERY_RUN_COMMAND).toBe("cron.legal-discovery.run.v1");
    expect(LEGAL_DISCOVERY_SYSTEM_ACTOR).toBe("legal-discovery");
  });

  it("defines the backfill job kind, run states and error codes", () => {
    expect(LEGAL_DISCOVERY_JOB_KINDS.backfill).toBe("BACKFILL");
    expect(Object.values(LEGAL_DISCOVERY_RUN_STATES)).toEqual([
      "RUNNING",
      "STOPPED",
      "FINISHED",
    ]);
    expect(LEGAL_DISCOVERY_ERROR_CODES.BACKFILL_DISABLED).toBe(
      "BACKFILL_DISABLED",
    );
    expect(LEGAL_DISCOVERY_ERROR_CODES.BACKFILL_ALREADY_RUNNING).toBe(
      "BACKFILL_ALREADY_RUNNING",
    );
  });

  it("validates backfill progress counters and the sitemap file index", () => {
    const valid = {
      scannedUrls: 10,
      gatewayReads: 3,
      candidatesFound: 1,
      skippedDocuments: 2,
      fileIndex: 1,
    };
    expect(backfillProgressSchema.safeParse(valid).success).toBe(true);
    expect(
      backfillProgressSchema.safeParse({ ...valid, scannedUrls: -1 }).success,
    ).toBe(false);
    expect(
      backfillProgressSchema.safeParse({ ...valid, fileIndex: 5 }).success,
    ).toBe(false);
  });

  it("defaults a candidate effectStatus to null and accepts a stated one", () => {
    expect(rawCandidateSchema.parse(candidate).effectStatus).toBeNull();
    expect(
      rawCandidateSchema.parse({ ...candidate, effectStatus: "Còn hiệu lực" })
        .effectStatus,
    ).toBe("Còn hiệu lực");
  });

  it("lets a page carry batch progress and a finished flag, defaulting finished to false", () => {
    const base = {
      source: LEGAL_DISCOVERY_SOURCES.vbpl,
      jobKind: LEGAL_DISCOVERY_JOB_KINDS.backfill,
      candidates: [],
      nextCursor: "1:100",
    };
    expect(discoveryPageRequestSchema.parse(base).finished).toBe(false);
    expect(
      discoveryPageRequestSchema.safeParse({
        ...base,
        finished: true,
        progress: { scannedUrls: 100, gatewayReads: 4, skippedDocuments: 1 },
      }).success,
    ).toBe(true);
  });

  it("describes a job state with an optional run state and progress", () => {
    const state = {
      source: LEGAL_DISCOVERY_SOURCES.vbpl,
      jobKind: LEGAL_DISCOVERY_JOB_KINDS.checkLibrary,
      cursor: null,
      lastSuccessAt: null,
      lastFailureAt: null,
      lastFailureCode: null,
      runState: null,
      progress: null,
      progressAt: null,
    };
    expect(jobStateSchema.safeParse(state).success).toBe(true);
    expect(
      sourceStatusListSchema.safeParse({
        items: [state],
        backfillEnabled: false,
      }).success,
    ).toBe(true);
  });

  it("lets a page say which cursor its batch started from, and a job state carry the run start", () => {
    const base = {
      source: LEGAL_DISCOVERY_SOURCES.vbpl,
      jobKind: LEGAL_DISCOVERY_JOB_KINDS.backfill,
      candidates: [],
      nextCursor: "1:100",
    };
    expect(discoveryPageRequestSchema.parse(base).fromCursor).toBeUndefined();
    expect(
      discoveryPageRequestSchema.parse({ ...base, fromCursor: null })
        .fromCursor,
    ).toBeNull();
    expect(
      discoveryPageRequestSchema.parse({ ...base, fromCursor: "1:0" })
        .fromCursor,
    ).toBe("1:0");
    expect(
      jobStateSchema.parse({
        source: LEGAL_DISCOVERY_SOURCES.vbpl,
        jobKind: LEGAL_DISCOVERY_JOB_KINDS.backfill,
        cursor: null,
        lastSuccessAt: null,
        lastFailureAt: null,
        lastFailureCode: null,
      }).runStartedAt,
    ).toBeNull();
    expect(
      runCommandPayloadSchema.safeParse({
        source: LEGAL_DISCOVERY_SOURCES.vbpl,
        jobKind: LEGAL_DISCOVERY_JOB_KINDS.backfill,
        runStartedAt: "2026-12-09T00:00:00.000Z",
        fromCursor: null,
      }).success,
    ).toBe(true);
  });

  it("filters the candidate list by source", () => {
    expect(
      candidateListQuerySchema.parse({ source: LEGAL_DISCOVERY_SOURCES.vbpl })
        .source,
    ).toBe("VBPL");
    expect(
      candidateListQuerySchema.safeParse({ source: "OTHER" }).success,
    ).toBe(false);
  });

  it("keeps every value set SCREAMING_SNAKE_CASE", () => {
    const sets = [
      LEGAL_DISCOVERY_SOURCES,
      LEGAL_DISCOVERY_JOB_KINDS,
      LEGAL_DISCOVERY_CANDIDATE_STATUSES,
      LEGAL_DISCOVERY_ALERT_STATUSES,
      LEGAL_DISCOVERY_ALERT_REASONS,
      LEGAL_DISCOVERY_ERROR_CODES,
      LEGAL_DISCOVERY_RUN_STATES,
    ];
    for (const set of sets) {
      for (const value of Object.values(set)) {
        expect(value).toMatch(SCREAMING_SNAKE);
      }
    }
  });
});
