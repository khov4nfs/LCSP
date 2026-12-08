import { describe, expect, it } from "@jest/globals";
import { encryptAiKey, decryptAiKey } from "./ai-configuration-secret.js";

describe("Admin AI credential encryption", () => {
  const key = "a".repeat(64);
  it("encrypts credentials, binds them to their connection and never accepts another connection", () => {
    const encrypted = encryptAiKey("private-provider-key", "primary", key);
    expect(encrypted).not.toContain("private-provider-key");
    expect(decryptAiKey(encrypted, "primary", key)).toBe(
      "private-provider-key",
    );
    expect(() => decryptAiKey(encrypted, "different", key)).toThrow();
  });
  it("rejects missing master keys and damaged envelopes without including secret text", () => {
    expect(() => encryptAiKey("private-provider-key", "primary", "")).toThrow(
      "AI configuration encryption key",
    );
    expect(() => decryptAiKey("broken", "primary", key)).toThrow(
      "Invalid AI credential",
    );
  });
});
