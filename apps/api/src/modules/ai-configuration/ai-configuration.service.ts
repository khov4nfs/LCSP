import { deepSeekInferenceOptions } from "./deepseek-inference.js";
import { request } from "node:https";
import { Injectable, type OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { z } from "zod";
import {
  AI_PROTOCOLS,
  AI_PROVIDER_TYPES,
  AI_RUNTIME_PROVIDER,
  aiConfigurationWriteSchema,
  aiConnectionCheckRequestSchema,
  type AiConnectionCheckRequest,
  aiConfigurationViewSchema,
  type AiConfigurationWrite,
  type AiConfigurationView,
  SHARED_ERROR_CODES,
} from "@lcsp/contracts/shared";
import { problemException } from "../../platform/http/filters/error.factory.js";
import {
  AiConfigurationRepository,
  type AiConfigurationRow,
} from "./ai-configuration.repository.js";
import { encryptAiKey, decryptAiKey } from "./ai-configuration-secret.js";
import { resolvePublicAiEndpoint } from "./ai-endpoint.js";
import { probeAiModel } from "./ai-model-probe.js";
const storedSchema = z.strictObject({
  connections: z.array(
    aiConfigurationWriteSchema.shape.connections.element
      .omit({ apiKey: true })
      .extend({ encryptedKey: z.string() }),
  ),
  models: aiConfigurationWriteSchema.shape.models,
  roles: aiConfigurationWriteSchema.shape.roles,
});

/**
 * Business purpose: Build the provider-compatible models-list probe pathname and auth headers for Admin connection checks.
 * Business rules:
 * - Official DeepSeek Anthropic connections (`https://api.deepseek.com/anthropic`) do not expose `/anthropic/v1/models`; they expose `GET https://api.deepseek.com/models` authenticated with a Bearer token.
 * - Standard Anthropic, Google GenAI, and OpenAI-compatible endpoints retain their protocol-specific `/models` paths and authentication headers.
 * - Never reconstructs a new URL or logs credential material; callers apply `pathname` directly to the SSRF-pinned `target.url`.
 * Execution flow:
 * 1. Normalize the validated URL's trailing slash.
 * 2. Detect the official DeepSeek Anthropic origin/path and return `/models` with Bearer authorization; otherwise compute the standard protocol pathname and headers.
 * Failure cases:
 * - Pure deterministic computation over an already SSRF-validated URL; cannot throw.
 * Side effects:
 * - None; pure read-only helper.
 */
export function buildConnectionProbeRequest(
  baseUrl: URL,
  protocol: AiConnectionCheckRequest["protocol"],
  apiKey: string,
  correlationId: string,
): { pathname: string; headers: Record<string, string> } {
  // Why: DeepSeek's Anthropic-compatible endpoint (`https://api.deepseek.com/anthropic`) serves inference at
  // `/anthropic/v1/messages` but exposes its models list at `/models` with Bearer auth, so generic `/anthropic/v1/models` returns 404.
  // How: Match only the exact official DeepSeek origin + `/anthropic` pathname under ANTHROPIC protocol and return `/models` + Bearer header.
  // Invariant: Returns only pathname and headers so `probeConnection` keeps the original SSRF-pinned `target.url` instance intact.
  const path = baseUrl.pathname.replace(/\/$/, "");
  const isDeepSeekAnthropic =
    protocol === AI_PROTOCOLS.anthropic &&
    baseUrl.origin === "https://api.deepseek.com" &&
    path === "/anthropic";

  const headers: Record<string, string> = {
    "x-correlation-id": correlationId,
  };

  if (isDeepSeekAnthropic) {
    headers.authorization = `Bearer ${apiKey}`;
    return { pathname: "/models", headers };
  }

  const pathname =
    protocol === AI_PROTOCOLS.google
      ? path + "/v1beta/models"
      : (path.endsWith("/v1") ? path : path + "/v1") + "/models";
  if (protocol === AI_PROTOCOLS.anthropic) {
    headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = "2023-06-01";
  } else if (protocol === AI_PROTOCOLS.google) {
    headers["x-goog-api-key"] = apiKey;
  } else {
    headers.authorization = `Bearer ${apiKey}`;
  }
  return { pathname, headers };
}

@Injectable()
export class AiConfigurationService implements OnModuleInit {
  private current: AiConfigurationRow | null = null;
  constructor(
    private readonly repository: AiConfigurationRepository,
    private readonly config: ConfigService,
  ) {}
  /**
   * Business purpose: Resolve credentials for explicit provider discovery before the first model is saved.
   * Business rules:
   * - Saved secrets may only be reused for the same enabled connection, vendor and exact endpoint.
   * Execution flow:
   * 1. Refresh authority and locate the saved connection.
   * 2. Use the explicit draft key or decrypt the unchanged saved credential.
   * Failure cases:
   * - Missing or changed credentials reject without forwarding an unrelated saved key.
   * Side effects:
   * - Reads configuration and decrypts one key in server memory; never persists the draft.
   */
  async providerContext(
    input: import("@lcsp/contracts/shared").AiProviderDiscovery,
    correlationId: string,
  ) {
    await this.refresh();
    const saved = this.current
      ? storedSchema
          .parse(this.current.data)
          .connections.find((c) => c.id === input.id)
      : undefined;
    // Vendor identity is part of credential scope even when two vendors use the same SDK protocol.
    const apiKey =
      input.apiKey ??
      (saved?.enabled &&
      saved.baseUrl === input.baseUrl &&
      saved.providerType === input.providerType
        ? decryptAiKey(
            saved.encryptedKey,
            saved.id,
            this.config.get<string>("AI_CONFIGURATION_ENCRYPTION_KEY", ""),
          )
        : undefined);
    if (!apiKey)
      throw problemException(
        SHARED_ERROR_CODES.validationFailed,
        correlationId,
        { status: 422 },
      );
    return { connection: { ...input, apiKey, enabled: true }, correlationId };
  }
  /**
   * Business purpose: Test actual inference for a saved model rather than provider key discovery.
   * Business rules: Only enabled saved models/connections are eligible; unsaved browser configuration and raw secrets are never accepted.
   * Execution flow: 1. Refresh saved authority. 2. Resolve model and decrypted connection. 3. Delegate one bounded probe.
   * Failure cases: Missing/disabled model or connection yields 404; provider failure returns safe probe metadata.
   * Side effects: One provider inference may incur provider charges; no customer wallet changes.
   */
  async checkModel(id: string, correlationId: string) {
    // Always use persisted identity/key so the browser cannot turn this into an arbitrary credentialed proxy.
    await this.refresh();
    const runtime = this.runtime(correlationId);
    const model = runtime.models.find((m) => m.id === id && m.enabled);
    const connection = runtime.connections.find(
      (c) => c.id === model?.connectionId,
    );
    if (!model || !connection)
      throw problemException(SHARED_ERROR_CODES.notFound, correlationId, {
        status: 404,
      });
    return probeAiModel({ connection, model: model.model, correlationId });
  }
  /**
   * Business purpose: Initialize the routing authority before the API serves requests.
   * Business rules:
   * - Invalid persisted settings prevent startup rather than falling back to file configuration.
   * Execution flow: 1. Read persisted configuration through refresh.
   * Failure cases:
   * - Database or validation failure rejects module initialization.
   * Side effects:
   * - Loads encrypted configuration metadata into memory without decrypting keys.
   */
  async onModuleInit() {
    await this.refresh();
  }
  /**
   * Business purpose: Synchronize the API routing authority with the persisted Admin configuration.
   * Business rules:
   * - Existing rows never replace a higher cached version; missing rows clear the cache and malformed state fails closed.
   * Execution flow: 1. Read the row. 2. Validate encrypted storage shape. 3. Replace cached authority.
   * Failure cases:
   * - Storage/validation errors abort the request instead of using a stale model allowlist.
   * Side effects:
   * - Reads one database row and updates process-local configuration metadata.
   */
  async refresh(): Promise<void> {
    // Each request refreshes shared authority so multiple API instances observe saved configuration.
    const row = await this.repository.read();
    // Deleting configuration must revoke the cached authority, not keep serving its previous secrets.
    if (!row) {
      this.current = null;
      return;
    }
    storedSchema.parse(row.data);
    if (!this.current || (row && row.version >= this.current.version))
      this.current = row;
  }
  /**
   * Business purpose: Show Admin settings without ever returning stored API keys.
   * Business rules:
   * - Empty settings expose version zero for first configuration; secrets are represented only by presence.
   * Execution flow: 1. Read validated cached configuration. 2. Strip ciphertext. 3. Return strict public view.
   * Failure cases:
   * - Invalid cached data rejects the read rather than leaking raw database JSON.
   * Side effects:
   * - Pure projection; does not decrypt credentials.
   */
  view(): AiConfigurationView {
    // Public reads never call decryptAiKey, including after a successful update.
    if (!this.current)
      return { version: 0, connections: [], models: [], roles: {} };
    const data = storedSchema.parse(this.current.data);
    return aiConfigurationViewSchema.parse({
      version: this.current.version,
      models: data.models,
      roles: data.roles,
      connections: data.connections.map(({ encryptedKey, ...connection }) => ({
        ...connection,
        hasApiKey: !!encryptedKey,
      })),
    });
  }
  /**
   * Business purpose: Persist Admin-selected model routes and encrypted provider credentials together.
   * Business rules:
   * - Admin authorization is enforced at transport; endpoint/protocol/provider-type changes require key re-entry and stale forms cannot overwrite newer settings.
   * Execution flow: 1. Validate references/endpoints. 2. Preserve or encrypt keys. 3. CAS save. 4. Refresh safe view.
   * Failure cases:
   * - Invalid settings yield 422, stale version 409, missing encryption key 503; no key is echoed.
   * Side effects:
   * - DNS validation and one atomic encrypted configuration write; no inference or wallet mutation.
   */
  async save(
    input: AiConfigurationWrite,
    correlationId: string,
  ): Promise<AiConfigurationView> {
    // Validate again at the application boundary; arbitrary JSON cannot become trusted routing options.
    const parsed = aiConfigurationWriteSchema.safeParse(input);
    if (!parsed.success)
      throw problemException(
        SHARED_ERROR_CODES.validationFailed,
        correlationId,
        { status: 422 },
      );
    if (
      !/^[a-fA-F0-9]{64}$/.test(
        this.config.get<string>("AI_CONFIGURATION_ENCRYPTION_KEY", ""),
      )
    )
      throw problemException(
        SHARED_ERROR_CODES.upstreamUnavailable,
        correlationId,
        { status: 503 },
      );
    const old = this.current ? storedSchema.parse(this.current.data) : null;
    const connections: z.infer<typeof storedSchema>["connections"] = [];
    for (const connection of parsed.data.connections) {
      try {
        await resolvePublicAiEndpoint(connection.baseUrl);
      } catch {
        throw problemException(
          SHARED_ERROR_CODES.validationFailed,
          correlationId,
          { status: 422 },
        );
      }
      const prior = old?.connections.find((c) => c.id === connection.id);
      if (
        !connection.apiKey &&
        (!prior ||
          prior.baseUrl !== connection.baseUrl ||
          prior.protocol !== connection.protocol ||
          // Management adapters may use a different approved host; switching provider requires explicit credential re-entry.
          (prior.providerType ?? AI_PROVIDER_TYPES.custom) !==
            (connection.providerType ?? AI_PROVIDER_TYPES.custom))
      )
        throw problemException(
          SHARED_ERROR_CODES.validationFailed,
          correlationId,
          { status: 422 },
        );
      const { apiKey, ...safe } = connection;
      connections.push({
        ...safe,
        encryptedKey: apiKey
          ? encryptAiKey(
              apiKey,
              connection.id,
              this.config.get<string>("AI_CONFIGURATION_ENCRYPTION_KEY", ""),
            )
          : prior!.encryptedKey,
      });
    }
    if (
      !(await this.repository.save(parsed.data.version, {
        connections,
        models: parsed.data.models,
        roles: parsed.data.roles,
      }))
    )
      throw problemException(SHARED_ERROR_CODES.conflict, correlationId, {
        status: 409,
      });
    await this.refresh();
    return this.view();
  }
  /**
   * Business purpose: Check a saved provider credential without issuing a paid model call.
   * Business rules:
   * - Only enabled connections are tested; DNS must be public and its selected address is pinned for the request.
   * Execution flow: 1. Locate connection. 2. Decrypt key. 3. GET the provider models endpoint. 4. Return status only.
   * Failure cases:
   * - Invalid target or network/auth failure returns a safe unsuccessful check; provider response bodies are discarded.
   * Side effects:
   * - Sends one read-only HTTPS request with a ten-second timeout; no inference, wallet change or key logging.
   */
  async checkConnection(
    id: string,
    correlationId: string,
  ): Promise<{ connected: boolean; status: number | null }> {
    const connection = this.runtime(correlationId).connections.find(
      (c) => c.id === id,
    );
    if (!connection)
      throw problemException(SHARED_ERROR_CODES.notFound, correlationId, {
        status: 404,
      });
    return this.probeConnection(connection, correlationId);
  }
  /**
   * Business purpose: Verify an Admin's draft provider connection before saving or activating it.
   * Business rules:
   * - Reuse a stored key only for the unchanged connection id, endpoint and protocol; otherwise require an explicit draft key.
   * Execution flow: 1. Validate the narrow input. 2. Resolve only the matching credential. 3. Run the public HTTPS models check.
   * Failure cases:
   * - Invalid fields or missing credentials reject with 422; provider/network failures return safe status only.
   * Side effects:
   * - One credentialed models-list request; no database write, inference or runtime configuration change.
   */
  async checkConnectionDraft(
    input: AiConnectionCheckRequest,
    correlationId: string,
  ) {
    const parsed = aiConnectionCheckRequestSchema.safeParse(input);
    if (!parsed.success)
      throw problemException(
        SHARED_ERROR_CODES.validationFailed,
        correlationId,
        { status: 422 },
      );
    const draft = parsed.data;
    const stored = this.current
      ? storedSchema
          .parse(this.current.data)
          .connections.find((c) => c.id === draft.id)
      : undefined;
    // Never forward an existing secret to a changed destination merely because the browser supplied its old id.
    const apiKey =
      draft.apiKey ??
      (stored &&
      stored.baseUrl === draft.baseUrl &&
      stored.protocol === draft.protocol
        ? decryptAiKey(
            stored.encryptedKey,
            stored.id,
            this.config.get<string>("AI_CONFIGURATION_ENCRYPTION_KEY", ""),
          )
        : undefined);
    if (!apiKey)
      throw problemException(
        SHARED_ERROR_CODES.validationFailed,
        correlationId,
        { status: 422 },
      );
    return this.probeConnection({ ...draft, apiKey }, correlationId);
  }
  /**
   * Business purpose: Check provider authentication consistently for saved and draft connections.
   * Business rules:
   * - Only public HTTPS targets are accepted; pin DNS and never follow redirects with credentials.
   * Execution flow: 1. Resolve the endpoint. 2. GET its native models endpoint. 3. Discard the body and return status.
   * Failure cases:
   * - DNS, TLS, timeout and authentication errors produce a safe unsuccessful result.
   * Side effects:
   * - One bounded external read; no inference, persistence or secret logging.
   */
  private async probeConnection(
    connection: {
      baseUrl: string;
      protocol: AiConnectionCheckRequest["protocol"];
      apiKey: string;
    },
    correlationId: string,
  ): Promise<{ connected: boolean; status: number | null }> {
    // Both UI paths share the same SSRF and credential forwarding boundary.
    try {
      const target = await resolvePublicAiEndpoint(connection.baseUrl);
      const { pathname, headers } = buildConnectionProbeRequest(
        target.url,
        connection.protocol,
        connection.apiKey,
        correlationId,
      );
      target.url.pathname = pathname;
      // The lookup callback pins the checked public address; redirects are never followed with credentials.
      return await new Promise((resolve) => {
        const req = request(
          target.url,
          {
            method: "GET",
            headers,
            lookup: (_hostname, _options, callback) =>
              callback(null, [
                { address: target.address, family: target.family },
              ]),
          },
          (res) => {
            const status = res.statusCode ?? 0;
            res.destroy();
            resolve({ connected: status >= 200 && status < 300, status });
          },
        );
        req.setTimeout(10000, () => req.destroy());
        req.on("error", () => resolve({ connected: false, status: null }));
        req.end();
      });
    } catch {
      return { connected: false, status: null };
    }
  }
  /**
   * Business purpose: Derive the model allowlist from the same Admin configuration used by workers.
   * Business rules:
   * - Once configured, disabled models/connections are excluded; missing defaults fail closed.
   * Execution flow: 1. Read safe view. 2. Build enabled native route entries. 3. Map agent roles.
   * Failure cases:
   * - Unconfigured state returns null for the explicit legacy bootstrap path only.
   * Side effects:
   * - Pure projection of model limits and per-role inference preferences without API keys.
   */
  routes() {
    // Preserve route ids and exact model spelling; pricing and dispatch share these identities.
    if (!this.current) return null;
    const view = this.view();
    const routes: Record<
      string,
      {
        provider: string;
        protocol: string;
        model: string;
        options: Record<string, unknown>;
      }
    > = {};
    for (const model of view.models) {
      const connection = view.connections.find(
        (c) => c.id === model.connectionId,
      );
      if (!model.enabled || !connection?.enabled) continue;
      const provider = AI_RUNTIME_PROVIDER[connection.protocol];
      routes[model.id] = {
        provider,
        protocol: provider,
        model: model.model,
        options: {
          context_window_tokens: model.contextWindowTokens,
          max_output_tokens: model.maxOutputTokens,
          streaming: model.streaming,
          // Worker-only options stay out of provider probes and keep one identity for billing.
          ...(model.compactionTriggerTokens !== undefined && {
            compaction_trigger_tokens: model.compactionTriggerTokens,
          }),
          ...(model.inference?.roleEfforts && {
            role_efforts: Object.fromEntries(Object.entries(model.inference.roleEfforts)
              .map(([role, effort]) => [role, effort.toLowerCase()])),
          }),
          // Shared validation confines these transport options to official DeepSeek Anthropic connections.
          ...deepSeekInferenceOptions(model, connection.providerType),
        },
      };
    }
    return { version: 1, routes, roles: view.roles };
  }
  /**
   * Business purpose: Supply trusted workers the active model settings and their provider keys.
   * Business rules:
   * - Only the internal guarded endpoint may call this; no YAML/env fallback after configuration.
   * Execution flow: 1. Require configuration. 2. Decrypt enabled connection keys. 3. Return one versioned runtime bundle.
   * Failure cases:
   * - Unconfigured, invalid master key or damaged ciphertext fails without exposing secret details.
   * Side effects:
   * - Decrypts keys in memory for authenticated worker transport; never persists plaintext.
   */
  runtime(correlationId: string) {
    // Runtime responses are excluded from HTTP tracing and must never pass through a browser BFF.
    if (!this.current)
      throw problemException(
        SHARED_ERROR_CODES.upstreamUnavailable,
        correlationId,
        { status: 503 },
      );
    const data = storedSchema.parse(this.current.data);
    try {
      return {
        version: this.current.version,
        routes: this.routes(),
        models: data.models,
        connections: data.connections
          .filter((c) => c.enabled)
          .map(({ encryptedKey, ...c }) => ({
            ...c,
            apiKey: decryptAiKey(
              encryptedKey,
              c.id,
              this.config.get<string>("AI_CONFIGURATION_ENCRYPTION_KEY", ""),
            ),
          })),
      };
    } catch {
      throw problemException(
        SHARED_ERROR_CODES.upstreamUnavailable,
        correlationId,
        { status: 503 },
      );
    }
  }
}
