import {
  loadMailAssetBuffer,
  renderMailTemplate,
} from "../../../../platform/mail/mail-template.renderer.js";
import { AiProviderManagementService } from "./ai-provider-management.service.js";
import {
  AI_PROVIDER_MONITORING_DEFAULTS,
  AI_PROVIDER_TYPES,
  SHARED_ERROR_CODES,
} from "@lcsp/contracts/shared";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { ConfigService } from "@nestjs/config";
import type { AppConfig } from "../../../../config/config.types.js";
import { Injectable } from "@nestjs/common";
import { AiProviderMonitoringRepository } from "../../infrastructure/persistence/ai-provider-monitoring.repository.js";
import { providerAlertSchema } from "../../infrastructure/schemas/ai-provider-alert.schema.js";
import { AiConfigurationService } from "../../ai-configuration.service.js";
import { MailService } from "../../../../platform/mail/mail.service.js";
import { providerGeneration } from "./ai-provider-monitoring.service.js";

@Injectable()
export class AiProviderAlertService {
  constructor(
    private readonly repository: AiProviderMonitoringRepository,
    private readonly configuration: AiConfigurationService,
    private readonly mail: MailService,
    private readonly management: AiProviderManagementService,
    private readonly config: ConfigService = new ConfigService(),
  ) {}
  /**
   * Business purpose: Send an Admin-requested real quota alert using current provider evidence and the same template as scheduled alerts.
   * Business rules:
   * - Only saved enabled TeamSocLo connections are eligible; the recipient is server-owned and cannot be overridden by browser input.
   * Execution flow:
   * 1. Refresh saved connection metadata. 2. Fetch current provider quota. 3. Render the shared real-alert template and send through SMTP.
   * Failure cases:
   * - Missing connections return 404; unavailable quota rejects before email; SMTP failures return a masked 503 problem.
   * Side effects:
   * - One provider metadata request and one email; manual sending bypasses the threshold without mutating quota, the scheduled alert flag or any wallet.
   */
  async testEmail(id: string, correlationId: string) {
    await this.configuration.refresh();
    const connection = this.configuration
      .view()
      .connections.find(
        (c) =>
          c.id === id &&
          c.enabled &&
          c.providerType === AI_PROVIDER_TYPES.teamSoclo,
      );
    if (!connection)
      throw problemException(SHARED_ERROR_CODES.notFound, correlationId, {
        status: 404,
      });
    const account = await this.management.account(id, correlationId);
    if (
      account.quota?.usedPercent === null ||
      account.quota?.usedPercent === undefined
    )
      throw problemException(
        SHARED_ERROR_CODES.upstreamUnavailable,
        correlationId,
        { status: 503 },
      );
    const message = providerQuotaMessage(
      {
        connectionName: connection.name,
        usedPercent: account.quota.usedPercent,
        remaining: account.quota.remaining,
        total: account.quota.total,
        expiresAt: account.expiresAt,
        checkedAt: account.checkedAt,
      },
      this.config,
      true,
    );
    try {
      await this.mail.send({
        to: AI_PROVIDER_MONITORING_DEFAULTS.recipient,
        ...message,
      });
    } catch {
      throw problemException(
        SHARED_ERROR_CODES.upstreamUnavailable,
        correlationId,
        { status: 503 },
      );
    }
    return { sent: true };
  }
  /**
   * Business purpose: Deliver durable opted-in Admin quota alerts independently of RabbitMQ.
   * Business rules:
   * - Revalidate current enabled policy, recipient and credential generation before SMTP; never send obsolete queued alerts.
   * - SMTP acceptance is at-least-once after an ambiguous process crash, not an exactly-once guarantee.
   * Execution flow:
   * 1. Claim a bounded outbox batch without retaining a transaction.
   * 2. Revalidate each policy and send safe text/escaped HTML through the existing mail service.
   * 3. Persist success, cancellation or bounded retry/DLQ.
   * Failure cases:
   * - SMTP/configuration errors retry; invalid or revoked policies cancel without sending.
   * Side effects:
   * - Sends opted-in email and updates outbox delivery receipts; never changes billing balances.
   */
  async deliver() {
    for (const row of await this.repository.claimAlerts()) {
      try {
        const parsed = providerAlertSchema.safeParse(row.payload);
        if (!parsed.success) {
          await this.repository.finishAlert(row, false, true);
          continue;
        }
        const alert = parsed.data;
        await this.configuration.refresh();
        const state = await this.repository.read(alert.connectionId);
        const connection = this.configuration
          .view()
          .connections.find((c) => c.id === alert.connectionId && c.enabled);
        if (
          !connection ||
          !state.alerted ||
          !state.settings.enabled ||
          !state.settings.emailEnabled ||
          state.settings.recipient !== alert.recipient ||
          state.alertId !== row.id
        ) {
          await this.repository.finishAlert(row, false, true);
          continue;
        }
        const context = await this.configuration.providerContext(
          {
            id: connection.id,
            baseUrl: connection.baseUrl,
            providerType: connection.providerType!,
          },
          "provider-alert",
        );
        if (providerGeneration(context) !== alert.generation) {
          await this.repository.finishAlert(row, false, true);
          continue;
        }
        // Both manual and scheduled messages use the same renderer and actual provider evidence.
        await this.mail.send({
          to: alert.recipient,
          ...providerQuotaMessage(alert, this.config, false),
        });
        await this.repository.finishAlert(row, true);
      } catch {
        await this.repository.finishAlert(row, false);
      }
    }
  }
}

/**
 * Business purpose: Add an Admin configuration link only from a trusted configured application origin.
 * Business rules:
 * - Request headers and provider responses never supply email destinations; only HTTP(S) configured origins are eligible.
 * Execution flow:
 * 1. Read the configured redirect allowlist. 2. Normalize the first safe origin and append the fixed Admin path.
 * Failure cases:
 * - Missing or malformed configuration omits the link without inventing a production hostname.
 * Side effects:
 * - Pure configuration projection; no network request or persistence.
 */
function providerAdminLink(config: ConfigService): string[] {
  const origin =
    config.get<AppConfig["oauth"]>("oauth")?.allowedRedirectOrigins[0];
  if (!origin) return [];
  try {
    const url = new URL(origin);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return [];
    return [`AI configuration: ${url.origin}/admin/ai-configuration`];
  } catch {
    return [];
  }
}

/**
 * Business purpose: Render the same truthful provider quota warning for scheduled and Admin-triggered delivery.
 * Business rules:
 * - Token counts are observed values, never demo constants; manual delivery is identified without claiming the threshold was exceeded.
 * Execution flow:
 * 1. Project quota, expiry and observation time. 2. Add the trusted Admin link. 3. Render escaped HTML with the approved inline logo and a trusted optional Admin action.
 * Failure cases:
 * - Missing optional quota counts render as Unknown rather than guessed zero; credentials and raw provider bodies are excluded from both mail formats.
 * Side effects:
 * - Pure email formatting; no SMTP, provider request or database mutation.
 */
function providerQuotaMessage(
  alert: {
    connectionName: string;
    usedPercent: number;
    remaining: string | null;
    total: string | null;
    expiresAt: string | null;
    checkedAt: string;
  },
  config: ConfigService,
  manual: boolean,
) {
  const text = [
    `Provider quota alert: ${alert.connectionName}`,
    `Used: ${alert.usedPercent}%`,
    `Remaining: ${alert.remaining ?? "Unknown"}`,
    `Total: ${alert.total ?? "Unknown"}`,
    `Expires: ${alert.expiresAt ?? "Unknown"}`,
    `Checked: ${alert.checkedAt}`,
    `Delivery: ${manual ? "Requested by administrator" : "Automatic threshold alert"}`,
    ...providerAdminLink(config),
  ].join("\n");
  // Inline PNG attachments keep the approved lockup visible without remote image tracking.
  // The optional CTA is removed entirely when no trusted application origin is configured.
  const adminUrl = providerAdminLink(config)[0]?.replace(
    "AI configuration: ",
    "",
  );
  const html = renderMailTemplate("provider-quota-email.html", {
    connectionName: alert.connectionName,
    percent: new Intl.NumberFormat("en-US", {
      maximumFractionDigits: 1,
    }).format(alert.usedPercent),
    remaining:
      alert.remaining === null
        ? "Not reported"
        : new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(
            Number(alert.remaining),
          ),
    total:
      alert.total === null
        ? "Not reported"
        : new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(
            Number(alert.total),
          ),
    expires: alert.expiresAt ?? "Not reported",
    checked: alert.checkedAt,
    delivery: manual
      ? "Requested by administrator"
      : "Automatic threshold alert",
    heading: manual ? "Provider quota update" : "Provider quota warning",
    adminUrl: adminUrl ?? "",
  }).replace(/<!-- ACTION_START -->[\s\S]*?<!-- ACTION_END -->/, (action) =>
    adminUrl ? action : "",
  );
  return {
    subject: "LCSP provider quota alert",
    text,
    html,
    attachments: [
      {
        filename: "lcsp-lockup-light.png",
        content: loadMailAssetBuffer("lcsp-lockup-light.png"),
        cid: "lcsp-logo-lockup",
        contentType: "image/png",
      },
    ],
  };
}
