import { resolve } from "node:path";
import { CODE_REUSE_MODES } from "@lcsp/contracts/assessment-domain";
import { MODEL_USAGE_DEBIT_MODES } from "@lcsp/contracts/billing";
import { config, createConfigValidationSchema } from "./config.js";

const VALIDATION_WORKSPACE_ROOT = resolve("test-workspace");
const configValidationSchema = createConfigValidationSchema(
  VALIDATION_WORKSPACE_ROOT,
);

const VALID_ENV = {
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

const PUBLIC_BILLING_KEYS = [
  "BILLING_SEPAY_BANK_NAME",
  "BILLING_SEPAY_BANK_ACCOUNT_NUMBER",
  "BILLING_SEPAY_ACCOUNT_HOLDER",
  "BILLING_SEPAY_QR_URL_TEMPLATE",
] as const;

function validate(env: Record<string, string | undefined>) {
  return configValidationSchema.validate(env, {
    abortEarly: false,
    allowUnknown: true,
  });
}

function withoutKeys(
  env: Record<string, string | undefined>,
  keys: string[],
): Record<string, string | undefined> {
  const result = { ...env };
  for (const key of keys) {
    delete result[key];
  }
  return result;
}

describe("configValidationSchema", () => {
  it("T01: passes when all required vars are set", () => {
    const { error } = validate(VALID_ENV);

    expect(error).toBeUndefined();
  });

  it("T02: fails with a descriptive error when DATABASE_URL is missing", () => {
    const { error } = validate(withoutKeys(VALID_ENV, ["DATABASE_URL"]));

    expect(error?.message).toContain("DATABASE_URL");
  });

  it("T03: validates without the removed dead/flag keys", () => {
    const { error } = validate({
      ...withoutKeys(VALID_ENV, [
        "OUTBOX_ENABLED",
        "GITHUB_CLI_CREDENTIAL_PERSISTENCE_ENABLED",
        "GITHUB_CLI_SNAPSHOT_PINNING_ENABLED",
        "GITHUB_CLI_ARCHIVE_RETRIEVAL_ENABLED",
        "GITLAB_PROVIDER_ENABLED",
        "BITBUCKET_PROVIDER_ENABLED",
        "AZURE_DEVOPS_PROVIDER_ENABLED",
        "BILLING_METERING_ENABLED",
        "JWT_SECRET",
        "AUTH_BCRYPT_COST",
        "AUTH_SESSION_TTL_SECONDS",
        "OAUTH_ALLOWED_REDIRECT_URIS",
        "INTERVIEW_GUIDANCE_VERSION",
        "REPOSITORY_SCAN_STALE_AFTER_MS",
        "MFA_ENCRYPTION_KEY",
      ]),
    });

    expect(error).toBeUndefined();
  });

  it("lists every missing required key in a single error (not just the first)", () => {
    const { error } = validate(
      withoutKeys(VALID_ENV, ["DATABASE_URL", "WORKER_API_KEY"]),
    );

    expect(error?.message).toContain("DATABASE_URL");
    expect(error?.message).toContain("WORKER_API_KEY");
  });

  it("T04: fails when MFA_SECRET_ENCRYPTION_KEY is the wrong length", () => {
    const { error } = validate({
      ...VALID_ENV,
      MFA_SECRET_ENCRYPTION_KEY: "too-short",
    });

    expect(error?.message).toContain("MFA_SECRET_ENCRYPTION_KEY");
  });

  it("keeps new REST providers disabled unless the non-production schema gate is explicit", () => {
    const { error: noSchema } = validate({
      ...VALID_ENV,
      BITBUCKET_REST_ENABLED: "true",
      PROVIDER_CREDENTIAL_EXTERNAL_IDENTITY_SCHEMA_READY: "false",
    });
    expect(noSchema?.message).toContain(
      "External provider identity persistence",
    );

    const { error: accepted } = validate({
      ...VALID_ENV,
      BITBUCKET_REST_ENABLED: "true",
      AZURE_DEVOPS_REST_ENABLED: "true",
      PROVIDER_CREDENTIAL_EXTERNAL_IDENTITY_SCHEMA_READY: "true",
    });
    expect(accepted).toBeUndefined();
  });

  it("allows explicitly configured production activation only with the schema assertion", () => {
    const { error: schemaReady } = validate({
      ...VALID_ENV,
      NODE_ENV: "production",
      BITBUCKET_REST_ENABLED: "true",
      AZURE_DEVOPS_REST_ENABLED: "true",
      PROVIDER_CREDENTIAL_EXTERNAL_IDENTITY_SCHEMA_READY: "true",
    });
    expect(schemaReady).toBeUndefined();

    const { error: schemaMissing } = validate({
      ...VALID_ENV,
      NODE_ENV: "production",
      BITBUCKET_REST_ENABLED: "true",
      PROVIDER_CREDENTIAL_EXTERNAL_IDENTITY_SCHEMA_READY: "false",
    });
    expect(schemaMissing?.message).toContain(
      "External provider identity persistence",
    );
  });

  it("T05: ORCHESTRATION_DEBUG is off by default and opt-in", () => {
    const previous = process.env.ORCHESTRATION_DEBUG;
    try {
      delete process.env.ORCHESTRATION_DEBUG;
      expect(config().orchestration.debug).toBe(false);
      process.env.ORCHESTRATION_DEBUG = "true";
      expect(config().orchestration.debug).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.ORCHESTRATION_DEBUG;
      else process.env.ORCHESTRATION_DEBUG = previous;
    }
  });

  it("preserves relative CLI executable paths from env config", () => {
    const result = validate({
      ...VALID_ENV,
      GITHUB_CLI_EXECUTABLE_PATH: "./tools/gh",
      GITLAB_CLI_EXECUTABLE_PATH: "./.cache/lcsp-cli/gitlab-cli/bin/glab",
      BITBUCKET_CLI_EXECUTABLE_PATH: "./.cache/lcsp-cli/bitbucket-cli/bin/bb",
    });

    expect(result.error).toBeUndefined();
    const validated = result.value as Record<string, unknown>;
    expect(validated["GITHUB_CLI_EXECUTABLE_PATH"]).toBe("./tools/gh");
    expect(validated["GITLAB_CLI_EXECUTABLE_PATH"]).toBe(
      "./.cache/lcsp-cli/gitlab-cli/bin/glab",
    );
    expect(validated["BITBUCKET_CLI_EXECUTABLE_PATH"]).toBe(
      "./.cache/lcsp-cli/bitbucket-cli/bin/bb",
    );
  });

  it.each(PUBLIC_BILLING_KEYS)(
    "rejects a missing %s value in production",
    (key) => {
      const result = validate(
        withoutKeys({ ...VALID_ENV, NODE_ENV: "production" }, [key]),
      );
      expect(result.error?.message).toContain(key);
    },
  );

  it("allows payment configuration to be absent outside production", () => {
    const result = validate(
      withoutKeys({ ...VALID_ENV, NODE_ENV: "test" }, [...PUBLIC_BILLING_KEYS]),
    );
    expect(result.error).toBeUndefined();
  });

  it.each(PUBLIC_BILLING_KEYS)(
    "rejects a blank %s value in production",
    (key) => {
      const result = validate({
        ...VALID_ENV,
        NODE_ENV: "production",
        [key]: "",
      });
      expect(result.error?.message).toContain(key);
    },
  );

  it("fails closed when credential persistence lacks a valid KEK keyring", () => {
    const recognizableKey = "recognizable-invalid-kek";
    const result = validate({
      ...VALID_ENV,
      NODE_ENV: "production",
      GITHUB_CLI_CREDENTIAL_KEK_ACTIVE_VERSION: "kek-v1",
      GITHUB_CLI_CREDENTIAL_KEK_KEYRING: recognizableKey,
    });
    expect(result.error?.message).toContain("valid 32-byte base64 KEK keyring");
    expect(result.error?.message).not.toContain(recognizableKey);
  });

  it("allows credential persistence without an explicit CLI executable path", () => {
    const result = validate({
      ...VALID_ENV,
      GITHUB_CLI_EXECUTABLE_PATH: "",
      GITHUB_CLI_CREDENTIAL_KEK_ACTIVE_VERSION: "kek-v1",
      GITHUB_CLI_CREDENTIAL_KEK_KEYRING: JSON.stringify({
        "kek-v1": Buffer.alloc(32, 1).toString("base64"),
      }),
    });

    expect(result.error).toBeUndefined();
  });

  it("accepts a versioned 32-byte keyring when persistence is enabled", () => {
    const result = validate({
      ...VALID_ENV,
      GITHUB_CLI_CREDENTIAL_KEK_ACTIVE_VERSION: "kek-v2",
      GITHUB_CLI_CREDENTIAL_KEK_KEYRING: JSON.stringify({
        "kek-v1": Buffer.alloc(32, 1).toString("base64"),
        "kek-v2": Buffer.alloc(32, 2).toString("base64"),
      }),
    });
    expect(result.error).toBeUndefined();
  });

  it("requires the credential KEK (credential storage is always on)", () => {
    const result = validate(
      withoutKeys(VALID_ENV, [
        "GITHUB_CLI_CREDENTIAL_KEK_ACTIVE_VERSION",
        "GITHUB_CLI_CREDENTIAL_KEK_KEYRING",
      ]),
    );
    expect(result.error?.message).toContain(
      "GITHUB_CLI_CREDENTIAL_KEK_ACTIVE_VERSION",
    );
  });

  it("boots in production without any model-billing envs", () => {
    const result = validate({ ...VALID_ENV, NODE_ENV: "production" });
    expect(result.error?.message ?? "").not.toMatch(
      /BILLING_(METERING|RESERVATION|MAX_)/,
    );
  });

  it("does not require, default or expose removed model-billing envs", () => {
    const result = validate(VALID_ENV);
    expect(result.error).toBeUndefined();
    for (const removed of [
      "BILLING_METERING_ENABLED",
      "BILLING_RESERVATION_CREDITS",
      "BILLING_MAX_INVOCATION_CHARGE_CREDITS",
      "BILLING_MAX_INPUT_TOKENS",
      "BILLING_MAX_INPUT_BYTES",
      "BILLING_MAX_OUTPUT_TOKENS",
      "BILLING_MAX_REASONING_TOKENS",
      "BILLING_MAX_INVOCATIONS_PER_GROUP",
    ])
      expect(result.value).not.toHaveProperty(removed);
  });

  it("keeps only customer-payment and billing engine keys in the billing config", () => {
    const previous = process.env;
    process.env = { ...VALID_ENV };
    try {
      expect(Object.keys(config().billing).sort()).toEqual([
        "admissionMasterKey",
        "reconciliationSweeper",
        "sePayAccountHolder",
        "sePayBankAccountNumber",
        "sePayBankName",
        "sePayQrUrlTemplate",
      ]);
    } finally {
      process.env = previous;
    }
  });

  it("reads legal discovery switches and intervals from the environment", () => {
    const previous = process.env;
    process.env = {
      ...VALID_ENV,
      LEGAL_DISCOVERY_ENABLED: "true",
      LEGAL_DISCOVERY_CONG_BAO_DISCOVER_INTERVAL_MS: "3600000",
      LEGAL_DISCOVERY_VBPL_CHECK_LIBRARY_ENABLED: "false",
    };
    try {
      const { legalDiscovery } = config();
      expect(legalDiscovery.enabled).toBe(true);
      expect(legalDiscovery.jobs.congBaoDiscover).toEqual({
        enabled: true,
        intervalMs: 3_600_000,
      });
      expect(legalDiscovery.jobs.vbplCheckLibrary.enabled).toBe(false);
    } finally {
      process.env = previous;
    }
  });

  it("keeps the VBPL backfill off unless it is switched on", () => {
    const previous = process.env;
    try {
      process.env = { ...VALID_ENV };
      expect(config().legalDiscovery.vbplBackfillEnabled).toBe(false);
      process.env = {
        ...VALID_ENV,
        LEGAL_DISCOVERY_VBPL_BACKFILL_ENABLED: "true",
      };
      expect(config().legalDiscovery.vbplBackfillEnabled).toBe(true);
    } finally {
      process.env = previous;
    }
  });

  it("keeps compliance monitoring runners off by default and reads their tuning", () => {
    const previous = process.env;
    try {
      process.env = { ...VALID_ENV };
      // Keep the complete monitoring defaults in sync with the validated runtime configuration.
      expect(config().complianceMonitoring).toEqual({
        legalSweepIntervalMs: 3_600_000,
        webhookRateLimit: 60,
        enabled: false,
        pollIntervalMs: 900_000,
        settleMs: 600_000,
        batchSize: 20,
        failureThreshold: 5,
      });
      process.env = {
        ...VALID_ENV,
        COMPLIANCE_MONITORING_ENABLED: "true",
        COMPLIANCE_MONITORING_POLL_INTERVAL_MS: "60000",
        COMPLIANCE_MONITORING_SETTLE_MS: "120000",
        COMPLIANCE_MONITORING_BATCH_SIZE: "5",
        COMPLIANCE_MONITORING_FAILURE_THRESHOLD: "3",
        COMPLIANCE_MONITORING_LEGAL_SWEEP_INTERVAL_MS: "7200000",
        COMPLIANCE_MONITORING_WEBHOOK_RATE_LIMIT: "120",
      };
      // Explicit values must reach the same runtime fields instead of silently using defaults.
      expect(config().complianceMonitoring).toEqual({
        legalSweepIntervalMs: 7_200_000,
        webhookRateLimit: 120,
        enabled: true,
        pollIntervalMs: 60_000,
        settleMs: 120_000,
        batchSize: 5,
        failureThreshold: 3,
      });
    } finally {
      process.env = previous;
    }
  });

  it("rejects a legal discovery interval below one minute", () => {
    const result = validate({
      ...VALID_ENV,
      LEGAL_DISCOVERY_CONG_BAO_DISCOVER_INTERVAL_MS: "1000",
    });
    expect(result.error?.message).toContain(
      "LEGAL_DISCOVERY_CONG_BAO_DISCOVER_INTERVAL_MS",
    );
  });

  it("allows SMTP_FROM to be blank or whitespace when SMTP is disabled", () => {
    const blank = validate({ ...VALID_ENV, SMTP_FROM: "" });
    const whitespace = validate({ ...VALID_ENV, SMTP_FROM: "   " });

    expect(blank.error).toBeUndefined();
    expect(whitespace.error).toBeUndefined();
  });

  it('allows SMTP_FROM in display-name format like "LCSP <noreply@lcsp.com>"', () => {
    const result = validate({
      ...VALID_ENV,
      SMTP_FROM: "LCSP <noreply@lcsp.com>",
    });

    expect(result.error).toBeUndefined();
  });

  it("rejects malformed SMTP_FROM display-name values", () => {
    const result = validate({
      ...VALID_ENV,
      SMTP_FROM: "LCSP <noreply>@lcsp.com>",
    });

    expect(result.error?.message).toContain("SMTP_FROM");
  });

  it("allows SMTP_HOST, SMTP_USER, and SMTP_PASS to be blank or whitespace", () => {
    const result = validate({
      ...VALID_ENV,
      SMTP_HOST: "   ",
      SMTP_USER: "   ",
      SMTP_PASS: "   ",
    });

    expect(result.error).toBeUndefined();
  });
});

describe("config()", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv, ...VALID_ENV };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("preserves relative CLI paths in the typed runtime config", () => {
    process.env.GITHUB_CLI_EXECUTABLE_PATH =
      "./.cache/lcsp-cli/github-cli/2.98.0/bin/gh";
    process.env.GITLAB_CLI_EXECUTABLE_PATH =
      "./.cache/lcsp-cli/gitlab-cli/1.113.0/bin/glab";
    process.env.BITBUCKET_CLI_EXECUTABLE_PATH =
      "./.cache/lcsp-cli/bitbucket-cli/0.1.0/bin/bb";

    const result = config();

    expect(result.githubCli.executablePath).toBe(
      "./.cache/lcsp-cli/github-cli/2.98.0/bin/gh",
    );
    expect(result.gitlabCli.executablePath).toBe(
      "./.cache/lcsp-cli/gitlab-cli/1.113.0/bin/glab",
    );
    expect(result.bitbucketCli.executablePath).toBe(
      "./.cache/lcsp-cli/bitbucket-cli/0.1.0/bin/bb",
    );
  });

  it("T06: parses OAUTH_ALLOWED_REDIRECT_ORIGINS into origins", () => {
    process.env.OAUTH_ALLOWED_REDIRECT_ORIGINS =
      " http://a.test/cb , http://b.test ,,";

    expect(config().oauth.allowedRedirectOrigins).toEqual([
      "http://a.test",
      "http://b.test",
    ]);
  });

  it("trims SMTP string values in config output", () => {
    process.env.SMTP_HOST = " smtp.example.test ";
    process.env.SMTP_USER = " smtp-user ";
    process.env.SMTP_PASS = " smtp-pass ";
    process.env.SMTP_FROM = " lcsp@example.com ";

    expect(config().email).toEqual({
      smtpHost: "smtp.example.test",
      smtpPort: 587,
      smtpSecure: false,
      smtpUser: "smtp-user",
      smtpPass: "smtp-pass",
      smtpFrom: "lcsp@example.com",
    });
  });

  it("maps every env var to its typed config group", () => {
    const result = config();

    expect(result).toEqual({
      nodeEnv: "test",
      port: 3000,
      agentServerUrl: VALID_ENV.LCSP_AGENT_SERVER_URL,
      database: { url: VALID_ENV.DATABASE_URL },
      oauth: {
        googleClientId: VALID_ENV.OAUTH_GOOGLE_CLIENT_ID,
        googleClientSecret: VALID_ENV.OAUTH_GOOGLE_CLIENT_SECRET,
        allowedRedirectOrigins: [VALID_ENV.OAUTH_ALLOWED_REDIRECT_ORIGINS],
      },
      cors: {
        allowedOrigins: [VALID_ENV.OAUTH_ALLOWED_REDIRECT_ORIGINS],
      },
      githubCli: {
        executablePath: VALID_ENV.GITHUB_CLI_EXECUTABLE_PATH,
        metadataTimeoutMs: 15000,
        discoveryTimeoutMs: 30000,
        archiveTimeoutMs: 120000,
        maxJsonOutputBytes: 1048576,
        maxDiscoveryOutputBytes: 10485760,
        maxStderrBytes: 8192,
        maxArchiveBytes: 104857600,
        maxConcurrentMetadataProcesses: 8,
        maxConcurrentArchiveProcesses: 2,
      },
      gitlabCli: {
        executablePath: "",
        timeoutMs: 30000,
        maxJsonOutputBytes: 1048576,
      },
      bitbucketCli: {
        executablePath: "",
        timeoutMs: 30000,
        maxJsonOutputBytes: 1048576,
      },
      rabbitmq: {
        url: VALID_ENV.RABBITMQ_URL,
        exchange: VALID_ENV.RABBITMQ_EXCHANGE,
      },
      sepay: {
        webhookSecret: VALID_ENV.SEPAY_WEBHOOK_SECRET,
        timestampSkewSeconds: 300,
      },
      outbox: {
        pollIntervalMs: 1000,
        batchSize: 50,
        maxAttempts: 5,
        brokerConnectTimeoutMs: 5000,
        brokerPublishTimeoutMs: 5000,
      },
      githubCredentialPersistence: {
        activeKekVersion: VALID_ENV.GITHUB_CLI_CREDENTIAL_KEK_ACTIVE_VERSION,
        encodedKekKeyring: VALID_ENV.GITHUB_CLI_CREDENTIAL_KEK_KEYRING,
      },
      email: {
        smtpHost: VALID_ENV.SMTP_HOST,
        smtpPort: 587,
        smtpSecure: false,
        smtpUser: VALID_ENV.SMTP_USER,
        smtpPass: VALID_ENV.SMTP_PASS,
        smtpFrom: VALID_ENV.SMTP_FROM,
      },
      worker: { apiKey: VALID_ENV.WORKER_API_KEY },
      orchestration: { debug: false },
      billing: {
        admissionMasterKey: "",
        reconciliationSweeper: {
          enabled: true,
          intervalMs: 60000,
        },
        sePayBankName: "Test Bank",
        sePayBankAccountNumber: "1234567890",
        sePayAccountHolder: "LCSP TEST",
        sePayQrUrlTemplate:
          "https://payments.test/qr?amount={amountVnd}&content={paymentCode}",
      },
      complianceMonitoring: {
        // The whole-config contract includes the legal sweep and webhook limits.
        legalSweepIntervalMs: 3_600_000,
        webhookRateLimit: 60,
        enabled: false,
        pollIntervalMs: 900_000,
        settleMs: 600_000,
        batchSize: 20,
        failureThreshold: 5,
      },
      legalDiscovery: {
        enabled: false,
        vbplBackfillEnabled: false,
        jobs: {
          congBaoDiscover: { enabled: true, intervalMs: 21_600_000 },
          congBaoCheckLibrary: { enabled: false, intervalMs: 86_400_000 },
          vbplDiscover: { enabled: false, intervalMs: 86_400_000 },
          vbplCheckLibrary: { enabled: true, intervalMs: 86_400_000 },
        },
      },
      mfa: {
        secretEncryptionKey: VALID_ENV.MFA_SECRET_ENCRYPTION_KEY,
      },
      storage: {
        artifactStoragePath: "",
        snapshotArchiveCacheDir: "",
      },
      modelUsageDebit: {
        mode: MODEL_USAGE_DEBIT_MODES.OFF,
      },
      reassessment: {
        codeReuseMode: CODE_REUSE_MODES.SHADOW,
        codeImpactMaxContentFiles: 40,
      },
      providerAvailability: {
        bitbucketRestEnabled: false,
        azureDevOpsRestEnabled: false,
        externalIdentitySchemaReady: false,
      },
    });
  });

  describe("MODEL_USAGE_DEBIT configuration", () => {
    it.each([
      ["development", "postgresql://user:pass@163.61.183.129:5432/lcsp_prod"],
      ["production", "postgresql://user:pass@127.0.0.1:5432/lcsp_prod"],
      ["development", "postgresql://user:pass@127.0.0.1:5432/lcsp_local"],
    ])(
      "accepts explicit ON for configured PostgreSQL target in %s",
      (nodeEnv, url) => {
        // The explicitly authorized remote production datasource is usable from development.
        const env = {
          ...VALID_ENV,
          NODE_ENV: nodeEnv,
          DATABASE_URL: url,
          MODEL_USAGE_DEBIT: "ON",
        };
        expect(validate(env).error).toBeUndefined();
        Object.assign(process.env, env);
        expect(config().modelUsageDebit.mode).toBe(MODEL_USAGE_DEBIT_MODES.ON);
      },
    );
    it.each(["not-a-url", "https://database.example/db"])(
      "rejects invalid PostgreSQL targets without exposing credentials",
      (url) => {
        const env = {
          ...VALID_ENV,
          MODEL_USAGE_DEBIT: "ON",
          DATABASE_URL: url,
        };
        expect(validate(env).error).toBeDefined();
        Object.assign(process.env, env);
        expect(() => config()).toThrow("MODEL_USAGE_DEBIT");
      },
    );
    it("defaults MODEL_USAGE_DEBIT to OFF when unset or blank in schema and config()", () => {
      const unset = validate(VALID_ENV);
      expect(unset.error).toBeUndefined();
      expect((unset.value as Record<string, unknown>).MODEL_USAGE_DEBIT).toBe(
        MODEL_USAGE_DEBIT_MODES.OFF,
      );

      const blank = validate({ ...VALID_ENV, MODEL_USAGE_DEBIT: "   " });
      expect(blank.error).toBeUndefined();
      expect((blank.value as Record<string, unknown>).MODEL_USAGE_DEBIT).toBe(
        MODEL_USAGE_DEBIT_MODES.OFF,
      );

      delete process.env.MODEL_USAGE_DEBIT;
      expect(config().modelUsageDebit).toEqual({
        mode: MODEL_USAGE_DEBIT_MODES.OFF,
      });

      process.env.MODEL_USAGE_DEBIT = "";
      expect(config().modelUsageDebit).toEqual({
        mode: MODEL_USAGE_DEBIT_MODES.OFF,
      });
    });

    it("accepts OFF and SHADOW in validation schema and config()", () => {
      const shadowValidation = validate({
        ...VALID_ENV,
        MODEL_USAGE_DEBIT: MODEL_USAGE_DEBIT_MODES.SHADOW,
      });
      expect(shadowValidation.error).toBeUndefined();

      process.env.MODEL_USAGE_DEBIT = " SHADOW ";
      expect(config().modelUsageDebit).toEqual({
        mode: MODEL_USAGE_DEBIT_MODES.SHADOW,
      });
    });

    it("rejects ON and invalid MODEL_USAGE_DEBIT values in schema and config()", () => {
      const onValidation = validate({
        ...VALID_ENV,
        MODEL_USAGE_DEBIT: MODEL_USAGE_DEBIT_MODES.ON,
      });
      expect(onValidation.error?.message).toContain("MODEL_USAGE_DEBIT");

      const invalidValidation = validate({
        ...VALID_ENV,
        MODEL_USAGE_DEBIT: "ENABLED",
      });
      expect(invalidValidation.error?.message).toContain("MODEL_USAGE_DEBIT");

      process.env.MODEL_USAGE_DEBIT = MODEL_USAGE_DEBIT_MODES.ON;
      expect(() => config()).toThrow("MODEL_USAGE_DEBIT");

      process.env.MODEL_USAGE_DEBIT = "ENABLED";
      expect(() => config()).toThrow("MODEL_USAGE_DEBIT");
    });
  });

  describe("LCSP_CODE_REUSE_MODE configuration", () => {
    it("defaults to SHADOW with a bounded content cap", () => {
      const unset = validate({ ...VALID_ENV });
      expect(unset.error).toBeUndefined();
      expect(
        (unset.value as Record<string, unknown>).LCSP_CODE_REUSE_MODE,
      ).toBe(CODE_REUSE_MODES.SHADOW);
      delete process.env.LCSP_CODE_REUSE_MODE;
      delete process.env.LCSP_CODE_IMPACT_MAX_CONTENT_FILES;
      expect(config().reassessment).toEqual({
        codeReuseMode: CODE_REUSE_MODES.SHADOW,
        codeImpactMaxContentFiles: 40,
      });
    });

    it.each(Object.values(CODE_REUSE_MODES))(
      "accepts %s in the schema and config()",
      (mode) => {
        expect(
          validate({ ...VALID_ENV, LCSP_CODE_REUSE_MODE: mode }).error,
        ).toBeUndefined();
        process.env.LCSP_CODE_REUSE_MODE = ` ${mode} `;
        expect(config().reassessment.codeReuseMode).toBe(mode);
      },
    );

    it("rejects an unknown mode and an out-of-range content cap", () => {
      expect(
        validate({ ...VALID_ENV, LCSP_CODE_REUSE_MODE: "ON" }).error?.message,
      ).toContain("LCSP_CODE_REUSE_MODE");
      expect(
        validate({ ...VALID_ENV, LCSP_CODE_IMPACT_MAX_CONTENT_FILES: "9999" })
          .error?.message,
      ).toContain("LCSP_CODE_IMPACT_MAX_CONTENT_FILES");
      process.env.LCSP_CODE_REUSE_MODE = "ON";
      expect(() => config()).toThrow("LCSP_CODE_REUSE_MODE");
      process.env.LCSP_CODE_REUSE_MODE = CODE_REUSE_MODES.OFF;
      process.env.LCSP_CODE_IMPACT_MAX_CONTENT_FILES = "9999";
      expect(config().reassessment.codeImpactMaxContentFiles).toBe(500);
    });
  });

  it("T07: fails when WORKER_API_KEY is missing", () => {
    const { error } = validate(withoutKeys(VALID_ENV, ["WORKER_API_KEY"]));

    expect(error?.message).toContain("WORKER_API_KEY");
  });

  describe("TDD Reproducers for Config Bugs & Edge Cases (RED Tests)", () => {
    it("R01: rejects invalid PORT values (string or out of range)", () => {
      const stringPort = validate({ ...VALID_ENV, PORT: "invalid-port" });
      expect(stringPort.error?.message).toContain("PORT");

      const outOfRangePort = validate({ ...VALID_ENV, PORT: "999999" });
      expect(outOfRangePort.error?.message).toContain("PORT");
    });

    it("R02: rejects non-postgresql protocol for DATABASE_URL", () => {
      const mysqlUrl = validate({
        ...VALID_ENV,
        DATABASE_URL: "mysql://user:pass@localhost:3306/db",
      });
      expect(mysqlUrl.error?.message).toContain("DATABASE_URL");
    });

    it("R03: rejects non-amqp protocol for RABBITMQ_URL", () => {
      const httpUrl = validate({
        ...VALID_ENV,
        RABBITMQ_URL: "http://localhost:5672",
      });
      expect(httpUrl.error?.message).toContain("RABBITMQ_URL");
    });

    it("R04: rejects malformed BILLING_SEPAY_QR_URL_TEMPLATE even in development when provided", () => {
      const devMalformed = validate({
        ...VALID_ENV,
        NODE_ENV: "development",
        BILLING_SEPAY_QR_URL_TEMPLATE: "https://qr.test/invalid-template",
      });
      expect(devMalformed.error?.message).toContain(
        "BILLING_SEPAY_QR_URL_TEMPLATE",
      );
    });

    it("R05: does not coerce empty string env to 0 for numeric timeouts (falls back to default)", () => {
      const previous = process.env.GITHUB_CLI_METADATA_TIMEOUT_MS;
      try {
        process.env.GITHUB_CLI_METADATA_TIMEOUT_MS = "";
        const cfg = config();
        expect(cfg.githubCli.metadataTimeoutMs).toBe(15000);
      } finally {
        if (previous === undefined) {
          delete process.env.GITHUB_CLI_METADATA_TIMEOUT_MS;
        } else {
          process.env.GITHUB_CLI_METADATA_TIMEOUT_MS = previous;
        }
      }
    });

    it("R06: parses boolean string '1' as true in config() identical to Joi boolean", () => {
      const previous = process.env.ORCHESTRATION_DEBUG;
      try {
        process.env.ORCHESTRATION_DEBUG = "1";
        const cfg = config();
        expect(cfg.orchestration.debug).toBe(true);
      } finally {
        if (previous === undefined) {
          delete process.env.ORCHESTRATION_DEBUG;
        } else {
          process.env.ORCHESTRATION_DEBUG = previous;
        }
      }
    });

    it("R07: deduplicates repeated origins in CORS configuration", () => {
      const previous = process.env.CORS_ALLOWED_ORIGINS;
      try {
        process.env.CORS_ALLOWED_ORIGINS =
          "http://localhost:3000, http://localhost:3000, http://localhost:3001";
        const cfg = config();
        expect(cfg.cors.allowedOrigins).toEqual([
          "http://localhost:3000",
          "http://localhost:3001",
        ]);
      } finally {
        if (previous === undefined) {
          delete process.env.CORS_ALLOWED_ORIGINS;
        } else {
          process.env.CORS_ALLOWED_ORIGINS = previous;
        }
      }
    });

    it("R08: exposes mfa, agentServerUrl, port, and storage on typed config()", () => {
      const cfg = config() as unknown as Record<string, unknown>;
      expect(cfg.port).toBe(3000);
      expect((cfg.mfa as Record<string, unknown>)?.secretEncryptionKey).toBe(
        process.env.MFA_SECRET_ENCRYPTION_KEY,
      );
      expect(cfg.agentServerUrl).toBe(process.env.LCSP_AGENT_SERVER_URL ?? "");
    });
  });
});
