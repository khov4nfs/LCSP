import { describe, expect, it, jest } from "@jest/globals";
import {
  AI_PROVIDER_TYPES,
  AI_PROVIDER_ERROR_CODES,
} from "@lcsp/contracts/shared";
import { AiProviderManagementService } from "./ai-provider-management.service.js";
import { AiProviderAdapterRegistry } from "./ai-provider-adapter-registry.js";
import type { AiConfigurationService } from "../../ai-configuration.service.js";
import { AiProviderAdapterError } from "../ports/ai-provider-adapter.error.js";

const draft = {
  id: "new-connection",
  providerType: AI_PROVIDER_TYPES.teamSoclo,
  baseUrl: "https://gpt.teamsoclo.site",
  apiKey: "test-key",
};
function setup() {
  const configuration = {
    providerContext: jest.fn(() =>
      Promise.resolve({
        connection: { ...draft, enabled: true },
        correlationId: "corr",
      }),
    ),
    refresh: jest.fn(() => Promise.resolve(undefined)),
    runtime: jest.fn(() => ({ connections: [{ ...draft, enabled: true }] })),
  };
  const listModels = jest.fn(() =>
    Promise.resolve({
      checkedAt: new Date().toISOString(),
      models: [],
    }),
  );
  const checkAccount = jest.fn(() =>
    Promise.resolve({
      checkedAt: new Date().toISOString(),
      state: "ACTIVE" as const,
      tier: null,
      expiresAt: null,
      unlimited: null,
      requestsPerMinute: null,
      quota: null,
    }),
  );
  const service = new AiProviderManagementService(
    configuration as unknown as AiConfigurationService,
    new AiProviderAdapterRegistry([
      { providerType: AI_PROVIDER_TYPES.teamSoclo, listModels, checkAccount },
    ]),
  );
  return { service, configuration, listModels, checkAccount };
}
describe("Admin provider management", () => {
  it("discovers a draft before configuration/runtime exists", async () => {
    const t = setup();
    await expect(t.service.models(draft, "corr")).resolves.toHaveProperty(
      "models",
      [],
    );
    expect(t.configuration.runtime).not.toHaveBeenCalled();
    expect(t.listModels).toHaveBeenCalledTimes(1);
  });
  it("rejects unsupported vendors before touching credentials", async () => {
    const t = setup();
    await expect(
      t.service.models(
        { ...draft, providerType: AI_PROVIDER_TYPES.custom },
        "corr",
      ),
    ).rejects.toThrow();
    expect(t.configuration.providerContext).not.toHaveBeenCalled();
    expect(t.listModels).not.toHaveBeenCalled();
  });
  it("masks adapter failures in a standard problem", async () => {
    const t = setup();
    t.listModels.mockRejectedValueOnce(
      new AiProviderAdapterError(AI_PROVIDER_ERROR_CODES.rateLimited),
    );
    await expect(t.service.models(draft, "corr")).rejects.toMatchObject({
      response: {
        ok: false,
        problem: { status: 422, code: AI_PROVIDER_ERROR_CODES.rateLimited },
      },
    });
  });
  it("checks only the saved connection", async () => {
    const t = setup();
    await t.service.account(draft.id, "corr");
    expect(t.checkAccount).toHaveBeenCalledTimes(1);
    await expect(t.service.account("missing", "corr")).rejects.toThrow();
    expect(t.checkAccount).toHaveBeenCalledTimes(1);
  });
});
