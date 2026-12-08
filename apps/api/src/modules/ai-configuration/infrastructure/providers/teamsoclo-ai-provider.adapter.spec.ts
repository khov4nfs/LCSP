import { describe, expect, it, jest } from "@jest/globals";
import {
  AI_PROTOCOLS,
  AI_PROVIDER_TYPES,
  AI_PROVIDER_ACCOUNT_STATES,
  AI_PROVIDER_ERROR_CODES,
  AI_PROVIDER_QUOTA_UNITS,
  AI_PROVIDER_REQUEST_STATES,
  aiConnectionSchema,
  aiProviderAccountSchema,
  aiProviderModelListSchema,
  aiProviderRequestPageSchema,
} from "@lcsp/contracts/shared";
import { TeamSocloAiProviderAdapter } from "./teamsoclo-ai-provider.adapter.js";
import type { AiProviderHttpClient } from "../http/ai-provider-http.client.js";
import type { AiProviderContext } from "../../application/ports/ai-provider-adapter.port.js";

const context = {
  connection: {
    id: "team",
    providerType: AI_PROVIDER_TYPES.teamSoclo,
    baseUrl: "https://gpt.teamsoclo.site/",
    apiKey: "fixture-private-api-key",
    enabled: true,
  },
  correlationId: "correlation-provider-test",
} satisfies AiProviderContext;
function fixture(data: unknown) {
  const http = {
    requestJson: jest
      .fn<AiProviderHttpClient["requestJson"]>()
      .mockResolvedValue(data),
  };
  return {
    http,
    adapter: new TeamSocloAiProviderAdapter(http),
  };
}
const account = {
  found: true,
  state: "active",
  tier: "200M",
  tokens_total: 400000000,
  tokens_used: 243714906,
  tokens_left: 156285094,
  rpm: 2000,
  unlimited: false,
};

describe("TeamSoclo provider adapter", () => {
  it("preserves aliases and only advertised protocols without leaking extra fields", async () => {
    const { http, adapter } = fixture({
      success: true,
      data: [
        {
          id: "claude-sonnet-5.5",
          owned_by: "claude",
          supported_endpoint_types: ["anthropic", "openai"],
          secret: context.connection.apiKey,
        },
        { id: "claude-sonnet-5-5" },
      ],
    });
    const result = await adapter.listModels(context);
    expect(result.models.map((m) => m.id)).toEqual([
      "claude-sonnet-5.5",
      "claude-sonnet-5-5",
    ]);
    expect(result.models[0].protocols).toEqual([
      AI_PROTOCOLS.anthropic,
      AI_PROTOCOLS.openai,
    ]);
    expect(result.models[1].protocols).toEqual([]);
    expect(JSON.stringify(result)).not.toContain(context.connection.apiKey);
    expect(aiProviderModelListSchema.safeParse(result).success).toBe(true);
    expect(http.requestJson).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://gpt.teamsoclo.site/v1/models",
        correlationId: context.correlationId,
      }),
    );
  });
  it("normalizes provider token credits without using quota/per_token as prices", async () => {
    const { adapter, http } = fixture({
      ...account,
      used_quota: 731144718,
      remain_quota: 468855282,
      per_token: 3,
    });
    const result = await adapter.checkAccount(context);
    expect(result.state).toBe(AI_PROVIDER_ACCOUNT_STATES.active);
    expect(result.quota).toEqual({
      unit: AI_PROVIDER_QUOTA_UNITS.providerTokenCredits,
      total: "400000000",
      used: "243714906",
      remaining: "156285094",
      usedPercent: 60.92,
    });
    expect(aiProviderAccountSchema.safeParse(result).success).toBe(true);
    expect(http.requestJson).toHaveBeenCalledWith({
      url: "https://redeem.teamsoclo.site/api/check",
      correlationId: context.correlationId,
      body: { key: context.connection.apiKey, page: 1 },
    });
  });
  it.each([
    { found: false },
    { found: true, state: "unknown" },
    {
      found: true,
      state: "active",
      tokens_total: 0,
      tokens_used: 0,
      tokens_left: 0,
    },
  ])(
    "does not invent exhausted quota from missing or zero totals: %j",
    async (data) => {
      const { adapter } = fixture(data);
      const result = await adapter.checkAccount(context);
      expect(result.quota?.usedPercent ?? null).toBeNull();
      if (!data.found) {
        expect(result.state).toBe(AI_PROVIDER_ACCOUNT_STATES.notFound);
        expect(result.quota).toBeNull();
      }
    },
  );
  it("recognizes an expired active key and does not claim unlimited accounts are capped", async () => {
    const { adapter } = fixture({ ...account, expired_time: 1 });
    expect((await adapter.checkAccount(context)).state).toBe(
      AI_PROVIDER_ACCOUNT_STATES.expired,
    );
    const unlimited = fixture({ ...account, unlimited: true });
    expect(
      (await unlimited.adapter.checkAccount(context)).quota?.usedPercent,
    ).toBeNull();
  });
  it.each([
    { ...account, tokens_left: -1 },
    { ...account, tokens_used: 1.5 },
    { ...account, tokens_total: Number.MAX_SAFE_INTEGER + 1 },
    { ...account, tokens_left: 1 },
  ])(
    "rejects malformed/contradictory counts without false 80-percent alerts",
    async (data) => {
      await expect(
        fixture(data).adapter.checkAccount(context),
      ).rejects.toMatchObject({
        code: AI_PROVIDER_ERROR_CODES.invalidResponse,
      });
    },
  );
  it.each([
    { ...context.connection, providerType: AI_PROVIDER_TYPES.custom },
    { ...context.connection, baseUrl: "https://other.example" },
    {
      ...context.connection,
      baseUrl: "https://gpt.teamsoclo.site.evil.example",
    },
    { ...context.connection, baseUrl: "https://gpt.teamsoclo.site/evil" },
    {
      ...context.connection,
      baseUrl: "https://gpt.teamsoclo.site/?key=secret",
    },
    { ...context.connection, enabled: false },
    { ...context.connection, apiKey: undefined },
  ])("rejects unbound credentials before HTTP", async (connection) => {
    const { adapter, http } = fixture(account);
    await expect(
      adapter.checkAccount({ ...context, connection }),
    ).rejects.toMatchObject({
      code: AI_PROVIDER_ERROR_CODES.invalidConnection,
    });
    expect(http.requestJson).not.toHaveBeenCalled();
  });
  it("rejects credentials echoed inside accepted metadata using only a safe code", async () => {
    const { adapter } = fixture({
      ...account,
      tier: context.connection.apiKey,
    });
    await expect(adapter.checkAccount(context)).rejects.toMatchObject({
      message: AI_PROVIDER_ERROR_CODES.invalidResponse,
    });
  });
  it("preserves measured zero vs missing history buckets and does not infer invocation ownership", async () => {
    const { adapter } = fixture({
      ...account,
      page: 2,
      logs_total: 30,
      logs: [
        {
          request_id: "provider-request",
          model: "claude-sonnet-4-6",
          time: 1796545082,
          input: 1,
          cache: 51456,
          cache_write: 0,
          output: 163,
          ms: 9000,
          quota: 71133,
          ok: true,
          error: context.connection.apiKey,
        },
        { ok: false },
      ],
    });
    const result = await adapter.listRequests(context, 2);
    expect(aiProviderRequestPageSchema.safeParse(result).success).toBe(true);
    expect(result.page).toBe(2);
    expect(result.total).toBe(30);
    expect(result.requests[0]).toMatchObject({
      requestId: "provider-request",
      inputTokens: "1",
      cachedInputTokens: "51456",
      cacheWriteTokens: "0",
      outputTokens: "163",
      providerQuotaUnits: "71133",
      state: AI_PROVIDER_REQUEST_STATES.succeeded,
    });
    expect(result.requests[1]).toMatchObject({
      inputTokens: null,
      state: AI_PROVIDER_REQUEST_STATES.failed,
      requestId: null,
    });
    expect(JSON.stringify(result)).not.toContain(context.connection.apiKey);
    expect(result.requests[0]).not.toHaveProperty("invocationId");
  });
  it.each([0, -1, 1.5, 1000001])(
    "rejects an invalid page before network: %s",
    async (page) => {
      const { adapter, http } = fixture({});
      await expect(adapter.listRequests(context, page)).rejects.toMatchObject({
        code: AI_PROVIDER_ERROR_CODES.invalidConnection,
      });
      expect(http.requestJson).not.toHaveBeenCalled();
    },
  );
  it("rejects a mismatched provider page rather than showing the wrong history", async () => {
    await expect(
      fixture({ ...account, page: 1, logs: [] }).adapter.listRequests(
        context,
        2,
      ),
    ).rejects.toMatchObject({ code: AI_PROVIDER_ERROR_CODES.invalidResponse });
  });
  it("keeps legacy connections valid and provider type independent of inference protocol", () => {
    const legacy = {
      id: "old",
      name: "Old",
      protocol: AI_PROTOCOLS.anthropic,
      baseUrl: "https://other.example",
      enabled: true,
    };
    expect(aiConnectionSchema.parse(legacy)).not.toHaveProperty("providerType");
    expect(
      aiConnectionSchema.parse({
        ...legacy,
        providerType: AI_PROVIDER_TYPES.teamSoclo,
      }).protocol,
    ).toBe(AI_PROTOCOLS.anthropic);
    expect(
      aiConnectionSchema.safeParse({
        ...legacy,
        providerType: "UNREGISTERED_PROVIDER",
      }).success,
    ).toBe(false);
  });
});

// Live provider counters can differ by one token; retain evidence rather than inventing corrected totals.
it.each([-1, 1])(
  "accepts a one-token provider quota discrepancy (%i)",
  async (delta) => {
    const remaining = account.tokens_left + delta;
    const result = await fixture({
      ...account,
      tokens_left: remaining,
    }).adapter.checkAccount(context);
    expect(result.quota?.remaining).toBe(String(remaining));
    expect(result.quota?.total).toBe(String(account.tokens_total));
  },
);
it.each([-2, 2])(
  "rejects larger provider quota discrepancies (%i)",
  async (delta) => {
    await expect(
      fixture({
        ...account,
        tokens_left: account.tokens_left + delta,
      }).adapter.checkAccount(context),
    ).rejects.toMatchObject({ code: AI_PROVIDER_ERROR_CODES.invalidResponse });
  },
);
