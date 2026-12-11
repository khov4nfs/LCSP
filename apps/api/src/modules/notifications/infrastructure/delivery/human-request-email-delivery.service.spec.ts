import { describe, expect, it, jest } from "@jest/globals";
import { AUTH_PRIMARY_EMAIL_ADDRESS_POLICIES } from "@lcsp/contracts/auth";
import {
  NOTIFICATION_OUTBOX_EVENT_TYPES,
  NOTIFICATION_TYPES,
} from "@lcsp/contracts/notifications";
import {
  OUTBOX_AGGREGATE_TYPES,
  OUTBOX_STATUSES,
} from "@lcsp/contracts/outbox";
import { ConfigService } from "@nestjs/config";
import type { Prisma } from "@prisma/client";

import type { AppConfig } from "../../../../config/config.types.js";
import type { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import type {
  MailMessage,
  MailSendResult,
  MailService,
} from "../../../../platform/mail/mail.service.js";
import { OutboxMessageEntity } from "../../../../platform/outbox/outbox-message.entity.js";
import { HumanRequestEmailDeliveryService } from "./human-request-email-delivery.service.js";

describe("HumanRequestEmailDeliveryService", () => {
  const assessmentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const ownerId = "owner-1";
  const requestId = "11111111-1111-4111-8111-111111111111";

  function makeOutboxMessage(): OutboxMessageEntity {
    return OutboxMessageEntity.fromPersistence({
      id: "outbox-1",
      aggregateType: OUTBOX_AGGREGATE_TYPES.notification,
      aggregateId: assessmentId,
      eventType: NOTIFICATION_OUTBOX_EVENT_TYPES.humanInputEmail,
      status: OUTBOX_STATUSES.pending,
      attempts: 0,
      lastAttemptAt: null,
      publishedAt: null,
      errorMessage: null,
      createdAt: new Date("2026-12-04T10:00:00.000Z"),
      payload: {
        assessmentId,
        recipientUserId: ownerId,
        batchKey: "batch-1",
        humanRequestIds: [requestId],
        primaryHumanRequestId: requestId,
        questionCount: 2,
        correlationId: "corr-email-1",
      },
    });
  }

  function buildService(options?: {
    smtpConfigured?: boolean;
    locale?: "en" | "vi";
    emailEnabled?: boolean;
    openCount?: number;
    policy?: string;
    siblingPublishedOutbox?: { id: string; publishedAt: Date } | null;
    answerAuditAfterEmail?: { id: string } | null;
    priorOpenNotification?: { id: string; createdAt: Date } | null;
    sendImpl?: (msg: MailMessage) => Promise<MailSendResult>;
  }) {
    const tx = {
      assessment: {
        findUnique: jest.fn(() =>
          Promise.resolve({
            id: assessmentId,
            name: "Payments Compliance <Prod>",
            ownerId,
            owner: {
              id: ownerId,
              email: "owner@example.com",
              emailVerified: true,
              recoveryEmail: "alerts@example.com",
              primaryEmailAddressPolicy:
                options?.policy ??
                AUTH_PRIMARY_EMAIL_ADDRESS_POLICIES.accountEmail,
            },
          }),
        ),
      },
      notificationPreference: {
        findUnique: jest.fn(() =>
          Promise.resolve({
            emailEnabled: options?.emailEnabled ?? true,
            locale: options?.locale ?? "vi",
          }),
        ),
      },
      notification: {
        count: jest.fn(() => Promise.resolve(options?.openCount ?? 2)),
        findFirst: jest.fn(() =>
          Promise.resolve(options?.priorOpenNotification ?? null),
        ),
      },
      outboxMessage: {
        findFirst: jest.fn(() =>
          Promise.resolve(options?.siblingPublishedOutbox ?? null),
        ),
      },
      auditEvent: {
        findFirst: jest.fn(() =>
          Promise.resolve(options?.answerAuditAfterEmail ?? null),
        ),
      },
    } as unknown as Prisma.TransactionClient;

    const send = jest.fn<(msg: MailMessage) => Promise<MailSendResult>>(
      options?.sendImpl ?? (() => Promise.resolve({ messageId: "msg-1" })),
    );

    const mailService = {
      isConfigured: jest.fn(() => options?.smtpConfigured ?? true),
      send,
    } as unknown as MailService;

    const configService = {
      get: jest.fn((key: string) => {
        if (key === "oauth") {
          return { allowedRedirectOrigins: ["https://lcsp.example.com/"] };
        }
        return undefined;
      }),
    } as unknown as ConfigService<AppConfig>;

    const service = new HumanRequestEmailDeliveryService(
      {} as PrismaService,
      configService,
      mailService,
    );

    return { service, tx, send };
  }

  it("delivers localized Vietnamese email with trusted deep link and no raw answers/paths", async () => {
    const { service, tx, send } = buildService({ locale: "vi" });

    await service.deliverHumanInputEmail(makeOutboxMessage(), tx);

    expect(send).toHaveBeenCalledTimes(1);
    const payload = send.mock.calls[0]?.[0];
    expect(payload?.to).toBe("owner@example.com");
    expect(payload?.subject).toContain("Cần thêm thông tin (2 câu hỏi)");
    expect(payload?.text).toContain(
      `https://lcsp.example.com/assessments/${assessmentId}?requestId=${requestId}`,
    );
    expect(payload?.html).toContain("Payments Compliance &lt;Prod&gt;");
    expect(payload?.html).toContain("Trả lời ngay");
    expect(payload?.html).not.toContain("Hoặc sao chép đường dẫn");
    expect(payload?.html).toContain('src="cid:lcsp-logo-lockup"');
    expect(payload?.attachments?.[0]).toEqual(
      expect.objectContaining({
        filename: "lcsp-lockup-light.png",
        cid: "lcsp-logo-lockup",
        contentType: "image/png",
      }),
    );
    expect(payload?.html).toContain(
      `href="https://lcsp.example.com/assessments/${assessmentId}?requestId=${requestId}"`,
    );
  });

  it("delivers localized English email to recovery email when policy is RECOVERY_EMAIL", async () => {
    const { service, tx, send } = buildService({
      locale: "en",
      policy: AUTH_PRIMARY_EMAIL_ADDRESS_POLICIES.recoveryEmail,
    });

    await service.deliverHumanInputEmail(makeOutboxMessage(), tx);

    expect(send).toHaveBeenCalledTimes(1);
    const payload = send.mock.calls[0]?.[0];
    expect(payload?.to).toBe("alerts@example.com");
    expect(payload?.subject).toContain("Input needed (2 questions)");
    expect(payload?.html).toContain("Respond now");
    expect(payload?.html).not.toContain("Or copy and paste this direct link");
  });

  it("skips sending when batch notifications are already resolved (openCount === 0)", async () => {
    const { service, tx, send } = buildService({ openCount: 0 });

    await service.deliverHumanInputEmail(makeOutboxMessage(), tx);

    expect(send).not.toHaveBeenCalled();
  });

  it("skips sending when owner disabled email notifications", async () => {
    const { service, tx, send } = buildService({ emailEnabled: false });

    await service.deliverHumanInputEmail(makeOutboxMessage(), tx);

    expect(send).not.toHaveBeenCalled();
  });

  it("rethrows SMTP delivery errors so OutboxPublisherService handles retries/DLQ", async () => {
    const { service, tx } = buildService({
      sendImpl: () => Promise.reject(new Error("SMTP transient error")),
    });

    await expect(
      service.deliverHumanInputEmail(makeOutboxMessage(), tx),
    ).rejects.toThrow("SMTP transient error");
  });

  it("skips cleanly without error when SMTP is not configured", async () => {
    const { service, tx, send } = buildService({ smtpConfigured: false });

    await expect(
      service.deliverHumanInputEmail(makeOutboxMessage(), tx),
    ).resolves.toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    expect(NOTIFICATION_TYPES.humanInputRequired).toBe("HUMAN_INPUT_REQUIRED");
  });

  it("counts all OPEN notifications for the recipient and assessment across batches", async () => {
    const { service, tx } = buildService({ openCount: 3 });

    await service.deliverHumanInputEmail(makeOutboxMessage(), tx);

    const countCall = (tx.notification.count as jest.Mock).mock
      .calls[0]?.[0] as {
      where: Record<string, unknown>;
    };
    expect(countCall.where).toEqual({
      recipientUserId: ownerId,
      assessmentId,
      resolutionState: "OPEN",
    });
    expect(countCall.where).not.toHaveProperty("batchKey");
  });

  it("skips duplicate email delivery when a sibling humanInputEmail row was already PUBLISHED for the same unanswered waiting round", async () => {
    const { service, tx, send } = buildService({
      siblingPublishedOutbox: {
        id: "outbox-sibling-published",
        publishedAt: new Date("2026-12-04T10:00:03.000Z"),
      },
      answerAuditAfterEmail: null,
    });

    await service.deliverHumanInputEmail(makeOutboxMessage(), tx);

    expect(send).not.toHaveBeenCalled();
  });

  it("delivers email when a sibling PUBLISHED row is older than a recorded HUMAN_ANSWER_RECORDED audit event", async () => {
    const { service, tx, send } = buildService({
      siblingPublishedOutbox: {
        id: "outbox-older-round",
        publishedAt: new Date("2026-12-04T09:50:00.000Z"),
      },
      answerAuditAfterEmail: { id: "audit-answer-1" },
    });

    await service.deliverHumanInputEmail(makeOutboxMessage(), tx);

    expect(send).toHaveBeenCalledTimes(1);
  });
});
