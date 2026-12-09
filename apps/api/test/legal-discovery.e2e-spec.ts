import * as assert from "node:assert/strict";
import crypto from "node:crypto";

import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  LEGAL_DISCOVERY_ALERT_STATUSES,
  LEGAL_DISCOVERY_CANDIDATE_STATUSES as STATUS,
  LEGAL_DISCOVERY_JOB_KINDS,
  LEGAL_DISCOVERY_SOURCES,
} from "@lcsp/contracts/legal-discovery";
import { LEGAL_SOURCE_LIFECYCLE_STATUSES } from "@lcsp/contracts/legal-source";

import { AppModule } from "../src/app.module.js";
import { toPrismaLegalSourceLifecycleStatus } from "../src/infrastructure/prisma/prisma-enum-mappers.js";
import { hashSecretSync } from "../src/modules/auth/infrastructure/security/security.utils.js";
import { SafeUrlFetcherService } from "../src/modules/legal-source/application/services/safe-url-fetcher.service.js";
import {
  TEST_DATABASE_URL,
  ensureMigratedSchema,
} from "./support/auth-workspace-test-helpers.js";
import { createAuthSessionRecord } from "./support/auth-record-test-helpers.js";
import { httpRequest, problemCode, successBody } from "./support/http.js";

const WORKER_KEY = process.env.WORKER_API_KEY ?? "";
const NUMBER = `${800000 + Math.floor(Math.random() * 99999)}/2099/ND-CP`;
const CONG_BAO_URL = `https://congbao.chinhphu.vn/van-ban/nghi-dinh-so-${NUMBER.toLowerCase().replace(/\//g, "-")}-472057.htm`;
const IN_FORCE = "Còn hiệu lực";
const EXPIRED = "Hết hiệu lực toàn bộ";
const sha = (char: string) => `sha256:${char.repeat(64)}`;
const VBPL_PORTAL_URL =
  "https://vbpl.vn/van-ban/chi-tiet/x--99999999-2222-3333-4444-555555555555";
const VBPL_GATEWAY_HOST = "vbpl-bientap-gateway.moj.gov.vn";

function gatewayDocument(title: string) {
  return JSON.stringify({
    data: {
      title,
      docNum: NUMBER,
      docType: { name: "Nghị định" },
      agencyName: "Chính phủ",
      issueDate: "2099-11-30T00:00:00",
      effFrom: "2100-01-01T00:00:00",
      effStatus: { name: IN_FORCE },
      documentContent: {
        content: "<html><body><p>Điều 1. Phạm vi điều chỉnh</p></body></html>",
      },
    },
  });
}

describe("Legal discovery (e2e)", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken: string;
  let customerToken: string;
  let activeVersionId: string;
  let libraryDocumentId: string;

  const candidatePayload = (over: Record<string, unknown>) => ({
    source: LEGAL_DISCOVERY_SOURCES.congBao,
    externalId: "472057",
    documentNumber: NUMBER,
    title: "Về kinh doanh casino",
    documentType: "Nghị định",
    issuingBody: null,
    issuedDate: "2099-11-30",
    effectiveDate: null,
    sourceUrl: CONG_BAO_URL,
    relevanceScore: 0.6,
    matchedReasons: ["technology"],
    passedFilter: true,
    ...over,
  });

  async function session(
    role: (typeof AUTH_USER_ROLES)[keyof typeof AUTH_USER_ROLES],
  ) {
    const user = await prisma.user.create({
      data: {
        id: crypto.randomUUID(),
        email: `${role}-${crypto.randomUUID()}@example.com`,
        displayName: role,
        passwordHash: hashSecretSync("Password123!"),
        emailVerified: true,
        failedLoginCount: 0,
        role,
      },
    });
    const token = `${role}-sess-${crypto.randomUUID()}`;
    await createAuthSessionRecord(prisma, {
      id: crypto.randomUUID(),
      userId: user.id,
      token,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    return token;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    // The backfill is off unless a deployment switches it on; this suite exercises it.
    process.env.LEGAL_DISCOVERY_VBPL_BACKFILL_ENABLED = "true";
    await ensureMigratedSchema();
    prisma = new PrismaClient({ adapter: new PrismaPg(TEST_DATABASE_URL) });
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      // No live network: the import "downloads" a small HTML page.
      .overrideProvider(SafeUrlFetcherService)
      .useValue({
        fetch: (url: string) =>
          Promise.resolve({
            bytes: Buffer.from(
              new URL(url).hostname === VBPL_GATEWAY_HOST
                ? gatewayDocument("Về kinh doanh casino")
                : "<!doctype html><html><body><p>Điều 1. Phạm vi điều chỉnh</p></body></html>",
            ),
            contentType:
              new URL(url).hostname === VBPL_GATEWAY_HOST
                ? "application/json"
                : "text/html",
            requestedUrl: url,
            finalUrl: url,
            status: 200,
            redirects: 0,
            etag: null,
            lastModified: null,
            fileName: null,
            retrievedAt: new Date(),
          }),
      })
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  beforeEach(async () => {
    await prisma.legalDiscoveryCandidate.deleteMany({});
    await prisma.legalDiscoveryJobState.deleteMany({});
    await prisma.legalDocumentUpdateAlert.deleteMany({});
    await prisma.legalDocumentObservation.deleteMany({});
    // A library with one ACTIVE version holding one document that cites VBPL.
    await prisma.legalSourceVersion.deleteMany({
      where: { status: { in: ["ACTIVE", "DRAFT"] } },
    });
    const active = await prisma.legalSourceVersion.create({
      data: {
        version: `e2e-${crypto.randomUUID()}`,
        status: toPrismaLegalSourceLifecycleStatus(
          LEGAL_SOURCE_LIFECYCLE_STATUSES.active,
        ),
        sourceManifest: {},
        activatedAt: new Date(),
      },
    });
    activeVersionId = active.id;
    libraryDocumentId = `thong-tu-${crypto.randomUUID()}`;
    await prisma.legalSourceDocument.create({
      data: {
        legalSourceVersionId: active.id,
        documentId: libraryDocumentId,
        title: "Thông tư quy định về quan trắc",
        sourceUrl:
          "https://vbpl.vn/van-ban/chi-tiet/thong-tu--11111111-2222-3333-4444-555555555555",
        sourceSha256: sha("a"),
        sourceEffectStatus: IN_FORCE,
      },
    });
    adminToken = await session(AUTH_USER_ROLES.admin);
    customerToken = await session(AUTH_USER_ROLES.customer);
  });

  // Leave the shared test database without the library versions this suite created.
  afterEach(async () => {
    // Leave no backfill run behind for the suites that count job states.
    await prisma.legalDiscoveryJobState.deleteMany({});
    await prisma.legalSourceVersion.deleteMany({
      where: { status: { in: ["ACTIVE", "DRAFT"] } },
    });
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  const worker = () => ({ "x-worker-api-key": WORKER_KEY });
  const admin = () => ({ Authorization: `Bearer ${adminToken}` });

  it("rejects worker routes without the worker key and admin routes for a customer", async () => {
    const anonymous = await httpRequest(app)
      .post("/internal/legal-discovery/pages")
      .send({});
    assert.equal(anonymous.status, 401);
    const customer = await httpRequest(app)
      .get("/admin/legal-discovery/candidates")
      .set("Authorization", `Bearer ${customerToken}`);
    assert.equal(customer.status, 403, JSON.stringify(customer.body));
    assert.ok(problemCode(customer));
  });

  it("turns a law seen in both sources into one candidate that an admin approves into the open draft", async () => {
    const page = await httpRequest(app)
      .post("/internal/legal-discovery/pages")
      .set(worker())
      .send({
        source: LEGAL_DISCOVERY_SOURCES.congBao,
        jobKind: LEGAL_DISCOVERY_JOB_KINDS.discover,
        candidates: [
          candidatePayload({}),
          candidatePayload({
            source: LEGAL_DISCOVERY_SOURCES.vbpl,
            externalId: "vbpl-1",
            documentNumber: NUMBER.toLowerCase().replace(/\//g, "-"),
            sourceUrl: VBPL_PORTAL_URL,
          }),
        ],
        nextCursor: "2099-11-30",
      });
    assert.equal(page.status, 200, JSON.stringify(page.body));
    assert.deepEqual(
      successBody<{ created: number; merged: number; skipped: number }>(page),
      {
        created: 1,
        merged: 1,
        skipped: 0,
      },
    );

    const listed = await httpRequest(app)
      .get(`/admin/legal-discovery/candidates?status=${STATUS.pendingReview}`)
      .set(admin());
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    const items = successBody<{
      items: Array<{ id: string; sourceRefs: unknown[] }>;
    }>(listed).items;
    const mine = items.filter((item) => item.sourceRefs.length === 2);
    assert.equal(mine.length, 1);

    const approved = await httpRequest(app)
      .post(`/admin/legal-discovery/candidates/${mine[0].id}/approve`)
      .set(admin());
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    const view = successBody<{
      status: string;
      targetDraftVersionId: string;
      importedDocumentRowId: string;
    }>(approved);
    assert.equal(view.status, STATUS.imported, JSON.stringify(view));

    // The document is in the open DRAFT, imported from the VBPL address (it wins over Công báo), and the ACTIVE
    // library is untouched.
    const draftDocs = await prisma.legalSourceDocument.findMany({
      where: { legalSourceVersionId: view.targetDraftVersionId },
    });
    assert.ok(draftDocs.some((doc) => doc.sourceUrl === VBPL_PORTAL_URL));
    const active = await prisma.legalSourceVersion.findUniqueOrThrow({
      where: { id: activeVersionId },
    });
    assert.equal(
      active.status,
      toPrismaLegalSourceLifecycleStatus(
        LEGAL_SOURCE_LIFECYCLE_STATUSES.active,
      ),
    );
    assert.equal(
      await prisma.legalSourceVersion.count({
        where: {
          status: toPrismaLegalSourceLifecycleStatus(
            LEGAL_SOURCE_LIFECYCLE_STATUSES.active,
          ),
        },
      }),
      1,
    );

    const status = await httpRequest(app)
      .get("/admin/legal-discovery/sources/status")
      .set(admin());
    const states = successBody<{
      items: Array<{ source: string; jobKind: string; cursor: string | null }>;
    }>(status).items;
    assert.equal(
      states.find((s) => s.source === "CONG_BAO" && s.jobKind === "DISCOVER")
        ?.cursor,
      "2099-11-30",
    );
  });

  it("raises one alert for a library document whose legal effect changed and lets an admin acknowledge it", async () => {
    const observe = () =>
      httpRequest(app)
        .post("/internal/legal-discovery/observations")
        .set(worker())
        .send({
          documentId: libraryDocumentId,
          source: LEGAL_DISCOVERY_SOURCES.vbpl,
          effectStatus: EXPIRED,
          contentSha256: sha("b"),
        });
    assert.equal(
      successBody<{ alertCreated: boolean }>(await observe()).alertCreated,
      true,
    );
    assert.equal(
      successBody<{ alertCreated: boolean }>(await observe()).alertCreated,
      false,
    );

    const open = await httpRequest(app)
      .get(
        `/admin/legal-discovery/alerts?status=${LEGAL_DISCOVERY_ALERT_STATUSES.open}`,
      )
      .set(admin());
    const alerts = successBody<{
      items: Array<{ id: string; documentTitle: string | null }>;
    }>(open).items;
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0]?.documentTitle, "Thông tư quy định về quan trắc");

    const ack = await httpRequest(app)
      .post(`/admin/legal-discovery/alerts/${alerts[0].id}/acknowledge`)
      .set(admin());
    assert.equal(ack.status, 200, JSON.stringify(ack.body));
    const after = await httpRequest(app)
      .get(
        `/admin/legal-discovery/alerts?status=${LEGAL_DISCOVERY_ALERT_STATUSES.open}`,
      )
      .set(admin());
    assert.equal(successBody<{ items: unknown[] }>(after).items.length, 0);
  });
  it("runs a VBPL backfill: start, a batch with candidates queues the next batch, the last batch finishes it", async () => {
    const started = await httpRequest(app)
      .post("/admin/legal-discovery/backfill/start")
      .set(admin());
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.equal(
      successBody<{ runState: string }>(started).runState,
      "RUNNING",
    );
    const refused = await httpRequest(app)
      .post("/admin/legal-discovery/backfill/start")
      .set(admin());
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    const customerTry = await httpRequest(app)
      .post("/admin/legal-discovery/backfill/stop")
      .set("Authorization", `Bearer ${customerToken}`);
    assert.equal(customerTry.status, 403);

    const commandCount = () =>
      prisma.outboxMessage.count({
        where: {
          eventType: "cron.legal-discovery.run.v1",
          aggregateId: "VBPL:BACKFILL",
        },
      });
    const before = await commandCount();
    const backfillNumber = `${700000 + Math.floor(Math.random() * 99999)}/2099/ND-CP`;
    const batch = (
      nextCursor: string,
      finished: boolean,
      effectStatus: string,
    ) =>
      httpRequest(app)
        .post("/internal/legal-discovery/pages")
        .set(worker())
        .send({
          source: LEGAL_DISCOVERY_SOURCES.vbpl,
          jobKind: LEGAL_DISCOVERY_JOB_KINDS.backfill,
          candidates: [
            candidatePayload({
              source: LEGAL_DISCOVERY_SOURCES.vbpl,
              externalId: "bf-1",
              documentNumber: backfillNumber,
              sourceUrl: `https://vbpl.vn/van-ban/chi-tiet/bf-${crypto.randomUUID()}--${crypto.randomUUID()}`,
              effectStatus,
            }),
          ],
          nextCursor,
          finished,
          progress: { scannedUrls: 100, gatewayReads: 1, skippedDocuments: 0 },
        });
    const first = await batch("1:100", false, IN_FORCE);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(successBody<{ created: number }>(first).created, 1);
    assert.equal(await commandCount(), before + 1, "the next batch is queued");

    const last = await batch("4:5000", true, EXPIRED);
    assert.equal(last.status, 200, JSON.stringify(last.body));
    assert.equal(
      successBody<{ skipped: number }>(last).skipped,
      1,
      "an expired law is not offered",
    );
    assert.equal(
      await commandCount(),
      before + 1,
      "a finished run queues nothing",
    );

    const status = await httpRequest(app)
      .get("/admin/legal-discovery/sources/status")
      .set(admin());
    const body = successBody<{
      backfillEnabled: boolean;
      items: Array<{
        jobKind: string;
        runState: string | null;
        progress: { scannedUrls: number; candidatesFound: number } | null;
      }>;
    }>(status);
    assert.equal(body.backfillEnabled, true);
    const job = body.items.find((item) => item.jobKind === "BACKFILL");
    assert.equal(job?.runState, "FINISHED");
    assert.equal(job?.progress?.scannedUrls, 200);
    assert.equal(job?.progress?.candidatesFound, 1);
  });
});
