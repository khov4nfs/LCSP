import { AUTH_USER_ROLES, USER_ACCESS_STATUSES } from "@lcsp/contracts/auth";
import {
  COMPLIANCE_CHANGE_EMAIL_TYPES,
  COMPLIANCE_CHANGE_EVENT_STATES,
  complianceChangeEmailOutboxPayloadSchema,
} from "@lcsp/contracts/compliance-monitoring";
import { DEFAULT_RESPONSE_LANGUAGE } from "@lcsp/contracts/shared";
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Prisma } from "@prisma/client";

import type { AppConfig } from "../../../../config/config.types.js";
import {
  toPrismaAuthUserRole,
  toPrismaComplianceChangeEventState,
  toPrismaUserAccessStatus,
} from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { MailService } from "../../../../platform/mail/mail.service.js";
import {
  maskEmail,
  resolveNotificationEmail,
} from "../../../../platform/mail/notification-email-address.js";
import type { ComplianceChangeEmailDeliverer } from "../../../../platform/outbox/compliance-change-email-deliverer.port.js";
import type { OutboxMessageEntity } from "../../../../platform/outbox/outbox-message.entity.js";
import {
  buildComplianceChangeEmailSubject,
  renderComplianceChangeEmailAttachments,
  renderComplianceChangeEmailHtml,
  renderComplianceChangeEmailText,
} from "./compliance-change-email.template.js";

/** Event states after which a change e-mail would only confuse the owner. */
const OBSOLETE_EVENT_STATES = [
  COMPLIANCE_CHANGE_EVENT_STATES.DISMISSED,
  COMPLIANCE_CHANGE_EVENT_STATES.SUPERSEDED,
].map(toPrismaComplianceChangeEventState);

/**
 * Why: Tell the owner of a monitored assessment, asynchronously and retryably, that a change needs attention or that
 * monitoring stopped.
 * How: Re-reads the monitor, the owner and the notification preference inside the outbox delivery call, then mails
 * through MailService with a link built from trusted configuration.
 * Invariant: The only recipient is the monitor's owner; a skip returns normally (the row completes) and only an SMTP
 * failure throws, so a retry never re-mails anyone else.
 */
@Injectable()
export class ComplianceChangeEmailDeliveryService implements ComplianceChangeEmailDeliverer {
  private readonly logger = new Logger(
    ComplianceChangeEmailDeliveryService.name,
  );

  constructor(
    private readonly configService: ConfigService<AppConfig>,
    private readonly mailService: MailService,
  ) {}

  /**
   * Business purpose: Email the owner of a monitored assessment that a repository or legal change is ready for review,
   * or that monitoring was paused and why.
   *
   * Business rules:
   * - The recipient is only the monitor's owner: the monitor must still exist and belong to the payload's owner, and the
   *   owner must still be an ACTIVE customer; anything else is skipped.
   * - An owner who turned e-mail notifications off is skipped (the preference is read now, not when the row was
   *   written); the default locale is Vietnamese.
   * - A change e-mail is skipped when its event was dismissed or superseded since it was queued.
   * - The link comes only from the configured trusted web origin and the monitor's own baseline assessment.
   * - A skipped e-mail completes the outbox row (no retry); only a transport failure is retried.
   *
   * Execution flow:
   * 1. Validate the payload and skip cleanly when SMTP is not configured.
   * 2. Re-check the monitor ownership and the event, then load the active customer and the preference.
   * 3. Render the localized e-mail and send it.
   *
   * Failure cases:
   * - A malformed payload throws so the row is tracked toward the dead-letter queue.
   * - An SMTP error propagates so the publisher records bounded retry or dead-letter.
   *
   * Side effects:
   * - Reads monitors, events, users and preferences; sends at most one SMTP e-mail. Never writes.
   */
  async deliverComplianceChangeEmail(
    message: OutboxMessageEntity,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    const parsed = complianceChangeEmailOutboxPayloadSchema.safeParse(
      message.payload,
    );
    if (!parsed.success) {
      throw new Error(
        `Invalid compliance change email outbox payload for message ${message.id}`,
      );
    }
    const payload = parsed.data;
    if (!this.mailService.isConfigured()) {
      this.logger.warn(
        `Compliance change email skipped: SMTP is not configured (correlationId=${payload.correlationId})`,
      );
      return;
    }

    const monitor = await tx.complianceMonitor.findFirst({
      where: { id: payload.monitorId, ownerId: payload.ownerId },
      select: { id: true, baselineAssessmentId: true },
    });
    if (!monitor) {
      this.logger.warn(
        `Compliance change email skipped: monitor no longer belongs to the recipient (correlationId=${payload.correlationId})`,
      );
      return;
    }
    if (payload.emailType === COMPLIANCE_CHANGE_EMAIL_TYPES.CHANGE_DETECTED) {
      const obsolete = await tx.complianceChangeEvent.findFirst({
        where: {
          id: payload.eventId,
          ownerId: payload.ownerId,
          monitorId: payload.monitorId,
          state: { notIn: OBSOLETE_EVENT_STATES },
        },
        select: { id: true },
      });
      if (!obsolete) {
        this.logger.log(
          `Compliance change email skipped: event is gone or no longer relevant (correlationId=${payload.correlationId})`,
        );
        return;
      }
    }

    const [owner, preference] = await Promise.all([
      tx.user.findFirst({
        where: {
          id: payload.ownerId,
          role: toPrismaAuthUserRole(AUTH_USER_ROLES.customer),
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
        where: { userId: payload.ownerId },
        select: { emailEnabled: true, locale: true },
      }),
    ]);
    if (!owner) {
      this.logger.warn(
        `Compliance change email skipped: recipient is not an active customer (correlationId=${payload.correlationId})`,
      );
      return;
    }
    if (preference && !preference.emailEnabled) {
      this.logger.log(
        `Compliance change email skipped: disabled by preference (correlationId=${payload.correlationId})`,
      );
      return;
    }
    const recipientEmail = resolveNotificationEmail(owner);
    if (!recipientEmail) {
      this.logger.warn(
        `Compliance change email skipped: recipient has no deliverable email (correlationId=${payload.correlationId})`,
      );
      return;
    }

    const locale = preference?.locale ?? DEFAULT_RESPONSE_LANGUAGE;
    const input = {
      locale,
      payload,
      reviewLink: `${this.resolveTrustedBaseUrl()}/assessments/${encodeURIComponent(monitor.baselineAssessmentId)}`,
    };
    const result = await this.mailService.send({
      to: recipientEmail,
      subject: buildComplianceChangeEmailSubject(locale, payload),
      text: renderComplianceChangeEmailText(input),
      html: renderComplianceChangeEmailHtml(input),
      attachments: renderComplianceChangeEmailAttachments(),
    });
    this.logger.log(
      `Compliance change email sent to ${maskEmail(recipientEmail)} (type=${payload.emailType}, correlationId=${payload.correlationId}, messageId=${result.messageId})`,
    );
  }

  /**
   * Business purpose: Resolve the trusted web origin used for links in monitoring e-mails.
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
