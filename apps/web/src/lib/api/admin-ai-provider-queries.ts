"use client";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  aiProviderHistoryRequestSchema,
  aiProviderRequestPageSchema,
  aiProviderEvidenceRequestSchema,
  aiProviderEvidenceSchema,
  SHARED_ERROR_CODES,
  type AiProviderEvidenceRequest,
} from "@lcsp/contracts/shared";
import { apiRequest } from "./api-request";
/**
 * Business purpose: Fetch one provider-key history page without claiming every request belongs to the selected case.
 * Business rules:
 * - Query identity includes connection, case and page; no periodic history synchronization or retries occur.
 * Execution flow:
 * 1. Request the explicit selector and parse normalized provider rows.
 * Failure cases:
 * - Unsupported or unavailable providers remain query errors, never empty/zero evidence.
 * Side effects:
 * - One bounded authenticated metadata read.
 */
export function useAdminAiProviderHistory(
  id: string,
  caseId: string,
  page: number,
) {
  return useQuery({
    queryKey: ["admin", "provider-history", id, caseId, page],
    enabled: !!id,
    retry: false,
    /**
     * Business purpose: Retrieve the selected history page through BFF.
     * Business rules:
     * - The strict selector never contains a credential or wallet identity.
     * Execution flow:
     * 1. POST the selector and validate the public response.
     * Failure cases:
     * - Problems reject without fabricating rows.
     * Side effects:
     * - One provider metadata read.
     */
    queryFn: async () => {
      const response = await apiRequest(
        `/api/admin/ai-configuration/connections/${encodeURIComponent(id)}/requests`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(
            aiProviderHistoryRequestSchema.parse({ caseId, page }),
          ),
        },
      );
      if (!response.ok)
        throw new Error(
          response.problemCode ?? SHARED_ERROR_CODES.upstreamUnavailable,
        );
      return aiProviderRequestPageSchema.parse(response.payload);
    },
  });
}
/**
 * Business purpose: Capture a selected provider request as immutable evidence before manual settlement review.
 * Business rules:
 * - Selection does not settle, release slots or certify missing attribution.
 * Execution flow:
 * 1. Re-fetch and record the selected request through the protected API.
 * Failure cases:
 * - Missing, changed or incomplete evidence rejects without filling financial fields.
 * Side effects:
 * - One provider metadata read and minimal audit artifact write.
 */
export function useRecordAdminAiProviderEvidence(id: string) {
  return useMutation({
    retry: false,
    /**
     * Business purpose: Record explicit Admin-selected provider evidence.
     * Business rules:
     * - The server resolves request contents and credential provenance itself.
     * Execution flow:
     * 1. Submit the exact selector and parse the recorded evidence response.
     * Failure cases:
     * - Problems reject without creating settlement authority.
     * Side effects:
     * - Minimal audit evidence persistence, no wallet debit.
     */
    mutationFn: async (input: AiProviderEvidenceRequest) => {
      const response = await apiRequest(
        `/api/admin/ai-configuration/connections/${encodeURIComponent(id)}/evidence`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(aiProviderEvidenceRequestSchema.parse(input)),
        },
      );
      if (!response.ok)
        throw new Error(
          response.problemCode ?? SHARED_ERROR_CODES.upstreamUnavailable,
        );
      return aiProviderEvidenceSchema.parse(response.payload);
    },
  });
}
