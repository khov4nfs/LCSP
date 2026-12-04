import "dotenv/config";
import { randomUUID } from "node:crypto";

import {
  DEFAULT_RESPONSE_LANGUAGE,
  resolveResponseLanguage,
} from "@lcsp/contracts/shared";
import { ConfigService } from "@nestjs/config";

import { config } from "../src/config/config.js";
import type { AppConfig } from "../src/config/config.types.js";
import {
  buildHumanRequestEmailSubject,
  renderHumanRequestEmailAttachments,
  renderHumanRequestEmailHtml,
  renderHumanRequestEmailText,
} from "../src/modules/notifications/infrastructure/delivery/human-request-email.template.js";
import { MailService } from "../src/platform/mail/mail.service.js";

type SmokeEmailOptions = {
  to: string;
  locale: string;
  assessmentId: string;
  requestId: string;
  assessmentName: string;
  questionCount: number;
};

/**
 * Business purpose: Parse CLI arguments and environment overrides for the manual HITL email SMTP smoke test.
 *
 * Business rules:
 * - Requires an explicit recipient email via `--to <email>`, first positional argument, or `LCSP_SMOKE_EMAIL_TO`.
 * - Rejects malformed email strings cleanly before attempting any SMTP connection.
 *
 * Execution flow:
 * 1. Walk `argv` for `--to`, `--locale`, `--assessment-id`, `--request-id`, `--assessment-name`, and `--count`.
 * 2. Fall back to environment defaults and synthetic UUIDs for test link rendering.
 *
 * Failure cases:
 * - Missing or invalid `--to` address throws an explicit operator usage error.
 *
 * Side effects:
 * - Pure argument parsing; reads `process.argv` and `process.env`.
 */
function parseOptions(argv: readonly string[]): SmokeEmailOptions {
  let to = process.env.LCSP_SMOKE_EMAIL_TO?.trim() ?? "";
  let locale: string = DEFAULT_RESPONSE_LANGUAGE;
  let assessmentId: string = randomUUID();
  let requestId: string = randomUUID();
  let assessmentName = "LCSP Smoke Test Assessment";
  let questionCount = 2;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    const next = argv[i + 1];
    if (arg === "--to" && next) {
      to = next.trim();
      i += 1;
    } else if (arg === "--locale" && next) {
      locale = next.trim();
      i += 1;
    } else if (arg === "--assessment-id" && next) {
      assessmentId = next.trim();
      i += 1;
    } else if (arg === "--request-id" && next) {
      requestId = next.trim();
      i += 1;
    } else if (arg === "--assessment-name" && next) {
      assessmentName = next.trim();
      i += 1;
    } else if (arg === "--count" && next) {
      const parsed = Number.parseInt(next, 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        questionCount = parsed;
      }
      i += 1;
    } else if (!arg.startsWith("-") && !to) {
      to = arg.trim();
    }
  }

  if (!to || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to)) {
    throw new Error(
      "Usage: pnpm --filter @lcsp/api exec cross-env DOTENV_CONFIG_PATH=../../.env tsx scripts/smoke-send-hitl-email.ts --to <email> [--locale vi|en]",
    );
  }

  return {
    to,
    locale: resolveResponseLanguage(locale),
    assessmentId,
    requestId,
    assessmentName,
    questionCount,
  };
}

/**
 * Business purpose: Resolve the canonical trusted frontend origin for smoke-test email deep links.
 *
 * Business rules:
 * - Selects the first valid `http:` or `https:` origin from `oauth.allowedRedirectOrigins`.
 * - Falls back to `http://localhost:3000` only when no origin is configured.
 *
 * Execution flow:
 * 1. Inspect `appConfig.oauth.allowedRedirectOrigins`.
 * 2. Parse URL and strip trailing slashes.
 *
 * Failure cases:
 * - Invalid configured origins are skipped in favor of safe fallback.
 *
 * Side effects:
 * - Pure URL normalization without network I/O.
 */
function resolveTrustedAppOrigin(appConfig: AppConfig): string {
  for (const candidate of appConfig.oauth.allowedRedirectOrigins) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.origin.replace(/\/$/, "");
      }
    } catch {
      // Skip malformed origin candidate.
    }
  }
  return "http://localhost:3000";
}

/**
 * Business purpose: Execute an end-to-end SMTP delivery smoke test using the real LCSP `MailService` and HITL email templates.
 *
 * Business rules:
 * - Reads SMTP credentials solely from runtime environment configuration (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`).
 * - Never logs raw SMTP secrets or full credentials.
 *
 * Execution flow:
 * 1. Parse operator CLI options and load `AppConfig` into `ConfigService`.
 * 2. Construct `MailService`, verify `isConfigured()`, render localized EN/VI subject/HTML/text templates, and send one email.
 * 3. Log `messageId`, masked recipient, and deep link URL.
 *
 * Failure cases:
 * - Exits non-zero when SMTP settings are incomplete or Nodemailer fails to transmit.
 *
 * Side effects:
 * - Sends one real outbound HITL notification email over SMTP.
 */
async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  const appConfig = config();
  const configService = new ConfigService<AppConfig>(appConfig);
  const mailService = new MailService(configService);

  if (!mailService.isConfigured()) {
    throw new Error(
      "SMTP is not configured cleanly (check SMTP_HOST and SMTP_FROM in .env).",
    );
  }

  const origin = resolveTrustedAppOrigin(appConfig);
  const deepLinkPath = `/assessments/${options.assessmentId}?requestId=${options.requestId}`;
  const assessmentLink = `${origin}${deepLinkPath}`;

  const subject = buildHumanRequestEmailSubject(
    options.locale,
    options.assessmentName,
    options.questionCount,
  );
  const html = renderHumanRequestEmailHtml({
    locale: options.locale,
    assessmentName: options.assessmentName,
    assessmentLink,
    questionCount: options.questionCount,
  });
  const text = renderHumanRequestEmailText({
    locale: options.locale,
    assessmentName: options.assessmentName,
    assessmentLink,
    questionCount: options.questionCount,
  });

  const result = await mailService.send({
    to: options.to,
    subject,
    html,
    text,
    attachments: renderHumanRequestEmailAttachments(),
  });

  console.log(
    JSON.stringify(
      {
        ok: true,
        messageId: result.messageId ?? null,
        smtpHost: appConfig.email.smtpHost,
        smtpPort: appConfig.email.smtpPort,
        locale: options.locale,
        assessmentLink,
      },
      null,
      2,
    ),
  );
}

main().catch((error: unknown) => {
  console.error(
    "[smoke-send-hitl-email] Failed:",
    error instanceof Error ? error.message : error,
  );
  process.exitCode = 1;
});
