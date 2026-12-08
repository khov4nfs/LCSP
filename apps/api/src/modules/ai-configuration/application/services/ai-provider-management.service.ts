import { Injectable } from "@nestjs/common";
import {
  AI_PROVIDER_ERROR_CODES,
  type AiProviderDiscovery,
} from "@lcsp/contracts/shared";
import { AiConfigurationService } from "../../ai-configuration.service.js";
import { AiProviderAdapterRegistry } from "./ai-provider-adapter-registry.js";
import { AiProviderAdapterError } from "../ports/ai-provider-adapter.error.js";
import { problemException } from "../../../../platform/http/filters/error.factory.js";

@Injectable()
export class AiProviderManagementService {
  constructor(
    private readonly configuration: AiConfigurationService,
    private readonly registry: AiProviderAdapterRegistry,
  ) {}
  /**
   * Business purpose: Discover models using an explicitly selected vendor adapter before saving a complete runtime configuration.
   * Business rules:
   * - Only implemented adapters and credential-scoped drafts are accepted; never infer capabilities from protocol.
   * Execution flow:
   * 1. Resolve the adapter and scoped credentials.
   * 2. Fetch the bounded model list and discard plaintext credentials.
   * Failure cases:
   * - Unsupported vendors or masked adapter errors return standard problems.
   * Side effects:
   * - One external metadata request; no inference, configuration save or wallet mutation.
   */
  async models(input: AiProviderDiscovery, correlationId: string) {
    try {
      const adapter = this.registry.resolve(input.providerType);
      if (!adapter?.listModels)
        throw new AiProviderAdapterError(AI_PROVIDER_ERROR_CODES.unsupported);
      return await adapter.listModels(
        await this.configuration.providerContext(input, correlationId),
      );
    } catch (error) {
      if (error instanceof AiProviderAdapterError)
        throw problemException(error.code, correlationId, { status: 422 });
      throw error;
    }
  }
  /**
   * Business purpose: Show a saved provider account's actual quota without pretending it is an LCSP wallet balance.
   * Business rules:
   * - The connection must still be enabled and have an implemented account adapter.
   * Execution flow:
   * 1. Refresh saved configuration and resolve the selected connection.
   * 2. Fetch normalized account evidence through its adapter.
   * Failure cases:
   * - Missing/disabled/unsupported connections and adapter failures return masked problems.
   * Side effects:
   * - One provider metadata request; no inference, debit or automatic email.
   */
  async account(id: string, correlationId: string) {
    await this.configuration.refresh();
    const connection = this.configuration
      .runtime(correlationId)
      .connections.find((c) => c.id === id);
    if (!connection)
      throw problemException(
        AI_PROVIDER_ERROR_CODES.invalidConnection,
        correlationId,
        { status: 404 },
      );
    const adapter = this.registry.resolve(connection.providerType);
    if (!adapter?.checkAccount)
      throw problemException(
        AI_PROVIDER_ERROR_CODES.unsupported,
        correlationId,
        { status: 422 },
      );
    try {
      return await adapter.checkAccount({ connection, correlationId });
    } catch (error) {
      if (error instanceof AiProviderAdapterError)
        throw problemException(error.code, correlationId, { status: 422 });
      throw error;
    }
  }
}
