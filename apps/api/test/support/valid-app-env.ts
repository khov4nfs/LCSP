import { resolve } from "node:path";

import { config } from "../../src/config/config.js";
import type { AppConfig } from "../../src/config/config.types.js";

/** The smallest environment `config()` accepts, for module-level tests that do not boot the whole app config. */
const VALID_APP_ENV = {
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://user:pass@localhost:5432/lcsp",
  OAUTH_GOOGLE_CLIENT_ID: "google-client-id",
  OAUTH_GOOGLE_CLIENT_SECRET: "google-client-secret",
  OAUTH_ALLOWED_REDIRECT_ORIGINS: "http://localhost:3000",
  GITHUB_CLI_EXECUTABLE_PATH: resolve("tools", "gh"),
  RABBITMQ_URL: "amqp://guest:guest@localhost:5672",
  RABBITMQ_EXCHANGE: "lcsp.events",
  SEPAY_WEBHOOK_SECRET: "s".repeat(32),
  OUTBOX_POLL_INTERVAL_MS: "1000",
  OUTBOX_BATCH_SIZE: "50",
  OUTBOX_MAX_ATTEMPTS: "5",
  OUTBOX_BROKER_CONNECT_TIMEOUT_MS: "5000",
  OUTBOX_BROKER_PUBLISH_TIMEOUT_MS: "5000",
  MFA_SECRET_ENCRYPTION_KEY: "0123456789abcdef".repeat(4),
  GITHUB_CLI_CREDENTIAL_KEK_ACTIVE_VERSION: "kek-v1",
  GITHUB_CLI_CREDENTIAL_KEK_KEYRING: JSON.stringify({
    "kek-v1": Buffer.alloc(32, 1).toString("base64"),
  }),
  SMTP_HOST: "smtp.example.test",
  SMTP_PORT: "587",
  SMTP_SECURE: "false",
  SMTP_USER: "smtp-user",
  SMTP_PASS: "smtp-pass",
  SMTP_FROM: "lcsp@example.com",
  WORKER_API_KEY: "w".repeat(32),
  LCSP_AGENT_SERVER_URL: "http://agent-runtime-server:8000",
  BILLING_SEPAY_BANK_NAME: "Test Bank",
  BILLING_SEPAY_BANK_ACCOUNT_NUMBER: "1234567890",
  BILLING_SEPAY_ACCOUNT_HOLDER: "LCSP TEST",
  BILLING_SEPAY_QR_URL_TEMPLATE:
    "https://payments.test/qr?amount={amountVnd}&content={paymentCode}",
};

/**
 * Typed application config built from the valid environment above, without touching the real process environment
 * afterwards. Lets a Nest module test supply the same `ConfigService` values the running app would.
 */
export function loadTestAppConfig(): AppConfig {
  const original = process.env;
  process.env = { ...original, ...VALID_APP_ENV };
  try {
    return config();
  } finally {
    process.env = original;
  }
}
