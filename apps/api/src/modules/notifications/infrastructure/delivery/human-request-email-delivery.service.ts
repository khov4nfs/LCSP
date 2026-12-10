import { AUTH_PRIMARY_EMAIL_ADDRESS_POLICIES } from "@lcsp/contracts/auth";
import {
  humanInputEmailOutboxPayloadSchema,
  NOTIFICATION_RESOLUTION_STATES,
} from "@lcsp/contracts/notifications";
import { DEFAULT_RESPONSE_LANGUAGE } from "@lcsp/contracts/shared";
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Prisma } from "@prisma/client";

import type { AppConfig } from "../../../../config/config.types.js";
import { PrismaService } from "../../../../infrastructure/prisma/prisma.service.js";
import { toPrismaNotificationResolutionState } from "../../../../infrastructure/prisma/prisma-enum-mappers.js";
import { MailService } from "../../../../platform/mail/mail.service.js";
import { findBlockingPublishedHumanInputEmail } from "../../../../platform/outbox/human-input-email-dedupe.js";
import type { NotificationOutboxDeliverer } from "../../../../platform/outbox/notification-outbox-deliverer.port.js";
import type { OutboxMessageEntity } from "../../../../platform/outbox/outbox-message.entity.js";
import {
  buildHumanRequestEmailSubject,
  renderHumanRequestEmailAttachments,
  renderHumanRequestEmailHtml,
  renderHumanRequestEmailText,
} from "./human-request-email.template.js";

/**
 * Why: Deliver HITL notification emails asynchronously and idempotently from durable outbox messages without slowing or failing Assessment transactions.
 * How: Reads recipient contact policy, preference, and live open notification state inside the outbox lock, then dispatches via MailService using trusted configured origins.
 * Invariant: Never builds links from untrusted Host headers, never leaks raw answers/paths/reasoning, and throws SMTP transport errors so OutboxPublisherService can retry/DLQ cleanly.
 */
@Injectable()
export class HumanRequestEmailDeliveryService implements NotificationOutboxDeliverer {
  private readonly logger = new Logger(HumanRequestEmailDeliveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService<AppConfig>,
    private readonly mailService: MailService,
  ) {}

  /**
   * Business purpose: Process one queued HITL email outbox message and deliver a localized email to the Assessment owner.
   *
   * Business rules:
   * - Validate outbox payload against `humanInputEmailOutboxPayloadSchema`.
   * - Skip delivery cleanly (without retrying) if SMTP is unconfigured, the owner disabled email notifications, or all requests in the batch are already resolved/closed.
   * - Build deep links exclusively from trusted `oauth.allowedRedirectOrigins[0]` (defaulting to `http://localhost:3000`), never from request `Host` headers.
   * - Resolve the recipient address using the verified owner's `primaryEmailAddressPolicy` (`RECOVERY_EMAIL` vs `ACCOUNT_EMAIL`).
   * - Propagate transient SMTP send errors so `OutboxPublisherService` records retry backoff or DLQ without rolling back any Assessment state.
   *
   * Execution flow:
   * 1. Parse outbox payload and verify `mailService.isConfigured()`.
   * 2. Load owner email/policy, `NotificationPreference` (`emailEnabled`, `locale`), assessment name, and total `OPEN` notification count for the owner in that assessment.
   * 3. Skip cleanly if email preference is disabled, owner/assessment is missing, `openCount === 0`, or a sibling `PUBLISHED` email already covers the current unanswered waiting round.
   * 4. Render localized HTML/plain-text templates and send via `MailService`.
   *
   * Failure cases:
   * - Malformed outbox payload throws validation error for DLQ tracking.
   * - `MailService.send()` failures propagate to `OutboxPublisherService` for bounded retry.
   *
   * Side effects:
   * - Reads user/assessment/notification state and sends one outbound SMTP email when eligible.
   */
  async deliverHumanInputEmail(
    message: OutboxMessageEntity,
    tx: Prisma.TransactionClient,
  ): Promise<void> {
    const parsed = humanInputEmailOutboxPayloadSchema.safeParse(
      message.payload,
    );
    if (!parsed.success) {
      throw new Error(
        `Invalid HITL email outbox payload for message ${message.id}`,
      );
    }

    const payload = parsed.data;
    if (!this.mailService.isConfigured()) {
      this.logger.warn(
        `Human-request email skipped: SMTP is not configured (assessmentId=${payload.assessmentId}, correlationId=${payload.correlationId})`,
      );
      return;
    }

    const [assessment, preference, openCount] = await Promise.all([
      tx.assessment.findUnique({
        where: { id: payload.assessmentId },
        select: {
          id: true,
          name: true,
          ownerId: true,
          owner: {
            select: {
              id: true,
              email: true,
              emailVerified: true,
              recoveryEmail: true,
              primaryEmailAddressPolicy: true,
            },
          },
        },
      }),
      tx.notificationPreference.findUnique({
        where: { userId: payload.recipientUserId },
        select: {
          emailEnabled: true,
          locale: true,
        },
      }),
      // Why: Coalesced or deduplicated HITL email delivery represents every still-open question for the customer in this assessment.
      // How: Count OPEN notifications by `(recipientUserId, assessmentId)` instead of narrowing to a single `batchKey`.
      // Invariant: Still skips email when `openCount === 0` if the customer already answered all open requests before delivery ran.
      tx.notification.count({
        where: {
          recipientUserId: payload.recipientUserId,
          assessmentId: payload.assessmentId,
          resolutionState: toPrismaNotificationResolutionState(
            NOTIFICATION_RESOLUTION_STATES.open,
          ),
        },
      }),
    ]);

    if (!assessment?.owner || assessment.ownerId !== payload.recipientUserId) {
      this.logger.warn(
        `Human-request email skipped: owner mismatch or missing assessment (assessmentId=${payload.assessmentId}, correlationId=${payload.correlationId})`,
      );
      return;
    }

    if (preference && !preference.emailEnabled) {
      this.logger.log(
        `Human-request email skipped: disabled by user preference (assessmentId=${payload.assessmentId}, correlationId=${payload.correlationId})`,
      );
      return;
    }

    if (openCount === 0) {
      this.logger.log(
        `Human-request email skipped: batch already closed (assessmentId=${payload.assessmentId}, batchKey=${payload.batchKey})`,
      );
      return;
    }

    // Why: Defense-in-depth against concurrent batch races or adjacent poll windows queuing multiple batchKeys for the same unanswered HITL round.
    // How: Before dispatching SMTP, verify no sibling `PUBLISHED` humanInputEmail outbox row already notified this unanswered round without a subsequent `HUMAN_ANSWER_RECORDED` audit event.
    // Invariant: Skipped duplicates return normally so `OutboxPublisherService` marks them PUBLISHED cleanly instead of retrying.
    const blockingPublishedId = await findBlockingPublishedHumanInputEmail(tx, {
      assessmentId: payload.assessmentId,
      recipientUserId: payload.recipientUserId,
      excludeOutboxMessageId: message.id,
      queuedAt: message.createdAt,
    });
    if (blockingPublishedId) {
      this.logger.log(
        `Human-request email skipped: unanswered waiting round already notified (assessmentId=${payload.assessmentId}, messageId=${message.id}, blockingPublishedId=${blockingPublishedId})`,
      );
      return;
    }

    const recipientEmail = resolveOwnerNotificationEmail(assessment.owner);
    if (!recipientEmail) {
      this.logger.warn(
        `Human-request email skipped: owner has no deliverable email (assessmentId=${payload.assessmentId}, correlationId=${payload.correlationId})`,
      );
      return;
    }

    const baseUrl = this.resolveTrustedBaseUrl();
    const assessmentLink = `${baseUrl}/assessments/${encodeURIComponent(assessment.id)}?requestId=${encodeURIComponent(payload.primaryHumanRequestId)}`;
    const locale = preference?.locale ?? DEFAULT_RESPONSE_LANGUAGE;
    const questionCount = Math.max(openCount, payload.questionCount);

    const templateInput = {
      locale,
      assessmentName: assessment.name,
      assessmentLink,
      questionCount,
    };

    const result = await this.mailService.send({
      to: recipientEmail,
      subject: buildHumanRequestEmailSubject(
        locale,
        assessment.name,
        questionCount,
      ),
      text: renderHumanRequestEmailText(templateInput),
      html: renderHumanRequestEmailHtml(templateInput),
      attachments: renderHumanRequestEmailAttachments(),
    });

    this.logger.log(
      `Human-request email sent to ${maskEmail(recipientEmail)} (assessmentId=${assessment.id}, count=${questionCount}, correlationId=${payload.correlationId}, messageId=${result.messageId})`,
    );
  }

  /**
   * Business purpose: Resolve the trusted frontend origin configured for application links.
   *
   * Business rules:
   * - Never derive links from HTTP Host headers; read exclusively from validated server configuration (`oauth.allowedRedirectOrigins[0]`).
   *
   * Execution flow:
   * 1. Read `oauth` config from `ConfigService`.
   * 2. Trim trailing slash and fall back to `http://localhost:3000`.
   *
   * Failure cases:
   * - Empty or absent redirect origins fall back to `http://localhost:3000`.
   *
   * Side effects:
   * - Read-only access to application configuration.
   */
  private resolveTrustedBaseUrl(): string {
    const oauthConfig = this.configService.get<AppConfig["oauth"]>("oauth");
    const webBaseUrl =
      oauthConfig?.allowedRedirectOrigins[0]?.trim() || "http://localhost:3000";
    return webBaseUrl.replace(/\/$/, "");
  }
}

/**
 * Business purpose: Select the verified destination email address for the Assessment owner.
 *
 * Business rules:
 * - Honors `RECOVERY_EMAIL` policy when `recoveryEmail` is populated; otherwise uses the account email when verified (or present).
 *
 * Execution flow:
 * 1. Check `primaryEmailAddressPolicy` and non-empty `recoveryEmail`.
 * 2. Fall back to `owner.email` if verified or fallback-eligible.
 *
 * Failure cases:
 * - Blank email fields return null so callers skip delivery cleanly.
 *
 * Side effects:
 * - Pure read of owner contact fields.
 */
function resolveOwnerNotificationEmail(owner: {
  email: string;
  emailVerified: boolean;
  recoveryEmail: string | null;
  primaryEmailAddressPolicy: string;
}): string | null {
  if (
    owner.primaryEmailAddressPolicy ===
      AUTH_PRIMARY_EMAIL_ADDRESS_POLICIES.recoveryEmail &&
    owner.recoveryEmail?.trim()
  ) {
    return owner.recoveryEmail.trim();
  }
  const accountEmail = owner.email.trim();
  if (!accountEmail) {
    return null;
  }
  return owner.emailVerified || !owner.recoveryEmail?.trim()
    ? accountEmail
    : owner.recoveryEmail.trim();
}

/**
 * Business purpose: Redact email local-parts in delivery logs so PII never leaks in plaintext logs.
 *
 * Business rules:
 * - Preserve at most 2 prefix characters and the domain suffix.
 *
 * Execution flow:
 * 1. Split on `@` and mask characters after index 2.
 *
 * Failure cases:
 * - Strings without `@` still mask without throwing.
 *
 * Side effects:
 * - Pure string transformation.
 */
function maskEmail(email: string): string {
  const [localPart = "", domain = ""] = email.split("@");
  const visibleLocal = localPart.slice(0, 2);
  return `${visibleLocal}${"*".repeat(Math.max(0, localPart.length - visibleLocal.length))}@${domain}`;
}
