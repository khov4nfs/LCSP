import { randomUUID } from "node:crypto";
import { describe, expect, it } from "@jest/globals";
import {
  LEGAL_DISCOVERY_ALERT_REASONS,
  LEGAL_DISCOVERY_CANDIDATE_STATUSES,
  LEGAL_DISCOVERY_JOB_KINDS,
  LEGAL_DISCOVERY_SOURCES,
} from "@lcsp/contracts/legal-discovery";

import { PrismaService } from "../../../infrastructure/prisma/prisma.service.js";
import {
  toPrismaAlertReason,
  toPrismaCandidateStatus,
  toPrismaJobKind,
  toPrismaSource,
} from "./discovery-status.mapper.js";

const databaseUrl = new URL(
  process.env.DATABASE_URL ?? "postgresql://invalid/invalid",
);
// Writes rows, so it runs only against the designated disposable local database.
const runDatabaseTest =
  ["127.0.0.1", "[::1]"].includes(databaseUrl.hostname) &&
  ["55432", "55434", "55435"].includes(databaseUrl.port) &&
  databaseUrl.pathname.startsWith("/lcsp_api");

const candidateData = (candidateKey: string) => ({
  candidateKey,
  status: toPrismaCandidateStatus(
    LEGAL_DISCOVERY_CANDIDATE_STATUSES.pendingReview,
  ),
  title: "Về kinh doanh casino",
  importUrl:
    "https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-428-2026-nd-cp-472057.htm",
  sourceRefs: [
    {
      source: LEGAL_DISCOVERY_SOURCES.congBao,
      externalId: "472057",
      url: "https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-428-2026-nd-cp-472057.htm",
    },
  ],
  relevanceScore: 0.5,
  matchedReasons: ["technology"],
});

(runDatabaseTest ? describe : describe.skip)(
  "legal discovery persistence",
  () => {
    it("rejects two candidates with the same candidateKey", async () => {
      const prisma = new PrismaService();
      const key = `TEST-${randomUUID()}`;
      await prisma.$connect();
      try {
        await prisma.legalDiscoveryCandidate.create({
          data: candidateData(key),
        });
        await expect(
          prisma.legalDiscoveryCandidate.create({ data: candidateData(key) }),
        ).rejects.toMatchObject({ code: "P2002" });
      } finally {
        await prisma.legalDiscoveryCandidate.deleteMany({
          where: { candidateKey: key },
        });
        await prisma.$disconnect();
      }
    });

    it("rejects two alerts with the same documentId and fingerprint", async () => {
      const prisma = new PrismaService();
      const documentId = `doc-${randomUUID()}`;
      const data = {
        documentId,
        fingerprint: "fp-1",
        reason: toPrismaAlertReason(
          LEGAL_DISCOVERY_ALERT_REASONS.effectStatusChanged,
        ),
        detail: { from: "Còn hiệu lực", to: "Hết hiệu lực toàn bộ" },
      };
      await prisma.$connect();
      try {
        await prisma.legalDocumentUpdateAlert.create({ data });
        await expect(
          prisma.legalDocumentUpdateAlert.create({ data }),
        ).rejects.toMatchObject({ code: "P2002" });
      } finally {
        await prisma.legalDocumentUpdateAlert.deleteMany({
          where: { documentId },
        });
        await prisma.$disconnect();
      }
    });

    it("keeps one job state row per source and job kind", async () => {
      const prisma = new PrismaService();
      await prisma.$connect();
      try {
        await prisma.legalDiscoveryJobState.deleteMany({});
        const data = {
          source: toPrismaSource(LEGAL_DISCOVERY_SOURCES.congBao),
          jobKind: toPrismaJobKind(LEGAL_DISCOVERY_JOB_KINDS.discover),
        };
        await prisma.legalDiscoveryJobState.create({ data });
        await expect(
          prisma.legalDiscoveryJobState.create({ data }),
        ).rejects.toMatchObject({ code: "P2002" });
      } finally {
        await prisma.legalDiscoveryJobState.deleteMany({});
        await prisma.$disconnect();
      }
    });
  },
);
