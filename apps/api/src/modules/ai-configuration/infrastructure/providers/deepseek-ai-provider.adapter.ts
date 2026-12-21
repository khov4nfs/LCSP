import { Injectable } from "@nestjs/common";
import { z } from "zod";
import {
  AI_PROVIDER_TYPES,
  AI_PROTOCOLS,
  AI_PROVIDER_ACCOUNT_STATES,
  AI_PROVIDER_ERROR_CODES,
  AI_PROVIDER_QUOTA_UNITS,
  AI_REASONING_EFFORTS,
  type AiProviderAccount,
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
// Why: DeepSeek exposes prepaid account availability and currency balances on GET /user/balance.
// How: Strictly validate only documented balance fields so unexpected upstream fields are discarded.
// Invariants: Never trusts arbitrary strings or fabricates total/used percentages from balance-only payloads.
const balanceAmountSchema = z
  .string()
  .regex(/^-?\d+(?:\.\d{1,6})?$/)
  .max(32);
const balanceSchema = z.object({
  is_available: z.boolean(),
  balance_infos: z
    .array(
      z.object({
        currency: z.string().min(1).max(16),
        total_balance: balanceAmountSchema,
        granted_balance: balanceAmountSchema.optional(),
        topped_up_balance: balanceAmountSchema.optional(),
      }),
    )
    .max(10),
});
const effortMap = {
  low: AI_REASONING_EFFORTS.low,
  high: AI_REASONING_EFFORTS.high,
  max: AI_REASONING_EFFORTS.max,
} as const;
const balanceCurrencyUnitMap = {
  USD: AI_PROVIDER_QUOTA_UNITS.currencyUsd,
  CNY: AI_PROVIDER_QUOTA_UNITS.currencyCny,
} as const;
@Injectable()
export class DeepSeekAiProviderAdapter implements AiProviderAdapter {
  readonly providerType = AI_PROVIDER_TYPES.deepSeek;
  constructor(private readonly http: AiProviderHttpClient) {}
  /**
   * Business purpose: Discover official DeepSeek models and their advertised capacities without spending inference tokens.
   * Business rules:
   * - Only an explicitly selected enabled DeepSeek connection at its official endpoint can send a key; request history remains unsupported.
   * Execution flow: 1. Validate connection identity. 2. Read the fixed official models endpoint. 3. Validate and project safe capability metadata.
   * Failure cases:
   * - Wrong endpoint, missing key or malformed metadata raises a safe adapter error without provider body or credentials.
   * Side effects:
   * - One authenticated management HTTP GET; no inference, persistence, pricing or email.
   */
  async listModels(context: AiProviderContext): Promise<AiProviderModelList> {
    const apiKey = this.assertConnection(context);
    const raw = await this.http.requestJson({
      url: "https://api.deepseek.com/models",
      correlationId: context.correlationId,
      headers: { authorization: `Bearer ${apiKey}` },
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
  /**
   * Business purpose: Read the official DeepSeek prepaid account availability and currency balance for Admin monitoring.
   * Business rules:
   * - Only an explicitly selected enabled DeepSeek connection at its official endpoint may send its API key to `https://api.deepseek.com/user/balance`.
   * - Prefer USD when multiple currency ledgers exist; fall back to CNY. Never fabricate `total`, `used`, or `usedPercent` from a balance-only API.
   * - Clamp negative overdrawn balances to `"0.00"` while reflecting `is_available: false` as `INACTIVE`.
   * Execution flow:
   * 1. Validate connection identity and credential via `assertConnection`.
   * 2. Fetch `https://api.deepseek.com/user/balance` with Bearer authentication.
   * 3. Parse the strict balance schema, reject credential echoes, and project `AiProviderAccount`.
   * Failure cases:
   * - Invalid connection rejects before network dispatch; malformed payloads or echoed credentials raise `AI_PROVIDER_INVALID_RESPONSE`.
   * Side effects:
   * - One read-only authenticated HTTP GET; no inference tokens spent, no wallet/pricing mutation, and no persistence.
   */
  async checkAccount(context: AiProviderContext): Promise<AiProviderAccount> {
    const apiKey = this.assertConnection(context);
    // Why: DeepSeek exposes account balance at the root /user/balance path with Bearer auth,
    // even when inference runs through the Anthropic-compatible /anthropic subpath.
    // How: Send a read-only GET to the fixed official host and project only validated balance metadata.
    // Invariants: Credentials are never dispatched to non-official hosts and never echoed back to callers.
    const raw = await this.http.requestJson({
      url: "https://api.deepseek.com/user/balance",
      correlationId: context.correlationId,
      headers: { authorization: `Bearer ${apiKey}` },
    });
    const parsed = balanceSchema.safeParse(raw);
    if (!parsed.success || JSON.stringify(parsed.data).includes(apiKey)) {
      throw new AiProviderAdapterError(AI_PROVIDER_ERROR_CODES.invalidResponse);
    }
    const primary =
      parsed.data.balance_infos.find((b) => b.currency === "USD") ??
      parsed.data.balance_infos.find((b) => b.currency === "CNY") ??
      null;
    const unit =
      primary?.currency === "USD"
        ? balanceCurrencyUnitMap.USD
        : primary?.currency === "CNY"
          ? balanceCurrencyUnitMap.CNY
          : null;
    const remaining =
      primary && unit
        ? primary.total_balance.startsWith("-")
          ? "0.00"
          : primary.total_balance
        : null;
    return {
      checkedAt: new Date().toISOString(),
      state: parsed.data.is_available
        ? AI_PROVIDER_ACCOUNT_STATES.active
        : AI_PROVIDER_ACCOUNT_STATES.inactive,
      tier: null,
      expiresAt: null,
      unlimited: false,
      requestsPerMinute: null,
      quota:
        unit && remaining !== null
          ? {
              unit,
              total: null,
              used: null,
              remaining,
              usedPercent: null,
            }
          : null,
    };
  }
  /**
   * Business purpose: Ensure saved credentials are only dispatched to the official DeepSeek API authority.
   * Business rules:
   * - Connection must be enabled, explicitly typed as `DEEPSEEK`, carry an API key, and target `https://api.deepseek.com/anthropic` with no credentials/query/hash in the URL.
   * Execution flow:
   * 1. Parse `baseUrl`.
   * 2. Verify provider type, enabled flag, API key presence, exact origin, and official subpath.
   * Failure cases:
   * - Any mismatch throws `AI_PROVIDER_INVALID_CONNECTION` before any HTTP request is made.
   * Side effects:
   * - Pure validation; no network, logging, or persistence.
   */
  private assertConnection(context: AiProviderContext): string {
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
    return c.apiKey;
  }
}
