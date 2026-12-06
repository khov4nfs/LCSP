"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  requestPaymentDecision,
  paymentDecisionSchemas,
} from "./admin-payment-decision-client";

/**
 * Business purpose: Keep the current payment version and report fresh around Admin decisions.
 * Business rules:
 * - No automatic mutation retry; successful writes invalidate Admin reports and payment evidence.
 * Execution flow:
 * 1. Load current detail. 2. Execute explicit preview/confirmation. 3. Refresh affected caches after success.
 * Failure cases:
 * - Network/stale failures remain visible and require fresh evidence before retry.
 * Side effects:
 * - Authenticated API calls and query cache invalidation only.
 */
export function usePaymentDecision(paymentId: string) {
  const cache = useQueryClient();
  const detail = useQuery({
    queryKey: ["admin-payment-decision", paymentId],
    /**
     * Business purpose: Load the latest version before an Admin acts.
     * Business rules:
     * - The API returns only completed payment evidence for authorized Admins.
     * Execution flow:
     * 1. Request and validate the selected payment detail.
     * Failure cases:
     * - Failed reads keep the form unavailable.
     * Side effects:
     * - Read-only authenticated API call.
     */
    queryFn: () =>
      requestPaymentDecision(paymentId, paymentDecisionSchemas.detail),
  });
  const preview = useMutation({
    /**
     * Business purpose: Load the proposed credit recipient without committing it.
     * Business rules:
     * - The server owns order eligibility, amounts and account identity.
     * Execution flow:
     * 1. Submit the exact code and version and validate the returned preview.
     * Failure cases:
     * - Invalid matches surface as errors without wallet changes.
     * Side effects:
     * - Read-only API request.
     */
    mutationFn: (body: unknown) =>
      requestPaymentDecision(
        paymentId,
        paymentDecisionSchemas.preview,
        "preview",
        body,
      ),
    retry: false,
  });
  const decision = useMutation({
    /**
     * Business purpose: Send the explicitly confirmed payment decision once.
     * Business rules:
     * - No automatic retries; server role, ownership and version checks control financial writes.
     * Execution flow:
     * 1. Submit the selected operation and bounded evidence, then validate the result.
     * Failure cases:
     * - Stale or invalid decisions propagate without inventing success.
     * Side effects:
     * - May credit the matched order or record closure/external refund evidence.
     */
    mutationFn: ({ operation, body }: { operation: string; body: unknown }) =>
      requestPaymentDecision(
        paymentId,
        paymentDecisionSchemas.result,
        operation,
        body,
      ),
    retry: false,
    /**
     * Business purpose: Refresh report and decision evidence after a confirmed write.
     * Business rules:
     * - Invalidate only Admin Billing reports and the current payment detail.
     * Execution flow:
     * 1. Invalidate both scoped caches and await active refreshes.
     * Failure cases:
     * - Query errors remain in their normal report/detail error states.
     * Side effects:
     * - Cache invalidation and read-only refetches.
     */
    onSuccess: async () => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["admin", "billing"] }),
        cache.invalidateQueries({
          queryKey: ["admin-payment-decision", paymentId],
        }),
      ]);
    },
  });
  return { detail, preview, decision };
}
