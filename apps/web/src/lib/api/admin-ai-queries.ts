"use client";
import { aiProviderTestEmailSchema } from "@lcsp/contracts/shared";
import {
  aiProviderMonitoringViewSchema,
  aiProviderMonitoringWriteSchema,
  type AiProviderMonitoringWrite,
} from "@lcsp/contracts/shared";
import {
  aiProviderDiscoverySchema,
  aiProviderModelListSchema,
  aiProviderAccountSchema,
  type AiProviderDiscovery,
} from "@lcsp/contracts/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  aiConnectionCheckSchema,
  aiModelProbeResultSchema,
  aiConfigurationViewSchema,
  aiConfigurationWriteSchema,
  type AiConfigurationWrite,
  SHARED_ERROR_CODES,
} from "@lcsp/contracts/shared";
import {
  createModelTariffSnapshotSchema,
  createModelTariffSnapshotResponseSchema,
  type CreateModelTariffSnapshotInput,
} from "@lcsp/contracts/billing";
import { apiRequest } from "./api-request";
const key = ["admin", "ai-configuration"] as const;
/**
 * Business purpose: Load the safe Admin model configuration into the query cache.
 * Business rules:
 * - Only public configuration metadata may enter browser cache.
 * Execution flow: 1. Request BFF. 2. Reject problem response. 3. Parse strict public schema.
 * Failure cases:
 * - Network or schema failures appear as query errors; no default credentials are invented.
 * Side effects:
 * - One authenticated BFF read; never receives raw API keys.
 */
export function useAdminAiConfiguration() {
  return useQuery({
    queryKey: key,
    /**
     * Business purpose: Load safe AI metadata for the Admin form.
     * Business rules:
     * - Only the public-view schema is accepted.
     * Execution flow:
     * 1. GET the BFF, reject failure, parse metadata.
     * Failure cases:
     * - Network, auth or schema errors fail the query.
     * Side effects:
     * - One BFF read; no key returned.
     */
    queryFn: async () => {
      const response = await apiRequest("/api/admin/ai-configuration");
      if (!response.ok)
        throw new Error(
          response.problemCode ?? SHARED_ERROR_CODES.upstreamUnavailable,
        );
      return aiConfigurationViewSchema.parse(response.payload);
    },
  });
}
/**
 * Business purpose: Save complete AI settings and replace cached metadata with the safe server result.
 * Business rules:
 * - A stale version is not retried with a new version automatically; secret inputs are discarded after completion.
 * Execution flow: 1. Validate settings. 2. PUT BFF. 3. Validate safe response. 4. Update read cache.
 * Failure cases:
 * - Failure preserves form state for explicit correction; mutations are not auto-retried.
 * Side effects:
 * - Persists settings through BFF; invalidates pricing coverage after success.
 */
export function useSaveAdminAiConfiguration() {
  const cache = useQueryClient();
  const mutation = useMutation({
    gcTime: 0,
    retry: false,
    /**
     * Business purpose: Persist validated AI settings.
     * Business rules:
     * - Key inputs are sent only to the authenticated BFF.
     * Execution flow:
     * 1. Validate, PUT and parse the safe server view.
     * Failure cases:
     * - Failed writes throw and keep the form editable.
     * Side effects:
     * - One configuration mutation; no inference.
     */
    mutationFn: async (input: AiConfigurationWrite) => {
      const response = await apiRequest("/api/admin/ai-configuration", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(aiConfigurationWriteSchema.parse(input)),
      });
      if (!response.ok)
        throw new Error(
          response.problemCode ?? SHARED_ERROR_CODES.upstreamUnavailable,
        );
      return aiConfigurationViewSchema.parse(response.payload);
    },
    /**
     * Business purpose: Update safe caches after configuration is saved.
     * Business rules:
     * - Raw submitted keys are not copied into query data.
     * Execution flow:
     * 1. Store public response and invalidate pricing coverage.
     * Failure cases:
     * - Cache invalidation failures propagate to the mutation lifecycle.
     * Side effects:
     * - Changes browser metadata caches only.
     */
    onSuccess: async (data) => {
      cache.setQueryData(key, data);
      await cache.invalidateQueries({
        queryKey: ["admin", "billing", "model-pricing"],
      });
    },
  });
  /**
   * Business purpose: Remove submitted provider keys from React Query mutation state after completion.
   * Business rules:
   * - Success and failure both reset mutation variables; the form alone owns any unsaved retry input.
   * Execution flow:
   * 1. Await the configured mutation. 2. Reset its state in finally.
   * Failure cases:
   * - Rejections propagate after cleanup so the form can show its translated error.
   * Side effects:
   * - Clears transient mutation cache references; does not alter persisted configuration.
   */
  async function save(input: AiConfigurationWrite) {
    try {
      return await mutation.mutateAsync(input);
    } finally {
      mutation.reset();
    }
  }
  return { ...mutation, mutateAsync: save };
}
/**
 * Business purpose: Create or supersede one model price through the existing Billing command.
 * Business rules:
 * - Amounts and effective interval use the canonical shared request schema.
 * Execution flow: 1. Validate request. 2. POST snapshot command. 3. Validate result. 4. Refresh price overview.
 * Failure cases:
 * - Conflicting intervals and network failures surface without changing request identity.
 * Side effects:
 * - Creates immutable pricing history through Billing; does not change model routing or wallet balance.
 */
export function useCreateAdminModelPrice() {
  const cache = useQueryClient();
  return useMutation({
    retry: false,
    /**
     * Business purpose: Submit a new immutable model price.
     * Business rules:
     * - Shared schema owns rate units and effective interval validation.
     * Execution flow:
     * 1. POST snapshot request and parse response.
     * Failure cases:
     * - Server conflicts and malformed results fail the mutation.
     * Side effects:
     * - One price mutation; no model dispatch.
     */
    mutationFn: async (input: CreateModelTariffSnapshotInput) => {
      const response = await apiRequest(
        "/api/admin/billing/model-pricing/snapshots",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(createModelTariffSnapshotSchema.parse(input)),
        },
      );
      if (!response.ok)
        throw new Error(
          response.problemCode ?? SHARED_ERROR_CODES.upstreamUnavailable,
        );
      return createModelTariffSnapshotResponseSchema.parse(response.payload);
    },
    /**
     * Business purpose: Refresh the price overview after saving.
     * Business rules:
     * - The cache contains read projections, never wallet mutation state.
     * Execution flow:
     * 1. Invalidate the Admin Billing pricing namespace.
     * Failure cases:
     * - Query reload failures stay in the query lifecycle.
     * Side effects:
     * - Invalidates cached pricing reads only.
     */
    onSuccess: async () => {
      await cache.invalidateQueries({
        queryKey: ["admin", "billing", "model-pricing"],
      });
    },
  });
}

/**
 * Business purpose: Check whether a saved provider connection can authenticate without inference.
 * Business rules:
 * - The browser sends only its connection id; keys never enter this query cache.
 * Execution flow: 1. POST saved connection id. 2. Validate status-only result.
 * Failure cases:
 * - Session/network failures surface without retrying or returning provider bodies.
 * Side effects:
 * - Makes one read-only provider models check through NestJS; no model tokens consumed.
 */
export function useCheckAdminAiConnection() {
  return useMutation({
    retry: false,
    /**
     * Business purpose: Check a saved provider connection without inference.
     * Business rules:
     * - Only an encoded saved connection id is sent.
     * Execution flow:
     * 1. POST check request and parse status-only result.
     * Failure cases:
     * - Auth, network or invalid responses reject the mutation.
     * Side effects:
     * - One non-generative provider check via NestJS.
     */
    mutationFn: async (id: string) => {
      const response = await apiRequest(
        `/api/admin/ai-configuration/connections/${encodeURIComponent(id)}/check`,
        { method: "POST" },
      );
      if (!response.ok)
        throw new Error(
          response.problemCode ?? SHARED_ERROR_CODES.upstreamUnavailable,
        );
      return aiConnectionCheckSchema.parse(response.payload);
    },
  });
}

/**
 * Business purpose: Run an explicit saved-model inference diagnostic for Admin.
 * Business rules:
 * - Never retry automatically; only a saved model id is sent and no provider key enters browser state.
 * Execution flow: 1. POST through BFF. 2. Validate safe inference result.
 * Failure cases:
 * - Auth/network failures reject; provider failures return connected false and a safe status.
 * Side effects:
 * - One provider call may consume billed tokens; no customer wallet mutation.
 */
export function useCheckAdminAiModel() {
  return useMutation({
    retry: false,
    /**
     * Business purpose: Submit one explicit short inference probe.
     * Business rules:
     * - Saved server configuration alone selects endpoint and key.
     * Execution flow: 1. POST empty input. 2. Reject problems. 3. Parse status and timing.
     * Failure cases:
     * - Malformed or failed upstream envelopes reject the mutation.
     * Side effects:
     * - One potentially billable provider inference via NestJS.
     */
    mutationFn: async (id: string) => {
      const response = await apiRequest(
        `/api/admin/ai-configuration/models/${encodeURIComponent(id)}/check`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        },
      );
      if (!response.ok)
        throw new Error(
          response.problemCode ?? SHARED_ERROR_CODES.upstreamUnavailable,
        );
      return aiModelProbeResultSchema.parse(response.payload);
    },
  });
}

/**
 * Business purpose: Check unsaved connection credentials without persisting configuration.
 * Business rules:
 * - Secret mutation variables are cleared on success and failure; no automatic retries.
 * Execution flow: 1. Submit the draft through BFF. 2. Parse the safe check result.
 * Failure cases:
 * - Validation, authentication and network failures reject the check.
 * Side effects:
 * - Calls the provider authentication endpoint through API; never saves settings.
 */
export function useCheckAdminAiConnectionDraft() {
  const mutation = useMutation({
    gcTime: 0,
    retry: false,
    /**
     * Business purpose: Check draft credentials and discard secret request state.
     * Business rules:
     * - No persistence or retries; only safe connection status is returned.
     * Execution flow: 1. Await the connection check. 2. Return safe status and clear transient state.
     * Failure cases:
     * - Authentication and network errors propagate to the form.
     * Side effects:
     * - Performs an explicit authenticated check without saving configuration.
     */
    mutationFn: async (
      input: import("@lcsp/contracts/shared").AiConnectionCheckRequest,
    ) => {
      // Keep secret transport in the shared authenticated client; only safe status leaves the API.
      const response = await apiRequest(
        "/api/admin/ai-configuration/connections/check",
        {
          method: "POST",
          body: JSON.stringify(input),
        },
      );
      if (!response.ok) throw new Error(SHARED_ERROR_CODES.validationFailed);
      return aiConnectionCheckSchema.parse(response.payload);
    },
  });
  return {
    ...mutation,
    /**
     * Business purpose: Check draft credentials and discard secret request state.
     * Business rules:
     * - No persistence or retries; only safe connection status is returned.
     * Execution flow: 1. Await the connection check. 2. Return safe status and clear transient state.
     * Failure cases:
     * - Authentication and network errors propagate to the form.
     * Side effects:
     * - Performs an explicit authenticated check without saving configuration.
     */
    mutateAsync: async (
      input: import("@lcsp/contracts/shared").AiConnectionCheckRequest,
    ) => {
      try {
        return await mutation.mutateAsync(input);
      } finally {
        mutation.reset();
      }
    },
  };
}

/**
 * Business purpose: Run an explicit provider metadata diagnostic for Admin.
 * Business rules:
 * - Mutations do not retry, persist credentials or infer model capacity and pricing.
 * Execution flow:
 * 1. POST through the shared client and validate normalized metadata.
 * Failure cases:
 * - Problems reject the diagnostic without changing runtime configuration.
 * Side effects:
 * - One authenticated metadata request; temporary mutation state is not retained.
 */
export function useDiscoverAdminAiModels() {
  return useMutation({
    gcTime: 0,
    retry: false,
    /**
     * Business purpose: Fetch normalized provider metadata.
     * Business rules:
     * - Only shared schema data crosses the BFF boundary.
     * Execution flow:
     * 1. Submit and parse the provider projection.
     * Failure cases:
     * - Failed responses throw a bounded error.
     * Side effects:
     * - External metadata read without wallet mutations.
     */
    mutationFn: async (input: AiProviderDiscovery) => {
      const response = await apiRequest(
        "/api/admin/ai-configuration/providers/models",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(aiProviderDiscoverySchema.parse(input)),
        },
      );
      if (!response.ok)
        throw new Error(
          response.problemCode ?? SHARED_ERROR_CODES.upstreamUnavailable,
        );
      return aiProviderModelListSchema.parse(response.payload);
    },
  });
}

/**
 * Business purpose: Run an explicit provider metadata diagnostic for Admin.
 * Business rules:
 * - Mutations do not retry, persist credentials or infer model capacity and pricing.
 * Execution flow:
 * 1. POST through the shared client and validate normalized metadata.
 * Failure cases:
 * - Problems reject the diagnostic without changing runtime configuration.
 * Side effects:
 * - One authenticated metadata request; temporary mutation state is not retained.
 */
export function useCheckAdminAiAccount() {
  return useMutation({
    gcTime: 0,
    retry: false,
    /**
     * Business purpose: Fetch normalized provider metadata.
     * Business rules:
     * - Only shared schema data crosses the BFF boundary.
     * Execution flow:
     * 1. Submit and parse the provider projection.
     * Failure cases:
     * - Failed responses throw a bounded error.
     * Side effects:
     * - External metadata read without wallet mutations.
     */
    mutationFn: async (input: string) => {
      const response = await apiRequest(
        `/api/admin/ai-configuration/connections/${encodeURIComponent(input)}/account`,
        { method: "POST", headers: { "content-type": "application/json" } },
      );
      if (!response.ok)
        throw new Error(
          response.problemCode ?? SHARED_ERROR_CODES.upstreamUnavailable,
        );
      return aiProviderAccountSchema.parse(response.payload);
    },
  });
}

/**
 * Business purpose: Read an Admin connection's opt-in monitoring policy.
 * Business rules:
 * - Status is separate from model configuration and only validated public metadata enters the cache.
 * Execution flow:
 * 1. Request the BFF and parse the safe monitoring projection.
 * Failure cases:
 * - Problems reject without changing model routes or inventing account balances.
 * Side effects:
 * - One authenticated monitoring metadata request.
 */
export function useAdminAiMonitoring(id: string) {
  return useQuery({
    queryKey: [...key, "monitoring", id],
    enabled: !!id,
    retry: false,
    /**
     * Business purpose: Transfer validated monitoring metadata through the authenticated BFF.
     * Business rules:
     * - No provider keys or runtime model settings are part of this request.
     * Execution flow:
     * 1. Request metadata, reject problems and validate the public response.
     * Failure cases:
     * - Network and validation failures reject without synthesizing quota.
     * Side effects:
     * - One monitoring metadata request; no inference or wallet mutation.
     */
    queryFn: async () => {
      const response = await apiRequest(
        `/api/admin/ai-configuration/connections/${encodeURIComponent(id)}/monitoring`,
      );
      if (!response.ok)
        throw new Error(
          response.problemCode ?? SHARED_ERROR_CODES.upstreamUnavailable,
        );
      return aiProviderMonitoringViewSchema.parse(response.payload);
    },
  });
}

/**
 * Business purpose: Save an Admin connection's opt-in monitoring policy.
 * Business rules:
 * - Status is separate from model configuration and only validated public metadata enters the cache.
 * Execution flow:
 * 1. Request the BFF and parse the safe monitoring projection.
 * Failure cases:
 * - Problems reject without changing model routes or inventing account balances.
 * Side effects:
 * - One authenticated monitoring metadata request.
 */
export function useSaveAdminAiMonitoring(id: string) {
  return useMutation({
    retry: false,
    /**
     * Business purpose: Transfer validated monitoring metadata through the authenticated BFF.
     * Business rules:
     * - No provider keys or runtime model settings are part of this request.
     * Execution flow:
     * 1. Request metadata, reject problems and validate the public response.
     * Failure cases:
     * - Network and validation failures reject without synthesizing quota.
     * Side effects:
     * - One monitoring metadata request; no inference or wallet mutation.
     */
    mutationFn: async (input: AiProviderMonitoringWrite) => {
      const response = await apiRequest(
        `/api/admin/ai-configuration/connections/${encodeURIComponent(id)}/monitoring`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(aiProviderMonitoringWriteSchema.parse(input)),
        },
      );
      if (!response.ok)
        throw new Error(
          response.problemCode ?? SHARED_ERROR_CODES.upstreamUnavailable,
        );
      return aiProviderMonitoringViewSchema.parse(response.payload);
    },
  });
}

/**
 * Business purpose: Send an Admin-requested quota alert to the server-owned test recipient.
 * Business rules:
 * - No retries or recipient input; success means SMTP acknowledged the quota alert.
 * Execution flow:
 * 1. POST the explicit action and validate its acknowledgement.
 * Failure cases:
 * - SMTP/network problems remain errors rather than optimistic success.
 * Side effects:
 * - One quota email with a provider metadata read, without model usage or wallet mutation.
 */
export function useSendAdminAiTestEmail(id: string) {
  return useMutation({
    retry: false,
    /**
     * Business purpose: Request one current-quota alert.
     * Business rules:
     * - Connection identity is the only selector and the server controls email content/destination.
     * Execution flow:
     * 1. Submit the action and parse acknowledgement.
     * Failure cases:
     * - Failed responses reject without claiming delivery.
     * Side effects:
     * - One authenticated manual-alert request.
     */
    mutationFn: async () => {
      const response = await apiRequest(
        `/api/admin/ai-configuration/connections/${encodeURIComponent(id)}/monitoring/test-email`,
        { method: "POST" },
      );
      if (!response.ok)
        throw new Error(
          response.problemCode ?? SHARED_ERROR_CODES.upstreamUnavailable,
        );
      return aiProviderTestEmailSchema.parse(response.payload);
    },
  });
}
