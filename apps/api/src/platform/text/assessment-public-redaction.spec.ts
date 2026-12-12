import { describe, expect, it } from "@jest/globals";
import { redactAssessmentPublicValue } from "./assessment-public-redaction.js";
import { sanitizeAgentStreamValue } from "../runtime-events/agent-stream-sanitizer.js";
import { redactSensitiveText } from "../runtime-events/agent-stream-sanitizer.js";

describe("public assessment privacy", () => {
  it("preserves identifiers, source coordinates, counters and original objects", () => {
    const original = {
      evidenceId: "evidence-1",
      path: "src/contact.py",
      startLine: 1,
      endLine: 3,
      excerptSha256: "sha256:" + "a".repeat(64),
      inputTokens: 1234567890,
      payload: {
        phone_number: "0901234567",
        apiKey: "short-secret",
        excerpt: 'email = "reviewer@example.com"\nphone = "+1-202-555-0147"',
        values: [null, false, 0],
      },
    };
    const safe = redactAssessmentPublicValue(original);
    expect(JSON.stringify(safe)).not.toMatch(
      /reviewer@example\.com|0901234567|202-555-0147|short-secret/,
    );
    expect(safe.evidenceId).toBe(original.evidenceId);
    expect(safe.path).toBe(original.path);
    expect(safe.excerptSha256).toBe(original.excerptSha256);
    expect(safe.inputTokens).toBe(1234567890);
    expect(safe.payload.values).toEqual([null, false, 0]);
    expect(original.payload.phone_number).toBe("0901234567");
    expect(redactAssessmentPublicValue(safe)).toEqual(safe);
  });

  it("keeps serialized source parseable after redacting quoted values", () => {
    const input = JSON.stringify({
      excerpt:
        'enabled = True\nphone_number = "0901234567"\napi_key = "synthetic_test_secret_1234567890"',
    });
    const safe = redactSensitiveText(input);
    expect(safe).not.toContain("0901234567");
    expect(safe).not.toContain("synthetic_test_secret_1234567890");
    expect(JSON.parse(safe).excerpt.split("\n")).toHaveLength(3);
  });

  it("redacts at the end of large report strings without applying stream truncation", () => {
    const prefix = "a".repeat(70000);
    const safe = redactSensitiveText(prefix + " reviewer@example.com");
    expect(safe).toBe(prefix + " [REDACTED_EMAIL]");
  });

  it("keeps dates and unlabelled numeric code constants", () => {
    expect(redactSensitiveText('count = 1234567890\ndate = "2026-12-12"')).toBe(
      'count = 1234567890\ndate = "2026-12-12"',
    );
  });
});

// Missing credential aliases must be hidden on public JSON and source-text surfaces.
describe("extended credential aliases", () => {
  const fields = [
    "pat",
    "apiToken",
    "personalAccessToken",
    "sessionToken",
    "idToken",
    "pwd",
    "passwordHash",
    "appPassword",
    "webhookSecret",
    "signingKey",
    "encryptionKey",
    "cookie",
    "set-cookie",
    "DATABASE_URL",
    "RABBITMQ_URL",
    "connectionString",
    "WORKER_API_KEY",
    "OAUTH_GOOGLE_CLIENT_SECRET",
    "MFA_SECRET_ENCRYPTION_KEY",
    "GITHUB_CLI_CREDENTIAL_KEK_KEYRING",
    "recoveryCodes",
    "totpSecret",
  ];
  it.each(fields)("redacts %s without changing the original", (field) => {
    const secret = "synthetic_test_only_value_000000";
    expect(redactAssessmentPublicValue({ [field]: secret })[field]).toBe(
      "[REDACTED]",
    );
    const source = JSON.stringify({ excerpt: `${field} = "${secret}"` });
    const safe = redactSensitiveText(source);
    expect(safe).not.toContain(secret);
    expect(JSON.parse(safe).excerpt).toContain(field);
  });
  it("preserves paging, usage and integrity metadata", () => {
    const data = Object.fromEntries(
      [
        "snapshotToken",
        "contextSnapshotToken",
        "detailToken",
        "idempotencyKey",
        "credentialSlotSafeId",
        "keyId",
        "publicKey",
        "sourceHash",
        "excerptSha256",
        "tokenCount",
      ].map((field) => [field, "safe_metadata_1234567890"]),
    );
    expect(redactAssessmentPublicValue(data)).toEqual(data);
    expect(redactSensitiveText(JSON.stringify(data))).toBe(
      JSON.stringify(data),
    );
  });
});

// Literal boundaries must retain valid JSON while hiding short and delimiter-rich credentials.
it.each(["pat", "cookie", "DATABASE_URL"])(
  "hides full %s literals on every public surface",
  (field) => {
    for (const secret of [
      "abc",
      "session=synthetic; Path=/; HttpOnly",
      "postgres://user:synthetic@db/app",
    ]) {
      expect(sanitizeAgentStreamValue({ [field]: secret })).toEqual({
        [field]: "[REDACTED]",
      });
      for (const text of [
        `${field} = "${secret}"`,
        JSON.stringify({ [field]: secret }),
      ]) {
        const safe = redactSensitiveText(text);
        expect(safe).not.toContain(secret);
        if (text.startsWith("{"))
          expect(JSON.parse(safe)[field]).toBe("[REDACTED]");
      }
    }
  },
);
it.each(["WORKER_API_KEY", "pat", "cookie", "DATABASE_URL"])(
  "hides unquoted %s assignments",
  (field) => {
    expect(
      redactSensitiveText(`${field}=synthetic_test_only_value_000000`),
    ).toBe(`${field}=[REDACTED]`);
  },
);
