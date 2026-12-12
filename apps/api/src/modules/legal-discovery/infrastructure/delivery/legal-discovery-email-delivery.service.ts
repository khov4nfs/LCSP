import { AUTH_USER_ROLES, USER_ACCESS_STATUSES } from "@lcsp/contracts/auth";
import {
  LEGAL_DISCOVERY_CANDIDATE_STATUSES,
  legalDiscoveryEmailOutboxPayloadSchema,
} from "@lcsp/contracts/legal-discovery";
import { DEFAULT_RESPONSE_LANGUAGE } from "@lcsp/contracts/shared";
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Prisma } from "@prisma/client";

import type { AppConfig } from "../../../../config/config.types.js";
import {
  toPrismaAuthUserRole,
  toPrismaUserAccessStatus,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { MailService } from "../../../../platform/mail/mail.service.js";
import {
  maskEmail,
  resolveNotificationEmail,
} from "../../../../platform/mail/notification-email-address.js";
import type { LegalDiscoveryEmailDeliverer } from "../../../../platform/outbox/legal-discovery-email-deliverer.port.js";
import type { OutboxMessageEntity } from "../../../../platform/outbox/outbox-message.entity.js";
import { toPrismaCandidateStatus } from "../discovery-status.mapper.js";
import {
  LEGAL_DISCOVERY_EMAIL_MAX_LAWS,
  buildLegalDiscoveryEmailSubject,
  renderLegalDiscoveryEmailAttachments,
  renderLegalDiscoveryEmailHtml,
  renderLegalDiscoveryEmailText,
} from "./legal-discovery-email.template.js";

/**
 * Why: Tell administrators, asynchronously and retryably, that discovery found legal documents awaiting their review.
 * How: Reads the recipient, preference and still-reviewable candidates inside the outbox delivery call, then mails through MailService with a link built from trusted configuration.
 * Invariant: One outbox row mails one administrator; a skip returns normally (row completes) and only an SMTP failure throws, so a retry never re-mails other administrators.
 */
@Injectable()
export class LegalDiscoveryEmailDeliveryService implements LegalDiscoveryEmailDeliverer {
  private readonly logger = new Logger(LegalDiscoveryEmailDeliveryService.name);

  constructor(
    private readonly configService: ConfigService<AppConfig>,
    private readonly mailService: MailService,
  ) {}

  /**
   * Business purpose: Email one administrator the list of newly found legal documents from one discovery run so they can approve or dismiss them.
   *
   * Business rules:
   * - Only an ACTIVE administrator is mailed; a suspended, demoted or deleted recipient is skipped.
   * - An administrator who turned email notifications off is skipped; the default locale is Vietnamese.
   * - Only candidates still PENDING_REVIEW at send time are listed, newest issue date first with undated ones last; at most ten are shown while the subject carries the true count. If none remain the email is skipped.
   * - The review link comes only from the configured trusted web origin, never from a request header.
   * - A skipped email completes the outbox row (no retry); only a transport failure is retried.
   *
   * Execution flow:
   * 1. Validate the payload and skip cleanly when SMTP is not configured.
   * 2. Load the active administrator and their notification preference.
   * 3. Load the still-reviewable candidates and cut the list to ten.
   * 4. Render the localized email and send it.
   *
   * Failure cases:
   * - A malformed payload throws so the row is tracked toward the dead-letter queue.
   * - An SMTP error propagates so the publisher records bounded retry or dead-letter.
   *
   * Side effects:
   * - Reads users, preferences and candidates; sends at most one SMTP email. Never writes.
   */
  async deliverLegalDiscoveryEmail(
    message: OutboxMessageEntity,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    const parsed = legalDiscoveryEmailOutboxPayloadSchema.safeParse(
      message.payload,
    );
    if (!parsed.success) {
      throw new Error(
        `Invalid legal discovery email outbox payload for message ${message.id}`,
      );
    }
    const payload = parsed.data;
    if (!this.mailService.isConfigured()) {
      this.logger.warn(
        `Legal discovery email skipped: SMTP is not configured (correlationId=${payload.correlationId})`,
      );
      return;
    }

    const [admin, preference] = await Promise.all([
      tx.user.findFirst({
        where: {
          id: payload.recipientUserId,
          role: toPrismaAuthUserRole(AUTH_USER_ROLES.admin),
          accessStatus: toPrismaUserAccessStatus(USER_ACCESS_STATUSES.active),
        },
        select: {
          id: true,
          email: true,
          emailVerified: true,
          recoveryEmail: true,
          primaryEmailAddressPolicy: true,
        },
      }),
      tx.notificationPreference.findUnique({
        where: { userId: payload.recipientUserId },
        select: { emailEnabled: true, locale: true },
      }),
    ]);
    if (!admin) {
      this.logger.warn(
        `Legal discovery email skipped: recipient is not an active admin (correlationId=${payload.correlationId})`,
      );
      return;
    }
    if (preference && !preference.emailEnabled) {
      this.logger.log(
        `Legal discovery email skipped: disabled by preference (correlationId=${payload.correlationId})`,
      );
      return;
    }
    const recipientEmail = resolveNotificationEmail(admin);
    if (!recipientEmail) {
      this.logger.warn(
        `Legal discovery email skipped: recipient has no deliverable email (correlationId=${payload.correlationId})`,
      );
      return;
    }

    const candidates = await tx.legalDiscoveryCandidate.findMany({
      where: {
        id: { in: payload.candidateIds },
        status: toPrismaCandidateStatus(
          LEGAL_DISCOVERY_CANDIDATE_STATUSES.pendingReview,
        ),
      },
      orderBy: [{ issuedDate: { sort: "desc", nulls: "last" } }, { id: "asc" }],
      select: {
        id: true,
        title: true,
        documentNumber: true,
        documentType: true,
        effectiveDate: true,
      },
    });
    if (candidates.length === 0) {
      this.logger.log(
        `Legal discovery email skipped: no candidate is still awaiting review (correlationId=${payload.correlationId})`,
      );
      return;
    }

    const locale = preference?.locale ?? DEFAULT_RESPONSE_LANGUAGE;
    const input = {
      locale,
      totalCount: candidates.length,
      laws: candidates.slice(0, LEGAL_DISCOVERY_EMAIL_MAX_LAWS).map((c) => ({
        documentNumber: c.documentNumber,
        title: c.title,
        documentType: c.documentType,
        source: payload.source,
        effectiveDate: c.effectiveDate,
      })),
      reviewLink: `${this.resolveTrustedBaseUrl()}/admin/legal-discovery`,
    };
    const result = await this.mailService.send({
      to: recipientEmail,
      subject: buildLegalDiscoveryEmailSubject(locale, input.totalCount),
      text: renderLegalDiscoveryEmailText(input),
      html: renderLegalDiscoveryEmailHtml(input),
      attachments: renderLegalDiscoveryEmailAttachments(),
    });
    this.logger.log(
      `Legal discovery email sent to ${maskEmail(recipientEmail)} (count=${input.totalCount}, correlationId=${payload.correlationId}, messageId=${result.messageId})`,
    );
  }

  /**
   * Business purpose: Resolve the trusted web origin used for links in administrator emails.
   *
   * Business rules:
   * - Reads only validated server configuration (`oauth.allowedRedirectOrigins[0]`), never a Host header.
   *
   * Execution flow:
   * 1. Read the oauth config; 2. trim a trailing slash, falling back to `http://localhost:3000`.
   *
   * Failure cases:
   * - Missing configuration falls back to the local development origin.
   *
   * Side effects:
   * - Read-only access to configuration.
   */
  private resolveTrustedBaseUrl(): string {
    const oauth = this.configService.get<AppConfig["oauth"]>("oauth");
    const origin =
      oauth?.allowedRedirectOrigins[0]?.trim() || "http://localhost:3000";
    return origin.replace(/\/$/, "");
  }
}
