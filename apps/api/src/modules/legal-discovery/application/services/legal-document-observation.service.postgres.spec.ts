import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "@jest/globals";
import {
  LEGAL_DISCOVERY_ALERT_REASONS,
  LEGAL_DISCOVERY_EFFECT_STATES,
  LEGAL_DISCOVERY_SOURCES,
  LEGAL_DISCOVERY_SYSTEM_ACTOR,
} from "@lcsp/contracts/legal-discovery";
import { LEGAL_SOURCE_LIFECYCLE_STATUSES } from "@lcsp/contracts/legal-source";

import { toPrismaLegalSourceLifecycleStatus } from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { AuditWriterService } from "../../../../platform/audit/audit-writer.service.js";
import { toPrismaAlertReason } from "../../infrastructure/discovery-status.mapper.js";
import { LegalDocumentObservationService } from "./legal-document-observation.service.js";

const databaseUrl = new URL(
  process.env.DATABASE_URL ?? "postgresql://invalid/invalid",
);
// Writes rows, so it runs only against the designated disposable local database.
const runDatabaseTest =
  ["127.0.0.1", "[::1]"].includes(databaseUrl.hostname) &&
  ["55432", "55434", "55435"].includes(databaseUrl.port) &&
  databaseUrl.pathname.startsWith("/lcsp_api");

const IN_FORCE = "Còn hiệu lực";
const EXPIRED = "Hết hiệu lực toàn bộ";
const hash = (char: string) => `sha256:${char.repeat(64)}`;

(runDatabaseTest ? describe : describe.skip)(
  "LegalDocumentObservationService (postgres)",
  () => {
    const prisma = new PrismaService();
    const audit = new AuditWriterService(prisma);
    const service = new LegalDocumentObservationService(prisma, audit);
    const versionIds: string[] = [];
    const documentIds: string[] = [];

    const seedActiveDocument = async (status = IN_FORCE) => {
      const version = await prisma.legalSourceVersion.create({
        data: {
          version: `test-${randomUUID()}`,
          status: toPrismaLegalSourceLifecycleStatus(
            LEGAL_SOURCE_LIFECYCLE_STATUSES.active,
          ),
          sourceManifest: {},
        },
      });
      versionIds.push(version.id);
      const documentId = `doc-${randomUUID()}`;
      documentIds.push(documentId);
      await prisma.legalSourceDocument.create({
        data: {
          legalSourceVersionId: version.id,
          documentId,
          title: "Thông tư quy định về quan trắc",
          sourceUrl: "https://vbpl.vn/van-ban/chi-tiet/x--1",
          sourceSha256: hash("a"),
          sourceEffectStatus: status,
        },
      });
      return documentId;
    };

    const observe = (
      documentId: string,
      effectStatus: string,
      contentSha256: string,
    ) =>
      service.record({
        documentId,
        source: LEGAL_DISCOVERY_SOURCES.vbpl,
        effectStatus,
        contentSha256,
        correlationId: randomUUID(),
      });

    afterEach(async () => {
      await prisma.legalDocumentUpdateAlert.deleteMany({
        where: { documentId: { in: documentIds } },
      });
      await prisma.legalDocumentObservation.deleteMany({
        where: { documentId: { in: documentIds } },
      });
      await prisma.legalSourceDocument.deleteMany({
        where: { legalSourceVersionId: { in: versionIds } },
      });
      await prisma.legalSourceVersion.deleteMany({
        where: { id: { in: versionIds } },
      });
      documentIds.length = 0;
      versionIds.length = 0;
    });

    it("creates an alert when the observed effect status differs from the library's", async () => {
      const documentId = await seedActiveDocument(IN_FORCE);
      expect(await observe(documentId, EXPIRED, hash("b"))).toEqual({
        alertCreated: true,
      });
      const alerts = await prisma.legalDocumentUpdateAlert.findMany({
        where: { documentId },
      });
      expect(alerts).toHaveLength(1);
      expect(alerts[0]?.reason).toBe(
        toPrismaAlertReason(LEGAL_DISCOVERY_ALERT_REASONS.effectStatusChanged),
      );
      expect(alerts[0]?.detail).toEqual({
        libraryState: LEGAL_DISCOVERY_EFFECT_STATES.inForce,
        observedState: LEGAL_DISCOVERY_EFFECT_STATES.expired,
      });
    });

    it("alerts once for the same change observed twice", async () => {
      const documentId = await seedActiveDocument(IN_FORCE);
      await observe(documentId, EXPIRED, hash("b"));
      expect(await observe(documentId, EXPIRED, hash("b"))).toEqual({
        alertCreated: false,
      });
      expect(
        await prisma.legalDocumentUpdateAlert.count({ where: { documentId } }),
      ).toBe(1);
    });

    it("treats the first content hash as a baseline without an alert", async () => {
      const documentId = await seedActiveDocument(IN_FORCE);
      expect(await observe(documentId, IN_FORCE, hash("b"))).toEqual({
        alertCreated: false,
      });
      expect(
        await prisma.legalDocumentUpdateAlert.count({ where: { documentId } }),
      ).toBe(0);
      expect(
        (
          await prisma.legalDocumentObservation.findUnique({
            where: { documentId },
          })
        )?.contentSha256,
      ).toBe(hash("b"));
    });

    it("alerts when the content hash differs from the previous observation", async () => {
      const documentId = await seedActiveDocument(IN_FORCE);
      await observe(documentId, IN_FORCE, hash("b"));
      expect(await observe(documentId, IN_FORCE, hash("c"))).toEqual({
        alertCreated: true,
      });
      const alert = await prisma.legalDocumentUpdateAlert.findFirstOrThrow({
        where: { documentId },
      });
      expect(alert.reason).toBe(
        toPrismaAlertReason(LEGAL_DISCOVERY_ALERT_REASONS.contentChanged),
      );
      expect(alert.detail).toEqual({
        previousSha256: hash("b"),
        observedSha256: hash("c"),
      });
    });

    it("raises a fresh alert when a document flips to a state it was not in before", async () => {
      const documentId = await seedActiveDocument(IN_FORCE);
      await observe(documentId, EXPIRED, hash("b"));
      await observe(documentId, "Hết hiệu lực một phần", hash("b"));
      expect(
        await prisma.legalDocumentUpdateAlert.count({ where: { documentId } }),
      ).toBe(2);
    });

    it("raises no alert when the library never stated the legal effect", async () => {
      const documentId = await seedActiveDocument("NOT_STATED");
      expect(await observe(documentId, IN_FORCE, hash("b"))).toEqual({
        alertCreated: false,
      });
      expect(
        await prisma.legalDocumentUpdateAlert.count({ where: { documentId } }),
      ).toBe(0);
    });

    it("compares the same legal effect written in the library's own vocabulary", async () => {
      const documentId = await seedActiveDocument("EFFECTIVE");
      expect(await observe(documentId, IN_FORCE, hash("b"))).toEqual({
        alertCreated: false,
      });
      expect(await observe(documentId, EXPIRED, hash("b"))).toEqual({
        alertCreated: true,
      });
      const alert = await prisma.legalDocumentUpdateAlert.findFirstOrThrow({
        where: { documentId },
      });
      expect(alert.detail).toEqual({
        libraryState: LEGAL_DISCOVERY_EFFECT_STATES.inForce,
        observedState: LEGAL_DISCOVERY_EFFECT_STATES.expired,
      });
    });

    it("raises no effect alert when the source states a status it does not recognise", async () => {
      const documentId = await seedActiveDocument(IN_FORCE);
      expect(await observe(documentId, "Tình trạng lạ", hash("b"))).toEqual({
        alertCreated: false,
      });
    });

    it("ignores a document that is not in the active library", async () => {
      const documentId = `doc-${randomUUID()}`;
      expect(await observe(documentId, EXPIRED, hash("b"))).toEqual({
        alertCreated: false,
      });
      expect(
        await prisma.legalDocumentObservation.findUnique({
          where: { documentId },
        }),
      ).toBeNull();
    });

    it("records the system actor on the alert audit event", async () => {
      const documentId = await seedActiveDocument(IN_FORCE);
      const correlationId = randomUUID();
      await service.record({
        documentId,
        source: LEGAL_DISCOVERY_SOURCES.vbpl,
        effectStatus: EXPIRED,
        contentSha256: hash("b"),
        correlationId,
      });
      const event = await prisma.auditEvent.findFirst({
        where: { correlationId },
      });
      expect(event?.actorId).toBe(LEGAL_DISCOVERY_SYSTEM_ACTOR);
      expect(event?.resourceId).toBe(documentId);
    });
  },
);
