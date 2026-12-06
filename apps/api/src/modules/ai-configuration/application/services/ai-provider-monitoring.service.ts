import { Injectable, Logger } from "@nestjs/common";
import { scryptSync, randomUUID } from "node:crypto";
import {
  AI_PROVIDER_ERROR_CODES,
  aiProviderMonitoringViewSchema,
  type AiProviderMonitoringWrite,
} from "@lcsp/contracts/shared";
import { AiConfigurationService } from "../../ai-configuration.service.js";
import { AiProviderAdapterRegistry } from "./ai-provider-adapter-registry.js";
import { AiProviderMonitoringRepository } from "../../infrastructure/persistence/ai-provider-monitoring.repository.js";
import { AiProviderAdapterError } from "../ports/ai-provider-adapter.error.js";
import type { AiProviderContext } from "../ports/ai-provider-adapter.port.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";
import { SHARED_ERROR_CODES } from "@lcsp/contracts/shared";

@Injectable()
export class AiProviderMonitoringService {
  private running = false;
  private readonly logger = new Logger(AiProviderMonitoringService.name);
  constructor(
    private readonly configuration: AiConfigurationService,
    private readonly registry: AiProviderAdapterRegistry,
    private readonly repository: AiProviderMonitoringRepository,
  ) {}
  /**
   * Business purpose: Show current monitoring settings and the last successful quota evidence.
   * Business rules:
   * - Saved connection identity must still exist; rotated credentials never display a previous key's account snapshot.
   * Execution flow:
   * 1. Refresh authority, resolve the connection and read its dedicated state.
   * 2. Clear stale-generation data from the public projection without modifying runtime authority.
   * Failure cases:
   * - Missing connections or corrupt state reject through the standard problem boundary.
   * Side effects:
   * - Database reads and in-memory credential hashing only; no provider requests.
   */
  async view(id: string, correlationId: string) {
    await this.configuration.refresh();
    const context = this.context(id, correlationId);
    const state = await this.repository.read(id);
    const same = state.generation === providerGeneration(context);
    const alertDelivery =
      same && state.alertId
        ? await this.repository.delivery(id, state.alertId)
        : null;
    // Project only public fields: lease tokens and credential fingerprints never enter Admin responses.
    return aiProviderMonitoringViewSchema.parse({
      alertDelivery,
      version: state.version,
      settings: state.settings,
      lastCheckedAt: same ? state.lastCheckedAt : null,
      lastSuccessfulAt: same ? state.lastSuccessfulAt : null,
      lastError: same ? state.lastError : null,
      account: same ? state.account : null,
      nextCheckAt: state.nextCheckAt,
      alertQueuedAt: same ? state.alertQueuedAt : null,
    });
  }
  /**
   * Business purpose: Save an Admin's opt-in monitoring and quota email policy independently of model routing.
   * Business rules:
   * - Enabled policies require a supported account adapter; settings updates use their own version and invalidate active leases.
   * Execution flow:
   * 1. Refresh saved authority and validate adapter support.
   * 2. Compare settings version, save changes and re-arm only changed alert policies.
   * Failure cases:
   * - Unsupported providers or stale settings reject without changing any runtime model version.
   * Side effects:
   * - Updates one monitoring record; never sends email or calls the provider immediately.
   */
  async save(
    id: string,
    input: AiProviderMonitoringWrite,
    correlationId: string,
  ) {
    await this.configuration.refresh();
    const context = this.context(id, correlationId);
    if (
      input.settings.enabled &&
      !this.registry.capabilities(context.connection.providerType).checkAccount
    )
      throw problemException(
        AI_PROVIDER_ERROR_CODES.unsupported,
        correlationId,
        { status: 422 },
      );
    const next = await this.repository.change(
      id,
      this.configuration.view().version,
      (state) => {
        if (state.version !== input.version) return null;
        const unchanged =
          JSON.stringify(state.settings) === JSON.stringify(input.settings);
        return {
          ...state,
          version: state.version + 1,
          settings: input.settings,
          lease: null,
          leaseUntil: null,
          nextCheckAt: null,
          ...(!unchanged
            ? { alerted: false, alertId: null, alertQueuedAt: null }
            : {}),
        };
      },
    );
    if (!next)
      throw problemException(SHARED_ERROR_CODES.conflict, correlationId, {
        status: 409,
      });
    return this.view(id, correlationId);
  }
  /**
   * Business purpose: Sample opted-in provider accounts once per minute without overlapping work.
   * Business rules:
   * - One process latch and durable per-connection leases prevent concurrent polls; disabled or unsupported accounts are skipped.
   * Execution flow:
   * 1. Refresh runtime credentials and enumerate enabled supported connections.
   * 2. Poll each independently while preserving failure isolation.
   * Failure cases:
   * - Missing runtime configuration performs no work; one failed account does not stop other connections.
   * Side effects:
   * - Bounded provider metadata reads, monitoring snapshots and optional durable alert enqueueing.
   */
  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.configuration.refresh();
      if (!this.configuration.view().version) return;
      const runtime = this.configuration.runtime("provider-monitoring");
      for (const connection of runtime.connections) {
        if (!this.registry.capabilities(connection.providerType).checkAccount)
          continue;
        try {
          await this.poll(
            {
              connection,
              correlationId: `provider-monitoring:${randomUUID()}`,
            },
            runtime.version,
          );
        } catch {
          this.logger.warn("AI_PROVIDER_MONITORING_CONNECTION_FAILED");
        }
      }
    } finally {
      this.running = false;
    }
  }
  /**
   * Business purpose: Commit one fresh account snapshot and a single alert per threshold crossing.
   * Business rules:
   * - DB lease ownership, unchanged settings and unchanged configuration version fence every result; missing quota never triggers an alert.
   * Execution flow:
   * 1. Claim the due connection lease and call the provider outside the transaction.
   * 2. Accept the result only for the current generation, re-arm below threshold and enqueue one crossing alert atomically.
   * Failure cases:
   * - Provider failures retain old successful evidence with an error and bounded backoff; stale/crashed leases cannot publish results.
   * Side effects:
   * - One provider read and dedicated monitoring/outbox writes; no model calls or wallet changes.
   */
  async poll(context: AiProviderContext, configurationVersion: number) {
    const id = context.connection.id;
    const now = new Date();
    const lease = randomUUID();
    const generation = providerGeneration(context);
    const claimed = await this.repository.change(
      id,
      configurationVersion,
      (state) => {
        if (
          !state.settings.enabled ||
          (state.leaseUntil && Date.parse(state.leaseUntil) > now.getTime()) ||
          (state.nextCheckAt && Date.parse(state.nextCheckAt) > now.getTime())
        )
          return null;
        const rotated = state.generation !== generation;
        return {
          ...state,
          lease,
          leaseUntil: new Date(now.getTime() + 60_000).toISOString(),
          generation,
          ...(rotated
            ? {
                account: null,
                lastSuccessfulAt: null,
                lastError: null,
                alerted: false,
                alertId: null,
                alertQueuedAt: null,
              }
            : {}),
        };
      },
    );
    if (!claimed) return;
    const adapter = this.registry.resolve(context.connection.providerType);
    try {
      if (!adapter?.checkAccount)
        throw new AiProviderAdapterError(AI_PROVIDER_ERROR_CODES.unsupported);
      const account = await adapter.checkAccount(context);
      const checkedAt = new Date().toISOString();
      const alertId = randomUUID();
      const percent = account.quota?.usedPercent;
      await this.repository.change(
        id,
        configurationVersion,
        (state) => {
          if (
            state.lease !== lease ||
            state.generation !== generation ||
            !state.settings.enabled
          )
            return null;
          const over =
            percent !== null &&
            percent !== undefined &&
            percent >= state.settings.thresholdPercent;
          const alert = over && state.settings.emailEnabled && !state.alerted;
          return {
            ...state,
            lease: null,
            leaseUntil: null,
            lastCheckedAt: checkedAt,
            lastSuccessfulAt: checkedAt,
            lastError: null,
            account,
            nextCheckAt: new Date(Date.now() + 60_000).toISOString(),
            alerted:
              percent === null || percent === undefined
                ? state.alerted
                : over && (state.alerted || alert),
            ...(alert ? { alertId, alertQueuedAt: checkedAt } : {}),
          };
        },
        {
          id: alertId,
          payload: {
            connectionId: id,
            connectionName:
              this.configuration.view().connections.find((c) => c.id === id)
                ?.name ?? id,
            generation,
            recipient: claimed.settings.recipient,
            configurationVersion,
            checkedAt,
            usedPercent: percent ?? null,
            remaining: account.quota?.remaining ?? null,
            total: account.quota?.total ?? null,
            expiresAt: account.expiresAt,
          },
        },
      );
    } catch (error) {
      const code =
        error instanceof AiProviderAdapterError
          ? error.code
          : AI_PROVIDER_ERROR_CODES.unavailable;
      const delay =
        error instanceof AiProviderAdapterError
          ? Math.max(60, error.retryAfterSeconds ?? 60)
          : 60;
      await this.repository.change(id, configurationVersion, (state) =>
        state.lease !== lease
          ? null
          : {
              ...state,
              lease: null,
              leaseUntil: null,
              lastCheckedAt: new Date().toISOString(),
              lastError: code,
              nextCheckAt: new Date(Date.now() + delay * 1000).toISOString(),
            },
      );
    }
  }
  /**
   * Business purpose: Resolve only a saved enabled connection for monitoring.
   * Business rules:
   * - Missing and disabled connections cannot expose quota or reuse keys.
   * Execution flow:
   * 1. Locate the connection in the validated runtime bundle.
   * Failure cases:
   * - An absent saved connection rejects with a standard 404 problem and cannot reuse a credential.
   * Side effects:
   * - Decrypts credentials in memory only.
   */
  private context(id: string, correlationId: string): AiProviderContext {
    const connection = this.configuration
      .runtime(correlationId)
      .connections.find((c) => c.id === id);
    if (!connection)
      throw problemException(SHARED_ERROR_CODES.notFound, correlationId, {
        status: 404,
      });
    return { connection, correlationId };
  }
}
/**
 * Business purpose: Scope monitoring evidence and alert cycles to the exact saved credential generation.
 * Business rules:
 * - The fingerprint is server-private and never grants access or substitutes for a credential.
 * Execution flow:
 * 1. Derive a slow credential fingerprint using scrypt with a versioned vendor/endpoint salt.
 * Failure cases:
 * - Malformed credentials cannot produce a fingerprint; existing generation mismatches discard stale evidence.
 * Side effects:
 * - In-memory key derivation with bounded CPU/memory cost; no secret is persisted or returned.
 */
export function providerGeneration(context: AiProviderContext) {
  // Slow derivation protects persisted fingerprints from cheap guessing while remaining
  // deterministic across processes; the versioned scope prevents cross-endpoint reuse.
  const salt = JSON.stringify([
    "lcsp-provider-generation-v1",
    context.connection.providerType,
    context.connection.baseUrl,
  ]);
  return scryptSync(context.connection.apiKey ?? "", salt, 32).toString("hex");
}
