import { randomUUID } from "node:crypto";
import { HttpException, HttpStatus } from "@nestjs/common";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { AUDIT_EVENT_TYPES } from "@lcsp/contracts/audit";
import {
  LEGAL_DISCOVERY_ALERT_REASONS,
  LEGAL_DISCOVERY_ALERT_STATUSES,
  LEGAL_DISCOVERY_CANDIDATE_STATUSES as STATUS,
  LEGAL_DISCOVERY_ERROR_CODES as ERRORS,
  type LegalDiscoveryAlertStatus,
} from "@lcsp/contracts/legal-discovery";
import {
  LEGAL_SOURCE_LIFECYCLE_STATUSES,
  LEGAL_SOURCE_MANAGEMENT_ERROR_CODES,
} from "@lcsp/contracts/legal-source";

import { toPrismaLegalSourceLifecycleStatus } from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { LegalSourceManagementService } from "../../../legal-source/application/services/legal-source-management.service.js";
import {
  toPrismaAlertReason,
  toPrismaAlertStatus,
  toPrismaCandidateStatus,
} from "../../infrastructure/discovery-status.mapper.js";
import { LegalDiscoveryReviewService } from "./legal-discovery-review.service.js";

const databaseUrl = new URL(
  process.env.DATABASE_URL ?? "postgresql://invalid/invalid",
);
// Writes rows, so it runs only against the designated disposable local database.
const runDatabaseTest =
  ["127.0.0.1", "[::1]"].includes(databaseUrl.hostname) &&
  ["55432", "55434", "55435"].includes(databaseUrl.port) &&
  databaseUrl.pathname.startsWith("/lcsp_api");

type AsyncFn = (...args: unknown[]) => Promise<unknown>;

async function problemOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as {
        ok: false;
        problem: { code: string; status: number };
      };
      return {
        status: error.getStatus(),
        code: body.problem.code,
        problemStatus: body.problem.status,
      };
    }
    throw error;
  }
  throw new Error("expected the call to be rejected");
}

(runDatabaseTest ? describe : describe.skip)(
  "LegalDiscoveryReviewService (postgres)",
  () => {
    const prisma = new PrismaService();
    const audit = new AuditWriterService(prisma);
    const actorId = randomUUID();
    const candidateIds: string[] = [];
    const alertIds: string[] = [];
    const draftIds: string[] = [];

    const build = (opts?: { management?: unknown }) => {
      const management = {
        createNextVersion: jest
          .fn<AsyncFn>()
          .mockResolvedValue({ id: "draft-1" }),
        activate: jest.fn<AsyncFn>(),
      };
      const documents = {
        importFromUrl: jest
          .fn<AsyncFn>()
          .mockResolvedValue({ id: "doc-row-1" }),
      };
      const service = new LegalDiscoveryReviewService(
        prisma,
        audit,
        (opts?.management ??
          management) as unknown as LegalSourceManagementService,
        documents as never,
      );
      return { service, management, documents };
    };

    const seedCandidate = async (
      status: string = STATUS.pendingReview,
      decidedAt: Date | null = null,
      sourceRefs: Array<{
        source: string;
        externalId: string;
        url: string;
      }> = [],
    ) => {
      const row = await prisma.legalDiscoveryCandidate.create({
        data: {
          decidedAt,
          candidateKey: `TEST-${randomUUID()}`,
          status: toPrismaCandidateStatus(status as never),
          title: "Về kinh doanh casino",
          importUrl: `https://congbao.chinhphu.vn/van-ban/test-${randomUUID()}.htm`,
          sourceRefs,
          relevanceScore: 0.5,
          matchedReasons: [],
        },
      });
      candidateIds.push(row.id);
      return row;
    };

    const seedAlert = async (
      status: LegalDiscoveryAlertStatus = LEGAL_DISCOVERY_ALERT_STATUSES.open,
    ) => {
      const row = await prisma.legalDocumentUpdateAlert.create({
        data: {
          documentId: `doc-${randomUUID()}`,
          fingerprint: randomUUID(),
          reason: toPrismaAlertReason(
            LEGAL_DISCOVERY_ALERT_REASONS.effectStatusChanged,
          ),
          status: toPrismaAlertStatus(status),
          detail: { libraryStatus: "a", observedStatus: "b" },
        },
      });
      alertIds.push(row.id);
      return row;
    };

    const input = (candidateId: string) => ({
      candidateId,
      actorId,
      correlationId: randomUUID(),
    });

    afterEach(async () => {
      await prisma.legalDiscoveryCandidate.deleteMany({
        where: { id: { in: candidateIds } },
      });
      await prisma.legalDocumentUpdateAlert.deleteMany({
        where: { id: { in: alertIds } },
      });
      await prisma.legalSourceVersion.deleteMany({
        where: { id: { in: draftIds } },
      });
      candidateIds.length = 0;
      alertIds.length = 0;
      draftIds.length = 0;
    });

    it("approve imports the candidate URL into the open draft and marks it IMPORTED", async () => {
      const { service, management, documents } = build();
      const row = await seedCandidate();
      const view = await service.approve(input(row.id));
      expect(view.status).toBe(STATUS.imported);
      expect(view.importedDocumentRowId).toBe("doc-row-1");
      expect(view.targetDraftVersionId).toBe("draft-1");
      expect(documents.importFromUrl).toHaveBeenCalledWith(
        expect.objectContaining({
          versionId: "draft-1",
          actorId,
          request: expect.objectContaining({ url: row.importUrl }),
        }),
      );
      expect(management.createNextVersion).toHaveBeenCalledWith(
        expect.objectContaining({ actorId, request: {} }),
      );
    });

    it("approve never activates a version", async () => {
      const { service, management } = build();
      await service.approve(input((await seedCandidate()).id));
      expect(management.activate).not.toHaveBeenCalled();
    });

    it("approve records the admin as the decider and audits the approval", async () => {
      const { service } = build();
      const row = await seedCandidate();
      const args = input(row.id);
      await service.approve(args);
      const stored = await prisma.legalDiscoveryCandidate.findUniqueOrThrow({
        where: { id: row.id },
      });
      expect(stored.decidedBy).toBe(actorId);
      expect(stored.decidedAt).not.toBeNull();
      const event = await prisma.auditEvent.findFirst({
        where: { correlationId: args.correlationId },
      });
      expect(event?.eventType).toBe(
        AUDIT_EVENT_TYPES.legalDiscoveryCandidateApproved,
      );
      expect(event?.actorId).toBe(actorId);
    });

    it("approve marks IMPORT_FAILED with the rejection reason when the import is rejected", async () => {
      const { service, documents } = build();
      documents.importFromUrl.mockRejectedValue(
        problemException(
          LEGAL_SOURCE_MANAGEMENT_ERROR_CODES.importUrlRejected,
          "c",
          {
            status: HttpStatus.UNPROCESSABLE_ENTITY,
            meta: { reason: "HOST_IS_ADDRESS" },
          },
        ),
      );
      const view = await service.approve(input((await seedCandidate()).id));
      expect(view.status).toBe(STATUS.importFailed);
      expect(view.failureCode).toBe("HOST_IS_ADDRESS");
      expect(view.targetDraftVersionId).toBe("draft-1");
    });

    it("approve can retry an IMPORT_FAILED candidate", async () => {
      const { service } = build();
      const row = await seedCandidate(STATUS.importFailed);
      expect((await service.approve(input(row.id))).status).toBe(
        STATUS.imported,
      );
    });

    it("approve on an already IMPORTED candidate fails with CANDIDATE_STATE_INVALID and imports nothing", async () => {
      const { service, documents } = build();
      const row = await seedCandidate(STATUS.imported);
      const problem = await problemOf(service.approve(input(row.id)));
      expect(problem).toEqual({
        status: 409,
        code: ERRORS.CANDIDATE_STATE_INVALID,
        problemStatus: 409,
      });
      expect(documents.importFromUrl).not.toHaveBeenCalled();
    });

    it("approve takes over an APPROVED candidate whose import stalled for over 15 minutes", async () => {
      const { service, documents } = build();
      const row = await seedCandidate(
        STATUS.approved,
        new Date(Date.now() - 16 * 60_000),
      );
      expect((await service.approve(input(row.id))).status).toBe(
        STATUS.imported,
      );
      expect(documents.importFromUrl).toHaveBeenCalledTimes(1);
    });

    it("dismiss can drop an APPROVED candidate whose import stalled for over 15 minutes", async () => {
      const { service } = build();
      const row = await seedCandidate(
        STATUS.approved,
        new Date(Date.now() - 16 * 60_000),
      );
      expect((await service.dismiss(input(row.id))).status).toBe(
        STATUS.dismissed,
      );
    });

    it("approve of a freshly APPROVED candidate is still refused so a running import is not doubled", async () => {
      const { service, documents } = build();
      const row = await seedCandidate(STATUS.approved, new Date());
      expect((await problemOf(service.approve(input(row.id)))).code).toBe(
        ERRORS.CANDIDATE_STATE_INVALID,
      );
      expect(documents.importFromUrl).not.toHaveBeenCalled();
    });

    it("dismiss then approve fails with CANDIDATE_STATE_INVALID", async () => {
      const { service } = build();
      const row = await seedCandidate();
      expect((await service.dismiss(input(row.id))).status).toBe(
        STATUS.dismissed,
      );
      expect((await problemOf(service.approve(input(row.id)))).code).toBe(
        ERRORS.CANDIDATE_STATE_INVALID,
      );
    });

    it("approve of an unknown candidate fails with CANDIDATE_NOT_FOUND", async () => {
      const { service } = build();
      const problem = await problemOf(service.approve(input(randomUUID())));
      expect(problem).toEqual({
        status: 404,
        code: ERRORS.CANDIDATE_NOT_FOUND,
        problemStatus: 404,
      });
    });

    it("promote only accepts a FILTERED_OUT candidate", async () => {
      const { service } = build();
      const filtered = await seedCandidate(STATUS.filteredOut);
      expect((await service.promote(input(filtered.id))).status).toBe(
        STATUS.pendingReview,
      );
      const pending = await seedCandidate(STATUS.pendingReview);
      expect((await problemOf(service.promote(input(pending.id)))).code).toBe(
        ERRORS.CANDIDATE_STATE_INVALID,
      );
    });

    it("two concurrent approvals with no open draft end in one shared draft", async () => {
      // Other suites leave a base version behind, so creating a draft also asks the document service to index
      // the copied documents; a no-op stand-in keeps this test independent of the shared database's history.
      const management = new LegalSourceManagementService(
        prisma,
        audit,
        { ensureStructuralIndex: jest.fn() } as never,
        {} as never,
      );
      const { service, documents } = build({ management });
      const open = await prisma.legalSourceVersion.count({
        where: {
          status: toPrismaLegalSourceLifecycleStatus(
            LEGAL_SOURCE_LIFECYCLE_STATUSES.draft,
          ),
        },
      });
      expect(open).toBe(0);
      const [a, b] = await Promise.all([seedCandidate(), seedCandidate()]);
      const [first, second] = await Promise.all([
        service.approve(input(a.id)),
        service.approve(input(b.id)),
      ]);
      if (first.targetDraftVersionId) draftIds.push(first.targetDraftVersionId);
      expect(first.status).toBe(STATUS.imported);
      expect(second.status).toBe(STATUS.imported);
      expect(first.targetDraftVersionId).toBe(second.targetDraftVersionId);
      expect(documents.importFromUrl).toHaveBeenCalledTimes(2);
      expect(
        await prisma.legalSourceVersion.count({
          where: {
            status: toPrismaLegalSourceLifecycleStatus(
              LEGAL_SOURCE_LIFECYCLE_STATUSES.draft,
            ),
          },
        }),
      ).toBe(1);
    });

    it("listCandidates filters by status and pages newest first", async () => {
      const { service } = build();
      const older = await seedCandidate(STATUS.dismissed);
      const first = await seedCandidate(STATUS.dismissed);
      const other = await seedCandidate(STATUS.pendingReview);
      const page1 = await service.listCandidates({
        status: STATUS.dismissed,
        limit: 1,
      });
      expect(page1.items).toHaveLength(1);
      expect(page1.nextCursor).not.toBeNull();
      const page2 = await service.listCandidates({
        status: STATUS.dismissed,
        limit: 50,
        cursor: page1.nextCursor ?? undefined,
      });
      const seen = [...page1.items, ...page2.items].map((item) => item.id);
      expect(seen).toEqual(expect.arrayContaining([older.id, first.id]));
      expect(seen).not.toContain(other.id);
    });

    it("listCandidates filters by source through any of a candidate's references", async () => {
      const { service } = build();
      const ref = (source: string) => ({
        source,
        externalId: randomUUID(),
        url: `https://example.org/${randomUUID()}`,
      });
      const vbplOnly = await seedCandidate(STATUS.dismissed, null, [
        ref("VBPL"),
      ]);
      const both = await seedCandidate(STATUS.dismissed, null, [
        ref("CONG_BAO"),
        ref("VBPL"),
      ]);
      const congBaoOnly = await seedCandidate(STATUS.dismissed, null, [
        ref("CONG_BAO"),
      ]);
      const vbplIds = (
        await service.listCandidates({
          status: STATUS.dismissed,
          source: "VBPL",
          limit: 50,
        })
      ).items.map((item) => item.id);
      expect(vbplIds).toEqual(expect.arrayContaining([vbplOnly.id, both.id]));
      expect(vbplIds).not.toContain(congBaoOnly.id);
      const paged = await service.listCandidates({
        status: STATUS.dismissed,
        source: "CONG_BAO",
        limit: 1,
      });
      expect(paged.items).toHaveLength(1);
      expect(paged.nextCursor).not.toBeNull();
    });

    it("acknowledgeAlert is idempotent and an unknown alert is ALERT_NOT_FOUND", async () => {
      const { service } = build();
      const alert = await seedAlert();
      const args = { alertId: alert.id, actorId, correlationId: randomUUID() };
      expect((await service.acknowledgeAlert(args)).status).toBe(
        LEGAL_DISCOVERY_ALERT_STATUSES.acknowledged,
      );
      expect((await service.acknowledgeAlert(args)).status).toBe(
        LEGAL_DISCOVERY_ALERT_STATUSES.acknowledged,
      );
      const problem = await problemOf(
        service.acknowledgeAlert({ ...args, alertId: randomUUID() }),
      );
      expect(problem).toEqual({
        status: 404,
        code: ERRORS.ALERT_NOT_FOUND,
        problemStatus: 404,
      });
    });

    it("alert views carry the title of the active library document, or null when it is gone", async () => {
      const { service } = build();
      const version = await prisma.legalSourceVersion.create({
        data: {
          version: `test-${randomUUID()}`,
          status: toPrismaLegalSourceLifecycleStatus(
            LEGAL_SOURCE_LIFECYCLE_STATUSES.active,
          ),
          sourceManifest: {},
        },
      });
      draftIds.push(version.id);
      const documentId = `doc-${randomUUID()}`;
      await prisma.legalSourceDocument.create({
        data: {
          legalSourceVersionId: version.id,
          documentId,
          title: "Thông tư quy định về quan trắc",
          sourceUrl: "https://vbpl.vn/van-ban/chi-tiet/x--1",
          sourceSha256: `sha256:${"a".repeat(64)}`,
          sourceEffectStatus: "Còn hiệu lực",
        },
      });
      const known = await prisma.legalDocumentUpdateAlert.create({
        data: {
          documentId,
          fingerprint: randomUUID(),
          reason: toPrismaAlertReason(
            LEGAL_DISCOVERY_ALERT_REASONS.effectStatusChanged,
          ),
          detail: {},
        },
      });
      alertIds.push(known.id);
      const orphan = await seedAlert();
      const items = (
        await service.listAlerts({
          status: LEGAL_DISCOVERY_ALERT_STATUSES.open,
          limit: 50,
        })
      ).items;
      expect(items.find((item) => item.id === known.id)?.documentTitle).toBe(
        "Thông tư quy định về quan trắc",
      );
      expect(
        items.find((item) => item.id === orphan.id)?.documentTitle,
      ).toBeNull();
    });

    it("listAlerts filters by status", async () => {
      const { service } = build();
      const open = await seedAlert(LEGAL_DISCOVERY_ALERT_STATUSES.open);
      const done = await seedAlert(LEGAL_DISCOVERY_ALERT_STATUSES.acknowledged);
      const ids = (
        await service.listAlerts({
          status: LEGAL_DISCOVERY_ALERT_STATUSES.open,
          limit: 50,
        })
      ).items.map((i) => i.id);
      expect(ids).toContain(open.id);
      expect(ids).not.toContain(done.id);
    });
  },
);
