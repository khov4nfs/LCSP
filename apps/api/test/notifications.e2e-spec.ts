import { randomUUID } from "node:crypto";
import * as assert from "node:assert/strict";
import { jest } from "@jest/globals";
import { AUTH_USER_ROLES } from "@lcsp/contracts/auth";
import {
  HUMAN_RESOLUTION_CONTROL_TYPES,
  type AssessmentDetail as CreateAssessmentDto,
} from "@lcsp/contracts/assessment-domain";
import {
  NOTIFICATION_OUTBOX_EVENT_TYPES,
  NOTIFICATION_RESOLUTION_STATES,
  NOTIFICATION_TYPES,
} from "@lcsp/contracts/notifications";
import {
  OUTBOX_AGGREGATE_TYPES,
  OUTBOX_STATUSES,
} from "@lcsp/contracts/outbox";
import { RESPONSE_LANGUAGES } from "@lcsp/contracts/shared";
import type { INestApplication } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

import { AppModule } from "../src/app.module.js";
import type { SignInSuccess } from "../src/modules/auth/application/contracts/auth/sign-in.contract.js";
import { hashSecretSync } from "../src/modules/auth/infrastructure/security/security.utils.js";
import { NotificationLifecycleService } from "../src/modules/notifications/application/services/notification-lifecycle.service.js";
import { MailService } from "../src/platform/mail/mail.service.js";
import { OutboxPublisherService } from "../src/platform/outbox/outbox-publisher.service.js";
import {
  TEST_DATABASE_URL,
  ensureMigratedSchema,
  resetAuthWorkspaceDatabase,
  seedAuthWorkspaceFixture,
} from "./support/auth-workspace-test-helpers.js";
import { httpRequest, successBody } from "./support/http.js";

describe("HITL Notifications vertical (e2e, real Postgres)", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let lifecycleService: NotificationLifecycleService;
  let outboxPublisher: OutboxPublisherService;

  let ownerToken = "";
  let otherCustomerToken = "";
  let adminToken = "";

  const mailSend = jest
    .fn<MailService["send"]>()
    .mockResolvedValue({ messageId: "e2e-smtp-msg-1" });
  const mailIsConfigured = jest
    .fn<MailService["isConfigured"]>()
    .mockReturnValue(true);

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    await ensureMigratedSchema();

    prisma = new PrismaClient({ adapter: new PrismaPg(TEST_DATABASE_URL) });
    await prisma.$connect();

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(MailService)
      .useValue({
        isConfigured: mailIsConfigured,
        send: mailSend,
      })
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();

    lifecycleService = app.get(NotificationLifecycleService);
    outboxPublisher = app.get(OutboxPublisherService);
    // Avoid racing background intervals during explicit poll assertions.
    outboxPublisher.onModuleDestroy();
  });

  beforeEach(async () => {
    mailSend.mockClear();
    mailIsConfigured.mockReturnValue(true);

    await prisma.notificationPreference.deleteMany();
    await prisma.notification.deleteMany();
    await resetAuthWorkspaceDatabase(prisma);
    await seedAuthWorkspaceFixture(prisma);

    await prisma.user.create({
      data: {
        id: "user-other-customer",
        email: "other-customer@acme.test",
        displayName: "Other Customer",
        passwordHash: hashSecretSync("OtherCustomerPass123!"),
        emailVerified: true,
        failedLoginCount: 0,
        role: AUTH_USER_ROLES.customer,
      },
    });

    const ownerSignIn = await httpRequest(app).post("/auth/sign-in").send({
      email: "manager@acme.test",
      password: "CorrectHorseBatteryStaple!",
      organization_id: "org-1",
    });
    ownerToken = successBody<SignInSuccess>(ownerSignIn).session_token ?? "";

    const otherSignIn = await httpRequest(app).post("/auth/sign-in").send({
      email: "other-customer@acme.test",
      password: "OtherCustomerPass123!",
      organization_id: "org-1",
    });
    otherCustomerToken =
      successBody<SignInSuccess>(otherSignIn).session_token ?? "";

    const adminSignIn = await httpRequest(app).post("/auth/sign-in").send({
      email: "nomembership@acme.test",
      password: "NoMembership123!",
      organization_id: "org-1",
    });
    adminToken = successBody<SignInSuccess>(adminSignIn).session_token ?? "";

    assert.ok(ownerToken && otherCustomerToken && adminToken);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it("persists batch notifications atomically in Postgres, delivers async email via outbox, enforces owner/Customer RBAC, and tracks read vs resolved independently", async () => {
    const createAssessment = await httpRequest(app)
      .post("/assessments")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ name: "HITL Notification E2E Assessment" });
    assert.equal(createAssessment.status, 201);
    const assessmentId =
      successBody<CreateAssessmentDto>(createAssessment).assessment_id;

    const runtime = await prisma.assessmentRuntime.findUniqueOrThrow({
      where: { assessmentId },
      select: { threadId: true },
    });

    const existingCase = await prisma.assessmentCase.findUniqueOrThrow({
      where: { assessmentId },
      select: { caseRevision: true },
    });

    const requestId1 = randomUUID();
    const requestId2 = randomUUID();
    await prisma.assessmentHumanRequest.createMany({
      data: [
        {
          requestId: requestId1,
          assessmentId,
          threadId: runtime.threadId,
          caseRevision: existingCase.caseRevision,
          assessmentRuleId: "RULE-1",
          criterionIds: ["C-1"],
          question: "Internal sensitive secret token question?",
          unresolvedFact: "Consent retention period",
          decisionImpact: [],
          resolutionAttempts: [],
          controlType: HUMAN_RESOLUTION_CONTROL_TYPES.FREE_TEXT,
          choices: [],
        },
        {
          requestId: requestId2,
          assessmentId,
          threadId: runtime.threadId,
          caseRevision: existingCase.caseRevision,
          assessmentRuleId: "RULE-2",
          criterionIds: ["C-2"],
          question: "Second question in same batch?",
          unresolvedFact: "Audit log retention",
          decisionImpact: [],
          resolutionAttempts: [],
          controlType: HUMAN_RESOLUTION_CONTROL_TYPES.FREE_TEXT,
          choices: [],
        },
      ],
    });

    // 1. Atomic transaction inserts notifications + single batched email outbox message.
    const batchResult = await prisma.$transaction(async (tx) =>
      lifecycleService.recordHumanRequestBatchInTx(tx, {
        assessmentId,
        batchKey: "e2e-exec-1:batch-1",
        humanRequestIds: [requestId1, requestId2],
        correlationId: "corr-e2e-notif-1",
        actorId: "SYSTEM",
      }),
    );
    assert.deepEqual(batchResult, { createdCount: 2, emailQueued: true });

    // Idempotent replay creates zero duplicate rows or extra emails.
    const replayResult = await prisma.$transaction(async (tx) =>
      lifecycleService.recordHumanRequestBatchInTx(tx, {
        assessmentId,
        batchKey: "e2e-exec-1:batch-1",
        humanRequestIds: [requestId1, requestId2],
        correlationId: "corr-e2e-notif-1",
        actorId: "SYSTEM",
      }),
    );
    assert.deepEqual(replayResult, { createdCount: 0, emailQueued: false });

    const outboxRow = await prisma.outboxMessage.findFirstOrThrow({
      where: {
        eventType: NOTIFICATION_OUTBOX_EVENT_TYPES.humanInputEmail,
        aggregateType: OUTBOX_AGGREGATE_TYPES.notification,
      },
    });
    assert.equal(outboxRow.status, OUTBOX_STATUSES.pending);

    // 2. OutboxPublisherService delivers asynchronous localized email through MailService.
    await outboxPublisher.poll();

    assert.equal(mailSend.mock.calls.length, 1);
    const sentMail = mailSend.mock.calls[0]?.[0];
    assert.ok(sentMail);
    assert.equal(sentMail.to, "manager@acme.test");
    assert.match(
      sentMail.html,
      new RegExp(`/assessments/${assessmentId}\\?requestId=${requestId1}`),
    );
    assert.doesNotMatch(
      `${sentMail.subject}\n${sentMail.text}\n${sentMail.html}`,
      /Internal sensitive secret token question/i,
    );

    const publishedOutbox = await prisma.outboxMessage.findUniqueOrThrow({
      where: { id: outboxRow.id },
    });
    assert.equal(publishedOutbox.status, OUTBOX_STATUSES.published);

    // 3. RBAC + BOLA enforcement over HTTP.
    const unauthRes = await httpRequest(app).get("/notifications");
    assert.equal(unauthRes.status, 401);

    const adminRes = await httpRequest(app)
      .get("/notifications")
      .set("Authorization", `Bearer ${adminToken}`);
    assert.equal(adminRes.status, 403);

    const otherListRes = await httpRequest(app)
      .get("/notifications")
      .set("Authorization", `Bearer ${otherCustomerToken}`);
    assert.equal(otherListRes.status, 200);
    const otherListBody = successBody<{
      items: unknown[];
      unreadCount: number;
    }>(otherListRes);
    assert.equal(otherListBody.items.length, 0);
    assert.equal(otherListBody.unreadCount, 0);

    // 4. Owner lists notifications and gets unread count.
    const ownerListRes = await httpRequest(app)
      .get("/notifications")
      .set("Authorization", `Bearer ${ownerToken}`);
    assert.equal(ownerListRes.status, 200);
    const ownerListBody = successBody<{
      items: Array<{
        id: string;
        type: string;
        resolutionState: string;
        deepLinkPath: string;
        readAt: string | null;
      }>;
      unreadCount: number;
      openCount: number;
    }>(ownerListRes);
    assert.equal(ownerListBody.items.length, 2);
    assert.equal(ownerListBody.unreadCount, 2);
    assert.equal(ownerListBody.openCount, 2);
    const firstId = ownerListBody.items[0].id;
    assert.equal(
      ownerListBody.items[0].type,
      NOTIFICATION_TYPES.humanInputRequired,
    );
    assert.equal(
      ownerListBody.items[0].resolutionState,
      NOTIFICATION_RESOLUTION_STATES.open,
    );

    // Cross-owner mark-read fails with 404.
    const crossReadRes = await httpRequest(app)
      .patch(`/notifications/${firstId}/read`)
      .set("Authorization", `Bearer ${otherCustomerToken}`);
    assert.equal(crossReadRes.status, 404);

    // Owner marks one read, then updates preferences, then resolves one HumanRequest.
    const markOneRes = await httpRequest(app)
      .patch(`/notifications/${firstId}/read`)
      .set("Authorization", `Bearer ${ownerToken}`);
    assert.equal(markOneRes.status, 200);
    const markOneBody = successBody<{
      notification: { readAt: string | null };
      unreadCount: number;
      openCount: number;
    }>(markOneRes);
    assert.ok(markOneBody.notification.readAt);
    assert.equal(markOneBody.unreadCount, 1);
    assert.equal(markOneBody.openCount, 2);

    const patchPrefRes = await httpRequest(app)
      .patch("/notifications/preferences")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({
        emailEnabled: false,
        desktopEnabled: true,
        locale: RESPONSE_LANGUAGES.en,
      });
    assert.equal(patchPrefRes.status, 200);
    const prefBody = successBody<{
      inAppEnabled: boolean;
      emailEnabled: boolean;
      desktopEnabled: boolean;
      locale: string;
    }>(patchPrefRes);
    assert.deepEqual(prefBody, {
      inAppEnabled: true,
      emailEnabled: false,
      desktopEnabled: true,
      locale: RESPONSE_LANGUAGES.en,
    });

    // Mark all read -> unreadCount becomes 0 while resolutionState stays OPEN until resolved.
    const markAllRes = await httpRequest(app)
      .post("/notifications/read-all")
      .set("Authorization", `Bearer ${ownerToken}`);
    assert.equal(markAllRes.status, 201);
    assert.deepEqual(
      successBody<{
        updatedCount: number;
        unreadCount: number;
        openCount: number;
      }>(markAllRes),
      { updatedCount: 1, unreadCount: 0, openCount: 2 },
    );

    // Resolving requestId1 sets its notification RESOLVED while preserving readAt and history.
    const resolvedCount = await prisma.$transaction(async (tx) =>
      lifecycleService.syncHumanRequestResolutionInTx(tx, {
        assessmentId,
        humanRequestIds: [requestId1],
        toResolutionState: NOTIFICATION_RESOLUTION_STATES.resolved,
        resolvedAt: new Date("2026-12-04T12:00:00.000Z"),
      }),
    );
    assert.equal(resolvedCount, 1);

    const unreadRes = await httpRequest(app)
      .get("/notifications/unread-count")
      .set("Authorization", `Bearer ${ownerToken}`);
    assert.deepEqual(
      successBody<{ unreadCount: number; openCount: number }>(unreadRes),
      { unreadCount: 0, openCount: 1 },
    );

    // Resolving an unread notification automatically marks it read and clears unreadCount.
    const requestId3 = randomUUID();
    await prisma.assessmentHumanRequest.create({
      data: {
        requestId: requestId3,
        assessmentId,
        threadId: runtime.threadId,
        caseRevision: existingCase.caseRevision,
        assessmentRuleId: "RULE-3",
        criterionIds: ["C-3"],
        question: "Third question resolved directly in workspace?",
        unresolvedFact: "Data retention policy",
        decisionImpact: [],
        resolutionAttempts: [],
        controlType: HUMAN_RESOLUTION_CONTROL_TYPES.FREE_TEXT,
        choices: [],
      },
    });
    await prisma.$transaction(async (tx) =>
      lifecycleService.recordHumanRequestBatchInTx(tx, {
        assessmentId,
        batchKey: "e2e-exec-2:batch-1",
        humanRequestIds: [requestId3],
        correlationId: "corr-e2e-notif-3",
        actorId: "SYSTEM",
      }),
    );

    const beforeResolveUnread = await httpRequest(app)
      .get("/notifications/unread-count")
      .set("Authorization", `Bearer ${ownerToken}`);
    assert.deepEqual(
      successBody<{ unreadCount: number; openCount: number }>(
        beforeResolveUnread,
      ),
      { unreadCount: 1, openCount: 2 },
    );

    const autoReadAt = new Date("2026-12-04T12:15:00.000Z");
    const autoResolvedCount = await prisma.$transaction(async (tx) =>
      lifecycleService.syncHumanRequestResolutionInTx(tx, {
        assessmentId,
        humanRequestIds: [requestId3],
        toResolutionState: NOTIFICATION_RESOLUTION_STATES.resolved,
        resolvedAt: autoReadAt,
      }),
    );
    assert.equal(autoResolvedCount, 1);

    const afterResolveUnread = await httpRequest(app)
      .get("/notifications/unread-count")
      .set("Authorization", `Bearer ${ownerToken}`);
    assert.deepEqual(
      successBody<{ unreadCount: number; openCount: number }>(
        afterResolveUnread,
      ),
      { unreadCount: 0, openCount: 1 },
    );

    const afterResolveList = await httpRequest(app)
      .get("/notifications")
      .set("Authorization", `Bearer ${ownerToken}`);
    const resolvedItem = successBody<{
      items: Array<{
        humanRequestId: string;
        resolutionState: string;
        readAt: string | null;
      }>;
    }>(afterResolveList).items.find(
      (item) => item.humanRequestId === requestId3,
    );
    assert.equal(
      resolvedItem?.resolutionState,
      NOTIFICATION_RESOLUTION_STATES.resolved,
    );
    assert.equal(resolvedItem?.readAt, autoReadAt.toISOString());
  });
});
