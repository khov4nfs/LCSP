import { describe, expect, it, jest } from "@jest/globals";
import { AUTH_PRIMARY_EMAIL_ADDRESS_POLICIES } from "@lcsp/contracts/auth";
import {
  LEGAL_DISCOVERY_CANDIDATE_STATUSES,
  LEGAL_DISCOVERY_OUTBOX_EVENT_TYPES,
  LEGAL_DISCOVERY_SOURCES,
} from "@lcsp/contracts/legal-discovery";
import {
  OUTBOX_AGGREGATE_TYPES,
  OUTBOX_STATUSES,
} from "@lcsp/contracts/outbox";
import type { ConfigService } from "@nestjs/config";
import type { Prisma } from "@prisma/client";

import type { AppConfig } from "../../../../config/config.types.js";
import type {
  MailMessage,
  MailSendResult,
  MailService,
} from "../../../../platform/mail/mail.service.js";
import { OutboxMessageEntity } from "../../../../platform/outbox/outbox-message.entity.js";
import { toPrismaCandidateStatus } from "../discovery-status.mapper.js";
import { LegalDiscoveryEmailDeliveryService } from "./legal-discovery-email-delivery.service.js";

const adminId = "admin-1";

function message(payload: Record<string, unknown> = {}): OutboxMessageEntity {
  return OutboxMessageEntity.fromPersistence({
    id: "outbox-1",
    aggregateType: OUTBOX_AGGREGATE_TYPES.legalSource,
    aggregateId: LEGAL_DISCOVERY_SOURCES.congBao,
    eventType: LEGAL_DISCOVERY_OUTBOX_EVENT_TYPES.newCandidatesEmail,
    status: OUTBOX_STATUSES.pending,
    attempts: 0,
    lastAttemptAt: null,
    publishedAt: null,
    errorMessage: null,
    createdAt: new Date("2026-12-11T10:00:00.000Z"),
    payload: {
      recipientUserId: adminId,
      source: LEGAL_DISCOVERY_SOURCES.congBao,
      candidateIds: ["c1", "c2"],
      correlationId: "corr-1",
      ...payload,
    },
  });
}

const candidateRow = (n: number) => ({
  id: `c${n}`,
  title: `Luật số ${n}`,
  documentNumber: `${n}/2026/QH15`,
  documentType: "Luật",
  effectiveDate: "2026-07-01",
});

function build(options?: {
  smtpConfigured?: boolean;
  admin?: Record<string, unknown> | null;
  emailEnabled?: boolean | null;
  locale?: string;
  candidates?: ReturnType<typeof candidateRow>[];
  sendImpl?: (msg: MailMessage) => Promise<MailSendResult>;
}) {
  const findFirst = jest.fn(() =>
    Promise.resolve(
      options?.admin === undefined
        ? {
            id: adminId,
            email: "admin@example.com",
            emailVerified: true,
            recoveryEmail: null,
            primaryEmailAddressPolicy:
              AUTH_PRIMARY_EMAIL_ADDRESS_POLICIES.accountEmail,
          }
        : options.admin,
    ),
  );
  const findMany = jest.fn<
    (args?: unknown) => Promise<ReturnType<typeof candidateRow>[]>
  >(() =>
    Promise.resolve(options?.candidates ?? [candidateRow(1), candidateRow(2)]),
  );
  const tx = {
    user: { findFirst },
    notificationPreference: {
      findUnique: jest.fn(() =>
        Promise.resolve(
          options?.emailEnabled === null
            ? null
            : {
                emailEnabled: options?.emailEnabled ?? true,
                locale: options?.locale ?? "vi",
              },
        ),
      ),
    },
    legalDiscoveryCandidate: { findMany },
  } as unknown as Prisma.TransactionClient;
  const send = jest.fn<(m: MailMessage) => Promise<MailSendResult>>(
    options?.sendImpl ?? (() => Promise.resolve({ messageId: "m-1" })),
  );
  const mail = {
    isConfigured: jest.fn(() => options?.smtpConfigured ?? true),
    send,
  } as unknown as MailService;
  const config = {
    get: jest.fn((key: string) =>
      key === "oauth"
        ? { allowedRedirectOrigins: ["https://lcsp.example.com/"] }
        : undefined,
    ),
  } as unknown as ConfigService<AppConfig>;
  return {
    service: new LegalDiscoveryEmailDeliveryService(config, mail),
    tx,
    send,
    findMany,
    findFirst,
  };
}

describe("LegalDiscoveryEmailDeliveryService", () => {
  it("sends one Vietnamese email with the trusted review link and the logo attachment", async () => {
    const { service, tx, send } = build();
    await service.deliverLegalDiscoveryEmail(message(), tx);
    expect(send).toHaveBeenCalledTimes(1);
    const sent = send.mock.calls[0]?.[0];
    expect(sent?.to).toBe("admin@example.com");
    expect(sent?.subject).toBe("[LCSP] Có 2 văn bản pháp luật mới cần xem xét");
    expect(sent?.text).toContain(
      "https://lcsp.example.com/admin/legal-discovery",
    );
    expect(sent?.html).toContain("Luật số 1");
    expect(sent?.attachments?.length).toBe(1);
  });

  it("uses the recipient's preferred locale", async () => {
    const { service, tx, send } = build({ locale: "en" });
    await service.deliverLegalDiscoveryEmail(message(), tx);
    expect(send.mock.calls[0]?.[0].subject).toBe(
      "[LCSP] 2 new legal documents to review",
    );
  });

  it("defaults to Vietnamese when the recipient has no preference row", async () => {
    const { service, tx, send } = build({ emailEnabled: null });
    await service.deliverLegalDiscoveryEmail(message(), tx);
    expect(send.mock.calls[0]?.[0].subject).toContain("Có 2 văn bản");
  });

  it("sends nothing when the admin disabled email, and completes", async () => {
    const { service, tx, send } = build({ emailEnabled: false });
    await expect(
      service.deliverLegalDiscoveryEmail(message(), tx),
    ).resolves.toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });

  it("sends nothing when SMTP is not configured, and completes", async () => {
    const { service, tx, send } = build({ smtpConfigured: false });
    await expect(
      service.deliverLegalDiscoveryEmail(message(), tx),
    ).resolves.toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });

  it("sends nothing when the recipient is no longer an active admin", async () => {
    const { service, tx, send } = build({ admin: null });
    await service.deliverLegalDiscoveryEmail(message(), tx);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends nothing when the recipient has no deliverable address", async () => {
    const { service, tx, send } = build({
      admin: {
        id: adminId,
        email: " ",
        emailVerified: false,
        recoveryEmail: null,
        primaryEmailAddressPolicy:
          AUTH_PRIMARY_EMAIL_ADDRESS_POLICIES.accountEmail,
      },
    });
    await service.deliverLegalDiscoveryEmail(message(), tx);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends nothing when every candidate was already decided", async () => {
    const { service, tx, send } = build({ candidates: [] });
    await service.deliverLegalDiscoveryEmail(message(), tx);
    expect(send).not.toHaveBeenCalled();
  });

  it("lists ten laws but states the true count", async () => {
    const candidates = Array.from({ length: 12 }, (_, n) =>
      candidateRow(n + 1),
    );
    const { service, tx, send } = build({ candidates });
    await service.deliverLegalDiscoveryEmail(message(), tx);
    const sent = send.mock.calls[0]?.[0];
    expect(sent?.subject).toContain("12");
    expect(sent?.text).toContain("Luật số 10");
    expect(sent?.text).not.toContain("Luật số 11");
    expect(sent?.text).toContain("và 2 văn bản khác");
  });

  it("reads only still-reviewable candidates, newest first with undated ones last", async () => {
    const { service, tx, findMany } = build();
    await service.deliverLegalDiscoveryEmail(message(), tx);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: { in: ["c1", "c2"] },
          status: toPrismaCandidateStatus(
            LEGAL_DISCOVERY_CANDIDATE_STATUSES.pendingReview,
          ),
        },
        orderBy: [
          { issuedDate: { sort: "desc", nulls: "last" } },
          { id: "asc" },
        ],
      }),
    );
  });

  it("propagates an SMTP failure so the publisher can retry", async () => {
    const { service, tx } = build({
      sendImpl: () => Promise.reject(new Error("smtp down")),
    });
    await expect(
      service.deliverLegalDiscoveryEmail(message(), tx),
    ).rejects.toThrow("smtp down");
  });

  it("rejects a malformed payload", async () => {
    const { service, tx } = build();
    await expect(
      service.deliverLegalDiscoveryEmail(message({ candidateIds: [] }), tx),
    ).rejects.toThrow(/Invalid legal discovery email outbox payload/);
  });
});
