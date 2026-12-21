import { describe, expect, it, jest } from "@jest/globals";
import { ConfigService } from "@nestjs/config";
import {
  AI_PROTOCOLS,
  AI_THINKING_MODES,
  AI_REASONING_EFFORTS,
  AI_PROVIDER_TYPES,
  AI_RUNTIME_PROVIDER,
  aiConfigurationWriteSchema,
} from "@lcsp/contracts/shared";
import type {
  AiConfigurationRepository,
  AiConfigurationRow,
} from "./ai-configuration.repository.js";

jest.unstable_mockModule("./ai-endpoint.js", () => ({
  resolvePublicAiEndpoint: jest.fn(() =>
    Promise.resolve({
      url: new URL("https://api.example.com"),
      address: "8.8.8.8",
      family: 4,
    }),
  ),
}));
const modelProbe = jest.fn((input: unknown) => {
  void input;
  return Promise.resolve({ connected: true, status: 200, latencyMs: 12 });
});
jest.unstable_mockModule("./ai-model-probe.js", () => ({
  probeAiModel: modelProbe,
}));
const connectionRequest = jest.fn(
  (
    _url: unknown,
    _options: unknown,
    callback: (response: { statusCode: number; destroy: () => void }) => void,
  ) => ({
    setTimeout: jest.fn(),
    on: jest.fn(),
    end: () => callback({ statusCode: 200, destroy: jest.fn() }),
  }),
);
jest.unstable_mockModule("node:https", () => ({ request: connectionRequest }));
const { AiConfigurationService, buildConnectionProbeRequest } =
  await import("./ai-configuration.service.js");
const input = {
  version: 0,
  connections: [
    {
      id: "primary",
      name: "Primary",
      protocol: AI_PROTOCOLS.anthropic,
      baseUrl: "https://api.example.com",
      enabled: true,
      apiKey: "private-provider-secret",
    },
  ],
  models: [
    {
      id: "sonnet",
      name: "Sonnet",
      connectionId: "primary",
      model: "sample-model",
      enabled: true,
      contextWindowTokens: 1000000,
      maxOutputTokens: 65536,
      streaming: true,
    },
  ],
  roles: { default: "sonnet" },
};

describe("Admin AI configuration", () => {
  it("checks unsaved connection credentials without persisting or echoing them", async () => {
    const repo = {
      read: jest.fn(() => Promise.resolve(null)),
      save: jest.fn(),
    };
    const service = new AiConfigurationService(
      repo as unknown as AiConfigurationRepository,
      new ConfigService(),
    );
    const { id, protocol, baseUrl, apiKey } = input.connections[0];
    connectionRequest.mockClear();
    const result = await service.checkConnectionDraft(
      { id, protocol, baseUrl, apiKey },
      "draft-check",
    );
    expect(result).toEqual({ connected: true, status: 200 });
    expect(repo.save).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(apiKey);
    expect(service.view().version).toBe(0);
    expect(connectionRequest).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({
        headers: expect.objectContaining({
          "x-api-key": apiKey,
          "x-correlation-id": "draft-check",
        }),
      }),
      expect.any(Function),
    );
  });

  it("probes only an enabled saved model with its decrypted saved key", async () => {
    let row: AiConfigurationRow | null = null;
    const repo = {
      read: () => Promise.resolve(row),
      save: (_version: number, data: unknown) => {
        row = { version: 1, data };
        return Promise.resolve(true);
      },
    };
    const service = new AiConfigurationService(
      repo as AiConfigurationRepository,
      new ConfigService({ AI_CONFIGURATION_ENCRYPTION_KEY: "a".repeat(64) }),
    );
    await service.save(input, "save");
    modelProbe.mockClear();
    await expect(
      service.checkModel("sonnet", "probe-correlation"),
    ).resolves.toMatchObject({ connected: true });
    expect(modelProbe).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "sample-model",
        correlationId: "probe-correlation",
        connection: expect.objectContaining({
          apiKey: "private-provider-secret",
        }),
      }),
    );
    await expect(
      service.checkModel("not-saved", "probe-correlation"),
    ).rejects.toThrow();
    expect(modelProbe).toHaveBeenCalledTimes(1);
  });
  it("rejects broken roles, duplicate identities and credential-bearing URLs", () => {
    expect(
      aiConfigurationWriteSchema.safeParse({
        ...input,
        roles: { default: "missing" },
      }).success,
    ).toBe(false);
    expect(
      aiConfigurationWriteSchema.safeParse({
        ...input,
        models: [...input.models, { ...input.models[0], id: "another" }],
      }).success,
    ).toBe(false);
    expect(
      aiConfigurationWriteSchema.safeParse({
        ...input,
        connections: [
          {
            ...input.connections[0],
            baseUrl: "https://user:key@api.example.com",
          },
        ],
      }).success,
    ).toBe(false);
  });
  it("persists ciphertext, returns key presence only, preserves omitted keys and rejects stale writes", async () => {
    let row: AiConfigurationRow | null = null;
    const repo = {
      read: () => Promise.resolve(row),
      save: (version: number, data: unknown) => {
        if (version !== (row?.version ?? 0)) return Promise.resolve(false);
        row = { version: version + 1, data };
        return Promise.resolve(true);
      },
    };
    const service = new AiConfigurationService(
      repo as AiConfigurationRepository,
      new ConfigService({ AI_CONFIGURATION_ENCRYPTION_KEY: "a".repeat(64) }),
    );
    const view = await service.save(input, "test");
    expect(JSON.stringify(row)).not.toContain("private-provider-secret");
    expect(JSON.stringify(view)).not.toContain("private-provider-secret");
    expect(view.connections[0].hasApiKey).toBe(true);
    expect(service.runtime("test").connections[0].apiKey).toBe(
      "private-provider-secret",
    );
    expect(service.routes()?.routes.sonnet.model).toBe("sample-model");
    await expect(service.save(input, "test")).rejects.toThrow();
    await service.save(
      {
        ...input,
        version: 1,
        connections: input.connections.map(({ apiKey, ...rest }) => {
          void apiKey;
          return rest;
        }),
      },
      "test",
    );
    expect(service.runtime("test").connections[0].apiKey).toBe(
      "private-provider-secret",
    );
  });
  it("fails closed when a connection endpoint changes without re-entering its key", async () => {
    let row: AiConfigurationRow | null = null;
    const repo = {
      read: () => Promise.resolve(row),
      save: (version: number, data: unknown) => {
        row = { version: version + 1, data };
        return Promise.resolve(true);
      },
    };
    const service = new AiConfigurationService(
      repo as AiConfigurationRepository,
      new ConfigService({ AI_CONFIGURATION_ENCRYPTION_KEY: "b".repeat(64) }),
    );
    await service.save(input, "test");
    await expect(
      service.save(
        {
          ...input,
          version: 1,
          connections: input.connections.map(
            ({ apiKey, ...rest }) => (
              void apiKey,
              {
                ...rest,
                baseUrl: "https://other.example.com",
              }
            ),
          ),
        },
        "test",
      ),
    ).rejects.toThrow();
  });
});

it("clears a deleted configuration instead of continuing to expose its cached provider credential", async () => {
  let row: AiConfigurationRow | null = null;
  const repo = {
    read: () => Promise.resolve(row),
    save: (version: number, data: unknown) => {
      row = { version: version + 1, data };
      return Promise.resolve(true);
    },
  };
  const service = new AiConfigurationService(
    repo as AiConfigurationRepository,
    new ConfigService({ AI_CONFIGURATION_ENCRYPTION_KEY: "d".repeat(64) }),
  );
  await service.save(input, "test");
  row = null;
  await service.refresh();
  expect(service.view().version).toBe(0);
  expect(() => service.runtime("test")).toThrow();
});

it("does not reuse an encrypted credential when its provider adapter identity changes", async () => {
  let row: AiConfigurationRow | null = null;
  const repo = {
    read: () => Promise.resolve(row),
    save: (version: number, data: unknown) => {
      row = { version: version + 1, data };
      return Promise.resolve(true);
    },
  };
  const service = new AiConfigurationService(
    repo as AiConfigurationRepository,
    new ConfigService({ AI_CONFIGURATION_ENCRYPTION_KEY: "a".repeat(64) }),
  );
  await service.save(
    {
      ...input,
      connections: input.connections.map((c) => ({
        ...c,
        providerType: AI_PROVIDER_TYPES.teamSoclo,
      })),
    },
    "save-provider",
  );
  const changed = {
    ...input,
    version: 1,
    connections: input.connections.map(({ apiKey, ...c }) => {
      void apiKey;
      return { ...c, providerType: AI_PROVIDER_TYPES.awsBedrock };
    }),
  };
  await expect(service.save(changed, "switch-provider")).rejects.toThrow();
  expect(service.view().version).toBe(1);
  await service.save(
    {
      ...changed,
      connections: changed.connections.map((c) => ({
        ...c,
        apiKey: "new-private-provider-key",
      })),
    },
    "switch-with-new-key",
  );
  expect(service.view().connections[0].providerType).toBe(
    AI_PROVIDER_TYPES.awsBedrock,
  );
  expect(JSON.stringify(service.view())).not.toContain(
    "new-private-provider-key",
  );
  expect(service.runtime("read-new-key").connections[0].apiKey).toBe(
    "new-private-provider-key",
  );
  // Provider metadata selects management adapters, never the native SDK used by an existing route.
  expect(service.routes()?.routes.sonnet.provider).toBe(
    AI_RUNTIME_PROVIDER.ANTHROPIC,
  );
});

// Worker routes must carry saved controls without exposing the encrypted credential in the Admin view.
it("publishes DeepSeek inference controls from saved Admin configuration", async () => {
  let row: AiConfigurationRow | null = null;
  const repo = {
    read: () => Promise.resolve(row),
    save: (_version: number, data: unknown) => {
      row = { version: 1, data };
      return Promise.resolve(true);
    },
  };
  const service = new AiConfigurationService(
    repo as AiConfigurationRepository,
    new ConfigService({ AI_CONFIGURATION_ENCRYPTION_KEY: "a".repeat(64) }),
  );
  const view = await service.save(
    {
      ...input,
      connections: [
        {
          ...input.connections[0],
          providerType: AI_PROVIDER_TYPES.deepSeek,
          baseUrl: "https://api.deepseek.com/anthropic",
        },
      ],
      models: [
        {
          ...input.models[0],
          model: "deepseek-flash",
          // One billable identity must carry both the default and lighter delegate settings.
          compactionTriggerTokens: 500000,
          inference: {
            thinking: AI_THINKING_MODES.enabled,
            effort: AI_REASONING_EFFORTS.high,
            roleEfforts: { "repository-researcher": AI_REASONING_EFFORTS.low },
          },
        },
      ],
    },
    "deepseek-route",
  );
  expect(service.routes()?.routes.sonnet.options).toMatchObject({
    thinking: { type: "enabled" },
    output_config: { effort: "high" },
    role_efforts: { "repository-researcher": "low" },
    compaction_trigger_tokens: 500000,
    max_output_tokens: 65536,
  });
  expect(JSON.stringify(view)).not.toContain(input.connections[0].apiKey);
});

it("probes DeepSeek Anthropic connections against /models with Bearer auth instead of /anthropic/v1/models", () => {
  const dsProbe = buildConnectionProbeRequest(
    new URL("https://api.deepseek.com/anthropic"),
    AI_PROTOCOLS.anthropic,
    "sk-deepseek-test",
    "corr-ds",
  );
  expect(dsProbe.pathname).toBe("/models");
  expect(dsProbe.headers).toEqual({
    "x-correlation-id": "corr-ds",
    authorization: "Bearer sk-deepseek-test",
  });

  // Non-DeepSeek Anthropic endpoints retain standard /v1/models and x-api-key headers.
  const anthropicProbe = buildConnectionProbeRequest(
    new URL("https://api.anthropic.com"),
    AI_PROTOCOLS.anthropic,
    "sk-ant-test",
    "corr-ant",
  );
  expect(anthropicProbe.pathname).toBe("/v1/models");
  expect(anthropicProbe.headers).toEqual({
    "x-correlation-id": "corr-ant",
    "x-api-key": "sk-ant-test",
    "anthropic-version": "2023-06-01",
  });
});
