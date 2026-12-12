import { randomUUID } from "node:crypto";
import { HttpException } from "@nestjs/common";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { AUDIT_EVENT_TYPES } from "@lcsp/contracts/audit";
import {
  LEGAL_DISCOVERY_ERROR_CODES as ERRORS,
  LEGAL_DISCOVERY_JOB_KINDS,
  LEGAL_DISCOVERY_RUN_COMMAND,
  LEGAL_DISCOVERY_RUN_STATES as RUN,
  LEGAL_DISCOVERY_SOURCES,
} from "@lcsp/contracts/legal-discovery";

import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import {
  toPrismaJobKind,
  toPrismaRunState,
  toPrismaSource,
} from "../../infrastructure/discovery-status.mapper.js";
import { LegalDiscoveryBackfillService } from "./legal-discovery-backfill.service.js";
import { LegalDiscoveryIngestionService } from "./legal-discovery-ingestion.service.js";

const databaseUrl = new URL(
  process.env.DATABASE_URL ?? "postgresql://invalid/invalid",
);
// Writes rows, so it runs only against the designated disposable local database.
const runDatabaseTest =
  ["127.0.0.1", "[::1]"].includes(databaseUrl.hostname) &&
  ["55432", "55434", "55435"].includes(databaseUrl.port) &&
  databaseUrl.pathname.startsWith("/lcsp_api");

const SOURCE = LEGAL_DISCOVERY_SOURCES.vbpl;
const BACKFILL = LEGAL_DISCOVERY_JOB_KINDS.backfill;
const where = {
  source_jobKind: {
    source: toPrismaSource(SOURCE),
    jobKind: toPrismaJobKind(BACKFILL),
  },
};
const MINUTE = 60_000;

async function problemOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as {
        problem: { code: string; status: number };
      };
      return { status: error.getStatus(), code: body.problem.code };
    }
    throw error;
  }
  throw new Error("expected the call to be rejected");
}

(runDatabaseTest ? describe : describe.skip)(
  "LegalDiscoveryBackfillService (postgres)",
  () => {
    const prisma = new PrismaService();
    const audit = new AuditWriterService(prisma);
    const actorId = randomUUID();
    const correlationIds: string[] = [];

    const build = (enabled = true, sharedPrisma = prisma) => {
      const outbox = {
        enqueue: jest.fn<(input: unknown, tx?: unknown) => Promise<string>>(
          () => Promise.resolve(randomUUID()),
        ),
      };
      const config = {
        get: () => ({ vbplBackfillEnabled: enabled }),
      };
      const backfill = new LegalDiscoveryBackfillService(
        sharedPrisma,
        audit,
        outbox as never,
        config as never,
      );
      const ingestion = new LegalDiscoveryIngestionService(
        prisma,
        audit,
        backfill,
        outbox as never,
      );
      return { backfill, ingestion, outbox };
    };

    const input = () => {
      const correlationId = randomUUID();
      correlationIds.push(correlationId);
      return { actorId, correlationId };
    };

    const seedRow = (data: Record<string, unknown>) =>
      prisma.legalDiscoveryJobState.create({
        data: {
          source: toPrismaSource(SOURCE),
          jobKind: toPrismaJobKind(BACKFILL),
          ...data,
        } as never,
      });

    const row = () => prisma.legalDiscoveryJobState.findUnique({ where });

    const page = (
      ingestion: LegalDiscoveryIngestionService,
      over: Partial<{
        nextCursor: string | null;
        fromCursor: string | null;
        finished: boolean;
        progress: {
          scannedUrls: number;
          gatewayReads: number;
          skippedDocuments: number;
        };
      }> = {},
    ) =>
      ingestion.recordPage({
        source: SOURCE,
        jobKind: BACKFILL,
        candidates: [],
        nextCursor: "1:100",
        fromCursor: undefined,
        finished: false,
        progress: { scannedUrls: 100, gatewayReads: 4, skippedDocuments: 1 },
        correlationId: randomUUID(),
        ...over,
      });

    afterEach(async () => {
      await prisma.legalDiscoveryJobState.deleteMany({
        where: { jobKind: toPrismaJobKind(BACKFILL) },
      });
      await prisma.auditEvent.deleteMany({
        where: { correlationId: { in: correlationIds } },
      });
      correlationIds.length = 0;
    });

    it("refuses to start when the backfill is not switched on", async () => {
      const { backfill, outbox } = build(false);
      expect(await problemOf(backfill.start(input()))).toEqual({
        status: 409,
        code: ERRORS.BACKFILL_DISABLED,
      });
      expect(outbox.enqueue).not.toHaveBeenCalled();
    });

    it("starts a first run: RUNNING, one run command queued, and an audit event", async () => {
      const { backfill, outbox } = build();
      const args = input();
      const state = await backfill.start(args);
      expect(state.runState).toBe(RUN.running);
      expect(state.cursor).toBeNull();
      expect(outbox.enqueue).toHaveBeenCalledTimes(1);
      expect(outbox.enqueue.mock.calls[0]?.[0]).toMatchObject({
        eventType: LEGAL_DISCOVERY_RUN_COMMAND,
        payload: { source: SOURCE, jobKind: BACKFILL },
      });
      const event = await prisma.auditEvent.findFirst({
        where: { correlationId: args.correlationId },
      });
      expect(event?.eventType).toBe(
        AUDIT_EVENT_TYPES.legalDiscoveryBackfillStarted,
      );
      expect(event?.actorId).toBe(actorId);
    });

    it("refuses a second start while a run made progress recently", async () => {
      const { backfill, outbox } = build();
      await seedRow({
        runState: toPrismaRunState(RUN.running),
        runStartedAt: new Date(),
        progressAt: new Date(Date.now() - 5 * MINUTE),
      });
      expect(await problemOf(backfill.start(input()))).toEqual({
        status: 409,
        code: ERRORS.BACKFILL_ALREADY_RUNNING,
      });
      expect(outbox.enqueue).not.toHaveBeenCalled();
    });

    it("queues exactly one command when two administrators start at once", async () => {
      const { backfill, outbox } = build();
      const results = await Promise.allSettled([
        backfill.start(input()),
        backfill.start(input()),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
      expect(outbox.enqueue).toHaveBeenCalledTimes(1);
    });

    it("treats a run with no progress for 30 minutes as stalled and re-queues from its cursor", async () => {
      const { backfill, outbox } = build();
      await seedRow({
        cursor: "2:300",
        runState: toPrismaRunState(RUN.running),
        runStartedAt: new Date(Date.now() - 90 * MINUTE),
        progressAt: new Date(Date.now() - 31 * MINUTE),
      });
      const state = await backfill.start(input());
      expect(state.runState).toBe(RUN.running);
      expect(state.cursor).toBe("2:300");
      expect(outbox.enqueue).toHaveBeenCalledTimes(1);
      expect(
        Date.now() - Date.parse(state.progressAt ?? "1970-01-01"),
      ).toBeLessThan(MINUTE);
    });

    it("resumes a stopped run from its cursor and keeps its totals", async () => {
      const { backfill, outbox } = build();
      const progress = {
        scannedUrls: 400,
        gatewayReads: 20,
        candidatesFound: 7,
        skippedDocuments: 2,
        fileIndex: 2,
      };
      await seedRow({
        cursor: "2:400",
        runState: toPrismaRunState(RUN.stopped),
        progress,
      });
      const state = await backfill.start(input());
      expect(state.runState).toBe(RUN.running);
      expect(state.cursor).toBe("2:400");
      expect(state.progress).toEqual(progress);
      expect(outbox.enqueue).toHaveBeenCalledTimes(1);
    });

    it("starts a finished run over from the beginning with zeroed totals", async () => {
      const { backfill } = build();
      await seedRow({
        cursor: "4:5000",
        runState: toPrismaRunState(RUN.finished),
        progress: {
          scannedUrls: 20000,
          gatewayReads: 900,
          candidatesFound: 120,
          skippedDocuments: 30,
          fileIndex: 4,
        },
      });
      const state = await backfill.start(input());
      expect(state.runState).toBe(RUN.running);
      expect(state.cursor).toBeNull();
      expect(state.progress).toMatchObject({
        scannedUrls: 0,
        candidatesFound: 0,
        fileIndex: 1,
      });
    });

    it("stops a running run with an audit event, and stopping again changes nothing", async () => {
      const { backfill } = build();
      await backfill.start(input());
      const args = input();
      expect((await backfill.stop(args)).runState).toBe(RUN.stopped);
      const event = await prisma.auditEvent.findFirst({
        where: { correlationId: args.correlationId },
      });
      expect(event?.eventType).toBe(
        AUDIT_EVENT_TYPES.legalDiscoveryBackfillStopped,
      );
      expect((await backfill.stop(input())).runState).toBe(RUN.stopped);
    });

    it("adds a page's totals, advances the cursor and queues the next batch while running", async () => {
      const { backfill, ingestion, outbox } = build();
      await backfill.start(input());
      outbox.enqueue.mockClear();
      await page(ingestion);
      const state = await ingestion.getJobState(SOURCE, BACKFILL);
      expect(state.cursor).toBe("1:100");
      expect(state.runState).toBe(RUN.running);
      expect(state.progress).toEqual({
        scannedUrls: 100,
        gatewayReads: 4,
        candidatesFound: 0,
        skippedDocuments: 1,
        fileIndex: 1,
      });
      expect(outbox.enqueue).toHaveBeenCalledTimes(1);
      expect(
        (outbox.enqueue.mock.calls[0]?.[0] as { idempotencyKey: string })
          .idempotencyKey,
      ).toContain("1:100");
    });

    it("counts the file being read from the cursor", async () => {
      const { backfill, ingestion } = build();
      await backfill.start(input());
      await page(ingestion, { nextCursor: "3:50" });
      expect(
        (await ingestion.getJobState(SOURCE, BACKFILL)).progress?.fileIndex,
      ).toBe(3);
    });

    it("changes nothing and queues nothing when the same page is posted twice", async () => {
      const { backfill, ingestion, outbox } = build();
      await backfill.start(input());
      outbox.enqueue.mockClear();
      await page(ingestion);
      const once = await ingestion.getJobState(SOURCE, BACKFILL);
      await page(ingestion);
      expect(await ingestion.getJobState(SOURCE, BACKFILL)).toEqual({
        ...once,
        lastSuccessAt: expect.any(String),
        progressAt: expect.any(String),
      });
      expect(outbox.enqueue).toHaveBeenCalledTimes(1);
    });

    it("records a page that arrives after a stop without queueing another batch", async () => {
      const { backfill, ingestion, outbox } = build();
      await backfill.start(input());
      await backfill.stop(input());
      outbox.enqueue.mockClear();
      await page(ingestion);
      const state = await ingestion.getJobState(SOURCE, BACKFILL);
      expect(state.runState).toBe(RUN.stopped);
      expect(state.cursor).toBe("1:100");
      expect(state.progress?.scannedUrls).toBe(100);
      expect(outbox.enqueue).not.toHaveBeenCalled();
    });

    it("finishes the run on the last page and queues nothing", async () => {
      const { backfill, ingestion, outbox } = build();
      await backfill.start(input());
      outbox.enqueue.mockClear();
      await page(ingestion, { nextCursor: "4:5000", finished: true });
      expect((await ingestion.getJobState(SOURCE, BACKFILL)).runState).toBe(
        RUN.finished,
      );
      expect(outbox.enqueue).not.toHaveBeenCalled();
    });

    it("stops the run when the worker reports a failure, keeping the cursor and the failure code", async () => {
      const { backfill, ingestion } = build();
      await backfill.start(input());
      await page(ingestion);
      await ingestion.recordFailure({
        source: SOURCE,
        jobKind: BACKFILL,
        failureCode: "SITEMAP_SHAPE_CHANGED",
      });
      const state = await ingestion.getJobState(SOURCE, BACKFILL);
      expect(state.runState).toBe(RUN.stopped);
      expect(state.cursor).toBe("1:100");
      expect(state.lastFailureCode).toBe("SITEMAP_SHAPE_CHANGED");
    });

    it("puts the run start and the cursor it continues from into every command", async () => {
      const { backfill, ingestion, outbox } = build();
      const started = await backfill.start(input());
      const payloadOf = (index: number) =>
        (outbox.enqueue.mock.calls[index]?.[0] as { payload: unknown }).payload;
      expect(payloadOf(0)).toEqual({
        source: SOURCE,
        jobKind: BACKFILL,
        runStartedAt: started.runStartedAt,
        fromCursor: null,
      });
      await page(ingestion, { fromCursor: null });
      expect(payloadOf(1)).toEqual({
        source: SOURCE,
        jobKind: BACKFILL,
        runStartedAt: started.runStartedAt,
        fromCursor: "1:100",
      });
    });

    it("keeps the candidates of a page from a stale position but moves nothing", async () => {
      const { backfill, ingestion, outbox } = build();
      await backfill.start(input());
      await page(ingestion, { nextCursor: "1:100", fromCursor: null });
      outbox.enqueue.mockClear();
      const before = await ingestion.getJobState(SOURCE, BACKFILL);
      // A batch that started from the old position arrives late.
      await page(ingestion, { nextCursor: "1:50", fromCursor: null });
      const after = await ingestion.getJobState(SOURCE, BACKFILL);
      expect(after.cursor).toBe("1:100");
      expect(after.progress).toEqual(before.progress);
      expect(outbox.enqueue).not.toHaveBeenCalled();
    });

    it("counts a page once when the same page is posted twice at the same moment", async () => {
      const { backfill, ingestion, outbox } = build();
      await backfill.start(input());
      outbox.enqueue.mockClear();
      const results = await Promise.allSettled([
        page(ingestion, { fromCursor: null }),
        page(ingestion, { fromCursor: null }),
      ]);
      expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
      expect(
        (await ingestion.getJobState(SOURCE, BACKFILL)).progress?.scannedUrls,
      ).toBe(100);
      expect(outbox.enqueue).toHaveBeenCalledTimes(1);
    });

    it("stops a running scan at the next batch when the deployment switches the backfill off", async () => {
      const on = build(true);
      await on.backfill.start(input());
      const off = build(false);
      expect((await off.ingestion.getJobState(SOURCE, BACKFILL)).runState).toBe(
        RUN.stopped,
      );
      await page(off.ingestion, { fromCursor: null });
      expect(off.outbox.enqueue).not.toHaveBeenCalled();
      expect((await row())?.runState).toBe(toPrismaRunState(RUN.stopped));
    });

    it("lists the backfill job for status only when it is switched on or has a row", async () => {
      const { ingestion } = build();
      const keys = async (includeBackfill: boolean) =>
        (await ingestion.listJobStates({ includeBackfill })).items.map(
          (item) => `${item.source}/${item.jobKind}`,
        );
      expect(await keys(false)).not.toContain("VBPL/BACKFILL");
      expect(await keys(true)).toContain("VBPL/BACKFILL");
      await seedRow({ runState: toPrismaRunState(RUN.stopped) });
      expect(await keys(false)).toContain("VBPL/BACKFILL");
      expect((await row())?.runState).toBe(toPrismaRunState(RUN.stopped));
    });
  },
);
