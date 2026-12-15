import { Injectable } from "@nestjs/common";
import { z } from "zod";
import {
  AI_PROVIDER_TYPES,
  AI_PROTOCOLS,
  AI_PROVIDER_ERROR_CODES,
  AI_REASONING_EFFORTS,
  type AiProviderModelList,
} from "@lcsp/contracts/shared";
import type {
  AiProviderAdapter,
  AiProviderContext,
} from "../../application/ports/ai-provider-adapter.port.js";
import { AiProviderAdapterError } from "../../application/ports/ai-provider-adapter.error.js";
import { AiProviderHttpClient } from "../http/ai-provider-http.client.js";
// Parse documented metadata only; unknown transport fields cannot become trusted inference options.
const metadataSchema = z.object({
  data: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        owned_by: z.string().max(200).optional(),
        name: z.string().min(1).max(100).optional(),
        context_window: z.number().int().positive().max(2147483647).optional(),
        max_output_tokens: z
          .number()
          .int()
          .positive()
          .max(2147483647)
          .optional(),
        effort: z
          .object({
            supported_levels: z
              .array(z.enum(["low", "high", "max"]))
              .min(1)
              .max(3),
            default_level: z.enum(["low", "high", "max"]).optional(),
          })
          .optional(),
      }),
    )
    .max(1000),
});
const effortMap = {
  low: AI_REASONING_EFFORTS.low,
  high: AI_REASONING_EFFORTS.high,
  max: AI_REASONING_EFFORTS.max,
} as const;
@Injectable()
export class DeepSeekAiProviderAdapter implements AiProviderAdapter {
  readonly providerType = AI_PROVIDER_TYPES.deepSeek;
  constructor(private readonly http: AiProviderHttpClient) {}
  /**
   * Business purpose: Discover official DeepSeek models and their advertised capacities without spending inference tokens.
   * Business rules:
   * - Only an explicitly selected enabled DeepSeek connection at its official endpoint can send a key; no quota/history support is invented.
   * Execution flow: 1. Validate connection identity. 2. Read the fixed official models endpoint. 3. Validate and project safe capability metadata.
   * Failure cases:
   * - Wrong endpoint, missing key or malformed metadata raises a safe adapter error without provider body or credentials.
   * Side effects:
   * - One authenticated management HTTP GET; no inference, persistence, pricing or email.
   */
  async listModels(context: AiProviderContext): Promise<AiProviderModelList> {
    const c = context.connection;
    let url: URL;
    try {
      url = new URL(c.baseUrl);
    } catch {
      throw new AiProviderAdapterError(
        AI_PROVIDER_ERROR_CODES.invalidConnection,
      );
    }
    // Bind management authentication to the same official inference authority; display names never choose destinations.
    if (
      c.providerType !== this.providerType ||
      !c.enabled ||
      !c.apiKey ||
      url.origin !== "https://api.deepseek.com" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !["/anthropic", "/anthropic/"].includes(url.pathname)
    )
      throw new AiProviderAdapterError(
        AI_PROVIDER_ERROR_CODES.invalidConnection,
      );
    const raw = await this.http.requestJson({
      url: "https://api.deepseek.com/models",
      correlationId: context.correlationId,
      headers: { authorization: `Bearer ${c.apiKey}` },
    });
    const parsed = metadataSchema.safeParse(raw);
    if (!parsed.success)
      throw new AiProviderAdapterError(AI_PROVIDER_ERROR_CODES.invalidResponse);
    return {
      checkedAt: new Date().toISOString(),
      models: parsed.data.data.map((m) => ({
        id: m.id,
        owner: m.owned_by ?? null,
        protocols: [AI_PROTOCOLS.anthropic],
        ...(m.name ? { name: m.name } : {}),
        ...(m.context_window ? { contextWindowTokens: m.context_window } : {}),
        ...(m.max_output_tokens
          ? { maxOutputTokens: m.max_output_tokens }
          : {}),
        ...(m.effort
          ? {
              effortLevels: m.effort.supported_levels.map(
                (level) => effortMap[level],
              ),
            }
          : {}),
      })),
    };
  }
}
