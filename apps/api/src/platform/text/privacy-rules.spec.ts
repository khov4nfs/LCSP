import { describe, expect, it } from "@jest/globals";
import { redactAssessmentPublicValue } from "./assessment-public-redaction.js";
import {
  redactSensitiveText,
  sanitizeAgentStreamValue,
} from "../runtime-events/agent-stream-sanitizer.js";

// Fake values verify disclosure boundaries without collecting personal or credential data.
const cases = [
  ["ho_ten", "Nguyễn Văn Mẫu"],
  ["dia_chi_nha", "25 Đường Ví Dụ, Hà Nội"],
  ["ngay_sinh", "1990-02-03"],
  ["so_cccd", "001090123456"],
  ["creditCardNumber", "4111111111111111"],
  ["customerName", "Nguyễn Văn Mẫu"],
  ["full_name", "Nguyễn Văn Mẫu"],
  ["homeAddress", "25 Đường Ví Dụ, Hà Nội"],
  ["date_of_birth", "1990-02-03"],
  ["cccd", "001090123456"],
  ["passportNumber", "B1234567"],
  ["bankAccountNumber", "123456789012"],
] as const;
describe("additional deterministic privacy rules", () => {
  it.each(cases)(
    "redacts named %s across source and public boundaries",
    (field, value) => {
      expect(
        JSON.stringify(redactAssessmentPublicValue({ [field]: value })),
      ).not.toContain(value);
      expect(
        JSON.stringify(sanitizeAgentStreamValue({ [field]: value })),
      ).not.toContain(value);
      for (const text of [
        `${field} = "${value}"`,
        JSON.stringify({ excerpt: `${field} = "${value}"` }),
      ]) {
        const safe = redactSensitiveText(text);
        expect(safe).not.toContain(value);
        if (text.startsWith("{"))
          expect(() => {
            JSON.parse(safe);
          }).not.toThrow();
      }
    },
  );
  it.each([
    "Basic dXNlcjpleGFtcGxl",
    "github_pat_" + "a".repeat(30),
    "https://example.test/file?X-Amz-Signature=synthetic_signature&part=1",
    "https://example.test/file?sig=synthetic%2Bsignature&sv=2026",
  ])("redacts supported credential forms: %s", (value) => {
    expect(redactSensitiveText(value)).not.toContain(
      value.includes("?") ? value.split("=")[1].split("&")[0] : value,
    );
  });
  it.each([
    ["CCCD: 001090123456", "001090123456"],
    ["Hộ chiếu: B1234567", "B1234567"],
    ["Tài khoản ngân hàng: 123456789012", "123456789012"],
  ])("redacts explicitly labelled prose %s", (text, value) => {
    expect(redactSensitiveText(text)).not.toContain(value);
  });
  it("preserves generic source fields, locators, ordinary numbers and dates", () => {
    const text = JSON.stringify({
      name: "CustomerService",
      address: "0x1234",
      path: "src/customer.ts",
      createdAt: "2026-12-12",
      count: 123456789012,
      sourceHash: "a".repeat(64),
      snapshotToken: "snapshot_value_12345",
    });
    expect(redactSensitiveText(text)).toBe(text);
  });
  it("redacts numeric personal identifiers without changing unrelated counters", () => {
    const input = { cccd: 1090123456, count: 1090123456 };
    expect(String(redactAssessmentPublicValue(input).cccd)).not.toContain(
      "1090123456",
    );
    expect(redactAssessmentPublicValue(input).count).toBe(input.count);
    expect(JSON.stringify(sanitizeAgentStreamValue(input))).not.toContain(
      '"cccd":1090123456',
    );
    expect(redactSensitiveText(JSON.stringify(input))).not.toContain(
      '"cccd":1090123456',
    );
  });
});

// Serialization must never defeat field recognition or corrupt source embedded in JSON.
it("redacts numeric identifiers in JSON excerpts and keeps exports parseable", () => {
  const text = JSON.stringify({
    excerpt: "cccd = 1090123456",
    count: 1090123456,
  });
  const safe = JSON.parse(redactSensitiveText(text)) as {
    excerpt: string;
    count: number;
  };
  expect(safe.excerpt).not.toContain("1090123456");
  expect(safe.count).toBe(1090123456);
});

it("preserves ordinary descriptions of Basic authentication", () => {
  expect(redactSensitiveText("Basic authentication is supported.")).toBe(
    "Basic authentication is supported.",
  );
});

it("keeps numeric source excerpts with separators parseable", () => {
  const input = JSON.stringify({
    excerpt: "identityNumber = 1090123456; enabled = true",
  });
  const safe = JSON.parse(redactSensitiveText(input)) as { excerpt: string };
  expect(safe.excerpt).not.toContain("1090123456");
  expect(safe.excerpt).toContain("enabled = true");
});
it("preserves URL location and ordinary query parameters after signature redaction", () => {
  expect(
    redactSensitiveText(
      "https://example.test/a?part=1&X-Amz-Signature=example_secret&expires=60",
    ),
  ).toBe("https://example.test/a?part=1&X-Amz-Signature=[REDACTED]&expires=60");
});
