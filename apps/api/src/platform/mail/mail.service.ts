import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { createRequire } from "node:module";

import type { AppConfig } from "../../config/config.types.js";

/**
 * Sends application email through the SMTP configuration exposed by the runtime config service.
 */
@Injectable()
export class MailService {
  private transporter: SmtpMailer | null = null;

  /**
   * Creates the mail service with access to application SMTP settings.
   *
   * @param configService - Configuration service used to resolve email transport settings.
   */
  constructor(private readonly configService: ConfigService<AppConfig>) {}

  /**
   * Reports whether the minimum SMTP settings required to send mail are available.
   *
   * @returns True when both SMTP host and sender address are configured.
   */
  isConfigured(): boolean {
    return this.readConfig() !== null;
  }

  /**
   * Business purpose: Transmit an application email over the configured SMTP transport.
   *
   * Business rules:
   * - Requires complete SMTP host and sender configuration from runtime `ConfigService`.
   * - Forwards optional inline MIME attachments (such as Content-ID brand images) only when supplied.
   *
   * Execution flow:
   * 1. Validate normalized SMTP configuration via `readConfig()`.
   * 2. Acquire or lazily initialize the cached Nodemailer transporter.
   * 3. Invoke `transporter.sendMail` with sender, recipient, subject, text/html bodies, and optional attachments.
   *
   * Failure cases:
   * - Throws `"SMTP is not configured"` when host or default sender is missing.
   * - Propagates Nodemailer transport failures to callers for retry or error handling.
   *
   * Side effects:
   * - Dispatches an outbound SMTP message over the network and caches the Nodemailer transporter instance.
   *
   * @param options - Message recipients, content, subject, optional sender override, and optional attachments.
   * @returns Delivery metadata returned by Nodemailer.
   */
  async send(options: MailMessage): Promise<MailSendResult> {
    const config = this.readConfig();
    if (!config) {
      throw new Error("SMTP is not configured");
    }

    const transporter = this.getTransporter(config);
    return transporter.sendMail({
      from: options.from ?? config.from,
      to: options.to,
      subject: options.subject,
      text: options.text,
      html: options.html,
      ...(options.attachments ? { attachments: options.attachments } : {}),
    });
  }

  /**
   * Creates and caches the SMTP transporter for repeated mail sends.
   *
   * @param config - Normalized SMTP settings used to create the transport.
   * @returns Cached mailer abstraction backed by Nodemailer.
   */
  private getTransporter(config: SmtpConfig): SmtpMailer {
    if (!this.transporter) {
      const transporter = loadNodemailer().createTransport({
        host: config.host,
        port: config.port,
        secure: config.secure,
        auth:
          config.user && config.password
            ? {
                user: config.user,
                pass: config.password,
              }
            : undefined,
      });
      this.transporter = {
        sendMail: (options) => transporter.sendMail(options),
      };
    }

    return this.transporter;
  }

  /**
   * Business purpose: Read and normalize SMTP transport settings from runtime application configuration.
   *
   * Business rules:
   * - Both SMTP host and default sender from address are mandatory for a valid transport configuration.
   * - Missing or empty optional credentials (user and password) must normalize to null to allow unauthenticated relays.
   * - Port must default to 587 if not explicitly provided or invalid.
   *
   * Execution flow:
   * 1. Retrieve the email configuration segment from ConfigService.
   * 2. Safely trim host and sender addresses, returning null immediately if either is missing or blank.
   * 3. Normalize port number, TLS secure flag, and optional authentication credentials.
   * 4. Return the consolidated SmtpConfig object.
   *
   * Failure cases:
   * - Returns null when email configuration is undefined, empty, or missing required host/from fields.
   *
   * Side effects:
   * - Read-only configuration extraction with no external persistence or network mutations.
   *
   * @returns Normalized SMTP configuration, or null when required settings are absent.
   */
  private readConfig(): SmtpConfig | null {
    const emailConfig = this.configService.get<AppConfig["email"]>("email");
    const host = emailConfig?.smtpHost?.trim();
    const from = emailConfig?.smtpFrom?.trim();
    if (!host || !from) {
      return null;
    }

    const port = emailConfig?.smtpPort ?? 587;
    const secure = emailConfig?.smtpSecure ?? false;

    return {
      host,
      port: Number.isFinite(port) ? port : 587,
      secure,
      user: emailConfig?.smtpUser?.trim() || null,
      password: emailConfig?.smtpPass?.trim() || null,
      from,
    };
  }
}

export type MailAttachment = {
  filename: string;
  content: Buffer | string;
  cid?: string;
  contentType?: string;
};

export type MailMessage = {
  from?: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  attachments?: MailAttachment[];
};

export type MailSendResult = {
  messageId: string;
};

type SmtpConfig = {
  host: string;
  port: number;
  secure: boolean;
  user: string | null;
  password: string | null;
  from: string;
};

type SmtpTransportAuth = {
  user: string;
  pass: string;
};

type SmtpTransportOptions = {
  host: string;
  port: number;
  secure: boolean;
  auth?: SmtpTransportAuth;
};

type SmtpMailer = {
  sendMail(options: MailMessage): Promise<MailSendResult>;
};

type NodemailerTransporter = {
  sendMail(options: MailMessage): Promise<MailSendResult>;
};

type NodemailerModule = {
  createTransport(options: SmtpTransportOptions): NodemailerTransporter;
};

const require = createRequire(import.meta.url);

/**
 * Loads Nodemailer at runtime and verifies that its transport factory is usable.
 *
 * @returns Validated Nodemailer module abstraction.
 * @throws When the loaded module does not expose a usable `createTransport` function.
 */
function loadNodemailer(): NodemailerModule {
  const candidate: unknown = require("nodemailer");
  if (!isNodemailerModule(candidate)) {
    throw new Error(
      "nodemailer module is missing a usable createTransport function",
    );
  }
  return candidate;
}

/**
 * Checks whether a dynamically loaded value matches the Nodemailer module contract used here.
 *
 * @param value - Dynamically loaded module value to inspect.
 * @returns True when the value exposes a callable `createTransport` member.
 */
function isNodemailerModule(value: unknown): value is NodemailerModule {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const createTransport = getUnknownProperty(value, "createTransport");
  return typeof createTransport === "function";
}

/**
 * Reads a property from an object without assuming its compile-time shape.
 *
 * @param value - Object whose property should be read.
 * @param propertyName - Property key to retrieve.
 * @returns The property value as unknown.
 */
function getUnknownProperty(value: object, propertyName: string): unknown {
  return Reflect.get(value, propertyName) as unknown;
}
