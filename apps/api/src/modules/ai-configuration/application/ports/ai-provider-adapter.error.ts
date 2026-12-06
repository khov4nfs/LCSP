import type { AiProviderErrorCode } from "@lcsp/contracts/shared";

// Only bounded classifications cross the adapter boundary; upstream exception messages and payloads never do.
export class AiProviderAdapterError extends Error {
  constructor(
    readonly code: AiProviderErrorCode,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(code);
    this.name = "AiProviderAdapterError";
  }
}
