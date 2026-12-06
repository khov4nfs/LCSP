import { it, expect } from "@jest/globals";
import { scryptSync } from "node:crypto";
import { providerGeneration } from "./ai-provider-monitoring.service.js";
import { AI_PROVIDER_TYPES, AI_PROTOCOLS } from "@lcsp/contracts/shared";

// Credential generations need a slow fingerprint, stable across runtime processes and isolated by endpoint.
it("derives credential generation with scrypt and separates rotated keys", () => {
  const connection = {
    id: "conn",
    name: "Provider",
    enabled: true,
    protocol: AI_PROTOCOLS.anthropic,
    providerType: AI_PROVIDER_TYPES.teamSoclo,
    baseUrl: "https://gpt.teamsoclo.site",
    apiKey: "test-secret",
  };
  const context = { connection, correlationId: "test" };
  const salt = JSON.stringify([
    "lcsp-provider-generation-v1",
    connection.providerType,
    connection.baseUrl,
  ]);
  expect(providerGeneration(context)).toBe(
    scryptSync(connection.apiKey, salt, 32).toString("hex"),
  );
  expect(
    providerGeneration({
      ...context,
      connection: { ...connection, apiKey: "rotated" },
    }),
  ).not.toBe(providerGeneration(context));
});
