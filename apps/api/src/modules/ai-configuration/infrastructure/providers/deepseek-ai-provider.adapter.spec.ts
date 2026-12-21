import { describe, expect, it, jest } from "@jest/globals";
import {
  AI_PROVIDER_TYPES,
  AI_PROTOCOLS,
  AI_PROVIDER_ACCOUNT_STATES,
  AI_PROVIDER_ERROR_CODES,
  AI_PROVIDER_QUOTA_UNITS,
  aiProviderAccountSchema,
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

describe("DeepSeek account balance", () => {
  it("reads official /user/balance with Bearer auth and projects USD currency balance", async () => {
    const http = {
      requestJson: jest
        .fn<AiProviderHttpClient["requestJson"]>()
        .mockResolvedValue({
          is_available: true,
          balance_infos: [
            {
              currency: "CNY",
              total_balance: "0.00",
              granted_balance: "0.00",
              topped_up_balance: "0.00",
            },
            {
              currency: "USD",
              total_balance: "14.52",
              granted_balance: "0.00",
              topped_up_balance: "14.52",
            },
          ],
        }),
    };
    const result = await new DeepSeekAiProviderAdapter(http).checkAccount(
      context,
    );
    expect(aiProviderAccountSchema.safeParse(result).success).toBe(true);
    expect(result).toMatchObject({
      state: AI_PROVIDER_ACCOUNT_STATES.active,
      unlimited: false,
      quota: {
        unit: AI_PROVIDER_QUOTA_UNITS.currencyUsd,
        total: null,
        used: null,
        remaining: "14.52",
        usedPercent: null,
      },
    });
    expect(http.requestJson).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://api.deepseek.com/user/balance",
        correlationId: "deepseek-test",
        headers: { authorization: "Bearer fixture-deepseek-key" },
      }),
    );
  });

  it("maps unavailable balance to INACTIVE and clamps negative overdrawn balance to 0.00", async () => {
    const http = {
      requestJson: jest
        .fn<AiProviderHttpClient["requestJson"]>()
        .mockResolvedValue({
          is_available: false,
          balance_infos: [
            {
              currency: "CNY",
              total_balance: "-0.12",
            },
          ],
        }),
    };
    const result = await new DeepSeekAiProviderAdapter(http).checkAccount(
      context,
    );
    expect(aiProviderAccountSchema.safeParse(result).success).toBe(true);
    expect(result).toMatchObject({
      state: AI_PROVIDER_ACCOUNT_STATES.inactive,
      quota: {
        unit: AI_PROVIDER_QUOTA_UNITS.currencyCny,
        remaining: "0.00",
        usedPercent: null,
      },
    });
  });

  it("rejects mismatched endpoint before dispatching credentials for balance check", async () => {
    const http = {
      requestJson: jest.fn<AiProviderHttpClient["requestJson"]>(),
    };
    await expect(
      new DeepSeekAiProviderAdapter(http).checkAccount({
        ...context,
        connection: {
          ...context.connection,
          baseUrl: "https://evil.example/anthropic",
        },
      }),
    ).rejects.toMatchObject({
      code: AI_PROVIDER_ERROR_CODES.invalidConnection,
    });
    expect(http.requestJson).not.toHaveBeenCalled();
  });

  it("rejects malformed balance payload without leaking provider body", async () => {
    const http = {
      requestJson: jest
        .fn<AiProviderHttpClient["requestJson"]>()
        .mockResolvedValue({ is_available: "yes", balance_infos: [] }),
    };
    await expect(
      new DeepSeekAiProviderAdapter(http).checkAccount(context),
    ).rejects.toMatchObject({ code: AI_PROVIDER_ERROR_CODES.invalidResponse });
  });
});
