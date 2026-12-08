import { Injectable } from "@nestjs/common";
import {
  AI_PROTOCOLS,
  AI_PROVIDER_TYPES,
  AI_PROVIDER_ACCOUNT_STATES,
  AI_PROVIDER_QUOTA_UNITS,
  AI_PROVIDER_REQUEST_STATES,
  AI_PROVIDER_ERROR_CODES,
  type AiProviderAccount,
  type AiProviderModelList,
  type AiProviderRequestPage,
} from "@lcsp/contracts/shared";
import { z } from "zod";
import type {
  AiProviderAdapter,
  AiProviderContext,
} from "../../application/ports/ai-provider-adapter.port.js";
import { AiProviderAdapterError } from "../../application/ports/ai-provider-adapter.error.js";
import { AiProviderHttpClient } from "../http/ai-provider-http.client.js";
import {
  teamSocloModelsSchema,
  teamSocloAccountSchema,
  teamSocloHistorySchema,
} from "../schemas/teamsoclo-provider.schema.js";

@Injectable()
export class TeamSocloAiProviderAdapter implements AiProviderAdapter {
  readonly providerType = AI_PROVIDER_TYPES.teamSoclo;
  constructor(private readonly http: AiProviderHttpClient) {}
  /**
   * Business purpose: Discover the exact model identities advertised by TeamSocLo.
   * Business rules:
   * - Only an explicitly selected enabled TeamSocLo connection can send its credential; aliases are preserved and no limits/prices inferred.
   * Execution flow: 1. Validate the connection. 2. Fetch the fixed models endpoint. 3. Parse and project safe model metadata.
   * Failure cases:
   * - Invalid connection, unsuccessful response or invalid model metadata rejects without exposing provider content or keys.
   * Side effects:
   * - One read-only model-list HTTP request; no inference or configuration mutation.
   */
  async listModels(context: AiProviderContext): Promise<AiProviderModelList> {
    const apiKey = this.assertConnection(context);
    const raw = await this.http.requestJson({
      url: "https://gpt.teamsoclo.site/v1/models",
      correlationId: context.correlationId,
      headers: { authorization: `Bearer ${apiKey}` },
    });
    const data = this.parse(teamSocloModelsSchema, raw, context);
    if (!data.success)
      throw new AiProviderAdapterError(AI_PROVIDER_ERROR_CODES.invalidResponse);
    return {
      checkedAt: new Date().toISOString(),
      models: data.data.map((model) => ({
        id: model.id,
        owner: model.owned_by ?? null,
        protocols: (model.supported_endpoint_types ?? []).flatMap((protocol) =>
          protocol === "anthropic"
            ? [AI_PROTOCOLS.anthropic]
            : protocol === "openai"
              ? [AI_PROTOCOLS.openai]
              : [],
        ),
      })),
    };
  }
  /**
   * Business purpose: Read the provider account state and quota in the provider's own token-credit units.
   * Business rules:
   * - Missing quota stays unknown; invalid counts and contradictory totals must not generate false exhaustion alerts. A one-token counter discrepancy is tolerated without rewriting provider values; larger discrepancies reject. No monetary rate is inferred.
   * Execution flow: 1. Validate connection and fetch account. 2. Parse state and expiry. 3. Preserve explicit counts and calculate percentage only from valid totals.
   * Failure cases:
   * - Invalid data rejects; not-found keys return NOT_FOUND rather than an active zero-balance account.
   * Side effects:
   * - One account-check request; no wallet, pricing, key rotation, email or persistence effects.
   */
  async checkAccount(context: AiProviderContext): Promise<AiProviderAccount> {
    const data = this.parse(
      teamSocloAccountSchema,
      await this.check(context, 1),
      context,
    );
    const expiresAt =
      data.expired_time != null && data.expired_time > 0
        ? new Date(data.expired_time * 1000).toISOString()
        : null;
    const state = !data.found
      ? AI_PROVIDER_ACCOUNT_STATES.notFound
      : data.state === "expired" ||
          (data.state === "active" &&
            expiresAt !== null &&
            Date.parse(expiresAt) <= Date.now())
        ? AI_PROVIDER_ACCOUNT_STATES.expired
        : data.state === "active"
          ? AI_PROVIDER_ACCOUNT_STATES.active
          : data.state === "disabled" || data.state === "inactive"
            ? AI_PROVIDER_ACCOUNT_STATES.inactive
            : AI_PROVIDER_ACCOUNT_STATES.unknown;
    const {
      tokens_total: total,
      tokens_used: used,
      tokens_left: remaining,
    } = data;
    // Provider counters were observed one token apart. Bound tolerance to one token
    // and preserve original values; this metadata check never computes wallet charges.
    if (
      total != null &&
      used != null &&
      remaining != null &&
      (BigInt(used) + BigInt(remaining) - BigInt(total) > 1n ||
        BigInt(total) - BigInt(used) - BigInt(remaining) > 1n)
    )
      throw new AiProviderAdapterError(AI_PROVIDER_ERROR_CODES.invalidResponse);
    const quota =
      !data.found || (total == null && used == null && remaining == null)
        ? null
        : {
            unit: AI_PROVIDER_QUOTA_UNITS.providerTokenCredits,
            total: total?.toString() ?? null,
            used: used?.toString() ?? null,
            remaining: remaining?.toString() ?? null,
            usedPercent:
              total != null &&
              total > 0 &&
              used != null &&
              data.unlimited !== true
                ? Number((BigInt(used) * 10000n) / BigInt(total)) / 100
                : null,
          };
    return {
      checkedAt: new Date().toISOString(),
      state,
      tier: data.tier ?? null,
      expiresAt,
      unlimited: data.unlimited ?? null,
      requestsPerMinute: data.rpm ?? null,
      quota,
    };
  }
  /**
   * Business purpose: Read one provider request-history page without attributing it to an LCSP customer or case.
   * Business rules:
   * - Preserve explicit request IDs and usage only; provider quota is not a customer charge and successful HTTP is not a zero-token inference.
   * Execution flow: 1. Validate page/connection. 2. Fetch that page. 3. Project bounded metadata while dropping raw provider errors and arbitrary fields.
   * Failure cases:
   * - Invalid page, unknown key, page mismatch or malformed history rejects with a safe code.
   * Side effects:
   * - One account/history request; does not settle, link an invocation, or persist provider content.
   */
  async listRequests(
    context: AiProviderContext,
    page: number,
  ): Promise<AiProviderRequestPage> {
    const raw = await this.check(context, page);
    const account = this.parse(teamSocloAccountSchema, raw, context);
    if (!account.found)
      throw new AiProviderAdapterError(
        AI_PROVIDER_ERROR_CODES.authenticationFailed,
      );
    const data = this.parse(teamSocloHistorySchema, raw, context);
    if (data.page !== page)
      throw new AiProviderAdapterError(AI_PROVIDER_ERROR_CODES.invalidResponse);
    return {
      checkedAt: new Date().toISOString(),
      page: data.page,
      total: data.logs_total ?? null,
      requests: data.logs.map((row) => ({
        requestId: row.request_id ?? null,
        model: row.model ?? null,
        occurredAt:
          row.time != null && row.time > 0
            ? new Date(row.time * 1000).toISOString()
            : null,
        inputTokens: row.input?.toString() ?? null,
        cachedInputTokens: row.cache?.toString() ?? null,
        cacheWriteTokens: row.cache_write?.toString() ?? null,
        outputTokens: row.output?.toString() ?? null,
        durationMs: row.ms ?? null,
        state:
          row.ok === true
            ? AI_PROVIDER_REQUEST_STATES.succeeded
            : row.ok === false
              ? AI_PROVIDER_REQUEST_STATES.failed
              : AI_PROVIDER_REQUEST_STATES.unknown,
        providerQuotaUnits: row.quota?.toString() ?? null,
      })),
    };
  }
  /**
   * Business purpose: Reuse TeamSocLo's documented account endpoint for account and history reads.
   * Business rules:
   * - Pages must be bounded positive integers and the destination is fixed independently of user-entered URLs.
   * Execution flow: 1. Validate saved connection/page. 2. Send only key and page to the approved account host.
   * Failure cases:
   * - Invalid page or connection fails before credential dispatch; HTTP failures remain classified by the client.
   * Side effects:
   * - One management POST with the key in memory; no model request or automatic retry.
   */
  private async check(
    context: AiProviderContext,
    page: number,
  ): Promise<unknown> {
    const apiKey = this.assertConnection(context);
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000000)
      throw new AiProviderAdapterError(
        AI_PROVIDER_ERROR_CODES.invalidConnection,
      );
    return this.http.requestJson({
      url: "https://redeem.teamsoclo.site/api/check",
      correlationId: context.correlationId,
      body: { key: apiKey, page },
    });
  }
  /**
   * Business purpose: Prevent another provider's saved credential from being sent to TeamSocLo management APIs.
   * Business rules:
   * - Provider type must be explicit, enabled and bound to the exact HTTPS model host with no credential-bearing URL or custom path/port.
   * Execution flow: 1. Parse connection. 2. Verify provider identity, endpoint and usable key.
   * Failure cases:
   * - Any mismatch throws a bounded invalid-connection classification before HTTP.
   * Side effects:
   * - Pure validation; no DNS, network or persistence.
   */
  private assertConnection({ connection }: AiProviderContext): string {
    let url: URL;
    try {
      url = new URL(connection.baseUrl);
    } catch {
      throw new AiProviderAdapterError(
        AI_PROVIDER_ERROR_CODES.invalidConnection,
      );
    }
    if (
      connection.providerType !== this.providerType ||
      !connection.enabled ||
      !connection.apiKey?.trim() ||
      connection.apiKey.length < 8 ||
      url.protocol !== "https:" ||
      url.hostname !== "gpt.teamsoclo.site" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.port && url.port !== "443") ||
      !["/", "/v1", "/v1/"].includes(url.pathname)
    )
      throw new AiProviderAdapterError(
        AI_PROVIDER_ERROR_CODES.invalidConnection,
      );
    return connection.apiKey;
  }
  /**
   * Business purpose: Accept only reviewed provider fields and prevent credentials echoed in those fields from reaching callers.
   * Business rules:
   * - Unknown response fields are discarded by schemas; an echoed key in the accepted projection invalidates the response.
   * Execution flow: 1. Parse the bounded wire shape. 2. Reject credential echo. 3. Return typed provider metadata.
   * Failure cases:
   * - Validation failures never propagate Zod issues containing provider values or raw payloads.
   * Side effects:
   * - Pure response projection; no logging or persistence.
   */
  private parse<T>(
    schema: z.ZodType<T>,
    raw: unknown,
    context: AiProviderContext,
  ): T {
    const result = schema.safeParse(raw);
    if (
      !result.success ||
      !context.connection.apiKey ||
      JSON.stringify(result.data).includes(context.connection.apiKey)
    )
      throw new AiProviderAdapterError(AI_PROVIDER_ERROR_CODES.invalidResponse);
    return result.data;
  }
}
