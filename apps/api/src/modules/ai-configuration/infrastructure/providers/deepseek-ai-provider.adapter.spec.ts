import { describe, expect, it, jest } from "@jest/globals";
import {
  AI_PROVIDER_TYPES,
  AI_PROTOCOLS,
  AI_PROVIDER_ERROR_CODES,
  aiProviderModelListSchema,
} from "@lcsp/contracts/shared";
import { DeepSeekAiProviderAdapter } from "./deepseek-ai-provider.adapter.js";
import type { AiProviderHttpClient } from "../http/ai-provider-http.client.js";
const context = {
  connection: {
    id: "deepseek",
    providerType: AI_PROVIDER_TYPES.deepSeek,
    baseUrl: "https://api.deepseek.com/anthropic",
    apiKey: "fixture-deepseek-key",
    enabled: true,
  },
  correlationId: "deepseek-test",
};
const response = {
  object: "list",
  data: [
    {
      id: "deepseek-flash",
      object: "model",
      owned_by: "deepseek",
      name: "DeepSeek Flash",
      context_window: 1048576,
      max_output_tokens: 393216,
      effort: {
        supported_levels: ["low", "high", "max"],
        default_level: "high",
      },
    },
  ],
};
describe("DeepSeek discovery", () => {
  it("loads fixed official metadata including capacity and effort without inference", async () => {
    const http = {
      requestJson: jest
        .fn<AiProviderHttpClient["requestJson"]>()
        .mockResolvedValue(response),
    };
    const result = await new DeepSeekAiProviderAdapter(http).listModels(
      context,
    );
    expect(aiProviderModelListSchema.safeParse(result).success).toBe(true);
    expect(result.models[0]).toMatchObject({
      id: "deepseek-flash",
      name: "DeepSeek Flash",
      contextWindowTokens: 1048576,
      maxOutputTokens: 393216,
      effortLevels: ["LOW", "HIGH", "MAX"],
      protocols: [AI_PROTOCOLS.anthropic],
    });
    expect(http.requestJson).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://api.deepseek.com/models",
        headers: { authorization: "Bearer fixture-deepseek-key" },
      }),
    );
  });
  it.each([
    "https://evil.example/anthropic",
    "https://api.deepseek.com.evil.example/anthropic",
    "https://api.deepseek.com/other",
    "https://user@api.deepseek.com/anthropic",
  ])(
    "rejects mismatched inference endpoint %s before sending key",
    async (baseUrl) => {
      const http = {
        requestJson: jest.fn<AiProviderHttpClient["requestJson"]>(),
      };
      await expect(
        new DeepSeekAiProviderAdapter(http).listModels({
          ...context,
          connection: { ...context.connection, baseUrl },
        }),
      ).rejects.toMatchObject({
        code: AI_PROVIDER_ERROR_CODES.invalidConnection,
      });
      expect(http.requestJson).not.toHaveBeenCalled();
    },
  );
  it("keeps missing model capabilities unknown", async () => {
    const http = {
      requestJson: jest
        .fn<AiProviderHttpClient["requestJson"]>()
        .mockResolvedValue({
          data: [{ id: "new-deepseek", object: "model", owned_by: "deepseek" }],
        }),
    };
    expect(
      (await new DeepSeekAiProviderAdapter(http).listModels(context)).models[0],
    ).not.toHaveProperty("effortLevels");
  });
  it("rejects malformed capability metadata without leaking provider body", async () => {
    const http = {
      requestJson: jest
        .fn<AiProviderHttpClient["requestJson"]>()
        .mockResolvedValue({
          data: [{ ...response.data[0], context_window: -1 }],
        }),
    };
    await expect(
      new DeepSeekAiProviderAdapter(http).listModels(context),
    ).rejects.toMatchObject({ code: AI_PROVIDER_ERROR_CODES.invalidResponse });
  });
});
