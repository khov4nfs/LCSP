import {
  AI_PROVIDER_TYPES,
  type AiProviderType,
  type AiProviderCapabilities,
} from "@lcsp/contracts/shared";
import type { AiProviderAdapter } from "../ports/ai-provider-adapter.port.js";

// A static registry is sufficient: adding a provider requires one adapter and one DI registration, not a plugin loader.
export class AiProviderAdapterRegistry {
  constructor(private readonly adapters: readonly AiProviderAdapter[]) {}
  /**
   * Business purpose: Select the management integration explicitly configured for a connection.
   * Business rules:
   * - An absent provider type means legacy/custom, never inferred from a display name or model protocol.
   * Execution flow: 1. Resolve the explicit provider identity. 2. Find its registered adapter.
   * Failure cases:
   * - Unsupported providers return null without network requests or invented account data.
   * Side effects:
   * - Pure registry lookup.
   */
  resolve(providerType?: AiProviderType): AiProviderAdapter | null {
    return (
      this.adapters.find(
        (adapter) =>
          adapter.providerType === (providerType ?? AI_PROVIDER_TYPES.custom),
      ) ?? null
    );
  }
  /**
   * Business purpose: Let UI and jobs discover which provider operations are actually implemented.
   * Business rules:
   * - A provider only advertises an operation when its adapter implements that operation.
   * Execution flow: 1. Find the adapter. 2. Project optional methods into capability flags.
   * Failure cases:
   * - Missing adapters expose false flags, not failed connection or exhausted quota.
   * Side effects:
   * - Pure metadata projection; no credentials or network activity.
   */
  capabilities(providerType?: AiProviderType): AiProviderCapabilities {
    const adapter = this.resolve(providerType);
    return {
      listModels: !!adapter?.listModels,
      checkAccount: !!adapter?.checkAccount,
      listRequests: !!adapter?.listRequests,
    };
  }
}
