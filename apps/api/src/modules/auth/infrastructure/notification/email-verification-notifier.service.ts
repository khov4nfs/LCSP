import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import type { AppConfig } from "../../../../config/config.types.js";
import { MailService } from "../../../../platform/mail/mail.service.js";
import type { EmailVerificationNotifier } from "../../application/ports/notification/email-verification-notifier.ts";
import {
  renderEmailVerificationHtml,
  renderEmailVerificationText,
} from "./email-verification.template.ts";

/**
 * SMTP adapter that delivers sign-up verification links out-of-band without exposing tokens in HTTP responses.
 */
@Injectable()
export class EmailVerificationNotifierService implements EmailVerificationNotifier {
  private readonly logger = new Logger(EmailVerificationNotifierService.name);

  constructor(
    private readonly configService: ConfigService<AppConfig>,
    private readonly mailService: MailService,
  ) {}

  /**
   * Business purpose: Send the single-use email verification link to a newly registered or retrying user.
   *
   * Business rules:
   * - Never log the plaintext verification token or full verification URL.
   * - Respect the originating web origin header when present, falling back to the primary configured OAuth redirect origin.
   * - Skip cleanly when SMTP is disabled so local tests without SMTP do not fail sign-up transactions.
   *
   * Execution flow:
   * 1. Check whether SMTP transport is configured.
   * 2. Build the web `/verify-email?token=...` verification link from the origin.
   * 3. Render plain-text and HTML verification templates and dispatch via MailService.
   *
   * Failure cases:
   * - Logs masked delivery failures without throwing back to the caller so DB state stays consistent and users can resend.
   *
   * Side effects:
   * - Sends an external email via SMTP when configured.
   */
  async notify(input: {
    userId: string;
    email: string;
    displayName: string | null;
    token: string;
    correlationId: string;
    appOrigin?: string;
  }): Promise<void> {
    if (!this.mailService.isConfigured()) {
      this.logger.warn(
        `Email verification skipped: SMTP is not configured (correlationId=${input.correlationId})`,
      );
      return;
    }

    const baseUrl = this.resolveBaseUrl(input.appOrigin);
    const verificationLink = `${baseUrl}/verify-email?token=${encodeURIComponent(input.token)}`;

    try {
      const result = await this.mailService.send({
        to: input.email,
        subject: "Verify your LCSP account email",
        text: renderEmailVerificationText({ verificationLink }),
        html: renderEmailVerificationHtml({ verificationLink }),
      });

      this.logger.log(
        `Email verification sent to ${maskEmail(input.email)} (correlationId=${input.correlationId}, messageId=${result.messageId})`,
      );
    } catch (error) {
      this.logger.error(
        `Email verification delivery failed for ${maskEmail(input.email)} (correlationId=${input.correlationId}): ${(error as Error).message}`,
      );
    }
  }

  /**
   * Business purpose: Determine the canonical public web origin for links included in verification emails.
   * Business rules:
   * - Prefer an explicit originating request origin header (`x-app-origin`) when provided.
   * - Fall back to the primary configured OAuth redirect origin or local development origin without trailing slashes.
   * Execution flow:
   * 1. Read OAuth redirect origins from application configuration.
   * 2. Return trimmed `appOrigin` without trailing slash if present, otherwise return the fallback web base URL.
   * Failure cases:
   * - Missing configuration falls back deterministically to `http://localhost:3000`.
   * Side effects:
   * - Read-only helper; reads runtime config without mutating state.
   */
  private resolveBaseUrl(appOrigin?: string): string {
    const oauthConfig = this.configService.get<AppConfig["oauth"]>("oauth");
    const origin = appOrigin?.trim();
    if (origin) {
      return origin.replace(/\/$/, "");
    }
    const webBaseUrl =
      oauthConfig?.allowedRedirectOrigins[0]?.trim() || "http://localhost:3000";
    return webBaseUrl.replace(/\/$/, "");
  }
}

/**
 * Business purpose: Redact recipient email local-parts before writing verification delivery logs.
 * Business rules:
 * - Reveal at most the first two characters of the local-part and mask remaining characters to protect PII.
 * - Preserve the domain portion for operational troubleshooting.
 * Execution flow:
 * 1. Split the address around `@`.
 * 2. Keep the first two local characters and replace the remainder with `*` characters.
 * Failure cases:
 * - Short or malformed strings mask safely without throwing exceptions.
 * Side effects:
 * - Pure string formatting helper.
 */
function maskEmail(email: string): string {
  const [localPart = "", domain = ""] = email.split("@");
  const visibleLocal = localPart.slice(0, 2);
  return `${visibleLocal}${"*".repeat(Math.max(0, localPart.length - visibleLocal.length))}@${domain}`;
}
