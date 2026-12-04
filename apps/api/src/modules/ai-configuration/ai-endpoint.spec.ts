import { describe, it, expect } from "@jest/globals";
import { isPublicAiAddress } from "./ai-endpoint.js";
import { isSensitiveHttpTraceRoute } from "../../platform/logging/dev-unsafe-http-trace.middleware.js";
describe("AI endpoint and secret transport boundaries", () => {
  it("rejects loopback, metadata, private, mapped IPv6 and reserved ranges", () => {
    for (const ip of [
      "127.0.0.1",
      "10.0.0.1",
      "169.254.169.254",
      "172.17.0.2",
      "192.168.1.1",
      "100.100.100.200",
      "::1",
      "::ffff:127.0.0.1",
      "fc00::1",
      "fe80::1",
      "2001:db8::1",
    ])
      expect(isPublicAiAddress(ip)).toBe(false);
    for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"])
      expect(isPublicAiAddress(ip)).toBe(true);
  });
  it("always excludes both Admin key writes and internal credential responses from unsafe tracing", () => {
    expect(isSensitiveHttpTraceRoute("/admin/ai-configuration")).toBe(true);
    expect(isSensitiveHttpTraceRoute("/internal/ai-configuration")).toBe(true);
    expect(
      isSensitiveHttpTraceRoute(
        "/admin/ai-configuration/connections/primary/check",
      ),
    ).toBe(true);
  });
});
