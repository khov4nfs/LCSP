import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "@jest/globals";
import { AUTH_USER_ROLES, USER_ACCESS_STATUSES } from "@lcsp/contracts/auth";
import {
  LEGAL_DISCOVERY_CANDIDATE_STATUSES,
  LEGAL_DISCOVERY_JOB_KINDS,
  LEGAL_DISCOVERY_OUTBOX_EVENT_TYPES,
  LEGAL_DISCOVERY_SOURCES,
  LEGAL_DISCOVERY_SYSTEM_ACTOR,
  type RawCandidate,
} from "@lcsp/contracts/legal-discovery";

import {
  toPrismaAuthUserRole,
  toPrismaLegalSourceLifecycleStatus,
  toPrismaUserAccessStatus,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { OutboxRepository } from "../../../../platform/outbox/outbox.repository.js";
import {
  LEGAL_SOURCE_LIFECYCLE_STATUSES,
  type LegalSourceLifecycleStatus,
} from "@lcsp/contracts/legal-source";
import { toPrismaCandidateStatus } from "../../infrastructure/discovery-status.mapper.js";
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

const SOURCE = LEGAL_DISCOVERY_SOURCES.congBao;
const DISCOVER = LEGAL_DISCOVERY_JOB_KINDS.discover;

const candidate = (over: Partial<RawCandidate> = {}): RawCandidate => ({
  source: SOURCE,
  externalId: `ext-${randomUUID()}`,
  documentNumber: null,
  title: "Về kinh doanh casino",
  documentType: "Nghị định",
  issuingBody: null,
  issuedDate: "2026-11-30",
  effectiveDate: null,
  sourceUrl: `https://congbao.chinhphu.vn/van-ban/test-${randomUUID()}.htm`,
  relevanceScore: 0.5,
  matchedReasons: ["technology"],
  passedFilter: true,
  effectStatus: null,
  ...over,
});

// A number that cannot collide with real data in the shared disposable database.
const uniqueNumber = () =>
  `${900000 + Math.floor(Math.random() * 99999)}/2099/ND-CP`;
const keyOf = (number: string) =>
  number.replace("/", "-").replace("/", "-").toUpperCase();

(runDatabaseTest ? describe : describe.skip)(
  "LegalDiscoveryIngestionService (postgres)",
  () => {
    const prisma = new PrismaService();
    const audit = new AuditWriterService(prisma);
    const service = new LegalDiscoveryIngestionService(
      prisma,
      audit,
      new LegalDiscoveryBackfillService(
        prisma,
        audit,
        { enqueue: () => Promise.resolve("unused") } as never,
        { get: () => ({ vbplBackfillEnabled: false }) } as never,
      ),
      new OutboxRepository(prisma),
    );
    const createdKeys: string[] = [];
    const versionIds: string[] = [];

    const page = (
      candidates: RawCandidate[],
      nextCursor: string | null = "2026-12-01",
    ) =>
      service.recordPage({
        source: SOURCE,
        jobKind: DISCOVER,
        candidates,
        nextCursor,
        correlationId: randomUUID(),
      });

    afterEach(async () => {
      await prisma.legalDiscoveryCandidate.deleteMany({
        where: { candidateKey: { in: createdKeys } },
      });
      createdKeys.length = 0;
      await prisma.legalSourceDocument.deleteMany({
        where: { legalSourceVersionId: { in: versionIds } },
      });
      await prisma.legalSourceVersion.deleteMany({
        where: { id: { in: versionIds } },
      });
      versionIds.length = 0;
      // The backfill spec owns its BACKFILL rows and runs in parallel with this one.
      await prisma.legalDiscoveryJobState.deleteMany({
        where: { jobKind: { not: "BACKFILL" } },
      });
    });

    const track = (number: string) => {
      const key = keyOf(number);
      createdKeys.push(key);
      return key;
    };

    const seedVersion = async (status: LegalSourceLifecycleStatus) => {
      const version = await prisma.legalSourceVersion.create({
        data: {
          version: `test-${randomUUID()}`,
          status: toPrismaLegalSourceLifecycleStatus(status),
          sourceManifest: {},
        },
      });
      versionIds.push(version.id);
      return version.id;
    };

    const seedDocument = async (
      versionId: string,
      doc: { title: string; documentId: string; sourceUrl: string },
    ) => {
      await prisma.legalSourceDocument.create({
        data: {
          legalSourceVersionId: versionId,
          documentId: doc.documentId,
          title: doc.title,
          sourceUrl: doc.sourceUrl,
          sourceSha256: `sha256:${"a".repeat(64)}`,
          sourceEffectStatus: "Còn hiệu lực",
        },
      });
    };

    const seedLibraryDocument = async (doc: {
      title: string;
      documentId: string;
      sourceUrl: string;
    }) =>
      seedDocument(
        await seedVersion(LEGAL_SOURCE_LIFECYCLE_STATUSES.draft),
        doc,
      );

    it("merges a Công báo and a VBPL item with the same number into one candidate with two source refs", async () => {
      const number = uniqueNumber();
      const key = track(number);
      const congBao = candidate({ documentNumber: number });
      const vbpl = candidate({
        source: LEGAL_DISCOVERY_SOURCES.vbpl,
        documentNumber: number.toLowerCase().replace(/\//g, "-"),
        sourceUrl:
          "https://vbpl.vn/van-ban/chi-tiet/x--11111111-2222-3333-4444-555555555555",
      });
      expect(await page([congBao])).toEqual({
        created: 1,
        merged: 0,
        skipped: 0,
      });
      expect(await page([vbpl])).toEqual({ created: 0, merged: 1, skipped: 0 });
      const rows = await prisma.legalDiscoveryCandidate.findMany({
        where: { candidateKey: key },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0]?.sourceRefs).toHaveLength(2);
      // The VBPL address wins: only a VBPL import carries the official effect status and the re-check link.
      expect(rows[0]?.importUrl).toBe(vbpl.sourceUrl);
    });

    it("keeps the VBPL import address when a Công báo sighting of the same law arrives later", async () => {
      const number = uniqueNumber();
      const key = track(number);
      const vbpl = candidate({
        source: LEGAL_DISCOVERY_SOURCES.vbpl,
        documentNumber: number,
        sourceUrl:
          "https://vbpl.vn/van-ban/chi-tiet/y--11111111-2222-3333-4444-666666666666",
      });
      const congBao = candidate({ documentNumber: number });
      await page([vbpl]);
      expect(await page([congBao])).toEqual({
        created: 0,
        merged: 1,
        skipped: 0,
      });
      const row = await prisma.legalDiscoveryCandidate.findUnique({
        where: { candidateKey: key },
      });
      expect(row?.importUrl).toBe(vbpl.sourceUrl);
      expect(row?.sourceRefs).toHaveLength(2);
    });

    describe("backfill effect status", () => {
      const vbplItem = (effectStatus: string | null) => {
        const number = uniqueNumber();
        track(number);
        return candidate({
          source: LEGAL_DISCOVERY_SOURCES.vbpl,
          documentNumber: number,
          effectStatus,
          sourceUrl: `https://vbpl.vn/van-ban/chi-tiet/z-${randomUUID()}--${randomUUID()}`,
        });
      };

      it.each([
        "Hết hiệu lực toàn bộ",
        "Ngưng hiệu lực",
        "Không còn phù hợp",
        "Trạng thái lạ",
      ])("skips and does not store a document that is %s", async (status) => {
        const item = vbplItem(status);
        expect(await page([item])).toEqual({
          created: 0,
          merged: 0,
          skipped: 1,
        });
        expect(
          await prisma.legalDiscoveryCandidate.count({
            where: { candidateKey: keyOf(item.documentNumber ?? "") },
          }),
        ).toBe(0);
      });

      it.each(["Còn hiệu lực", "Hết hiệu lực một phần", "Chưa có hiệu lực"])(
        "stores a document that is %s",
        async (status) => {
          expect(await page([vbplItem(status)])).toEqual({
            created: 1,
            merged: 0,
            skipped: 0,
          });
        },
      );

      it("never filters an item whose source states no effect status", async () => {
        expect(await page([vbplItem(null)])).toEqual({
          created: 1,
          merged: 0,
          skipped: 0,
        });
      });
    });

    it("keeps a candidate without a number under SOURCE:externalId", async () => {
      const item = candidate();
      createdKeys.push(`${SOURCE}:${item.externalId}`);
      await page([item]);
      const row = await prisma.legalDiscoveryCandidate.findUnique({
        where: { candidateKey: `${SOURCE}:${item.externalId}` },
      });
      expect(row?.status).toBe(
        toPrismaCandidateStatus(
          LEGAL_DISCOVERY_CANDIDATE_STATUSES.pendingReview,
        ),
      );
    });

    it("stores FILTERED_OUT when passedFilter is false", async () => {
      const item = candidate({
        passedFilter: false,
        relevanceScore: 0.05,
        matchedReasons: [],
      });
      createdKeys.push(`${SOURCE}:${item.externalId}`);
      await page([item]);
      const row = await prisma.legalDiscoveryCandidate.findUnique({
        where: { candidateKey: `${SOURCE}:${item.externalId}` },
      });
      expect(row?.status).toBe(
        toPrismaCandidateStatus(LEGAL_DISCOVERY_CANDIDATE_STATUSES.filteredOut),
      );
    });

    it("skips a law already in the library by the number in its documentId slug", async () => {
      const number = uniqueNumber();
      const key = track(number);
      const slug = `nghi-dinh-so-${keyOf(number).toLowerCase()}-ve-mot-viec`;
      await seedLibraryDocument({
        title: "x",
        documentId: slug,
        sourceUrl: "https://example.org/a.pdf",
      });
      expect(await page([candidate({ documentNumber: number })])).toEqual({
        created: 0,
        merged: 0,
        skipped: 1,
      });
      expect(
        await prisma.legalDiscoveryCandidate.findUnique({
          where: { candidateKey: key },
        }),
      ).toBeNull();
    });

    it("skips a law already in the library by its source URL", async () => {
      const item = candidate();
      await seedLibraryDocument({
        title: "x",
        documentId: "x",
        sourceUrl: item.sourceUrl,
      });
      expect(await page([item])).toEqual({ created: 0, merged: 0, skipped: 1 });
    });

    it("does not resurrect a DISMISSED candidate", async () => {
      const number = uniqueNumber();
      const key = track(number);
      await page([candidate({ documentNumber: number })]);
      await prisma.legalDiscoveryCandidate.update({
        where: { candidateKey: key },
        data: {
          status: toPrismaCandidateStatus(
            LEGAL_DISCOVERY_CANDIDATE_STATUSES.dismissed,
          ),
        },
      });
      await page([candidate({ documentNumber: number })]);
      const row = await prisma.legalDiscoveryCandidate.findUnique({
        where: { candidateKey: key },
      });
      expect(row?.status).toBe(
        toPrismaCandidateStatus(LEGAL_DISCOVERY_CANDIDATE_STATUSES.dismissed),
      );
    });

    it("is idempotent for the same page", async () => {
      const number = uniqueNumber();
      const key = track(number);
      const item = candidate({ documentNumber: number });
      await page([item]);
      expect(await page([item])).toEqual({ created: 0, merged: 0, skipped: 1 });
      expect(
        await prisma.legalDiscoveryCandidate.count({
          where: { candidateKey: key },
        }),
      ).toBe(1);
    });

    it("advances the cursor and last success together with the candidates", async () => {
      await page([candidate()], "2026-12-01");
      const state = await service.getJobState(SOURCE, DISCOVER);
      expect(state.cursor).toBe("2026-12-01");
      expect(state.lastSuccessAt).not.toBeNull();
    });

    it("rolls back candidates and cursor when the audit write fails", async () => {
      const failing = new LegalDiscoveryIngestionService(
        prisma,
        {
          writeInTx: () => Promise.reject(new Error("audit unavailable")),
        } as unknown as AuditWriterService,
        {} as never,
        new OutboxRepository(prisma),
      );
      const number = uniqueNumber();
      const key = track(number);
      await expect(
        failing.recordPage({
          source: SOURCE,
          jobKind: DISCOVER,
          candidates: [candidate({ documentNumber: number })],
          nextCursor: "2026-12-09",
          correlationId: randomUUID(),
        }),
      ).rejects.toThrow("audit unavailable");
      expect(
        await prisma.legalDiscoveryCandidate.findUnique({
          where: { candidateKey: key },
        }),
      ).toBeNull();
      expect((await service.getJobState(SOURCE, DISCOVER)).cursor).toBeNull();
    });

    describe("admin email outbox", () => {
      const EVENT = LEGAL_DISCOVERY_OUTBOX_EVENT_TYPES.newCandidatesEmail;
      const userIds: string[] = [];
      const correlationIds: string[] = [];

      const seedUser = async (
        role: keyof typeof AUTH_USER_ROLES,
        access: keyof typeof USER_ACCESS_STATUSES = "active",
      ) => {
        const id = `ld-email-${randomUUID()}`;
        userIds.push(id);
        await prisma.user.create({
          data: {
            id,
            email: `${id}@example.test`,
            passwordHash: "x",
            emailVerified: true,
            failedLoginCount: 0,
            role: toPrismaAuthUserRole(AUTH_USER_ROLES[role]),
            accessStatus: toPrismaUserAccessStatus(
              USER_ACCESS_STATUSES[access],
            ),
          },
        });
        return id;
      };

      const run = (
        candidates: RawCandidate[],
        over: Partial<Parameters<typeof service.recordPage>[0]> = {},
      ) => {
        const correlationId = randomUUID();
        correlationIds.push(correlationId);
        return service
          .recordPage({
            source: SOURCE,
            jobKind: DISCOVER,
            candidates,
            nextCursor: "2026-12-01",
            correlationId,
            ...over,
          })
          .then(() => correlationId);
      };

      const emailRows = (correlationId: string) =>
        prisma.outboxMessage
          .findMany({
            where: {
              eventType: EVENT,
              payload: { path: ["correlationId"], equals: correlationId },
            },
          })
          .then((rows) =>
            rows.map(
              (r) =>
                r.payload as {
                  recipientUserId: string;
                  candidateIds: string[];
                },
            ),
          );

      const candidateId = async (key: string) =>
        (
          await prisma.legalDiscoveryCandidate.findUniqueOrThrow({
            where: { candidateKey: key },
          })
        ).id;

      afterEach(async () => {
        for (const correlationId of correlationIds)
          await prisma.outboxMessage.deleteMany({
            where: {
              eventType: EVENT,
              payload: { path: ["correlationId"], equals: correlationId },
            },
          });
        correlationIds.length = 0;
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
        userIds.length = 0;
      });

      it("enqueues one row per active admin listing only the reviewable candidates", async () => {
        const admins = [await seedUser("admin"), await seedUser("admin")];
        const suspended = await seedUser("admin", "suspended");
        const customer = await seedUser("customer");
        const [n1, n2, n3] = [uniqueNumber(), uniqueNumber(), uniqueNumber()];
        const keys = [track(n1), track(n2), track(n3)];

        const correlationId = await run([
          candidate({ documentNumber: n1 }),
          candidate({ documentNumber: n2 }),
          candidate({ documentNumber: n3, passedFilter: false }),
        ]);

        const rows = await emailRows(correlationId);
        const recipients = rows.map((r) => r.recipientUserId);
        expect(recipients).toEqual(expect.arrayContaining(admins));
        expect(recipients).not.toContain(suspended);
        expect(recipients).not.toContain(customer);
        const expected = [
          await candidateId(keys[0]),
          await candidateId(keys[1]),
        ];
        for (const row of rows)
          expect([...row.candidateIds].sort()).toEqual([...expected].sort());
      });

      it("enqueues nothing when the same page is posted again", async () => {
        await seedUser("admin");
        const number = uniqueNumber();
        track(number);
        const item = candidate({ documentNumber: number });
        await run([item]);
        const second = await run([item]);
        expect(await emailRows(second)).toHaveLength(0);
      });

      it("enqueues nothing for filtered-out, merged-only or already-in-library items", async () => {
        await seedUser("admin");
        const filtered = uniqueNumber();
        track(filtered);
        expect(
          await emailRows(
            await run([
              candidate({ documentNumber: filtered, passedFilter: false }),
            ]),
          ),
        ).toHaveLength(0);

        const merged = uniqueNumber();
        track(merged);
        await run([candidate({ documentNumber: merged })]);
        const second = await run([
          candidate({
            source: LEGAL_DISCOVERY_SOURCES.vbpl,
            documentNumber: merged,
            sourceUrl:
              "https://vbpl.vn/van-ban/chi-tiet/x--11111111-2222-3333-4444-555555555555",
          }),
        ]);
        expect(await emailRows(second)).toHaveLength(0);

        const inLibrary = uniqueNumber();
        track(inLibrary);
        await seedLibraryDocument({
          title: "Đã có trong thư viện",
          documentId: `nghi-dinh-so-${keyOf(inLibrary).toLowerCase()}-ve-mot-viec`,
          sourceUrl: `https://congbao.chinhphu.vn/van-ban/lib-${randomUUID()}.htm`,
        });
        expect(
          await emailRows(
            await run([candidate({ documentNumber: inLibrary })]),
          ),
        ).toHaveLength(0);
      });

      it("enqueues nothing for a backfill page", async () => {
        await seedUser("admin");
        const before = await prisma.legalDiscoveryJobState.findFirst({
          where: { source: "VBPL", jobKind: "BACKFILL" },
        });
        const number = uniqueNumber();
        track(number);
        try {
          const correlationId = await run(
            [
              candidate({
                source: LEGAL_DISCOVERY_SOURCES.vbpl,
                documentNumber: number,
                sourceUrl:
                  "https://vbpl.vn/van-ban/chi-tiet/y--11111111-2222-3333-4444-555555555555",
              }),
            ],
            {
              source: LEGAL_DISCOVERY_SOURCES.vbpl,
              jobKind: LEGAL_DISCOVERY_JOB_KINDS.backfill,
              fromCursor: before?.cursor ?? null,
              nextCursor: "1",
            },
          );
          expect(await emailRows(correlationId)).toHaveLength(0);
          expect(
            await prisma.legalDiscoveryCandidate.count({
              where: { candidateKey: keyOf(number) },
            }),
          ).toBe(1);
        } finally {
          if (!before)
            await prisma.legalDiscoveryJobState.deleteMany({
              where: { source: "VBPL", jobKind: "BACKFILL" },
            });
        }
      });

      it("emails every page even when two pages share one correlation id", async () => {
        const admin = await seedUser("admin");
        const correlationId = randomUUID();
        correlationIds.push(correlationId);
        const [n1, n2] = [uniqueNumber(), uniqueNumber()];
        const [k1, k2] = [track(n1), track(n2)];
        for (const number of [n1, n2])
          await service.recordPage({
            source: SOURCE,
            jobKind: DISCOVER,
            candidates: [candidate({ documentNumber: number })],
            nextCursor: "2026-12-01",
            correlationId,
          });
        const mine = (await emailRows(correlationId)).filter(
          (r) => r.recipientUserId === admin,
        );
        expect(mine.flatMap((r) => r.candidateIds).sort()).toEqual(
          [await candidateId(k1), await candidateId(k2)].sort(),
        );
      });

      it("emails a filtered-out candidate that a second sighting promotes to reviewable", async () => {
        const admin = await seedUser("admin");
        const number = uniqueNumber();
        const key = track(number);
        await run([candidate({ documentNumber: number, passedFilter: false })]);
        const correlationId = await run([
          candidate({
            source: LEGAL_DISCOVERY_SOURCES.vbpl,
            documentNumber: number,
            sourceUrl:
              "https://vbpl.vn/van-ban/chi-tiet/z--11111111-2222-3333-4444-555555555555",
          }),
        ]);
        const rows = await emailRows(correlationId);
        const mine = rows.find((r) => r.recipientUserId === admin);
        expect(mine?.candidateIds).toEqual([await candidateId(key)]);
      });

      it("rolls the email rows back together with the page when the audit write fails", async () => {
        await seedUser("admin");
        const failing = new LegalDiscoveryIngestionService(
          prisma,
          {
            writeInTx: () => Promise.reject(new Error("audit unavailable")),
          } as unknown as AuditWriterService,
          {} as never,
          new OutboxRepository(prisma),
        );
        const number = uniqueNumber();
        track(number);
        const correlationId = randomUUID();
        correlationIds.push(correlationId);
        await expect(
          failing.recordPage({
            source: SOURCE,
            jobKind: DISCOVER,
            candidates: [candidate({ documentNumber: number })],
            nextCursor: "2026-12-09",
            correlationId,
          }),
        ).rejects.toThrow("audit unavailable");
        expect(await emailRows(correlationId)).toHaveLength(0);
      });

      it("stores candidates without error and enqueues no email when no admin exists", async () => {
        const baseline = await prisma.user.count({
          where: {
            role: toPrismaAuthUserRole(AUTH_USER_ROLES.admin),
            accessStatus: toPrismaUserAccessStatus(USER_ACCESS_STATUSES.active),
          },
        });
        const number = uniqueNumber();
        const key = track(number);
        const correlationId = await run([
          candidate({ documentNumber: number }),
        ]);
        expect(await emailRows(correlationId)).toHaveLength(baseline);
        expect(await candidateId(key)).toEqual(expect.any(String));
      });
    });

    it("records the system actor on the page audit event", async () => {
      const correlationId = randomUUID();
      await service.recordPage({
        source: SOURCE,
        jobKind: DISCOVER,
        candidates: [candidate()],
        nextCursor: null,
        correlationId,
      });
      const event = await prisma.auditEvent.findFirst({
        where: { correlationId },
      });
      expect(event?.actorId).toBe(LEGAL_DISCOVERY_SYSTEM_ACTOR);
    });

    it("recordFailure leaves the cursor and last success unchanged", async () => {
      await page([candidate()], "2026-12-01");
      const before = await service.getJobState(SOURCE, DISCOVER);
      await service.recordFailure({
        source: SOURCE,
        jobKind: DISCOVER,
        failureCode: "SOURCE_UNAVAILABLE",
      });
      const after = await service.getJobState(SOURCE, DISCOVER);
      expect(after.cursor).toBe(before.cursor);
      expect(after.lastSuccessAt).toBe(before.lastSuccessAt);
      expect(after.lastFailureCode).toBe("SOURCE_UNAVAILABLE");
      expect(after.lastFailureAt).not.toBeNull();
    });

    it("recordSuccess stamps the last success without moving the cursor", async () => {
      await page([candidate()], "2026-12-01");
      const before = await service.getJobState(SOURCE, DISCOVER);
      await service.recordFailure({
        source: SOURCE,
        jobKind: DISCOVER,
        failureCode: "SOURCE_UNAVAILABLE",
      });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await service.recordSuccess({ source: SOURCE, jobKind: DISCOVER });
      const after = await service.getJobState(SOURCE, DISCOVER);
      expect(after.cursor).toBe(before.cursor);
      expect(Date.parse(after.lastSuccessAt ?? "")).toBeGreaterThan(
        Date.parse(before.lastSuccessAt ?? ""),
      );
    });

    it("recordSuccess creates the state for a job that never ran", async () => {
      await service.recordSuccess({
        source: LEGAL_DISCOVERY_SOURCES.vbpl,
        jobKind: LEGAL_DISCOVERY_JOB_KINDS.checkLibrary,
      });
      const state = await service.getJobState(
        LEGAL_DISCOVERY_SOURCES.vbpl,
        LEGAL_DISCOVERY_JOB_KINDS.checkLibrary,
      );
      expect(state.cursor).toBeNull();
      expect(state.lastSuccessAt).not.toBeNull();
    });

    it("getJobState returns an empty state for a job that never ran", async () => {
      expect(
        await service.getJobState(
          LEGAL_DISCOVERY_SOURCES.vbpl,
          LEGAL_DISCOVERY_JOB_KINDS.checkLibrary,
        ),
      ).toEqual({
        source: LEGAL_DISCOVERY_SOURCES.vbpl,
        jobKind: LEGAL_DISCOVERY_JOB_KINDS.checkLibrary,
        cursor: null,
        lastSuccessAt: null,
        lastFailureAt: null,
        lastFailureCode: null,
        runState: null,
        progress: null,
        progressAt: null,
        runStartedAt: null,
      });
    });

    it("listJobStates reports the supported jobs before they run and hides unsupported ones until they have", async () => {
      // The backfill spec owns BACKFILL rows and runs in parallel, so this test looks at the scheduled jobs only.
      const keys = (items: Array<{ source: string; jobKind: string }>) =>
        items
          .filter((item) => item.jobKind !== LEGAL_DISCOVERY_JOB_KINDS.backfill)
          .map((item) => `${item.source}/${item.jobKind}`)
          .sort();
      expect(keys((await service.listJobStates()).items)).toEqual([
        "CONG_BAO/DISCOVER",
        "VBPL/CHECK_LIBRARY",
      ]);
      await service.recordFailure({
        source: LEGAL_DISCOVERY_SOURCES.vbpl,
        jobKind: LEGAL_DISCOVERY_JOB_KINDS.discover,
        failureCode: "VBPL_DISCOVERY_UNSUPPORTED",
      });
      expect(keys((await service.listJobStates()).items)).toContain(
        "VBPL/DISCOVER",
      );
    });

    it("lists only active-library documents that cite the source", async () => {
      const active = await seedVersion(LEGAL_SOURCE_LIFECYCLE_STATUSES.active);
      await seedDocument(active, {
        title: "a",
        documentId: `a-${randomUUID()}`,
        sourceUrl: "https://vbpl.vn/van-ban/chi-tiet/a--111",
      });
      await seedDocument(active, {
        title: "b",
        documentId: `b-${randomUUID()}`,
        sourceUrl: "https://example.org/b.pdf",
      });
      const draft = await seedVersion(LEGAL_SOURCE_LIFECYCLE_STATUSES.draft);
      await seedDocument(draft, {
        title: "c",
        documentId: `c-${randomUUID()}`,
        sourceUrl: "https://vbpl.vn/van-ban/chi-tiet/c--333",
      });
      const { items } = await service.listLibraryDocumentsForCheck(
        LEGAL_DISCOVERY_SOURCES.vbpl,
      );
      const urls = items.map((item) => item.sourceUrl);
      expect(urls).toContain("https://vbpl.vn/van-ban/chi-tiet/a--111");
      expect(urls).not.toContain("https://example.org/b.pdf");
      expect(urls).not.toContain("https://vbpl.vn/van-ban/chi-tiet/c--333");
    });
  },
);
