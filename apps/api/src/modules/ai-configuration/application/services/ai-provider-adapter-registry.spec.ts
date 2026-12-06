import { describe, expect, it, jest } from "@jest/globals";
import { AI_PROVIDER_TYPES } from "@lcsp/contracts/shared";
import type { AiProviderAdapter } from "../ports/ai-provider-adapter.port.js";
import { AiProviderAdapterRegistry } from "./ai-provider-adapter-registry.js";

describe("provider adapter registry", () => {
  it("does not infer legacy/custom/AWS management support from a protocol", () => {
    const checkAccount =
      jest.fn<NonNullable<AiProviderAdapter["checkAccount"]>>();
    const adapter: AiProviderAdapter = {
      providerType: AI_PROVIDER_TYPES.teamSoclo,
      checkAccount,
    };
    const registry = new AiProviderAdapterRegistry([adapter]);
    expect(registry.resolve(AI_PROVIDER_TYPES.teamSoclo)).toBe(adapter);
    expect(registry.resolve()).toBeNull();
    expect(registry.resolve(AI_PROVIDER_TYPES.awsBedrock)).toBeNull();
    expect(registry.capabilities(AI_PROVIDER_TYPES.teamSoclo)).toEqual({
      listModels: false,
      checkAccount: true,
      listRequests: false,
    });
    expect(registry.capabilities(AI_PROVIDER_TYPES.awsBedrock)).toEqual({
      listModels: false,
      checkAccount: false,
      listRequests: false,
    });
    expect(checkAccount).not.toHaveBeenCalled();
  });
  it("accepts a new implementation through registration without changing shared consumers", () => {
    const aws: AiProviderAdapter = {
      providerType: AI_PROVIDER_TYPES.awsBedrock,
      listModels: jest.fn<NonNullable<AiProviderAdapter["listModels"]>>(),
    };
    const registry = new AiProviderAdapterRegistry([aws]);
    expect(registry.resolve(AI_PROVIDER_TYPES.awsBedrock)).toBe(aws);
    expect(registry.capabilities(AI_PROVIDER_TYPES.awsBedrock)).toEqual({
      listModels: true,
      checkAccount: false,
      listRequests: false,
    });
  });
});
