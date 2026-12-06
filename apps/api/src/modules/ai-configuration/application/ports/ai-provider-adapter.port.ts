import type {
  AiProviderType,
  AiProviderModelList,
  AiProviderAccount,
  AiProviderRequestPage,
} from "@lcsp/contracts/shared";

// This input is server-private; only saved credentials may be supplied by future Admin handlers/scheduled jobs.
export type AiProviderContext = {
  connection: {
    id: string;
    providerType?: AiProviderType;
    baseUrl: string;
    // Each adapter owns authentication requirements; a future IAM-based adapter need not fabricate an API key.
    apiKey?: string;
    enabled: boolean;
  };
  correlationId: string;
};
// Optional operations declare actual capabilities; unsupported providers never fake a zero account balance.
export interface AiProviderAdapter {
  readonly providerType: AiProviderType;
  listModels?(context: AiProviderContext): Promise<AiProviderModelList>;
  checkAccount?(context: AiProviderContext): Promise<AiProviderAccount>;
  listRequests?(
    context: AiProviderContext,
    page: number,
  ): Promise<AiProviderRequestPage>;
}
