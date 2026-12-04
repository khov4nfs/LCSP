import { it, expect } from "@jest/globals";
import { RuntimeModelAllowlistService } from "../billing/application/shared/runtime-model-allowlist.service.js";
import type { AiConfigurationService } from "./ai-configuration.service.js";
it("SERVER mode with no managed configuration never resurrects models from the legacy YAML file", () => {
  const previous = process.env.AI_CONFIGURATION_SOURCE;
  try {
    process.env.AI_CONFIGURATION_SOURCE = "SERVER";
    const service = new RuntimeModelAllowlistService(undefined, undefined, {
      routes: () => null,
    } as AiConfigurationService);
    expect(service.listEntries()).toEqual([]);
  } finally {
    if (previous === undefined) delete process.env.AI_CONFIGURATION_SOURCE;
    else process.env.AI_CONFIGURATION_SOURCE = previous;
  }
});
