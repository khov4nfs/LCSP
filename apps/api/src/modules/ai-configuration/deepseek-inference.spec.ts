import { describe, expect, it } from "@jest/globals";
import {
  AI_PROVIDER_TYPES,
  AI_PROTOCOLS,
  AI_THINKING_MODES,
  AI_REASONING_EFFORTS,
  aiConfigurationWriteSchema,
  type AiConfigurationWrite,
} from "@lcsp/contracts/shared";
import { deepSeekInferenceOptions } from "./deepseek-inference.js";
const config: AiConfigurationWrite = {
  version: 0,
  connections: [
    {
      id: "ds",
      name: "DeepSeek",
      providerType: AI_PROVIDER_TYPES.deepSeek,
      protocol: AI_PROTOCOLS.anthropic,
      baseUrl: "https://api.deepseek.com/anthropic",
      enabled: true,
    },
  ],
  models: [
    {
      id: "flash",
      name: "Flash",
      connectionId: "ds",
      model: "deepseek-flash",
      enabled: true,
      contextWindowTokens: 1048576,
      maxOutputTokens: 4096,
      streaming: true,
    },
  ],
  roles: { default: "flash" },
};
describe("DeepSeek inference authority", () => {
  // The Admin and worker must agree on the last safe turn before compaction.
  it("reserves output space and rejects hidden effort when thinking is disabled", () => {
    const model = {
      ...config.models[0],
      contextWindowTokens: 1000000,
      maxOutputTokens: 384000,
      compactionTriggerTokens: 616000,
    };
    const accepts = (candidate: AiConfigurationWrite["models"][number]) =>
      aiConfigurationWriteSchema.safeParse({ ...config, models: [candidate] })
        .success;
    expect(accepts(model)).toBe(true);
    expect(accepts({ ...model, compactionTriggerTokens: 616001 })).toBe(false);
    expect(
      accepts({
        ...model,
        inference: {
          thinking: AI_THINKING_MODES.disabled,
          effort: AI_REASONING_EFFORTS.default,
          roleEfforts: { root: AI_REASONING_EFFORTS.high },
        },
      }),
    ).toBe(false);
  });
  it("preserves old defaults and translates explicit controls", () => {
    expect(deepSeekInferenceOptions(config.models[0])).toEqual({});
    expect(
      deepSeekInferenceOptions({
        ...config.models[0],
        inference: {
          thinking: AI_THINKING_MODES.enabled,
          effort: AI_REASONING_EFFORTS.low,
        },
      }),
    ).toEqual({
      thinking: { type: "enabled" },
      output_config: { effort: "low" },
    });
    expect(
      deepSeekInferenceOptions(config.models[0], AI_PROVIDER_TYPES.deepSeek),
    ).toEqual({ thinking: { type: "enabled" } });
    expect(aiConfigurationWriteSchema.safeParse(config).success).toBe(true);
  });
  it("does not accept arbitrary vendor options or invalid effort", () => {
    expect(
      aiConfigurationWriteSchema.safeParse({
        ...config,
        models: [
          {
            ...config.models[0],
            inference: {
              thinking: AI_THINKING_MODES.disabled,
              effort: AI_REASONING_EFFORTS.high,
            },
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      aiConfigurationWriteSchema.safeParse({
        ...config,
        models: [
          {
            ...config.models[0],
            inference: { thinking: AI_THINKING_MODES.enabled, effort: "ULTRA" },
          },
        ],
      }).success,
    ).toBe(false);
  });
  it("rejects DeepSeek controls on other providers or protocols", () => {
    expect(
      aiConfigurationWriteSchema.safeParse({
        ...config,
        connections: [
          { ...config.connections[0], providerType: AI_PROVIDER_TYPES.custom },
        ],
        models: [
          {
            ...config.models[0],
            inference: {
              thinking: AI_THINKING_MODES.enabled,
              effort: AI_REASONING_EFFORTS.high,
            },
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      aiConfigurationWriteSchema.safeParse({
        ...config,
        connections: [
          { ...config.connections[0], protocol: AI_PROTOCOLS.openai },
        ],
      }).success,
    ).toBe(false);
  });
});
